// 铸造工艺分析：材料参数、块壁厚/重量/铜水用量、倒扣检测、焊缝与保护区距离、
// 拼装顺序与吊点建议。全部纯函数，输入切分结果（米单位）。

import { BlockMesh, CutLoop, loopLength } from './cutter';
import { ProtectedZone } from './generatePortrait';
import { MeshData, triangleNormals } from './mesh';
import { Vec3, pointSegmentDistance, v } from './math3d';

export interface MaterialPreset {
  id: string;
  name: string;
  /** 密度 kg/m³ */
  density: number;
  /** 默认壁厚 m（8m 级城市雕塑典型 8~15mm） */
  defaultWall: number;
  /** 浇冒口/工艺损耗率 */
  gateLoss: number;
  /** 线收缩率（铸造缩尺，参考） */
  shrinkage: number;
  color: string;
}

export const MATERIALS: MaterialPreset[] = [
  { id: 'bronze-tin', name: '锡青铜 CuSn12（铸铜）', density: 8900, defaultWall: 0.012, gateLoss: 0.15, shrinkage: 0.012, color: '#b07a45' },
  { id: 'bronze-brass', name: '黄铜 ZCuZn40Pb2', density: 8500, defaultWall: 0.010, gateLoss: 0.15, shrinkage: 0.012, color: '#c9a227' },
  { id: 'steel-cast', name: '铸钢 ZG270-500', density: 7850, defaultWall: 0.020, gateLoss: 0.20, shrinkage: 0.020, color: '#8a929c' },
  { id: 'stainless', name: '不锈钢 06Cr19Ni10', density: 7930, defaultWall: 0.010, gateLoss: 0.18, shrinkage: 0.018, color: '#aeb6bf' },
  { id: 'resin', name: '树脂/玻璃钢（仿铜）', density: 1650, defaultWall: 0.006, gateLoss: 0.10, shrinkage: 0.005, color: '#9c6b43' }
];

/**
 * 提取一个块的真实焊缝段：块网格中「原表面三角(kind=0)」与「切割盖面三角(kind=1)」
 * 共享的边即焊缝（切割界面周长）。比沿用谱系完整环更准确——后续平面会把旧环切碎，
 * 谱系环不能代表最终块的边界。
 */
export function blockSeamSegments(b: BlockMesh): Array<[Vec3, Vec3]> {
  const m = b.mesh;
  const p = m.positions as ArrayLike<number>;
  const nt = m.indices ? m.indices.length / 3 : p.length / 9;
  const GRID = 1e-5;
  const vkey = (i: number): string =>
    `${Math.round(p[i * 3] / GRID)},${Math.round(p[i * 3 + 1] / GRID)},${Math.round(p[i * 3 + 2] / GRID)}`;
  interface EdgeRec { k0: boolean; k1: boolean; a: Vec3; b: Vec3 }
  const edges = new Map<string, EdgeRec>();
  const ekey = (ka: string, kb: string): string => (ka < kb ? `${ka}__${kb}` : `${kb}__${ka}`);
  const triVerts = (t: number): [number, number, number] => {
    if (m.indices) return [m.indices[t * 3], m.indices[t * 3 + 1], m.indices[t * 3 + 2]];
    return [t * 3, t * 3 + 1, t * 3 + 2];
  };
  for (let t = 0; t < nt; t++) {
    const kind = m.triKind?.[t] ?? 0;
    const [ia, ib, ic] = triVerts(t);
    const slots: Array<[number, number]> = [[ia, ib], [ib, ic], [ic, ia]];
    for (const [u, v] of slots) {
      const ku = vkey(u), kv = vkey(v);
      const k = ekey(ku, kv);
      let rec = edges.get(k);
      if (!rec) {
        rec = {
          k0: false, k1: false,
          a: [p[u * 3], p[u * 3 + 1], p[u * 3 + 2]],
          b: [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]
        };
        edges.set(k, rec);
      }
      if (kind === 1) rec.k1 = true; else rec.k0 = true;
    }
  }
  const segs: Array<[Vec3, Vec3]> = [];
  for (const e of edges.values()) if (e.k0 && e.k1) segs.push([e.a, e.b]);
  return segs;
}

/** 单块焊缝总长度（米） */
export function blockSeamLength(b: BlockMesh): number {
  return blockSeamSegments(b).reduce((s, [a, b]) => s + v.dist(a, b), 0);
}

export interface BlockCastStats {
  blockId: number;
  name: string;
  /** 采用壁厚 m */
  wall: number;
  /** 原雕塑外表面积 m²（不含切割盖面） */
  outerArea: number;
  /** 切割盖面面积 m² */
  capArea: number;
  /** 块实体包络体积 m³（切分几何体积） */
  solidVolume: number;
  /** 薄壳铜水体积 m³ = 外表面积 × 壁厚 */
  shellVolume: number;
  /** 含浇冒口损耗的铜水用量 m³ */
  pourVolume: number;
  /** 铜水重量 kg */
  pourWeightKg: number;
  /** 铸件净重（壳体重）kg */
  shellWeightKg: number;
  /** 实心当量重量 kg（参考） */
  solidEquivWeightKg: number;
  /** 焊缝总长度 m（本块边界环） */
  seamLength: number;
  /** 倒扣面积 m² */
  undercutArea: number;
  /** 倒扣面积占外表面积比例 */
  undercutRatio: number;
  /** 深倒扣面积（法向与脱模方向反向超过 60°） */
  deepUndercutArea: number;
  /** 尺寸 m */
  size: Vec3;
  /** 吊点建议（世界坐标） */
  liftSuggestions: Vec3[];
}

export interface CastOptions {
  material: MaterialPreset;
  /** 每块壁厚覆盖（blockId -> m），缺省用材料默认 */
  wallOverrides?: Record<number, number>;
  /** 脱模方向（单位向量），默认 +Y */
  draftDir?: Vec3;
}

/** 倒扣检测：返回每三角标记（1=倒扣，2=深倒扣）与面积统计 */
export function detectUndercut(
  m: MeshData,
  draftDir: Vec3 = [0, 1, 0]
): { flags: Uint8Array; area: number; deepArea: number; ratio: number } {
  const nt = (m.indices ? m.indices.length : m.positions.length / 9) / 3;
  const normals = triangleNormals(m);
  const p = m.positions as ArrayLike<number>;
  const flags = new Uint8Array(nt);
  let area = 0, deepArea = 0, total = 0;
  const d = v.norm(draftDir);
  // 逐三角面积（与 triangleNormals 同序）
  let t = 0;
  const count = m.indices ? m.indices.length / 3 : m.positions.length / 9;
  for (let tri = 0; tri < count; tri++) {
    let oa: number, ob: number, oc: number;
    if (m.indices) { oa = m.indices[tri * 3] * 3; ob = m.indices[tri * 3 + 1] * 3; oc = m.indices[tri * 3 + 2] * 3; }
    else { oa = tri * 9; ob = tri * 9 + 3; oc = tri * 9 + 6; }
    const ax = p[oa], ay = p[oa + 1], az = p[oa + 2];
    const bx = p[ob], by = p[ob + 1], bz = p[ob + 2];
    const cx = p[oc], cy = p[oc + 1], cz = p[oc + 2];
    const ar = 0.5 * Math.hypot(
      (by - ay) * (cz - az) - (bz - az) * (cy - ay),
      (bz - az) * (cx - ax) - (bx - ax) * (cz - az),
      (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    );
    total += ar;
    // 盖面（切割面）不参与倒扣判定
    if (m.triKind?.[tri] === 1) { t++; continue; }
    const nx = normals[tri * 3], ny = normals[tri * 3 + 1], nz = normals[tri * 3 + 2];
    const nd = nx * d[0] + ny * d[1] + nz * d[2];
    if (nd < 0) {
      area += ar;
      flags[tri] = 1;
      if (nd < -0.5) { deepArea += ar; flags[tri] = 2; }
    }
    t++;
  }
  void nt; void t;
  return { flags, area, deepArea, ratio: total > 0 ? area / total : 0 };
}

/** 建议吊点：块顶部两侧（世界坐标，bbox 推算；用户可在拼装页点选修正） */
export function suggestLiftPoints(b: BlockMesh): Vec3[] {
  const cx = (b.bbox.min[0] + b.bbox.max[0]) / 2;
  const cz = (b.bbox.min[2] + b.bbox.max[2]) / 2;
  const sy = b.bbox.max[1] - b.bbox.min[1];
  const sx = b.bbox.max[0] - b.bbox.min[0];
  const y = b.bbox.max[1] - Math.min(0.08, sy * 0.08);
  const dx = Math.min(sx * 0.28, 0.5);
  return [
    [cx - dx, y, cz],
    [cx + dx, y, cz]
  ];
}

export function blockCastStats(b: BlockMesh, opts: CastOptions): BlockCastStats {
  const wall = opts.wallOverrides?.[b.id] ?? opts.material.defaultWall;
  const uc = detectUndercut(b.mesh, opts.draftDir ?? [0, 1, 0]);
  const shellVolume = b.surfaceArea * wall;
  const pourVolume = shellVolume * (1 + opts.material.gateLoss);
  const size: Vec3 = [
    b.bbox.max[0] - b.bbox.min[0],
    b.bbox.max[1] - b.bbox.min[1],
    b.bbox.max[2] - b.bbox.min[2]
  ];
  const seamLength = blockSeamLength(b);
  return {
    blockId: b.id,
    name: b.name,
    wall,
    outerArea: b.surfaceArea,
    capArea: b.capArea,
    solidVolume: b.volume,
    shellVolume,
    pourVolume,
    pourWeightKg: pourVolume * opts.material.density,
    shellWeightKg: shellVolume * opts.material.density,
    solidEquivWeightKg: b.volume * opts.material.density,
    seamLength,
    undercutArea: uc.area,
    undercutRatio: uc.ratio,
    deepUndercutArea: uc.deepArea,
    size,
    liftSuggestions: suggestLiftPoints(b)
  };
}

export interface SeamZoneReport {
  planeIndex: number;
  length: number;
  minGap: number;
  nearestZone: string;
  status: 'safe' | 'warn' | 'danger';
}

function segmentSegmentMin(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b)
  );
}

/** 环（线段集合）到保护区的最小距离 */
function loopToZoneDistance(loop: CutLoop, z: ProtectedZone): number {
  let min = Infinity;
  const pts = loop.points;
  if (z.kind === 'polyline' && z.points) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      for (let j = 0; j < z.points.length - 1; j++) {
        min = Math.min(min, segmentSegmentMin(a, b, z.points[j], z.points[j + 1]));
      }
    }
  } else if (z.kind === 'ellipsoid' && z.center && z.radii) {
    // 变换到单位球空间，估算环段到椭球表面的距离
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      for (let s = 0; s <= 6; s++) {
        const t = s / 6;
        const p = v.lerp(a, b, t);
        const qx = (p[0] - z.center[0]) / z.radii[0];
        const qy = (p[1] - z.center[1]) / z.radii[1];
        const qz = (p[2] - z.center[2]) / z.radii[2];
        const qn = Math.hypot(qx, qy, qz);
        if (qn <= 1) { min = 0; continue; }
        // 归一化空间径向余量，乘最小半径回到米（保守）
        const rMin = Math.min(z.radii[0], z.radii[1], z.radii[2]);
        min = Math.min(min, (qn - 1) * rMin);
      }
    }
  }
  return min;
}

/** 焊缝 vs 保护区分析；clearance 为安全避让距离（米） */
export function analyzeSeams(seams: CutLoop[][], zones: ProtectedZone[], clearance = 0.3): SeamZoneReport[] {
  return seams.map((loops, pi) => {
    let length = 0;
    let minGap = Infinity;
    let nearest = '—';
    for (const loop of loops) {
      length += loopLength(loop);
      for (const z of zones) {
        const d = loopToZoneDistance(loop, z);
        if (d < minGap) { minGap = d; nearest = z.name; }
      }
    }
    const status: SeamZoneReport['status'] = minGap < 0 ? 'danger' : minGap < clearance ? 'warn' : 'safe';
    return { planeIndex: pi, length, minGap: Number.isFinite(minGap) ? minGap : Infinity, nearestZone: nearest, status };
  });
}

/**
 * 拼装顺序：自下而上分层（按 bbox 底沿 Y 聚类），同层按绕中心的方位角排序
 * （先中间后两侧由调用方决定；这里给出稳定的螺旋/方位顺序）。
 * 返回 blockId 顺序（0 基）。
 */
export function computeAssemblyOrder(blocks: BlockMesh[]): number[] {
  if (blocks.length === 0) return [];
  const yMin = Math.min(...blocks.map((b) => b.bbox.min[1]));
  const yMax = Math.max(...blocks.map((b) => b.bbox.max[1]));
  const layerH = Math.max(0.4, (yMax - yMin) / Math.max(1, Math.ceil(blocks.length / 6)));
  const cx = blocks.reduce((s, b) => s + (b.bbox.min[0] + b.bbox.max[0]) / 2, 0) / blocks.length;
  const cz = blocks.reduce((s, b) => s + (b.bbox.min[2] + b.bbox.max[2]) / 2, 0) / blocks.length;
  const key = blocks.map((b) => {
    const cy = (b.bbox.min[1] + b.bbox.max[1]) / 2;
    const layer = Math.round((b.bbox.min[1] - yMin) / layerH);
    const bx = (b.bbox.min[0] + b.bbox.max[0]) / 2 - cx;
    const bz = (b.bbox.min[2] + b.bbox.max[2]) / 2 - cz;
    const ang = Math.atan2(bz, bx);
    return { id: b.id, layer, cy, ang };
  });
  key.sort((a, b) => (a.layer - b.layer) || (a.ang - b.ang));
  return key.map((k) => k.id);
}

/** 汇总项目铸造总量 */
export function summarizeCast(stats: BlockCastStats[]): {
  totalPourKg: number; totalShellKg: number; totalSolidKg: number;
  totalOuterArea: number; totalSeamLength: number; undercutBlocks: number; deepUndercutBlocks: number;
} {
  return {
    totalPourKg: stats.reduce((s, x) => s + x.pourWeightKg, 0),
    totalShellKg: stats.reduce((s, x) => s + x.shellWeightKg, 0),
    totalSolidKg: stats.reduce((s, x) => s + x.solidEquivWeightKg, 0),
    totalOuterArea: stats.reduce((s, x) => s + x.outerArea, 0),
    totalSeamLength: stats.reduce((s, x) => s + x.seamLength, 0) / 2, // 每道焊缝被两块各计一次
    undercutBlocks: stats.filter((x) => x.undercutArea > 0.01).length,
    deepUndercutBlocks: stats.filter((x) => x.deepUndercutArea > 0.01).length
  };
}
