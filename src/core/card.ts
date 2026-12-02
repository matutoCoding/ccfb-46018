// 工艺卡尺寸图：把块网格投影为 主视/侧视/俯视 三个正交视图的 SVG 尺寸图，
// 含网格线稿、包围盒尺寸标注（mm）、标题栏。可直接内联显示或下载 .svg。

import { BlockMesh } from './cutter';
import { BlockCastStats } from './analysis';
import { Vec3 } from './math3d';

export interface CardProjectInfo {
  projectName: string;
  finalHeight: number;
  materialName: string;
  createdAt: string;
  blockName: string;
}

interface ViewSpec {
  title: string;
  panel: { x: number; y: number; w: number; h: number };
  /** 3D 点 -> 视图平面二维（返回 [sx, sy]，SVG 坐标 y 向下） */
  project: (p: Vec3) => [number, number];
  /** 该视图两个轴的尺寸名 */
  axes: [string, string];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const mm = (m: number) => Math.round(m * 1000).toLocaleString('zh-CN');

function edgePath(block: BlockMesh, view: ViewSpec, scale: number, ox: number, oy: number): string {
  const m = block.mesh;
  const p = m.positions as ArrayLike<number>;
  const nt = m.indices ? m.indices.length / 3 : p.length / 9;
  let d = '';
  const map = (i: number): [number, number] => {
    const w: Vec3 = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    const [sx, sy] = view.project(w);
    return [ox + sx * scale, oy + sy * scale];
  };
  for (let t = 0; t < nt; t++) {
    let ia: number, ib: number, ic: number;
    if (m.indices) { ia = m.indices[t * 3]; ib = m.indices[t * 3 + 1]; ic = m.indices[t * 3 + 2]; }
    else { ia = t * 3; ib = t * 3 + 1; ic = t * 3 + 2; }
    const [ax, ay] = map(ia), [bx, by] = map(ib), [cx, cy] = map(ic);
    d += `M${ax.toFixed(1)},${ay.toFixed(1)}L${bx.toFixed(1)},${by.toFixed(1)}M${bx.toFixed(1)},${by.toFixed(1)}L${cx.toFixed(1)},${cy.toFixed(1)}M${cx.toFixed(1)},${cy.toFixed(1)}L${ax.toFixed(1)},${ay.toFixed(1)}`;
  }
  return d;
}

/** 计算视图投影包围盒与适配缩放/原点 */
function fitView(block: BlockMesh, view: ViewSpec): { scale: number; ox: number; oy: number; box: [number, number, number, number] } {
  const p = block.mesh.positions as ArrayLike<number>;
  const nv = p.length / 3;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < nv; i++) {
    const [sx, sy] = view.project([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
    if (sx < minX) minX = sx; if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy; if (sy > maxY) maxY = sy;
  }
  const pad = 64;
  const availW = view.panel.w - pad * 2;
  const availH = view.panel.h - pad * 2;
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const scale = Math.min(availW / spanX, availH / spanY);
  const drawW = spanX * scale, drawH = spanY * scale;
  const ox = view.panel.x + (view.panel.w - drawW) / 2 - minX * scale;
  const oy = view.panel.y + (view.panel.h - drawH) / 2 - minY * scale;
  return { scale, ox, oy, box: [ox + minX * scale, oy + minY * scale, ox + maxX * scale, oy + maxY * scale] };
}

function dimensionH(x1: number, x2: number, y: number, label: string): string {
  const ah = 7;
  return `
    <line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="#1f2937" stroke-width="1"/>
    <line x1="${x1}" y1="${y - ah}" x2="${x1}" y2="${y + ah}" stroke="#1f2937" stroke-width="1"/>
    <line x1="${x2}" y1="${y - ah}" x2="${x2}" y2="${y + ah}" stroke="#1f2937" stroke-width="1"/>
    <polygon points="${x1},${y} ${x1 + 8},${y - 3.5} ${x1 + 8},${y + 3.5}" fill="#1f2937"/>
    <polygon points="${x2},${y} ${x2 - 8},${y - 3.5} ${x2 - 8},${y + 3.5}" fill="#1f2937"/>
    <text x="${(x1 + x2) / 2}" y="${y - 6}" text-anchor="middle" font-size="13" fill="#1f2937" font-family="Arial, 'Microsoft YaHei', sans-serif">${esc(label)}</text>`;
}

function dimensionV(y1: number, y2: number, x: number, label: string): string {
  const ah = 7;
  return `
    <line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="#1f2937" stroke-width="1"/>
    <line x1="${x - ah}" y1="${y1}" x2="${x + ah}" y2="${y1}" stroke="#1f2937" stroke-width="1"/>
    <line x1="${x - ah}" y1="${y2}" x2="${x + ah}" y2="${y2}" stroke="#1f2937" stroke-width="1"/>
    <polygon points="${x},${y1} ${x - 3.5},${y1 + 8} ${x + 3.5},${y1 + 8}" fill="#1f2937"/>
    <polygon points="${x},${y2} ${x - 3.5},${y2 - 8} ${x + 3.5},${y2 - 8}" fill="#1f2937"/>
    <text x="${x - 8}" y="${(y1 + y2) / 2}" text-anchor="middle" font-size="13" fill="#1f2937" font-family="Arial, 'Microsoft YaHei', sans-serif" transform="rotate(-90 ${x - 8} ${(y1 + y2) / 2})">${esc(label)}</text>`;
}

export function buildDimensionSvg(block: BlockMesh, stats: BlockCastStats, info: CardProjectInfo): string {
  const W = 1240, H = 940;
  const views: ViewSpec[] = [
    {
      title: '主视图（正视 · X–Y）',
      panel: { x: 30, y: 70, w: 560, h: 380 },
      project: (p) => [p[0], -p[1]],
      axes: ['宽 X', '高 Y']
    },
    {
      title: '侧视图（左视 · Z–Y）',
      panel: { x: 650, y: 70, w: 560, h: 380 },
      project: (p) => [p[2], -p[1]],
      axes: ['深 Z', '高 Y']
    },
    {
      title: '俯视图（顶视 · X–Z）',
      panel: { x: 30, y: 500, w: 560, h: 380 },
      project: (p) => [p[0], p[2]],
      axes: ['宽 X', '深 Z']
    }
  ];

  let body = '';
  for (const view of views) {
    const fit = fitView(block, view);
    const [bx1, by1, bx2, by2] = fit.box;
    const path = edgePath(block, view, fit.scale, fit.ox, fit.oy);
    body += `
      <g>
        <rect x="${view.panel.x}" y="${view.panel.y}" width="${view.panel.w}" height="${view.panel.h}" fill="#fbfcfe" stroke="#d7dde5" stroke-width="1"/>
        <text x="${view.panel.x + 12}" y="${view.panel.y + 24}" font-size="16" font-weight="bold" fill="#0f172a" font-family="Arial, 'Microsoft YaHei', sans-serif">${esc(view.title)}</text>
        <path d="${path}" fill="none" stroke="#8b98a9" stroke-width="0.45" stroke-linejoin="round"/>
        <rect x="${bx1}" y="${by1}" width="${bx2 - bx1}" height="${by2 - by1}" fill="none" stroke="#b45309" stroke-width="1.2" stroke-dasharray="6 4"/>
        ${dimensionH(bx1, bx2, by2 + 26, `${view.axes[0]} ${mm(stats.size[view.axes[0].includes('X') ? 0 : view.axes[0].includes('Z') ? 2 : 1])} mm`)}
        ${dimensionV(by1, by2, bx1 - 26, `${view.axes[1]} ${mm(stats.size[view.axes[1].includes('Y') ? 1 : 2])} mm`)}
      </g>`;
  }

  // 右侧参数/标题栏
  const rx = 650, ry = 500, rw = 560, rh = 380;
  const rows: Array<[string, string]> = [
    ['项目', info.projectName],
    ['块编号', info.blockName],
    ['最终高度', `${info.finalHeight.toFixed(2)} m`],
    ['材质', info.materialName],
    ['外形尺寸', `${mm(stats.size[0])} × ${mm(stats.size[1])} × ${mm(stats.size[2])} mm`],
    ['壁厚', `${(stats.wall * 1000).toFixed(0)} mm`],
    ['外表面积', `${stats.outerArea.toFixed(2)} m²`],
    ['块体积', `${stats.solidVolume.toFixed(3)} m³`],
    ['铜水用量(含浇冒口)', `${stats.pourVolume.toFixed(4)} m³ / ${(stats.pourWeightKg / 1000).toFixed(3)} t`],
    ['铸件重量(壳)', `${stats.shellWeightKg.toFixed(1)} kg`],
    ['焊缝长度', `${stats.seamLength.toFixed(2)} m`],
    ['倒扣面积', `${stats.undercutArea.toFixed(2)} m² (${(stats.undercutRatio * 100).toFixed(1)}%)`],
    ['吊点建议', stats.liftSuggestions.length ? stats.liftSuggestions.map((p) => `(${p.map((x) => x.toFixed(2)).join(',')})`).join('  ') : '—'],
    ['出图时间', info.createdAt]
  ];
  let table = `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" fill="#ffffff" stroke="#d7dde5"/>`;
  table += `<rect x="${rx}" y="${ry}" width="${rw}" height="40" fill="#0f172a"/>`;
  table += `<text x="${rx + 16}" y="${ry + 27}" font-size="17" font-weight="bold" fill="#ffffff" font-family="Arial, 'Microsoft YaHei', sans-serif">铸造工艺卡 · ${esc(info.blockName)}</text>`;
  const rowH = (rh - 40) / rows.length;
  rows.forEach(([k, val], i) => {
    const y = ry + 40 + i * rowH;
    if (i % 2 === 0) table += `<rect x="${rx}" y="${y}" width="${rw}" height="${rowH}" fill="#f4f6f9"/>`;
    table += `<text x="${rx + 14}" y="${y + rowH / 2 + 5}" font-size="13" fill="#475569" font-family="Arial, 'Microsoft YaHei', sans-serif">${esc(k)}</text>`;
    table += `<text x="${rx + 190}" y="${y + rowH / 2 + 5}" font-size="13" font-weight="bold" fill="#0f172a" font-family="Arial, 'Microsoft YaHei', sans-serif">${esc(val)}</text>`;
    table += `<line x1="${rx}" y1="${y + rowH}" x2="${rx + rw}" y2="${y + rowH}" stroke="#e2e8f0"/>`;
  });
  body += `<g>${table}</g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, 'Microsoft YaHei', sans-serif">
    <rect width="${W}" height="${H}" fill="#ffffff"/>
    <text x="30" y="42" font-size="24" font-weight="bold" fill="#0f172a">${esc(info.projectName)} — ${esc(info.blockName)} 尺寸图 / 工艺卡</text>
    <text x="30" y="62" font-size="13" fill="#64748b">单位：mm（标注）；网格线稿为切分块真实几何投影；红色虚线为包围盒。生成于 ${esc(info.createdAt)}</text>
    ${body}
  </svg>`;
}

export function downloadSvg(svg: string, filename: string): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
