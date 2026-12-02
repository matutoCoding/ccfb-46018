// 自动分块规划：在运输尺寸限制与面部/关键线保护区之间生成轴对齐切割平面网格。
//
// 策略（带状避让网格）：
//  1. 每个轴上，把保护区沿该轴投影并按避让余量扩张为「禁切带」，合并相交带；
//  2. 切割坐标不允许落在禁切带内；禁切带本身作为一个完整块层保留（带宽须 ≤ 该轴运输限）；
//  3. 其余自由区间（含模型两端）按运输限均匀细分，保证每个网格单元在该轴跨度 ≤ 限制；
//  4. 轴对齐平面是车间最常用的锯切方式；用户仍可在 UI 上追加任意三点平面。

import { Plane, Vec3, aabbSize } from './math3d';
import { ProtectedZone } from './generatePortrait';

export interface TransportLimits {
  x: number; // 宽 m
  y: number; // 高 m（块竖直方向）
  z: number; // 深 m
}

export const DEFAULT_LIMITS: TransportLimits = { x: 2.4, y: 3.0, z: 2.4 };

export interface AxisCutPlan {
  axis: 0 | 1 | 2;
  coords: number[];
  /** 该轴的禁切带（保护区投影扩张后） */
  forbiddenBands: Array<[number, number, string]>;
  notes: string[];
}

export interface GridPlan {
  planes: Plane[];
  axisPlans: AxisCutPlan[];
  warnings: string[];
  /** 预计块数上限（网格单元数，实际以切分为准） */
  cellCountEstimate: number;
}

/** 保护区在某轴上的投影区间（含避让余量） */
function zoneAxisBand(z: ProtectedZone, axis: 0 | 1 | 2, clearance: number): [number, number, string] | null {
  if (z.kind === 'ellipsoid' && z.center && z.radii) {
    const c = z.center[axis];
    const r = z.radii[axis];
    return [c - r - z.clearance - clearance, c + r + z.clearance + clearance, z.name];
  }
  if (z.kind === 'polyline' && z.points && z.points.length) {
    let lo = Infinity, hi = -Infinity;
    for (const p of z.points) { lo = Math.min(lo, p[axis]); hi = Math.max(hi, p[axis]); }
    return [lo - z.clearance - clearance, hi + z.clearance + clearance, z.name];
  }
  return null;
}

function mergeBands(bands: Array<[number, number, string]>): Array<[number, number, string]> {
  const sorted = [...bands].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number, string]> = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && b[0] <= last[1]) {
      last[1] = Math.max(last[1], b[1]);
      last[2] += ' / ' + b[2];
    } else {
      out.push([b[0], b[1], b[2]]);
    }
  }
  return out;
}

/**
 * 生成带状避让轴网格方案（贪心 + 硬运输约束）。
 * 每个轴独立从下端向上铺切点：
 *  - 运输限距是硬约束：相邻边界间距 ≤ limit，因此网格单元尺寸必然合规；
 *  - 理想切点在 cur+limit；若落在保护区扩张带内，在允许窗口 [cur+0.15, cur+limit]
 *    内寻找距理想点最近的「安全」坐标吸附；找不到则按硬约束落点并记录警告；
 *  - 保护区投影带仅用于避让评分，不强制把整条带留成一个超限 slab。
 * @param aabb 放大后（米）模型包围盒
 * @param zones 已缩放到米的保护区
 * @param limits 运输限制
 * @param clearance 避让余量（米）
 */
export function planAxisGrid(
  aabb: { min: Vec3; max: Vec3 },
  zones: ProtectedZone[],
  limits: TransportLimits = DEFAULT_LIMITS,
  clearance = 0.12
): GridPlan {
  const size = aabbSize(aabb);
  const warnings: string[] = [];
  const axisPlans: AxisCutPlan[] = [];
  const planes: Plane[] = [];
  let cellEstimate = 1;
  const STEP = 0.05;
  const MIN_GAP = 0.15;

  for (const axis of [1, 0, 2] as const) {
    const lo = aabb.min[axis];
    const hi = aabb.max[axis];
    const limit = limits[axis === 0 ? 'x' : axis === 1 ? 'y' : 'z'];

    // 保护区在本轴的禁切带（扩张 clearance +  zone 自带余量；缩放后的 zone.clearance
    // 字段可能仍是原稿单位，这里统一以 clearance 参数为准）
    const bands = mergeBands(
      zones.map((z) => zoneAxisBand(z, axis, clearance))
        .filter((b): b is [number, number, string] => b !== null)
        .filter((b) => b[1] > lo && b[0] < hi)
        .map((b) => [Math.max(b[0], lo), Math.min(b[1], hi), b[2]] as [number, number, string])
    );
    const isBad = (c: number): boolean => bands.some(([b0, b1]) => c > b0 && c < b1);
    const bandNames = bands.map(([b0, b1, name]) => `${name}[${b0.toFixed(2)},${b1.toFixed(2)}]`).join('；');

    const coords: number[] = [];
    let cur = lo;
    let guard = 0;
    while (hi - cur > limit + 1e-6 && guard++ < 64) {
      const ideal = cur + limit;
      const winLo = cur + MIN_GAP;
      const winHi = Math.min(ideal, hi - MIN_GAP);
      let chosen = ideal;
      let snapped = false;
      if (isBad(ideal)) {
        // 在窗口内从理想点向两侧搜索最近安全点（优先不超过 ideal 以保间距）
        let best: number | null = null;
        let bestDist = Infinity;
        for (let c = ideal; c >= winLo; c -= STEP) {
          if (!isBad(c)) { best = c; bestDist = ideal - c; break; }
        }
        if (best === null) {
          for (let c = ideal + STEP; c <= winHi + 1e-9; c += STEP) {
            if (!isBad(c)) { best = c; bestDist = c - ideal; break; }
          }
        }
        if (best !== null && best <= cur + limit + 1e-6) { chosen = round3(best); snapped = true; }
        else {
          warnings.push(`轴 ${'XYZ'[axis]} 在 ${ideal.toFixed(2)}m 附近无法避开保护区且满足运输限 ${limit}m，切点落在保护区内，建议改用三点切面局部绕开`);
        }
      }
      chosen = round3(Math.max(winLo, Math.min(chosen, cur + limit)));
      if (chosen <= cur + MIN_GAP - 1e-6) { cur = chosen; continue; }
      coords.push(chosen);
      cur = chosen;
      if (snapped) { /* 吸附成功 */ }
    }
    // 收尾区间若仍略超（浮点），补一个切点
    if (hi - cur > limit + 1e-6 && coords.length === 0) {
      coords.push(round3((lo + hi) / 2));
    }

    axisPlans.push({ axis, coords, forbiddenBands: bands, notes: bandNames ? [`避带：${bandNames}`] : [] });
    cellEstimate *= coords.length + 1;
    for (const c of coords) {
      const n: Vec3 = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1];
      planes.push({ n, d: -c });
    }
  }

  return { planes, axisPlans, warnings, cellCountEstimate: cellEstimate };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** 检查一组块的包围盒尺寸是否全部满足运输限制，返回超限明细 */
export function checkTransport(
  blocks: Array<{ bbox: { min: Vec3; max: Vec3 }; name: string }>,
  limits: TransportLimits
): Array<{ name: string; size: Vec3; violations: string[] }> {
  const out: Array<{ name: string; size: Vec3; violations: string[] }> = [];
  for (const b of blocks) {
    const s: Vec3 = [b.bbox.max[0] - b.bbox.min[0], b.bbox.max[1] - b.bbox.min[1], b.bbox.max[2] - b.bbox.min[2]];
    const violations: string[] = [];
    if (s[0] > limits.x + 1e-6) violations.push(`宽 ${s[0].toFixed(2)}>${limits.x}`);
    if (s[1] > limits.y + 1e-6) violations.push(`高 ${s[1].toFixed(2)}>${limits.y}`);
    if (s[2] > limits.z + 1e-6) violations.push(`深 ${s[2].toFixed(2)}>${limits.z}`);
    if (violations.length) out.push({ name: b.name, size: s, violations });
  }
  return out;
}
