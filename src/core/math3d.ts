// 基础向量 / 平面 / 包围盒数学（纯 TS，不依赖 three，便于 Node 验证）

export type Vec3 = [number, number, number];

export const v = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ],
  len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
  len2: (a: Vec3): number => a[0] * a[0] + a[1] * a[1] + a[2] * a[2],
  norm: (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ],
  clone: (a: Vec3): Vec3 => [a[0], a[1], a[2]],
  dist: (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
};

/** 平面：n 为单位法向，方程 n·x + d = 0（即 n·x = -d） */
export interface Plane {
  n: Vec3;
  d: number;
}

export function planeFromPointNormal(p: Vec3, nRaw: Vec3): Plane {
  const n = v.norm(nRaw);
  return { n, d: -v.dot(n, p) };
}

/** 轴对齐平面：axis 0=X 1=Y 2=Z，坐标 coord */
export function axisPlane(axis: 0 | 1 | 2, coord: number): Plane {
  const n: Vec3 = axis === 0 ? [1, 0, 0] : axis === 1 ? [0, 1, 0] : [0, 0, 1];
  return { n, d: -coord };
}

export function planeDistance(p: Vec3, pl: Plane): number {
  return v.dot(pl.n, p) + pl.d;
}

/** 平面上的二维正交基（用于把截交环投影到 2D 做 earcut） */
export function planeBasis(pl: Plane): { u: Vec3; w: Vec3 } {
  const n = pl.n;
  const ref: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = v.norm(v.cross(ref, n));
  const w = v.cross(n, u); // 右手系：u × w = n ? 检查：w = n × u => u × w = u × (n × u) = n(u·u) - u(u·n) = n
  return { u, w };
}

export interface AABB {
  min: Vec3;
  max: Vec3;
}

export function aabbOf(points: ArrayLike<number> | Vec3[]): AABB {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  if (Array.isArray(points)) {
    for (const p of points) {
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    }
  } else {
    const arr = points as ArrayLike<number>;
    for (let i = 0; i < arr.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const x = arr[i + k];
        if (x < min[k]) min[k] = x;
        if (x > max[k]) max[k] = x;
      }
    }
  }
  return { min, max };
}

export function aabbSize(b: AABB): Vec3 {
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

export function aabbCenter(b: AABB): Vec3 {
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}

export function aabbContains(b: AABB, p: Vec3, eps = 0): boolean {
  return (
    p[0] >= b.min[0] - eps && p[0] <= b.max[0] + eps &&
    p[1] >= b.min[1] - eps && p[1] <= b.max[1] + eps &&
    p[2] >= b.min[2] - eps && p[2] <= b.max[2] + eps
  );
}

/** 点到线段距离 */
export function pointSegmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = v.sub(b, a);
  const ap = v.sub(p, a);
  const l2 = v.len2(ab);
  if (l2 < 1e-20) return v.dist(p, a);
  let t = v.dot(ap, ab) / l2;
  t = Math.max(0, Math.min(1, t));
  return v.dist(p, v.lerp(a, b, t));
}

/** 点到 AABB 最近距离（内部为 0） */
export function pointAabbDistance(p: Vec3, b: AABB): number {
  const dx = Math.max(b.min[0] - p[0], 0, p[0] - b.max[0]);
  const dy = Math.max(b.min[1] - p[1], 0, p[1] - b.max[1]);
  const dz = Math.max(b.min[2] - p[2], 0, p[2] - b.max[2]);
  return Math.hypot(dx, dy, dz);
}

/** 确定性伪随机（用于测试模型生成，保证可复现） */
export function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
