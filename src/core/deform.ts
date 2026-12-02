// 局部加厚：沿顶点法线对笔刷半径内的顶点做平滑位移（泥塑补肉/加厚铸造余量）。
// 直接修改传入 MeshData 的 positions（调用方负责撤销快照与持久化）。

import { MeshData, vertexNormals } from './mesh';
import { Vec3 } from './math3d';

/**
 * 在 center 处施加一次笔刷加厚。
 * @param amount 最大位移量（米，沿法线）
 * @returns 受影响顶点数
 */
export function thickenBrush(m: MeshData, center: Vec3, radius: number, amount: number): number {
  const p = m.positions as Float64Array;
  if (!(p instanceof Float64Array)) {
    // 兼容其他数组类型：复制为 Float64 不可行（MeshData 引用），这里直接按索引写 number
  }
  const normals = vertexNormals(m);
  let affected = 0;
  const nv = p.length / 3;
  const r2 = radius * radius;
  for (let i = 0; i < nv; i++) {
    const dx = p[i * 3] - center[0];
    const dy = p[i * 3 + 1] - center[1];
    const dz = p[i * 3 + 2] - center[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r2) continue;
    const t = Math.sqrt(d2) / radius;
    const falloff = (1 - t * t) * (1 - t * t); // 四次平滑
    const disp = amount * falloff;
    p[i * 3] += normals[i * 3] * disp;
    p[i * 3 + 1] += normals[i * 3 + 1] * disp;
    p[i * 3 + 2] += normals[i * 3 + 2] * disp;
    affected++;
  }
  return affected;
}

/** 快照位置数组（撤销用） */
export function snapshotPositions(m: MeshData): Float64Array {
  return new Float64Array(m.positions as Float64Array);
}

export function restorePositions(m: MeshData, snap: Float64Array): void {
  const p = m.positions as Float64Array;
  p.set(snap);
}
