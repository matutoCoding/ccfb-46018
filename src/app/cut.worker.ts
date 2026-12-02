/// <reference lib="webworker" />
// 切分 Web Worker：在后台线程运行自研网格切分器，避免阻塞 UI。
import { cutMeshByPlanes } from '../core/cutter';
import { MeshData } from '../core/mesh';
import { Plane } from '../core/math3d';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent) => {
  const { mesh, planes } = e.data as { mesh: MeshData; planes: Plane[] };
  try {
    const cut = cutMeshByPlanes(mesh, planes, (p, msg) => {
      ctx.postMessage({ type: 'progress', p, msg });
    });
    ctx.postMessage({ type: 'done', cut });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
