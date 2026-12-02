// 程序化生成「二十万面人像」测试模型：一个泥塑风格的人头像胸像。
// 全部几何为闭合参数曲面（头部椭球变形 + 肩颈旋转体 + 双耳 + 底座），
// 确定性生成（无随机种子依赖外部状态），并返回面部保护区与关键线条元数据，
// 供焊缝避面分析使用。

import { MeshData } from './mesh';
import { Vec3, seededRandom, aabbOf } from './math3d';

export interface ProtectedZone {
  id: string;
  name: string;
  kind: 'ellipsoid' | 'polyline';
  /** ellipsoid: center + radii；polyline: points */
  center?: Vec3;
  radii?: Vec3;
  points?: Vec3[];
  /** 避让余量（模型单位） */
  clearance: number;
}

export interface PortraitMeta {
  height: number;
  /** 面部/关键线条保护区（模型单位，与网格同坐标） */
  zones: ProtectedZone[];
  /** 建议的初始切割高度（模型单位），用于演示运输分块 */
  suggestedPlanes: Array<{ axis: 0 | 1 | 2; coord: number; label: string }>;
}

class Builder {
  positions: number[] = [];
  indices: number[] = [];
  addVertex(p: Vec3): number {
    this.positions.push(p[0], p[1], p[2]);
    return this.positions.length / 3 - 1;
  }
  /** 闭合 UV 球/椭球，pole-to-pole，带顶点变形回调 */
  addEllipsoid(
    center: Vec3,
    radii: Vec3,
    segU: number,
    segV: number,
    deform?: (local: Vec3, dir: Vec3) => Vec3
  ): void {
    const top = this.addVertex([center[0], center[1] + radii[1], center[2]]);
    const rings: number[][] = [];
    for (let j = 1; j < segV; j++) {
      const theta = (j / segV) * Math.PI; // 0..π，从顶
      const ring: number[] = [];
      const st = Math.sin(theta), ct = Math.cos(theta);
      for (let i = 0; i < segU; i++) {
        const a = (i / segU) * Math.PI * 2; // 绕 Y；a=0 朝 +Z（前方）
        const dir: Vec3 = [st * Math.sin(a), ct, st * Math.cos(a)];
        let local: Vec3 = [radii[0] * dir[0], radii[1] * dir[1], radii[2] * dir[2]];
        if (deform) local = deform(local, dir);
        ring.push(this.addVertex([center[0] + local[0], center[1] + local[1], center[2] + local[2]]));
      }
      rings.push(ring);
    }
    const bottom = this.addVertex([center[0], center[1] - radii[1], center[2]]);
    // 顶扇
    const r0 = rings[0];
    for (let i = 0; i < segU; i++) {
      this.indices.push(top, r0[(i + 1) % segU], r0[i]);
    }
    // 中间环带
    for (let j = 0; j < rings.length - 1; j++) {
      const ra = rings[j], rb = rings[j + 1];
      for (let i = 0; i < segU; i++) {
        const i2 = (i + 1) % segU;
        const a = ra[i], b = ra[i2], c = rb[i], d = rb[i2];
        this.indices.push(a, b, d, a, d, c);
      }
    }
    // 底扇
    const rl = rings[rings.length - 1];
    for (let i = 0; i < segU; i++) {
      this.indices.push(bottom, rl[i], rl[(i + 1) % segU]);
    }
  }
  /** 椭圆截面旋转体（胸肩颈），profile 为密集的 {y, rx, rz}，两端加盖 */
  addLathe(profile: Array<{ y: number; rx: number; rz: number }>, segU: number, deform?: (p: Vec3, ring: number, i: number) => Vec3): void {
    const rings: number[][] = [];
    profile.forEach((pr, ri) => {
      const ring: number[] = [];
      for (let i = 0; i < segU; i++) {
        const a = (i / segU) * Math.PI * 2;
        let p: Vec3 = [pr.rx * Math.sin(a), pr.y, pr.rz * Math.cos(a)];
        if (deform) p = deform(p, ri, i);
        ring.push(this.addVertex(p));
      }
      rings.push(ring);
    });
    for (let j = 0; j < rings.length - 1; j++) {
      const ra = rings[j], rb = rings[j + 1];
      for (let i = 0; i < segU; i++) {
        const i2 = (i + 1) % segU;
        this.indices.push(ra[i], ra[i2], rb[i2], ra[i], rb[i2], rb[i]);
      }
    }
    // 底盖（中心扇）
    const bottomCenter = this.addVertex([0, profile[0].y, 0]);
    const rb0 = rings[0];
    for (let i = 0; i < segU; i++) this.indices.push(bottomCenter, rb0[i], rb0[(i + 1) % segU]);
    // 顶盖
    const topCenter = this.addVertex([0, profile[profile.length - 1].y, 0]);
    const rbt = rings[rings.length - 1];
    for (let i = 0; i < segU; i++) this.indices.push(topCenter, rbt[(i + 1) % segU], rbt[i]);
  }
  toMesh(name: string): MeshData {
    return {
      positions: new Float64Array(this.positions),
      indices: new Uint32Array(this.indices),
      name
    };
  }
}

// ---- 噪声（确定性值噪声 + fbm） ----
function makeNoise(seed: number) {
  const rnd = seededRandom(seed);
  const perm = new Float64Array(256);
  for (let i = 0; i < 256; i++) perm[i] = rnd();
  const hash = (ix: number, iy: number, iz: number) => {
    const n = Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19) * 43758.5453;
    return n - Math.floor(n);
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const noise3 = (x: number, y: number, z: number): number => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = smooth(x - ix), fy = smooth(y - iy), fz = smooth(z - iz);
    const c = (dx: number, dy: number, dz: number) => hash(ix + dx, iy + dy, iz + dz);
    const x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * fx;
    const x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * fx;
    const x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * fx;
    const x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * fx;
    const y0 = x00 + (x10 - x00) * fy;
    const y1 = x01 + (x11 - x01) * fy;
    return (y0 + (y1 - y0) * fz) * 2 - 1; // [-1,1]
  };
  const fbm = (x: number, y: number, z: number, oct = 3): number => {
    let amp = 0.5, freq = 1, sum = 0, norm = 0;
    for (let o = 0; o < oct; o++) {
      sum += amp * noise3(x * freq, y * freq, z * freq);
      norm += amp; amp *= 0.5; freq *= 2.1;
    }
    return sum / norm;
  };
  return { noise3, fbm, perm };
}

const gauss = (x: number, y: number, cx: number, cy: number, sx: number, sy: number) =>
  Math.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2));

export function generatePortrait(): { mesh: MeshData; meta: PortraitMeta; triangleCount: number } {
  const b = new Builder();
  const nz = makeNoise(20260308);

  // ---------- 头部（高细节参数椭球 + 面部位移） ----------
  const HC: Vec3 = [0, 0.715, 0.012];
  const HR: Vec3 = [0.128, 0.196, 0.136];
  const headDeform = (local: Vec3, _dir: Vec3): Vec3 => {
    let lx = local[0], ly = local[1], lz = local[2];
    // 下颌收窄
    if (ly < -0.015) {
      const t = Math.min(1, (-ly - 0.015) / 0.15);
      lx *= 1 - 0.24 * t * t;
      lz *= 1 - 0.06 * t;
    }
    // 椭球梯度法向
    const nrm: Vec3 = [lx / (HR[0] * HR[0]), ly / (HR[1] * HR[1]), lz / (HR[2] * HR[2])];
    const nl = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
    const nx = nrm[0] / nl, ny = nrm[1] / nl, nz2 = nrm[2] / nl;

    // 前部掩码（只在脸侧施加五官）
    const front = Math.max(0, Math.min(1, (lz - (-0.01)) / 0.06));
    let D = 0;
    // 鼻根/鼻梁/鼻尖/鼻翼
    D += 0.030 * gauss(lx, ly, 0, 0.018, 0.015, 0.060) * front;          // 鼻梁
    D += 0.058 * gauss(lx, ly, 0, -0.032, 0.021, 0.023) * front;         // 鼻尖
    D += 0.020 * gauss(lx, ly, 0.021, -0.047, 0.013, 0.013) * front;     // 鼻翼 R
    D += 0.020 * gauss(lx, ly, -0.021, -0.047, 0.013, 0.013) * front;    // 鼻翼 L
    // 眼窝凹陷 + 眼球隆起 + 眼睑
    D -= 0.024 * gauss(lx, ly, 0.052, 0.050, 0.028, 0.018) * front;
    D -= 0.024 * gauss(lx, ly, -0.052, 0.050, 0.028, 0.018) * front;
    D += 0.012 * gauss(lx, ly, 0.052, 0.047, 0.017, 0.011) * front;
    D += 0.012 * gauss(lx, ly, -0.052, 0.047, 0.017, 0.011) * front;
    D += 0.010 * gauss(lx, ly, 0.052, 0.060, 0.026, 0.006) * front;      // 上睑
    D += 0.010 * gauss(lx, ly, -0.052, 0.060, 0.026, 0.006) * front;
    // 眉骨 / 眉毛粗脊
    D += 0.022 * gauss(lx, ly, 0.054, 0.078, 0.032, 0.012) * front;
    D += 0.022 * gauss(lx, ly, -0.054, 0.078, 0.032, 0.012) * front;
    // 颧骨
    D += 0.017 * gauss(lx, ly, 0.080, 0.002, 0.030, 0.032) * front;
    D += 0.017 * gauss(lx, ly, -0.080, 0.002, 0.030, 0.032) * front;
    // 人中
    D -= 0.007 * gauss(lx, ly, 0, -0.062, 0.008, 0.020) * front;
    // 嘴唇 + 口裂
    D += 0.020 * gauss(lx, ly, 0, -0.090, 0.036, 0.012) * front;         // 唇体
    D += 0.012 * gauss(lx, ly, 0, -0.082, 0.030, 0.006) * front;         // 上唇
    D -= 0.013 * gauss(lx, ly, 0, -0.080, 0.029, 0.0045) * front;        // 口缝线
    // 下巴
    D += 0.024 * gauss(lx, ly, 0, -0.138, 0.044, 0.026) * front;
    // 额头圆润
    D += 0.007 * gauss(lx, ly, 0, 0.125, 0.085, 0.060) * front;

    // 头顶/后脑头发般的泥塑起伏（噪声脊），不作用于脸
    const topBack = Math.max(0, Math.min(1, (ly - 0.05) / 0.10)) * 0.6
      + Math.max(0, Math.min(1, (-lz - 0.02) / 0.10)) * 0.8;
    const hair = nz.fbm(lx * 55 + 10, ly * 55, lz * 55, 4);
    D += hair * 0.012 * Math.min(1, topBack);
    // 全局黏土扫描微噪声
    D += nz.fbm(lx * 140, ly * 140, lz * 140, 3) * 0.0016;

    return [lx + nx * D, ly + ny * D, lz + nz2 * D];
  };
  b.addEllipsoid(HC, HR, 312, 196, headDeform);

  // ---------- 双耳 ----------
  const earDeform = (local: Vec3): Vec3 => {
    // 耳窝凹陷
    const d = -0.010 * gauss(local[2], local[1], 0.004, 0.0, 0.020, 0.034);
    return [local[0] + d * 0.3, local[1], local[2] + d];
  };
  b.addEllipsoid([0.132, 0.716, 0.004], [0.024, 0.054, 0.040], 56, 38, earDeform);
  b.addEllipsoid([-0.132, 0.716, 0.004], [0.024, 0.054, 0.040], 56, 38, earDeform);

  // ---------- 底座 + 肩颈胸（单一连续椭圆旋转体，避免共面重叠帽） ----------
  // 剖面从底座底面 y=-0.055 一直连续到颈顶 y=0.575（颈顶封盖藏在头部内部）
  const profileKeys: Array<[number, number, number]> = [
    [-0.055, 0.295, 0.295],  // 底座底
    [-0.050, 0.320, 0.320],
    [-0.030, 0.330, 0.330],  // 底座最大径
    [-0.010, 0.326, 0.326],
    [0.000, 0.305, 0.200],   // 底座收束到躯干（椭圆，前后变薄）
    [0.015, 0.322, 0.172],
    [0.040, 0.338, 0.182],
    [0.080, 0.350, 0.188],
    [0.130, 0.362, 0.192],
    [0.180, 0.378, 0.196],  // 肩最宽
    [0.220, 0.366, 0.190],
    [0.260, 0.330, 0.176],
    [0.300, 0.275, 0.158],
    [0.340, 0.205, 0.132],
    [0.380, 0.140, 0.112],
    [0.420, 0.098, 0.096],
    [0.470, 0.084, 0.088],
    [0.520, 0.080, 0.088],
    [0.575, 0.086, 0.094]
  ];
  // 线性细分到 180 环
  const RINGS = 180;
  const yMin = profileKeys[0][0], yMax = profileKeys[profileKeys.length - 1][0];
  const profile: Array<{ y: number; rx: number; rz: number }> = [];
  for (let j = 0; j < RINGS; j++) {
    const t = j / (RINGS - 1);
    const y = yMin + t * (yMax - yMin);
    let k = 0;
    while (k < profileKeys.length - 2 && y > profileKeys[k + 1][0]) k++;
    const [y0, rx0, rz0] = profileKeys[k];
    const [y1, rx1, rz1] = profileKeys[k + 1];
    const f = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)));
    const sm = f * f * (3 - 2 * f);
    profile.push({ y, rx: rx0 + (rx1 - rx0) * sm, rz: rz0 + (rz1 - rz0) * sm });
  }
  const torsoDeform = (p: Vec3, ring: number): Vec3 => {
    let [x, y, z] = p;
    const rzHere = profile[Math.max(0, Math.min(RINGS - 1, ring))]?.rz ?? 0.19;
    const frontF = Math.max(0, z / Math.max(rzHere, 1e-6));
    // 胸肌
    const pec =
      0.020 * gauss(x, y, 0.115, 0.175, 0.075, 0.055) +
      0.020 * gauss(x, y, -0.115, 0.175, 0.075, 0.055);
    z += pec * Math.max(0, frontF);
    // 锁骨脊
    const clavY = 0.300 - 0.10 * Math.abs(x);
    z += 0.012 * Math.exp(-Math.pow((y - clavY) / 0.012, 2)) * Math.exp(-Math.pow(x / 0.20, 4)) * Math.max(0, frontF);
    // 三角肌肩峰
    const del =
      0.020 * gauss(x, y, 0.300, 0.215, 0.060, 0.050) +
      0.020 * gauss(x, y, -0.300, 0.215, 0.060, 0.050);
    x += Math.sign(x) * del * 0.6;
    z += del * 0.4 * Math.max(0, frontF);
    // 泥塑纹理
    const n = nz.fbm(x * 90 + 3, y * 90, z * 90, 3) * 0.0015;
    x += n * Math.sign(x || 1); z += n;
    return [x, y, z];
  };
  b.addLathe(profile, 240, torsoDeform);

  const mesh = b.toMesh('portrait-bust-200k');
  const triangleCount = mesh.indices!.length / 3;
  const bb = aabbOf(mesh.positions as Float64Array);
  const actualHeight = bb.max[1] - bb.min[1];

  // ---------- 元数据：面部保护区与关键线条（模型单位） ----------
  const meta: PortraitMeta = {
    height: actualHeight,
    zones: [
      {
        id: 'face-zone', name: '面部核心区（禁焊缝）', kind: 'ellipsoid',
        center: [0, 0.715, 0.055], radii: [0.118, 0.178, 0.125], clearance: 0.02
      },
      {
        id: 'eye-line', name: '眼部关键线', kind: 'polyline', clearance: 0.015,
        points: [
          [-0.078, 0.766, 0.118], [-0.040, 0.770, 0.128], [0, 0.771, 0.131],
          [0.040, 0.770, 0.128], [0.078, 0.766, 0.118]
        ]
      },
      {
        id: 'mouth-line', name: '口裂关键线', kind: 'polyline', clearance: 0.015,
        points: [
          [-0.038, 0.635, 0.140], [-0.019, 0.633, 0.148], [0, 0.632, 0.150],
          [0.019, 0.633, 0.148], [0.038, 0.635, 0.140]
        ]
      },
      {
        id: 'nose-bridge', name: '鼻梁中心线', kind: 'polyline', clearance: 0.012,
        points: [[0, 0.795, 0.120], [0, 0.760, 0.132], [0, 0.720, 0.150], [0, 0.688, 0.168]]
      },
      {
        id: 'face-oval', name: '脸部轮廓线', kind: 'polyline', clearance: 0.015,
        points: (() => {
          const pts: Vec3[] = [];
          for (let i = 0; i <= 40; i++) {
            const t = i / 40;
            const a = -Math.PI * 0.62 + t * Math.PI * 1.24; // 前脸椭圆弧
            const y = 0.715 + 0.165 * Math.cos(a * 0.9);
            const x = 0.118 * Math.sin(a);
            const z = 0.10 + 0.05 * Math.cos(a);
            pts.push([x, y, z]);
          }
          return pts;
        })()
      }
    ],
    // 模型单位下的建议切割面（缩放 8 倍后约为 1.2~2.4m 间距）
    suggestedPlanes: [
      { axis: 1, coord: 0.300, label: '胸上/肩根横切' },
      { axis: 1, coord: 0.470, label: '颈根横切' },
      { axis: 1, coord: 0.560, label: '下颌底横切（避脸）' },
      { axis: 1, coord: 0.845, label: '头顶横切' },
      { axis: 0, coord: 0.000, label: '正中纵切（过鼻中线风险，需偏移）' },
      { axis: 2, coord: 0.020, label: '前后纵切' }
    ]
  };

  return { mesh, meta, triangleCount };
}
