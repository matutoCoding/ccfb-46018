// 网格平面切分器（自研核心）。
//
// 正确性承诺：
//  - 每个输入三角被平面精确裁剪为 + / - 两侧的多边形，面积与体积严格守恒（浮点误差级）；
//  - 平面与网格的交线被提取为有序环，环经 earcut 三角化后作为两侧块的「切割盖面」，
//    因此切出的每一块都是闭合网格；相邻块的盖面来自同一组交点，拼回时几何完全重合；
//  - 多平面顺序切分：对当前块集合依次施加平面，平面可任意方向（不限于轴对齐）。
//
// 输出 BlockMesh：一块 = 一个闭合 MeshData（非索引汤），带统计信息与切割环。

import earcut from 'earcut';
import { Plane, Vec3, aabbOf, planeBasis, planeDistance, v } from './math3d';
import { MeshData, forEachTriangle, triangleCount } from './mesh';
import { orientOutward } from './repair';

export interface CutLoop {
  /** 环上的点（3D，有序，首尾不重复） */
  points: Vec3[];
  /** 该环对应的平面在 plans 中的序号 */
  planeIndex: number;
}

export interface BlockMesh {
  id: number;
  /** 块名称，如 B01 */
  name: string;
  /** 闭合网格（表面碎片 + 所有切割盖面） */
  mesh: MeshData;
  /** 该块由哪些切割平面的哪一侧组成：每个平面记录 side（+1 法向侧 / -1 另一侧） */
  cuts: Array<{ planeIndex: number; side: 1 | -1 }>;
  /** 落在该块上的切割环（用于焊缝可视化） */
  loops: CutLoop[];
  /** 包围盒 */
  bbox: { min: Vec3; max: Vec3 };
  /** 块体积（闭合网格有符号体积绝对值） */
  volume: number;
  /** 原表面面积（不含盖面） */
  surfaceArea: number;
  /** 盖面总面积 */
  capArea: number;
}

export interface CutResult {
  blocks: BlockMesh[];
  /** 每个平面提取到的所有截交环（全局，用于焊缝线可视化） */
  seams: CutLoop[][];
  /** 原始网格体积 */
  originalVolume: number;
  /** 切后块体积之和 */
  totalBlockVolume: number;
  /** 体积相对误差 */
  volumeError: number;
  /** 警告（如某平面未切到模型、环三角化失败等） */
  warnings: string[];
}

const EPS = 1e-9;

interface RawTri {
  a: Vec3; b: Vec3; c: Vec3;
  /** 来源类型 0=表面 1=盖面 */
  kind: 0 | 1;
  plane: number;
}

/** 把任意 MeshData 展开为 RawTri 列表（保留 kind/plane 标记） */
function toRawTris(m: MeshData): RawTri[] {
  const nt = triangleCount(m);
  const out: RawTri[] = new Array(nt);
  const p = m.positions;
  const idx = m.indices;
  for (let t = 0; t < nt; t++) {
    let oa: number, ob: number, oc: number;
    if (idx) {
      oa = idx[t * 3] * 3; ob = idx[t * 3 + 1] * 3; oc = idx[t * 3 + 2] * 3;
    } else {
      oa = t * 9; ob = t * 9 + 3; oc = t * 9 + 6;
    }
    out[t] = {
      a: [p[oa], p[oa + 1], p[oa + 2]],
      b: [p[ob], p[ob + 1], p[ob + 2]],
      c: [p[oc], p[oc + 1], p[oc + 2]],
      kind: (m.triKind?.[t] ?? 0) as 0 | 1,
      plane: m.triPlane?.[t] ?? -1
    };
  }
  return out;
}

/** 线段与平面交点（要求两端距离异号或其一为 0 附近） */
function intersectEdge(p0: Vec3, d0: number, p1: Vec3, d1: number, pl: Plane): Vec3 | null {
  // 端点恰在平面上：直接返回该端点（避免插值产生近重复点）
  if (Math.abs(d0) <= EPS) return [p0[0], p0[1], p0[2]];
  if (Math.abs(d1) <= EPS) return [p1[0], p1[1], p1[2]];
  if ((d0 > EPS && d1 > EPS) || (d0 < -EPS && d1 < -EPS)) return null;
  const denom = d0 - d1;
  if (Math.abs(denom) < 1e-18) return null;
  const t = d0 / denom; // p0 + t*(p1-p0), d(p)=d0+t(d1-d0)=0
  const tt = Math.max(0, Math.min(1, t));
  const p = v.lerp(p0, p1, tt);
  // 重新投影到平面，消除累积误差
  const dd = planeDistance(p, pl);
  return v.sub(p, v.mul(pl.n, dd));
}

/**
 * 裁剪一个多边形（顶点带平面距离）到指定侧（标准 Sutherland–Hodgman）。
 * side=+1 保留 d>=0；side=-1 保留 d<=0。
 * 每个在内顶点只作为「进入边的终点」输出一次，交点在跨越时输出。
 */
function clipPolygon(
  poly: Vec3[],
  ds: number[],
  pl: Plane,
  side: 1 | -1
): { out: Vec3[]; crossings: Vec3[] } {
  const out: Vec3[] = [];
  const crossings: Vec3[] = [];
  const inside = (d: number) => (side === 1 ? d >= -EPS : d <= EPS);
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const s = poly[i];
    const sD = ds[i];
    const e = poly[(i + 1) % n];
    const eD = ds[(i + 1) % n];
    const sIn = inside(sD);
    const eIn = inside(eD);
    if (eIn) {
      if (!sIn) {
        const hit = intersectEdge(s, sD, e, eD, pl);
        if (hit) { out.push(hit); crossings.push(hit); }
      }
      out.push(e);
    } else if (sIn) {
      const hit = intersectEdge(s, sD, e, eD, pl);
      if (hit) { out.push(hit); crossings.push(hit); }
    }
  }
  return { out, crossings };
}

/** 三角形面积（用于过滤裁剪产生的零面积碎片） */
function triArea3(a: Vec3, b: Vec3, c: Vec3): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  return 0.5 * Math.hypot(
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx
  );
}

/** 仅当三角为精确退化（重复顶点/NaN）时才丢弃；细长但合法的三角必须保留以维持环边覆盖 */
function isExactDegenerate(a: Vec3, b: Vec3, c: Vec3): boolean {
  const ar = triArea3(a, b, c);
  return !Number.isFinite(ar) || ar === 0;
}

/** 多边形扇形三角化（裁剪结果是凸多边形——三角被半平面裁剪必凸） */
function fanTriangulate(poly: Vec3[]): Array<[number, number, number]> {
  const tris: Array<[number, number, number]> = [];
  for (let i = 1; i + 1 < poly.length; i++) {
    tris.push([0, i, i + 1]);
  }
  return tris;
}

/** 坐标焊接键（切分尺度通常米级，1e-7 米 = 0.1 微米，足够严格又能合并浮点副本） */
function pointKey(p: Vec3, grid = 1e-7): string {
  return `${Math.round(p[0] / grid)},${Math.round(p[1] / grid)},${Math.round(p[2] / grid)}`;
}

interface LoopBuildResult {
  loops: Vec3[][];
  /** 未闭合的交点链（诊断用） */
  openChains: number;
  /** 节点 id 链（与 loops 同序，供闭合安全网定向复用） */
  nodeLoops: number[][];
  points: Vec3[];
}

/**
 * 从平面与所有三角的交点段构建有序环（鲁棒穷尽版）。
 *  - 端点按坐标焊接；相同无向段去重；
 *  - 穷尽遍历所有段：度=2 节点唯一续边；度>2（平面过顶点/多重几何汇合）
 *    按「最直续接」（入射与出射方向点积最大）沿截交曲线自然走向；
 *  - 每条段恰好消费一次；闭合链输出为环，开放链计数。
 */
function buildLoops(segments: Array<[Vec3, Vec3]>): LoopBuildResult {
  const nodeId = new Map<string, number>();
  const points: Vec3[] = [];
  const getId = (p: Vec3): number => {
    const k = pointKey(p);
    let id = nodeId.get(k);
    if (id === undefined) {
      id = points.length;
      nodeId.set(k, id);
      points.push([p[0], p[1], p[2]]);
    }
    return id;
  };

  const segPairs: Array<[number, number]> = [];
  const pairSeen = new Set<string>();
  for (const [a, b] of segments) {
    const ia = getId(a);
    const ib = getId(b);
    if (ia === ib) continue;
    const ek = ia < ib ? `${ia}_${ib}` : `${ib}_${ia}`;
    if (pairSeen.has(ek)) continue;
    pairSeen.add(ek);
    segPairs.push([ia, ib]);
  }

  const adj = new Map<number, Array<{ nb: number; seg: number }>>();
  segPairs.forEach(([a, b], si) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push({ nb: b, seg: si });
    adj.get(b)!.push({ nb: a, seg: si });
  });

  const usedSeg = new Uint8Array(segPairs.length);
  const nodeLoops: number[][] = [];
  const loops: Vec3[][] = [];
  let openChains = 0;

  const pickNext = (cur: number, prev: number): { nb: number; seg: number } | null => {
    const inc = adj.get(cur) ?? [];
    const unused = inc.filter((e) => !usedSeg[e.seg]);
    if (unused.length === 0) return null;
    if (unused.length === 1) return unused[0];
    const inDir = v.norm(v.sub(points[cur], points[prev]));
    let best = unused[0];
    let bestDot = -Infinity;
    for (const e of unused) {
      const outDir = v.norm(v.sub(points[e.nb], points[cur]));
      const d = v.dot(inDir, outDir);
      if (d > bestDot) { bestDot = d; best = e; }
    }
    return best;
  };

  for (let s = 0; s < segPairs.length; s++) {
    if (usedSeg[s]) continue;
    const [start, firstNb] = segPairs[s];
    usedSeg[s] = 1;
    const chain: number[] = [start, firstNb];
    let prev = start;
    let cur = firstNb;
    let closed = false;
    let guard = 0;
    while (guard++ < 2_000_000) {
      if (cur === start) { closed = true; break; }
      const nxt = pickNext(cur, prev);
      if (!nxt) break;
      usedSeg[nxt.seg] = 1;
      prev = cur;
      cur = nxt.nb;
      chain.push(cur);
    }
    if (closed && chain.length >= 4) {
      chain.pop(); // 去掉重复起点
      nodeLoops.push(chain);
      loops.push(chain.map((id) => points[id]));
    } else {
      openChains++;
    }
  }
  return { loops, openChains, nodeLoops, points };
}

/** 用 earcut 把 3D 环三角化为盖面三角（返回 RawTri，绕序按期望法向定向） */
function capTriangles(loop: Vec3[], pl: Plane, planeIndex: number, outwardSide: 1 | -1): RawTri[] {
  if (loop.length < 3) return [];
  const { u, w } = planeBasis(pl);
  // 以环第一个点为原点的局部 2D 坐标
  const o = loop[0];
  const flat: number[] = [];
  const pts2: Array<[number, number]> = [];
  for (const p of loop) {
    const rel = v.sub(p, o);
    const x = v.dot(rel, u);
    const y = v.dot(rel, w);
    flat.push(x, y);
    pts2.push([x, y]);
  }
  let indices: number[];
  try {
    indices = earcut(flat, [], 2);
  } catch {
    return [];
  }
  if (indices.length === 0) {
    // earcut 失败时回退扇形（环可能凸）
    indices = [];
    for (let i = 1; i + 1 < loop.length; i++) indices.push(0, i, i + 1);
  }
  const tris: RawTri[] = [];
  // 计算 2D 环的有向面积，判断 earcut 输出绕序与 (u,w,n) 右手系的关系
  let area2 = 0;
  for (let i = 0; i < pts2.length; i++) {
    const [x1, y1] = pts2[i];
    const [x2, y2] = pts2[(i + 1) % pts2.length];
    area2 += x1 * y2 - x2 * y1;
  }
  // 在我们的基里 u × w = n（见 planeBasis 注释）。2D 正面积（CCW）对应几何法向 +n。
  // 盖面属于 side=outwardSide 那一块时，其外法向应朝向该块外侧 = 平面的 -side 方向？
  // 块保留 d>=0（side=+1）位于 n 侧，其切割盖面的外法向指向 -n，即与 pl.n 反向。
  const wantNormal = v.mul(pl.n, outwardSide === 1 ? -1 : 1);
  const ringNormalSign = area2 >= 0 ? 1 : -1; // CCW(2D) -> +n
  for (let i = 0; i < indices.length; i += 3) {
    let [ia, ib, ic] = [indices[i], indices[i + 1], indices[i + 2]];
    const a = loop[ia], b = loop[ib], c = loop[ic];
    // 只丢弃精确退化的盖面三角；earcut 产出的细长耳三角仍承担环边覆盖，必须保留
    if (isExactDegenerate(a, b, c)) continue;
    const gn = v.cross(v.sub(b, a), v.sub(c, a));
    const gnDir = v.len(gn) > 1e-18 ? v.norm(gn) : pl.n;
    // 若几何法向与期望外法向反向，翻转绕序
    if (v.dot(gnDir, wantNormal) < 0) {
      [ib, ic] = [ic, ib];
    }
    tris.push({ a: loop[ia], b: loop[ib], c: loop[ic], kind: 1, plane: planeIndex });
  }
  return tris;
}

/** 把 RawTri 列表打包成非索引 MeshData */
function packMesh(tris: RawTri[]): MeshData {
  const pos = new Float64Array(tris.length * 9);
  const kind = new Uint8Array(tris.length);
  const plane = new Int32Array(tris.length);
  tris.forEach((t, i) => {
    pos[i * 9] = t.a[0]; pos[i * 9 + 1] = t.a[1]; pos[i * 9 + 2] = t.a[2];
    pos[i * 9 + 3] = t.b[0]; pos[i * 9 + 4] = t.b[1]; pos[i * 9 + 5] = t.b[2];
    pos[i * 9 + 6] = t.c[0]; pos[i * 9 + 7] = t.c[1]; pos[i * 9 + 8] = t.c[2];
    kind[i] = t.kind;
    plane[i] = t.plane;
  });
  return { positions: pos, indices: null, triKind: kind, triPlane: plane };
}

function meshStats(m: MeshData): { bbox: { min: Vec3; max: Vec3 }; volume: number; surfaceArea: number; capArea: number } {
  const p = m.positions as ArrayLike<number>;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let vol6 = 0;
  let surfaceArea = 0, capArea = 0;
  forEachTriangle(m, (oa, ob, oc, t) => {
    const ax = p[oa], ay = p[oa + 1], az = p[oa + 2];
    const bx = p[ob], by = p[ob + 1], bz = p[ob + 2];
    const cx = p[oc], cy = p[oc + 1], cz = p[oc + 2];
    min[0] = Math.min(min[0], ax, bx, cx); max[0] = Math.max(max[0], ax, bx, cx);
    min[1] = Math.min(min[1], ay, by, cy); max[1] = Math.max(max[1], ay, by, cy);
    min[2] = Math.min(min[2], az, bz, cz); max[2] = Math.max(max[2], az, bz, cz);
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const area = 0.5 * Math.hypot(
      (by - ay) * (cz - az) - (bz - az) * (cy - ay),
      (bz - az) * (cx - ax) - (bx - ax) * (cz - az),
      (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    );
    if (m.triKind?.[t] === 1) capArea += area; else surfaceArea += area;
  });
  return { bbox: { min, max }, volume: Math.abs(vol6 / 6), surfaceArea, capArea };
}

/**
 * 闭合安全网：对 RawTri 列表做坐标焊接与边引用分析，
 * 若存在仅被一个三角引用的边界边（环缝合的极少数残余情况），
 * 追踪边界环并用 earcut 补盖。补盖绕序任意——随后 weldAndOrient 会统一定向。
 */
function ensurePieceClosed(tris: RawTri[]): { tris: RawTri[]; addedCaps: number; holeLoops: number } {
  if (tris.length === 0) return { tris, addedCaps: 0, holeLoops: 0 };
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const t of tris) {
    for (const p of [t.a, t.b, t.c]) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    }
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const grid = diag * 1e-7;
  const nodeMap = new Map<string, number>();
  const nodeCoords: Vec3[] = [];
  const nodeOf = (p: Vec3): number => {
    const k = `${Math.round(p[0] / grid)},${Math.round(p[1] / grid)},${Math.round(p[2] / grid)}`;
    let id = nodeMap.get(k);
    if (id === undefined) {
      id = nodeCoords.length;
      nodeMap.set(k, id);
      nodeCoords.push([p[0], p[1], p[2]]);
    }
    return id;
  };
  const edgeOwners = new Map<string, Array<{ u: number; v: number }>>();
  const ekey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (const t of tris) {
    const tn = [nodeOf(t.a), nodeOf(t.b), nodeOf(t.c)];
    const slots: Array<[number, number]> = [[tn[0], tn[1]], [tn[1], tn[2]], [tn[2], tn[0]]];
    for (const [u, v] of slots) {
      const k = ekey(u, v);
      let arr = edgeOwners.get(k);
      if (!arr) { arr = []; edgeOwners.set(k, arr); }
      arr.push({ u, v });
    }
  }
  const boundarySegs: Array<[Vec3, Vec3]> = [];
  for (const owners of edgeOwners.values()) {
    if (owners.length === 1) {
      boundarySegs.push([nodeCoords[owners[0].u], nodeCoords[owners[0].v]]);
    }
  }
  if (boundarySegs.length === 0) return { tris, addedCaps: 0, holeLoops: 0 };
  const lb = buildLoops(boundarySegs);
  const extra: RawTri[] = [];
  for (const loop of lb.loops) {
    if (loop.length < 3) continue;
    // 最佳拟合平面（Newell 法向）
    const n: Vec3 = [0, 0, 0];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nn = v.norm(n);
    const pl: Plane = { n: nn, d: -v.dot(nn, loop[0]) };
    extra.push(...capTriangles(loop, pl, -2, 1));
  }
  return { tris: [...tris, ...extra], addedCaps: extra.length, holeLoops: lb.loops.length };
}

/** 汤网格 -> 坐标焊接索引网格，并做连通分量绕序一致化 + 朝外定向 */
function weldAndOrient(m: MeshData): MeshData {
  const p = m.positions as Float64Array;
  const nv = p.length / 3;
  const bb = aabbOf(p as ArrayLike<number>);
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) || 1;
  const grid = diag * 1e-7;
  const map = new Map<string, number>();
  const outPos: number[] = [];
  const remap = new Int32Array(nv);
  for (let i = 0; i < nv; i++) {
    const k = `${Math.round(p[i * 3] / grid)},${Math.round(p[i * 3 + 1] / grid)},${Math.round(p[i * 3 + 2] / grid)}`;
    let c = map.get(k);
    if (c === undefined) {
      c = outPos.length / 3;
      map.set(k, c);
      outPos.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    }
    remap[i] = c;
  }
  const nt = triangleCount(m);
  const idx = new Uint32Array(nt * 3);
  if (m.indices) {
    const src = m.indices;
    for (let t = 0; t < nt; t++) {
      idx[t * 3] = remap[src[t * 3]];
      idx[t * 3 + 1] = remap[src[t * 3 + 1]];
      idx[t * 3 + 2] = remap[src[t * 3 + 2]];
    }
  } else {
    for (let t = 0; t < nt; t++) {
      idx[t * 3] = remap[t * 3];
      idx[t * 3 + 1] = remap[t * 3 + 1];
      idx[t * 3 + 2] = remap[t * 3 + 2];
    }
  }
  const posArr = new Float64Array(outPos);
  const ori = orientOutward(posArr, idx);
  return { positions: posArr, indices: ori.indices, triKind: m.triKind, triPlane: m.triPlane, name: m.name };
}

interface Piece {
  tris: RawTri[];
  cuts: Array<{ planeIndex: number; side: 1 | -1 }>;
  loops: CutLoop[];
}

/**
 * 用一个平面切一组 Piece，返回新的 Piece 组（每块最多裂成两块），
 * 同时返回该平面的全局截交环。
 */
function splitPiecesByPlane(pieces: Piece[], pl: Plane, planeIndex: number): { pieces: Piece[]; seamLoops: Vec3[][]; warnings: string[] } {
  const warnings: string[] = [];
  const next: Piece[] = [];
  const allSegments: Array<[Vec3, Vec3]> = [];

  for (const piece of pieces) {
    const posTris: RawTri[] = [];
    const negTris: RawTri[] = [];
    const pieceSegments: Array<[Vec3, Vec3]> = [];
    let touched = false;

    for (const tri of piece.tris) {
      const pts = [tri.a, tri.b, tri.c];
      const ds = pts.map((p) => planeDistance(p, pl));
      const maxD = Math.max(...ds);
      const minD = Math.min(...ds);
      if (maxD < -EPS || minD > EPS) {
        // 完全在一侧
        if (ds[0] >= 0) posTris.push(tri); else negTris.push(tri);
        continue;
      }
      touched = true;
      // 该三角与平面相交：收集交线线段
      const hits: Vec3[] = [];
      for (let e = 0; e < 3; e++) {
        const i = e, j = (e + 1) % 3;
        const hit = intersectEdge(pts[i], ds[i], pts[j], ds[j], pl);
        if (hit) hits.push(hit);
      }
      // 去重交点
      const uniq: Vec3[] = [];
      for (const h of hits) {
        if (!uniq.some((u) => v.dist(u, h) < 1e-6)) uniq.push(h);
      }
      if (uniq.length >= 2) {
        // 取相距最远的两个点作为交线段端点
        let best: [Vec3, Vec3] = [uniq[0], uniq[1]];
        let bestD = -1;
        for (let i = 0; i < uniq.length; i++) for (let j = i + 1; j < uniq.length; j++) {
          const dd = v.dist(uniq[i], uniq[j]);
          if (dd > bestD) { bestD = dd; best = [uniq[i], uniq[j]]; }
        }
        pieceSegments.push(best);
        allSegments.push(best);
      }

      // 裁剪到两侧
      for (const side of [1, -1] as const) {
        const { out } = clipPolygon(pts, ds, pl, side);
        if (out.length < 3) continue;
        const tris2 = fanTriangulate(out);
        const target = side === 1 ? posTris : negTris;
        for (const [i, j, k] of tris2) {
          const a = out[i], b = out[j], c = out[k];
          // 仅丢弃精确退化碎片（平面过顶点时可能产生重复点）；保留细长三角以维持边覆盖
          if (isExactDegenerate(a, b, c)) continue;
          target.push({
            a, b, c,
            kind: tri.kind, // 表面碎片保持 surface；盖面碎片保持 cap
            plane: tri.plane
          });
        }
      }
    }

    // 构建本 piece 在该平面上的环
    const { loops: rawLoops, openChains } = buildLoops(pieceSegments);
    if (openChains > 0) {
      warnings.push(`平面 P${planeIndex + 1} 切分中出现 ${openChains} 条未闭合交链（可能模型存在开放边界）`);
    }
    const pieceCutLoops: CutLoop[] = rawLoops.map((points) => ({ points, planeIndex }));

    // 为两侧生成盖面
    // +侧块（d>=0）的盖面外法向 = -n；-侧块盖面外法向 = +n
    const posCaps: RawTri[] = [];
    const negCaps: RawTri[] = [];
    for (const loop of rawLoops) {
      posCaps.push(...capTriangles(loop, pl, planeIndex, 1));
      negCaps.push(...capTriangles(loop, pl, planeIndex, -1));
    }

    const baseCuts = piece.cuts;
    if (posTris.length + posCaps.length > 0) {
      next.push({
        tris: [...posTris, ...posCaps],
        cuts: [...baseCuts, { planeIndex, side: 1 as const }],
        loops: [...piece.loops, ...pieceCutLoops]
      });
    }
    if (negTris.length + negCaps.length > 0) {
      next.push({
        tris: [...negTris, ...negCaps],
        cuts: [...baseCuts, { planeIndex, side: -1 as const }],
        loops: [...piece.loops, ...pieceCutLoops]
      });
    }
    if (!touched) {
      // 平面完全没碰到该 piece：上面已按整体归入一侧，不会走到这里；保险
    }
  }

  const { loops: globalLoops } = buildLoops(allSegments);
  return { pieces: next, seamLoops: globalLoops, warnings };
}

/**
 * 主入口：用一组平面依次切分网格。
 * @param mesh 输入闭合网格（索引或汤均可）
 * @param planes 切割平面序列
 * @param onProgress 可选进度回调 0..1
 */
export function cutMeshByPlanes(
  mesh: MeshData,
  planes: Plane[],
  onProgress?: (p: number, msg: string) => void
): CutResult {
  const warnings: string[] = [];
  const originalRaw = toRawTris(mesh);
  const originalVolume = (() => {
    // 与 pack 一致的有符号体积；取绝对值
    let vol6 = 0;
    for (const t of originalRaw) {
      const [a, b, c] = [t.a, t.b, t.c];
      vol6 +=
        a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    return Math.abs(vol6 / 6);
  })();

  let pieces: Piece[] = [{ tris: originalRaw, cuts: [], loops: [] }];
  const seams: CutLoop[][] = [];

  for (let pi = 0; pi < planes.length; pi++) {
    onProgress?.(pi / planes.length, `施加切割平面 ${pi + 1}/${planes.length}`);
    const res = splitPiecesByPlane(pieces, planes[pi], pi);
    pieces = res.pieces;
    seams.push(res.seamLoops.map((points) => ({ points, planeIndex: pi })));
    warnings.push(...res.warnings);
    // 安全上限：平面过多导致块爆炸
    if (pieces.length > 400) {
      warnings.push('块数量超过 400，已停止继续切分');
      break;
    }
  }
  onProgress?.(1, '统计块信息');

  // 打包、闭合安全网补盖、焊接并朝外定向、统计
  let closureBlocks = 0, closureCaps = 0, closureLoops = 0;
  const blocks: BlockMesh[] = pieces.map((piece, i) => {
    const closed = ensurePieceClosed(piece.tris);
    if (closed.addedCaps > 0) {
      closureBlocks++; closureCaps += closed.addedCaps; closureLoops += closed.holeLoops;
    }
    const soup = packMesh(closed.tris);
    const m = weldAndOrient(soup);
    const st = meshStats(m);
    return {
      id: i,
      name: `B${String(i + 1).padStart(2, '0')}`,
      mesh: m,
      cuts: piece.cuts,
      loops: piece.loops,
      bbox: st.bbox,
      volume: st.volume,
      surfaceArea: st.surfaceArea,
      capArea: st.capArea
    };
  });
  if (closureCaps > 0) {
    warnings.push(`闭合安全网：${closureBlocks} 个块存在残余边界环（${closureLoops} 环），已自动补盖 ${closureCaps} 个三角确保闭合`);
  }

  // 按空间位置排序命名：先按 y 中心（自上而下），再 x，再 z
  blocks.sort((a, b) => {
    const ca = [(a.bbox.min[0] + a.bbox.max[0]) / 2, (a.bbox.min[1] + a.bbox.max[1]) / 2, (a.bbox.min[2] + a.bbox.max[2]) / 2];
    const cb = [(b.bbox.min[0] + b.bbox.max[0]) / 2, (b.bbox.min[1] + b.bbox.max[1]) / 2, (b.bbox.min[2] + b.bbox.max[2]) / 2];
    if (Math.abs(ca[1] - cb[1]) > 0.05) return cb[1] - ca[1];
    if (Math.abs(ca[0] - cb[0]) > 0.05) return ca[0] - cb[0];
    return ca[2] - cb[2];
  });
  blocks.forEach((b, i) => { b.id = i; b.name = `B${String(i + 1).padStart(2, '0')}`; });

  const totalBlockVolume = blocks.reduce((s, b) => s + b.volume, 0);
  const volumeError = originalVolume > 0 ? Math.abs(totalBlockVolume - originalVolume) / originalVolume : 0;

  if (volumeError > 0.001) {
    warnings.push(`体积误差 ${(volumeError * 100).toFixed(4)}% 超过 0.1% 阈值，请检查模型是否闭合或切割平面是否穿过非流形区域`);
  }

  return { blocks, seams, originalVolume, totalBlockVolume, volumeError, warnings };
}

/** 计算焊缝环长度（米） */
export function loopLength(loop: CutLoop): number {
  let l = 0;
  const pts = loop.points;
  for (let i = 0; i < pts.length; i++) {
    l += v.dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return l;
}
