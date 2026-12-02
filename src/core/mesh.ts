// 网格数据结构与几何度量。
// MeshData 统一用「位置扁平数组 + 可选索引」表示；
// 切分器输出非索引汤（每三角 3 个独立顶点），导入/生成模型用索引网格。

import { AABB, Vec3, aabbOf, v } from './math3d';

export interface MeshData {
  /** 扁平 xyz，长度 = vertexCount*3 */
  positions: Float64Array | Float32Array | number[];
  /** 索引；null 表示非索引三角汤（每 3 个位置一个三角） */
  indices: Uint32Array | Uint16Array | number[] | null;
  /** 每三角来源标记：'surface' 原始表面 / 'cap' 切分补面（切分器内部使用） */
  triKind?: Uint8Array; // 0 = surface, 1 = cap
  /** 三角对应的切平面 id（cap 使用），-1 表示无 */
  triPlane?: Int32Array;
  name?: string;
}

export function vertexCount(m: MeshData): number {
  return m.positions.length / 3;
}

export function triangleCount(m: MeshData): number {
  return m.indices ? m.indices.length / 3 : m.positions.length / 9;
}

/** 取第 t 个三角的三个顶点坐标（返回新数组，避免热路径开销时用 forEachTriangle） */
export function getTriangle(m: MeshData, t: number): [Vec3, Vec3, Vec3] {
  const { positions: p, indices: idx } = m;
  let ia: number, ib: number, ic: number;
  if (idx) {
    ia = idx[t * 3]; ib = idx[t * 3 + 1]; ic = idx[t * 3 + 2];
  } else {
    ia = t * 3; ib = t * 3 + 1; ic = t * 3 + 2;
  }
  return [
    [p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]],
    [p[ib * 3], p[ib * 3 + 1], p[ib * 3 + 2]],
    [p[ic * 3], p[ic * 3 + 1], p[ic * 3 + 2]]
  ];
}

/** 热路径遍历三角，回调收到三个顶点的扁平偏移（在 positions 中的起始 index）与三角序号 */
export function forEachTriangle(
  m: MeshData,
  cb: (a: number, b: number, c: number, tri: number) => void
): void {
  const { indices: idx } = m;
  const nt = triangleCount(m);
  if (idx) {
    for (let t = 0; t < nt; t++) {
      cb(idx[t * 3] * 3, idx[t * 3 + 1] * 3, idx[t * 3 + 2] * 3, t);
    }
  } else {
    for (let t = 0; t < nt; t++) {
      cb(t * 9, t * 9 + 3, t * 9 + 6, t);
    }
  }
}

export function meshAABB(m: MeshData): AABB {
  return aabbOf(m.positions as ArrayLike<number>);
}

export function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  const ab = v.sub(b, a);
  const ac = v.sub(c, a);
  return v.len(v.cross(ab, ac)) * 0.5;
}

/** 有符号体积（四面体求和）。外向绕序时符号为负或正取决于约定，调用方取绝对值并保持一致。 */
export function signedVolume(m: MeshData): number {
  let vol = 0;
  const p = m.positions;
  forEachTriangle(m, (oa, ob, oc) => {
    const ax = p[oa], ay = p[oa + 1], az = p[oa + 2];
    const bx = p[ob], by = p[ob + 1], bz = p[ob + 2];
    const cx = p[oc], cy = p[oc + 1], cz = p[oc + 2];
    // dot(a, cross(b, c)) / 6
    vol +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  });
  return vol / 6;
}

export function meshVolume(m: MeshData): number {
  return Math.abs(signedVolume(m));
}

/** 表面积（可按 triKind 过滤） */
export function surfaceArea(m: MeshData, kinds?: 0 | 1): number {
  let area = 0;
  const p = m.positions;
  forEachTriangle(m, (oa, ob, oc, t) => {
    if (kinds !== undefined && m.triKind && m.triKind[t] !== kinds) return;
    const a: Vec3 = [p[oa], p[oa + 1], p[oa + 2]];
    const b: Vec3 = [p[ob], p[ob + 1], p[ob + 2]];
    const c: Vec3 = [p[oc], p[oc + 1], p[oc + 2]];
    area += triangleArea(a, b, c);
  });
  return area;
}

/** 每个三角的几何法线（单位），返回 Float64Array(nt*3) */
export function triangleNormals(m: MeshData): Float64Array {
  const nt = triangleCount(m);
  const out = new Float64Array(nt * 3);
  const p = m.positions;
  forEachTriangle(m, (oa, ob, oc, t) => {
    const abx = p[ob] - p[oa], aby = p[ob + 1] - p[oa + 1], abz = p[ob + 2] - p[oa + 2];
    const acx = p[oc] - p[oa], acy = p[oc + 1] - p[oa + 1], acz = p[oc + 2] - p[oa + 2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const l = Math.hypot(nx, ny, nz) || 1;
    out[t * 3] = nx / l;
    out[t * 3 + 1] = ny / l;
    out[t * 3 + 2] = nz / l;
  });
  return out;
}

/** 顶点法线（面积加权平均），仅对索引网格有意义；非索引汤返回面法线重复 */
export function vertexNormals(m: MeshData): Float64Array {
  const nv = vertexCount(m);
  const acc = new Float64Array(nv * 3);
  const p = m.positions;
  forEachTriangle(m, (oa, ob, oc) => {
    const ax = p[oa], ay = p[oa + 1], az = p[oa + 2];
    const bx = p[ob], by = p[ob + 1], bz = p[ob + 2];
    const cx = p[oc], cy = p[oc + 1], cz = p[oc + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const ia = oa / 3, ib = ob / 3, ic = oc / 3;
    acc[ia * 3] += nx; acc[ia * 3 + 1] += ny; acc[ia * 3 + 2] += nz;
    acc[ib * 3] += nx; acc[ib * 3 + 1] += ny; acc[ib * 3 + 2] += nz;
    acc[ic * 3] += nx; acc[ic * 3 + 1] += ny; acc[ic * 3 + 2] += nz;
  });
  for (let i = 0; i < nv; i++) {
    const x = acc[i * 3], y = acc[i * 3 + 1], z = acc[i * 3 + 2];
    const l = Math.hypot(x, y, z) || 1;
    acc[i * 3] = x / l; acc[i * 3 + 1] = y / l; acc[i * 3 + 2] = z / l;
  }
  return acc;
}

export interface EdgeAudit {
  /** 只被一个三角引用的边数（开放边界） */
  boundaryEdges: number;
  /** 被 >2 个三角引用的非流形边数 */
  nonManifoldEdges: number;
  /** 焊接后唯一边数 */
  uniqueEdges: number;
  /** 退化三角（面积近似 0）数量 */
  degenerateTriangles: number;
  /** 焊接后的顶点数 */
  weldedVertices: number;
}

function edgeKey(a: number, b: number): number {
  // 顶点 index 最大约数百万，用字符串更稳；这里用组合键字符串
  return a < b ? a * 1e9 + b : b * 1e9 + a;
}

/**
 * 边审计：把网格按坐标焊接后统计边引用次数。
 * 用于修补前后的破面检查与切分块的闭合性校验。
 */
export function auditEdges(m: MeshData, weldGrid = 1e-6): EdgeAudit {
  const p = m.positions as ArrayLike<number>;
  // 坐标焊接映射：量化键 -> 规范顶点 index
  const coordMap = new Map<string, number>();
  const vertMap = new Int32Array(vertexCount(m));
  let welded = 0;
  for (let i = 0; i < vertexCount(m); i++) {
    const key = `${Math.round(p[i * 3] / weldGrid)},${Math.round(p[i * 3 + 1] / weldGrid)},${Math.round(p[i * 3 + 2] / weldGrid)}`;
    let canon = coordMap.get(key);
    if (canon === undefined) {
      canon = i;
      coordMap.set(key, i);
      welded++;
    }
    vertMap[i] = canon;
  }
  const edgeCount = new Map<number, number>();
  let degenerate = 0;
  forEachTriangle(m, (oa, ob, oc, t) => {
    const ia = vertMap[oa / 3], ib = vertMap[ob / 3], ic = vertMap[oc / 3];
    if (ia === ib || ib === ic || ic === ia) { degenerate++; return; }
    // 注意：不能按绝对面积跳过「细长但合法」的三角——密集网格切缝处的耳三角
    // 面积可能极小却承担环边覆盖，跳过会误报边界边。
    const a: Vec3 = [p[oa], p[oa + 1], p[oa + 2]];
    const b: Vec3 = [p[ob], p[ob + 1], p[ob + 2]];
    const c: Vec3 = [p[oc], p[oc + 1], p[oc + 2]];
    if (triangleArea(a, b, c) === 0) { degenerate++; return; }
    const edges: Array<[number, number]> = [[ia, ib], [ib, ic], [ic, ia]];
    for (const [x, y] of edges) {
      const k = edgeKey(x, y);
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    }
  });
  let boundary = 0, nonManifold = 0;
  for (const cnt of edgeCount.values()) {
    if (cnt === 1) boundary++;
    else if (cnt > 2) nonManifold++;
  }
  return { boundaryEdges: boundary, nonManifoldEdges: nonManifold, uniqueEdges: edgeCount.size, degenerateTriangles: degenerate, weldedVertices: welded };
}

/**  uniform 缩放（返回新 MeshData，位置乘 s） */
export function scaleMesh(m: MeshData, s: number): MeshData {
  const src = m.positions as ArrayLike<number>;
  const pos = new Float64Array(src.length);
  for (let i = 0; i < src.length; i++) pos[i] = src[i] * s;
  return { ...m, positions: pos };
}

/** 平移 */
export function translateMesh(m: MeshData, t: Vec3): MeshData {
  const src = m.positions as ArrayLike<number>;
  const pos = new Float64Array(src.length);
  for (let i = 0; i < src.length / 3; i++) {
    pos[i * 3] = src[i * 3] + t[0];
    pos[i * 3 + 1] = src[i * 3 + 1] + t[1];
    pos[i * 3 + 2] = src[i * 3 + 2] + t[2];
  }
  return { ...m, positions: pos };
}

/** 把任意 MeshData 转成非索引三角汤（Float64 位置 + triKind 透传） */
export function toSoup(m: MeshData): MeshData {
  const nt = triangleCount(m);
  const pos = new Float64Array(nt * 9);
  const kind = m.triKind ? new Uint8Array(nt) : undefined;
  const plane = m.triPlane ? new Int32Array(nt) : undefined;
  const p = m.positions;
  forEachTriangle(m, (oa, ob, oc, t) => {
    pos[t * 9] = p[oa]; pos[t * 9 + 1] = p[oa + 1]; pos[t * 9 + 2] = p[oa + 2];
    pos[t * 9 + 3] = p[ob]; pos[t * 9 + 4] = p[ob + 1]; pos[t * 9 + 5] = p[ob + 2];
    pos[t * 9 + 6] = p[oc]; pos[t * 9 + 7] = p[oc + 1]; pos[t * 9 + 8] = p[oc + 2];
    if (kind && m.triKind) kind[t] = m.triKind[t];
    if (plane && m.triPlane) plane[t] = m.triPlane[t];
  });
  return { positions: pos, indices: null, triKind: kind, triPlane: plane };
}

/** 合并多个网格为一个非索引汤（带可选命名） */
export function mergeSoups(ms: MeshData[]): MeshData {
  let nt = 0;
  for (const m of ms) nt += triangleCount(m);
  const pos = new Float64Array(nt * 9);
  const kind = new Uint8Array(nt);
  const plane = new Int32Array(nt).fill(-1);
  let off = 0;
  for (const m of ms) {
    const soup = m.indices ? toSoup(m) : m;
    const n = triangleCount(soup);
    pos.set(soup.positions as Float64Array, off * 9);
    if (soup.triKind) kind.set(soup.triKind, off);
    if (soup.triPlane) plane.set(soup.triPlane, off);
    off += n;
  }
  return { positions: pos, indices: null, triKind: kind, triPlane: plane };
}
