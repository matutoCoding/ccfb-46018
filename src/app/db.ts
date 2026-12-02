// IndexedDB 持久层：项目、模型资产、切分结果、拼装状态四个 store。
// 所有大对象（网格 TypedArray、切分块）直接结构化克隆存储。

import { CutResult } from '../core/cutter';
import { MeshData } from '../core/mesh';
import { RepairReport } from '../core/repair';
import { PortraitMeta, ProtectedZone } from '../core/generatePortrait';
import { TransportLimits, DEFAULT_LIMITS } from '../core/planner';
import { Vec3 } from '../core/math3d';

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  finalHeight: number; // m
  materialId: string;
  limits: TransportLimits;
  clearance: number; // 焊缝避面余量 m
  draftDir: Vec3;
  wallOverrides: Record<number, number>;
  hasCut: boolean;
  blockCount: number;
  volumeError: number | null;
}

export interface AssetRecord {
  projectId: string;
  sourceName: string;
  format: string;
  sourceMesh: MeshData | null;   // 导入/生成的原始单位网格（修补后）
  repairReport: RepairReport | null;
  meta: PortraitMeta | null;      // 人像元数据（原始单位）
  zonesScaled: ProtectedZone[];  // 已缩放到米的保护区
  scaleFactor: number;
  scaledMesh: MeshData | null;    // 放大+校形后的米制网格（切分输入）
  thickenApplied: boolean;
}

export interface CutRecord {
  projectId: string;
  planes: Array<{ label: string; plane: { n: Vec3; d: number } }>;
  cut: CutResult;
  createdAt: string;
}

export interface AssemblyRecord {
  projectId: string;
  order: number[];
  liftPoints: Record<number, Vec3[]>;
  orderCustom: boolean;
}

const DB_NAME = 'sculpture-planner-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'projectId' });
      if (!db.objectStoreNames.contains('cuts')) db.createObjectStore('cuts', { keyPath: 'projectId' });
      if (!db.objectStoreNames.contains('assembly')) db.createObjectStore('assembly', { keyPath: 'projectId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      })
  );
}

export const db = {
  async putProject(p: ProjectRecord): Promise<void> {
    await tx('projects', 'readwrite', (s) => s.put(p));
  },
  async getProject(id: string): Promise<ProjectRecord | undefined> {
    return tx<ProjectRecord | undefined>('projects', 'readonly', (s) => s.get(id) as IDBRequest<ProjectRecord | undefined>);
  },
  async listProjects(): Promise<ProjectRecord[]> {
    const all = await tx<ProjectRecord[]>('projects', 'readonly', (s) => s.getAll() as IDBRequest<ProjectRecord[]>);
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async deleteProject(id: string): Promise<void> {
    await tx('projects', 'readwrite', (s) => s.delete(id));
    await tx('assets', 'readwrite', (s) => s.delete(id));
    await tx('cuts', 'readwrite', (s) => s.delete(id));
    await tx('assembly', 'readwrite', (s) => s.delete(id));
  },
  async putAsset(a: AssetRecord): Promise<void> {
    await tx('assets', 'readwrite', (s) => s.put(a));
  },
  async getAsset(id: string): Promise<AssetRecord | undefined> {
    return tx<AssetRecord | undefined>('assets', 'readonly', (s) => s.get(id) as IDBRequest<AssetRecord | undefined>);
  },
  async putCut(c: CutRecord): Promise<void> {
    await tx('cuts', 'readwrite', (s) => s.put(c));
  },
  async getCut(id: string): Promise<CutRecord | undefined> {
    return tx<CutRecord | undefined>('cuts', 'readonly', (s) => s.get(id) as IDBRequest<CutRecord | undefined>);
  },
  async putAssembly(a: AssemblyRecord): Promise<void> {
    await tx('assembly', 'readwrite', (s) => s.put(a));
  },
  async getAssembly(id: string): Promise<AssemblyRecord | undefined> {
    return tx<AssemblyRecord | undefined>('assembly', 'readonly', (s) => s.get(id) as IDBRequest<AssemblyRecord | undefined>);
  }
};

export function newProjectRecord(name: string, finalHeight = 8, materialId = 'bronze-tin'): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    createdAt: now,
    updatedAt: now,
    finalHeight,
    materialId,
    limits: { ...DEFAULT_LIMITS },
    clearance: 0.3,
    draftDir: [0, 1, 0],
    wallOverrides: {},
    hasCut: false,
    blockCount: 0,
    volumeError: null
  };
}
