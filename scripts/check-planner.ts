import { generatePortrait } from '../src/core/generatePortrait';
import { repairMesh } from '../src/core/repair';
import { scaleMesh, auditEdges } from '../src/core/mesh';
import { planAxisGrid, checkTransport } from '../src/core/planner';
import { cutMeshByPlanes } from '../src/core/cutter';
import { analyzeSeams } from '../src/core/analysis';

const { mesh: gen, meta } = generatePortrait();
const repaired = repairMesh(gen).mesh;
const k = 8 / meta.height;
const scaled = scaleMesh(repaired, k);
const zones = meta.zones.map((z) => ({
  ...z,
  center: z.center ? (z.center.map((x) => x * k) as [number, number, number]) : undefined,
  radii: z.radii ? (z.radii.map((x) => x * k) as [number, number, number]) : undefined,
  points: z.points ? z.points.map((p) => p.map((x) => x * k) as [number, number, number]) : undefined
}));
const p = scaled.positions as Float64Array;
const bb = { min: [Infinity, Infinity, Infinity] as [number, number, number], max: [-Infinity, -Infinity, -Infinity] as [number, number, number] };
for (let i = 0; i < p.length / 3; i++) for (let kk = 0; kk < 3; kk++) { const x = p[i * 3 + kk]; if (x < bb.min[kk]) bb.min[kk] = x; if (x > bb.max[kk]) bb.max[kk] = x; }
console.log('scaled bbox', bb.min.map((x) => x.toFixed(2)), bb.max.map((x) => x.toFixed(2)));

const plan = planAxisGrid(bb, zones, { x: 2.4, y: 3.0, z: 2.4 }, 0.12);
console.log('规划平面数:', plan.planes.length, '估计单元:', plan.cellCountEstimate);
plan.axisPlans.forEach((ap) => console.log(`轴 ${'XYZ'[ap.axis]} 切点:`, ap.coords.map((c) => c.toFixed(2)).join(', '), ap.notes.join(';')));
console.log('规划警告:', plan.warnings);

const cut = cutMeshByPlanes(scaled, plan.planes);
console.log(`切分 ${cut.blocks.length} 块, 体积误差 ${(cut.volumeError * 100).toExponential(2)}%`);
let maxB = 0;
for (const b of cut.blocks) maxB = Math.max(maxB, auditEdges(b.mesh, 1e-5).boundaryEdges);
console.log('最大边界边:', maxB);
const over = checkTransport(cut.blocks, { x: 2.4, y: 3.0, z: 2.4 });
console.log('超限块数:', over.length);
over.forEach((o) => console.log('  ', o.name, o.violations.join('; ')));
const reports = analyzeSeams(cut.seams, zones, 0.3);
reports.forEach((r, i) => console.log(`P${i + 1} ${r.status} gap=${r.minGap.toFixed(2)} len=${r.length.toFixed(1)} zone=${r.nearestZone}`));
