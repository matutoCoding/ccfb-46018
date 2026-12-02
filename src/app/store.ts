// 应用状态中心：项目/资产/切分/拼装的内存状态与 IndexedDB 持久化编排。

import { db, newProjectRecord, ProjectRecord, AssetRecord, CutRecord, AssemblyRecord } from './db';
import { generatePortrait, ProtectedZone } from '../core/generatePortrait';
import { repairMesh, RepairReport } from '../core/repair';
import { LoadResult } from '../core/loaders';
import { CutResult } from '../core/cutter';
import { MeshData, scaleMesh } from '../core/mesh';
import { Plane, Vec3 } from '../core/math3d';
import { planAxisGrid } from '../core/planner';
import { computeAssemblyOrder, suggestLiftPoints } from '../core/analysis';

export interface PlaneSpec {
  id: string;
  label: string;
  plane: Plane;
  color: number;
}

const PLANE_COLORS = [0x2563eb, 0xdc2626, 0x16a34a, 0x9333ea, 0xea580c, 0x0891b2, 0xc026d3, 0xca8a04, 0x4f46e5, 0x0d9488];

type Listener = () => void;

class Store {
  projects: ProjectRecord[] = [];
  project: ProjectRecord | null = null;
  asset: AssetRecord | null = null;
  cut: CutResult | null = null;
  planes: PlaneSpec[] = [];
  assembly: AssemblyRecord | null = null;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(): void { this.listeners.forEach((fn) => fn()); }

  async init(): Promise<void> {
    this.projects = await db.listProjects();
    this.emit();
  }

  async createProject(name: string, finalHeight = 8, materialId = 'bronze-tin'): Promise<ProjectRecord> {
    const p = newProjectRecord(name, finalHeight, materialId);
    await db.putProject(p);
    this.projects = await db.listProjects();
    this.project = p;
    this.asset = null; this.cut = null; this.planes = []; this.assembly = null;
    this.emit();
    return p;
  }

  async openProject(id: string): Promise<void> {
    this.project = await db.getProject(id) ?? null;
    this.asset = await db.getAsset(id) ?? null;
    const cutRec = await db.getCut(id);
    this.cut = cutRec?.cut ?? null;
    this.planes = cutRec
      ? cutRec.planes.map((p, i) => ({ id: `pl_${i}`, label: p.label, plane: p.plane, color: PLANE_COLORS[i % PLANE_COLORS.length] }))
      : [];
    this.assembly = await db.getAssembly(id) ?? null;
    this.emit();
  }

  async updateProject(patch: Partial<ProjectRecord>): Promise<void> {
    if (!this.project) return;
    this.project = { ...this.project, ...patch, updatedAt: new Date().toISOString() };
    await db.putProject(this.project);
    this.projects = await db.listProjects();
    this.emit();
  }

  async deleteProject(id: string): Promise<void> {
    await db.deleteProject(id);
    this.projects = await db.listProjects();
    if (this.project?.id === id) {
      this.project = null; this.asset = null; this.cut = null; this.planes = []; this.assembly = null;
    }
    this.emit();
  }

  /** 载入导入模型：修补 + 存为源网格 */
  async loadImported(result: LoadResult, sourceName: string): Promise<RepairReport> {
    const repaired = repairMesh(result.mesh);
    const asset: AssetRecord = {
      projectId: this.project!.id,
      sourceName,
      format: result.format,
      sourceMesh: repaired.mesh,
      repairReport: repaired.report,
      meta: null,
      zonesScaled: [],
      scaleFactor: 1,
      scaledMesh: null,
      thickenApplied: false
    };
    this.asset = asset;
    await db.putAsset(asset);
    this.cut = null; this.planes = [];
    this.emit();
    return repaired.report;
  }

  /** 浏览器内生成 20 万面人像测试模型并修补 */
  async generateDemoModel(): Promise<{ report: RepairReport; triangleCount: number; height: number }> {
    const { mesh: gen, meta, triangleCount } = generatePortrait();
    const repaired = repairMesh(gen);
    const asset: AssetRecord = {
      projectId: this.project!.id,
      sourceName: '程序化生成·二十万面人像',
      format: 'generated-portrait',
      sourceMesh: repaired.mesh,
      repairReport: repaired.report,
      meta,
      zonesScaled: [],
      scaleFactor: 1,
      scaledMesh: null,
      thickenApplied: false
    };
    this.asset = asset;
    await db.putAsset(asset);
    this.cut = null; this.planes = [];
    this.emit();
    return { report: repaired.report, triangleCount, height: meta.height };
  }

  /** 按项目最终高度等比放大，生成米制网格与缩放后的保护区 */
  applyScale(): number {
    if (!this.asset?.sourceMesh || !this.project) throw new Error('没有源模型');
    const src = this.asset.sourceMesh;
    // 源高度（Y 包围盒）
    let yMin = Infinity, yMax = -Infinity;
    const p = src.positions as ArrayLike<number>;
    for (let i = 0; i < p.length / 3; i++) {
      const y = p[i * 3 + 1];
      if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    }
    const srcH = yMax - yMin || 1;
    const k = this.project.finalHeight / srcH;
    const scaled = scaleMesh(src, k);
    const zonesScaled: ProtectedZone[] = (this.asset.meta?.zones ?? []).map((z) => ({
      ...z,
      center: z.center ? (z.center.map((x) => x * k) as Vec3) : undefined,
      radii: z.radii ? (z.radii.map((x) => x * k) as Vec3) : undefined,
      points: z.points ? z.points.map((pp) => pp.map((x) => x * k) as Vec3) : undefined
    }));
    this.asset = { ...this.asset, scaleFactor: k, scaledMesh: scaled, zonesScaled, thickenApplied: false };
    void db.putAsset(this.asset);
    this.emit();
    return k;
  }

  /** 局部加厚后更新米制网格（由 Scale 页直接改 positions 后调用） */
  commitScaledMesh(m: MeshData): void {
    if (!this.asset) return;
    this.asset = { ...this.asset, scaledMesh: m, thickenApplied: true };
    void db.putAsset(this.asset);
    this.emit();
  }

  /** 生成智能推荐轴网格方案并载入 planes */
  buildRecommendedPlanes(): PlaneSpec[] {
    if (!this.asset?.scaledMesh || !this.project) return [];
    const m = this.asset.scaledMesh;
    const p = m.positions as ArrayLike<number>;
    const bb = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 };
    for (let i = 0; i < p.length / 3; i++) {
      for (let k = 0; k < 3; k++) {
        const x = p[i * 3 + k];
        if (x < bb.min[k]) bb.min[k] = x;
        if (x > bb.max[k]) bb.max[k] = x;
      }
    }
    const plan = planAxisGrid(bb, this.asset.zonesScaled, this.project.limits, 0.12);
    this.planes = plan.planes.map((plane, i) => ({
      id: `pl_${Date.now()}_${i}`,
      label: axisLabel(plane, i),
      plane,
      color: PLANE_COLORS[i % PLANE_COLORS.length]
    }));
    this.emit();
    return this.planes;
  }

  addPlane(spec: Omit<PlaneSpec, 'id' | 'color'>): PlaneSpec {
    const ps: PlaneSpec = { ...spec, id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, color: PLANE_COLORS[this.planes.length % PLANE_COLORS.length] };
    this.planes.push(ps);
    this.emit();
    return ps;
  }
  removePlane(id: string): void { this.planes = this.planes.filter((p) => p.id !== id); this.emit(); }
  clearPlanes(): void { this.planes = []; this.emit(); }
  setPlaneLabel(id: string, label: string): void {
    const p = this.planes.find((x) => x.id === id);
    if (p) { p.label = label; this.emit(); }
  }

  /** 运行切分（Web Worker，避免阻塞 UI） */
  async runCut(onProgress?: (p: number, msg: string) => void): Promise<CutResult> {
    if (!this.asset?.scaledMesh) throw new Error('请先完成放大校形');
    if (this.planes.length === 0) throw new Error('请先添加至少一个切割平面');
    const mesh = this.asset.scaledMesh;
    const planes = this.planes.map((p) => p.plane);
    const cut = await runCutWorker(mesh, planes, onProgress);
    this.cut = cut;
    const rec: CutRecord = {
      projectId: this.project!.id,
      planes: this.planes.map((p) => ({ label: p.label, plane: p.plane })),
      cut,
      createdAt: new Date().toISOString()
    };
    await db.putCut(rec);
    await this.updateProject({ hasCut: true, blockCount: cut.blocks.length, volumeError: cut.volumeError });
    // 初始化拼装状态（默认顺序 + 建议吊点）
    if (!this.assembly) {
      const order = computeAssemblyOrder(cut.blocks);
      const liftPoints: Record<number, Vec3[]> = {};
      for (const b of cut.blocks) liftPoints[b.id] = suggestLiftPoints(b);
      this.assembly = { projectId: this.project!.id, order, liftPoints, orderCustom: false };
      await db.putAssembly(this.assembly);
    }
    this.emit();
    return cut;
  }

  async saveAssembly(order: number[], liftPoints: Record<number, Vec3[]>, orderCustom: boolean): Promise<void> {
    if (!this.project) return;
    this.assembly = { projectId: this.project.id, order, liftPoints, orderCustom };
    await db.putAssembly(this.assembly);
    this.emit();
  }
}

function axisLabel(plane: Plane, i: number): string {
  const ax = plane.n[0] > 0.5 ? 'X' : plane.n[1] > 0.5 ? 'Y' : 'Z';
  const coord = (-plane.d).toFixed(2);
  return `P${i + 1} ${ax}=${coord}m`;
}

function runCutWorker(mesh: MeshData, planes: Plane[], onProgress?: (p: number, msg: string) => void): Promise<CutResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./cut.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type: string; p?: number; msg?: string; cut?: CutResult; message?: string };
      if (msg.type === 'progress') onProgress?.(msg.p ?? 0, msg.msg ?? '');
      else if (msg.type === 'done') { worker.terminate(); resolve(msg.cut!); }
      else if (msg.type === 'error') { worker.terminate(); reject(new Error(msg.message ?? '切分失败')); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || '切分 Worker 错误')); };
    worker.postMessage({ mesh, planes });
  });
}

export const store = new Store();
