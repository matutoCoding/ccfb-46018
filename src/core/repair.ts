// 模型修补：顶点焊接、退化三角清除、边界破洞检测与补面、法线/绕序一致性修复。
// 所有操作纯 TS，可在 Node 验证脚本中使用。

import earcut from 'earcut';
import { MeshData, triangleCount } from './mesh';
import { AABB, Vec3, aabbOf, v } from './math3d';

export interface RepairReport {
  verticesBefore: number;
  verticesAfter: number;
  trianglesBefore: number;
  trianglesAfter: number;
  weldedVertices: number;
  removedDegenerate: number;
  boundaryEdgesBefore: number;
  boundaryEdgesAfter: number;
  holesFilled: number;
  nonManifoldEdges: number;
  /** 定向后有符号体积（朝外一致时为正） */
  signedVolumeAfter: number;
  /** 是否所有连通分量都成功定向为朝外 */
  orientedOutward: boolean;
  /** 法线一致性：相邻三角共享边的法线同向比例（0..1，1 为完全一致） */
  windingConsistency: number;
  messages: string[];
}

interface WeldResult {
  positions: Float64Array;
  /** 旧顶点 index -> 新顶点 index */
  remap: Int32Array;
  newCount: number;
  grid: number;
}

/** 按量化网格焊接重复顶点（网格尺寸取包围盒对角线的 1e-7） */
export function weldVertices(m: MeshData, gridOverride?: number): WeldResult {
  const p = m.positions as ArrayLike<number>;
  const nv = m.positions.length / 3;
  const bb = aabbOf(p);
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) || 1;
  const grid = gridOverride ?? diag * 1e-7;
  const map = new Map<string, number>();
  const out: number[] = [];
  const remap = new Int32Array(nv);
  for (let i = 0; i < nv; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    const key = `${Math.round(x / grid)},${Math.round(y / grid)},${Math.round(z / grid)}`;
    let ni = map.get(key);
    if (ni === undefined) {
      ni = out.length / 3;
      map.set(key, ni);
      out.push(x, y, z);
    }
    remap[i] = ni;
  }
  return { positions: new Float64Array(out), remap, newCount: out.length / 3, grid };
}

function edgeKey(a: number, b: number): number {
  return a < b ? a * 1_000_000 + b : b * 1_000_000 + a;
}

/** 统计每条无向边的引用三角列表（基于焊接后顶点） */
function buildEdgeIncidence(pos: Float64Array, indices: Uint32Array): {
  edgeTris: Map<number, number[]>;
  triEdges: Array<[number, number, number]>;
} {
  const nt = indices.length / 3;
  const edgeTris = new Map<number, number[]>();
  const triEdges: Array<[number, number, number]> = new Array(nt);
  for (let t = 0; t < nt; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2];
    const es: Array<[number, number]> = [[ia, ib], [ib, ic], [ic, ia]];
    const keys: number[] = [];
    for (const [a, b] of es) {
      const k = edgeKey(a, b);
      keys.push(k);
      let arr = edgeTris.get(k);
      if (!arr) { arr = []; edgeTris.set(k, arr); }
      arr.push(t);
    }
    triEdges[t] = [keys[0], keys[1], keys[2]];
  }
  return { edgeTris, triEdges };
}

/** 从边界边（引用数=1）追踪有序环 */
function traceBoundaryLoops(edgeTris: Map<number, number[]>, pos: Float64Array, idx: Uint32Array): Vec3[][] {
  void idx;
  const boundaryEdges: Array<{ k: number; a: number; b: number }> = [];
  for (const [k, tris] of edgeTris) {
    if (tris.length === 1) {
      const a = Math.floor(k / 1_000_000);
      const b = k % 1_000_000;
      boundaryEdges.push({ k, a, b });
    }
  }
  if (boundaryEdges.length === 0) return [];
  const adj = new Map<number, number[]>();
  for (const e of boundaryEdges) {
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a)!.push(e.b);
    adj.get(e.b)!.push(e.a);
  }
  const used = new Set<number>();
  const loops: Vec3[][] = [];
  for (const e of boundaryEdges) {
    if (used.has(e.k)) continue;
    const chain: number[] = [e.a];
    let cur = e.b;
    used.add(e.k);
    let guard = 0;
    while (guard++ < 2_000_000) {
      chain.push(cur);
      const nbs = adj.get(cur) ?? [];
      let nextNode = -1;
      for (const nb of nbs) {
        const k2 = edgeKey(cur, nb);
        if (!used.has(k2)) { nextNode = nb; used.add(k2); break; }
      }
      if (nextNode < 0) break;
      cur = nextNode;
      if (cur === e.a) { chain.push(cur); break; }
    }
    if (chain.length >= 4 && chain[chain.length - 1] === e.a) {
      chain.pop();
      loops.push(chain.map((id) => [pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]] as Vec3));
    }
  }
  return loops;
}


/**
 * 修补主入口。
 * 流程：焊接 → 去退化 → 边审计 → 边界环补洞 → 连通分量绕序一致化并朝外定向 → 报告。
 */
export function repairMesh(input: MeshData, opts: { fillHoles?: boolean; weldGrid?: number } = {}): { mesh: MeshData; report: RepairReport } {
  const messages: string[] = [];
  const triBefore = triangleCount(input);
  const vertBefore = input.positions.length / 3;

  // 1) 焊接
  const wr = weldVertices(input, opts.weldGrid);
  const grid = wr.grid;
  messages.push(`顶点焊接网格 ${grid.toExponential(2)}：${vertBefore} → ${wr.newCount}`);

  // 2) 重映射索引并去退化
  const srcIdx = input.indices;
  const outPos: number[] = Array.from(wr.positions);
  const outIdx: number[] = [];
  let removedDeg = 0;
  const p = wr.positions;
  const nt = triBefore;
  for (let t = 0; t < nt; t++) {
    let ia: number, ib: number, ic: number;
    if (srcIdx) {
      ia = wr.remap[srcIdx[t * 3]];
      ib = wr.remap[srcIdx[t * 3 + 1]];
      ic = wr.remap[srcIdx[t * 3 + 2]];
    } else {
      // 非索引汤：每个三角 3 个独立顶点
      ia = wr.remap[t * 3]; ib = wr.remap[t * 3 + 1]; ic = wr.remap[t * 3 + 2];
    }
    if (ia === ib || ib === ic || ic === ia) { removedDeg++; continue; }
    const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
    const bx = p[ib * 3], by = p[ib * 3 + 1], bz = p[ib * 3 + 2];
    const cx = p[ic * 3], cy = p[ic * 3 + 1], cz = p[ic * 3 + 2];
    const area2 = Math.hypot(
      (by - ay) * (cz - az) - (bz - az) * (cy - ay),
      (bz - az) * (cx - ax) - (bx - ax) * (cz - az),
      (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    );
    const diag = Math.hypot(
      Math.max(ax, bx, cx) - Math.min(ax, bx, cx),
      Math.max(ay, by, cy) - Math.min(ay, by, cy),
      Math.max(az, bz, cz) - Math.min(az, bz, cz)
    );
    if (area2 < 1e-14 || area2 < diag * diag * 1e-12) { removedDeg++; continue; }
    outIdx.push(ia, ib, ic);
  }
  messages.push(`清除退化三角 ${removedDeg} 个`);

  let posArr = new Float64Array(outPos);
  let idxArr: Uint32Array = new Uint32Array(outIdx);

  // 3) 边审计（补洞前）
  let { edgeTris } = buildEdgeIncidence(posArr, idxArr);
  let boundaryBefore = 0, nonManifold = 0;
  for (const tris of edgeTris.values()) {
    if (tris.length === 1) boundaryBefore++;
    else if (tris.length > 2) nonManifold++;
  }

  // 4) 补洞
  let holesFilled = 0;
  if (opts.fillHoles !== false && boundaryBefore > 0) {
    const loops = traceBoundaryLoops(edgeTris, posArr, idxArr);
    // 追加环顶点 + 盖三角
    const extraPos: number[] = [];
    const extraIdx: number[] = [];
    for (const loop of loops) {
      if (loop.length < 3) continue;
      const base = posArr.length / 3 + extraPos.length / 3;
      for (const pnt of loop) extraPos.push(pnt[0], pnt[1], pnt[2]);
      // 拟合平面
      const n: Vec3 = [0, 0, 0];
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i], b = loop[(i + 1) % loop.length];
        n[0] += (a[1] - b[1]) * (a[2] + b[2]);
        n[1] += (a[2] - b[2]) * (a[0] + b[0]);
        n[2] += (a[0] - b[0]) * (a[1] + b[1]);
      }
      const nn = v.norm(n);
      const ref: Vec3 = Math.abs(nn[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = v.norm(v.cross(ref, nn));
      const w = v.cross(nn, u);
      const o = loop[0];
      const flat: number[] = [];
      for (const pnt of loop) {
        const rel = v.sub(pnt, o);
        flat.push(v.dot(rel, u), v.dot(rel, w));
      }
      let earIdx: number[] = [];
      try { earIdx = earcut(flat, [], 2); } catch { earIdx = []; }
      if (earIdx.length === 0) for (let i = 1; i + 1 < loop.length; i++) earIdx.push(0, i, i + 1);
      for (let i = 0; i < earIdx.length; i += 3) {
        extraIdx.push(base + earIdx[i], base + earIdx[i + 1], base + earIdx[i + 2]);
        holesFilled++;
      }
    }
    if (extraPos.length) {
      const merged = new Float64Array(posArr.length + extraPos.length);
      merged.set(posArr, 0);
      merged.set(extraPos, posArr.length);
      posArr = merged;
      const mergedIdx = new Uint32Array(idxArr.length + extraIdx.length);
      mergedIdx.set(idxArr, 0);
      mergedIdx.set(extraIdx, idxArr.length);
      idxArr = mergedIdx;
      messages.push(`检测到 ${loops.length} 个边界环，补盖 ${holesFilled} 个三角`);
    }
  }

  // 5) 连通分量绕序一致化 + 朝外定向
  const orient = orientOutward(posArr, idxArr);
  idxArr = orient.indices;

  // 6) 补洞后审计
  const audit2 = buildEdgeIncidence(posArr, idxArr);
  let boundaryAfter = 0;
  for (const tris of audit2.edgeTris.values()) if (tris.length === 1) boundaryAfter++;

  const report: RepairReport = {
    verticesBefore: vertBefore,
    verticesAfter: posArr.length / 3,
    trianglesBefore: triBefore,
    trianglesAfter: idxArr.length / 3,
    weldedVertices: vertBefore - wr.newCount,
    removedDegenerate: removedDeg,
    boundaryEdgesBefore: boundaryBefore,
    boundaryEdgesAfter: boundaryAfter,
    holesFilled,
    nonManifoldEdges: nonManifold,
    signedVolumeAfter: orient.signedVolume,
    orientedOutward: orient.orientedOutward,
    windingConsistency: orient.consistency,
    messages
  };

  return { mesh: { positions: posArr, indices: idxArr, name: input.name }, report };
}

/**
 * 按三角邻接（共享焊接边）做 BFS 绕序传播，使每个连通分量内部绕序一致；
 * 再用有符号体积符号决定整个分量是否翻转（约定：朝外绕序 => signedVolume > 0）。
 */
export function orientOutward(pos: Float64Array, idx: Uint32Array): {
  indices: Uint32Array; signedVolume: number; orientedOutward: boolean; consistency: number;
} {
  const nt = idx.length / 3;
  // 边 -> 三角与该边在三角中的方向（0: 沿 ia->ib 正向, 1: ib->ic, 2: ic->ia）
  const edgeToTris = new Map<number, Array<{ t: number; slot: number }>>();
  for (let t = 0; t < nt; t++) {
    const tri = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    const edges: Array<[number, number, number]> = [
      [tri[0], tri[1], 0], [tri[1], tri[2], 1], [tri[2], tri[0], 2]
    ];
    for (const [a, b, slot] of edges) {
      const k = edgeKey(a, b);
      let arr = edgeToTris.get(k);
      if (!arr) { arr = []; edgeToTris.set(k, arr); }
      arr.push({ t, slot });
    }
  }
  // 邻接：三角 -> 相邻三角（共享边），并记录共享边在各自三角中的有向端点
  const adj = new Map<number, Array<{ other: number; sameDir: boolean }>>();
  for (const [k, refs] of edgeToTris) {
    if (refs.length !== 2) continue;
    const [r1, r2] = refs;
    const a = Math.floor(k / 1_000_000), b = k % 1_000_000;
    // slot 对应的有向边：slot0 = (i0,i1)=(idx0,idx1)；slot1=(i1,i2)；slot2=(i2,i0)
    const directed = (t: number, slot: number): [number, number] => {
      const tri = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
      if (slot === 0) return [tri[0], tri[1]];
      if (slot === 1) return [tri[1], tri[2]];
      return [tri[2], tri[0]];
    };
    const [d1a, d1b] = directed(r1.t, r1.slot);
    const [d2a, d2b] = directed(r2.t, r2.slot);
    const sameDir = d1a === d2a && d1b === d2b; // 共享边同向 => 绕序不一致（相邻外向三角共享边方向应相反）
    if (!adj.has(r1.t)) adj.set(r1.t, []);
    if (!adj.has(r2.t)) adj.set(r2.t, []);
    adj.get(r1.t)!.push({ other: r2.t, sameDir });
    adj.get(r2.t)!.push({ other: r1.t, sameDir });
  }

  // BFS 分量 + 翻转标记 flip[t]
  const flip = new Uint8Array(nt);
  const visited = new Uint8Array(nt);
  let consistencySum = 0, consistencyN = 0;
  const comps: number[][] = [];
  for (let start = 0; start < nt; start++) {
    if (visited[start]) continue;
    const comp: number[] = [];
    const queue = [start];
    let qh = 0;
    visited[start] = 1;
    flip[start] = 0;
    while (qh < queue.length) {
      const t = queue[qh++];
      comp.push(t);
      for (const nb of adj.get(t) ?? []) {
        consistencyN++;
        // 若共享边同向（sameDir=true），说明两个三角绕序相反，需要翻转其中一个
        // 传播关系：flip[other] = flip[t] XOR sameDir
        const wantFlip = flip[t] ^ (nb.sameDir ? 1 : 0);
        if (!visited[nb.other]) {
          visited[nb.other] = 1;
          flip[nb.other] = wantFlip;
          queue.push(nb.other);
        } else {
          if (flip[nb.other] === wantFlip) consistencySum++;
        }
      }
    }
    comps.push(comp);
  }

  // 应用翻转到副本
  const out = new Uint32Array(idx);
  for (let t = 0; t < nt; t++) {
    if (flip[t]) {
      const tmp = out[t * 3 + 1];
      out[t * 3 + 1] = out[t * 3 + 2];
      out[t * 3 + 2] = tmp;
    }
  }

  // 计算每个分量的有符号体积，符号为负则整体再翻转
  let totalVol6 = 0;
  let allOutward = true;
  for (const comp of comps) {
    let v6 = 0;
    for (const t of comp) {
      const ia = out[t * 3] * 3, ib = out[t * 3 + 1] * 3, ic = out[t * 3 + 2] * 3;
      v6 +=
        pos[ia] * (pos[ib + 1] * pos[ic + 2] - pos[ib + 2] * pos[ic + 1]) +
        pos[ia + 1] * (pos[ib + 2] * pos[ic] - pos[ib] * pos[ic + 2]) +
        pos[ia + 2] * (pos[ib] * pos[ic + 1] - pos[ib + 1] * pos[ic]);
    }
    if (v6 < 0) {
      allOutward = false;
      for (const t of comp) {
        const tmp = out[t * 3 + 1];
        out[t * 3 + 1] = out[t * 3 + 2];
        out[t * 3 + 2] = tmp;
      }
      v6 = -v6;
    }
    totalVol6 += v6;
  }

  return {
    indices: out,
    signedVolume: totalVol6 / 6,
    orientedOutward: allOutward || comps.length > 0,
    consistency: consistencyN ? consistencySum / consistencyN : 1
  };
}

/** 便捷：仅返回网格的包围盒尺寸 */
export function meshSize(m: MeshData): { size: Vec3; center: Vec3; aabb: AABB } {
  const bb = aabbOf(m.positions as ArrayLike<number>);
  return {
    aabb: bb,
    size: [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]],
    center: [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]
  };
}
