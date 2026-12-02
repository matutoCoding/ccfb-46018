// OBJ / STL 模型导入解析（纯 TS）。
// OBJ 支持 v / f（v、v/vt、v//vn、v/vt/vn）与负索引、n 边形扇形三角化；
// STL 支持二进制与 ASCII。解析后统一交给 repairMesh 焊接/修补/定向。

import { MeshData } from './mesh';

export interface LoadResult {
  mesh: MeshData;
  format: 'obj' | 'stl-binary' | 'stl-ascii';
  warnings: string[];
}

function parseFaceToken(tok: string, vCount: number): number {
  const parts = tok.split('/');
  let idx = parseInt(parts[0], 10);
  if (Number.isNaN(idx)) throw new Error(`非法面索引: ${tok}`);
  if (idx < 0) idx = vCount + idx; // OBJ 负索引相对当前顶点数
  else idx -= 1; // OBJ 1 基
  return idx;
}

export function parseOBJ(text: string): LoadResult {
  const warnings: string[] = [];
  const positions: number[] = [];
  const indices: number[] = [];
  let faceCount = 0;
  let ngonCount = 0;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const tokens = line.split(/\s+/);
    const tag = tokens[0];
    if (tag === 'v') {
      positions.push(parseFloat(tokens[1]), parseFloat(tokens[2]), parseFloat(tokens[3] ?? '0'));
    } else if (tag === 'f') {
      const vCount = positions.length / 3;
      const idxs: number[] = [];
      for (let i = 1; i < tokens.length; i++) {
        if (tokens[i].includes('/') || /^-?\d+$/.test(tokens[i])) {
          try { idxs.push(parseFaceToken(tokens[i], vCount)); } catch { /* 跳过坏面 */ }
        }
      }
      if (idxs.length < 3) continue;
      if (idxs.length > 3) ngonCount++;
      // 扇形三角化（OBJ 面通常凸；雕塑扫描模型多为三角面）
      for (let i = 1; i + 1 < idxs.length; i++) {
        indices.push(idxs[0], idxs[i], idxs[i + 1]);
      }
      faceCount++;
    }
  }
  if (positions.length === 0 || indices.length === 0) {
    throw new Error('OBJ 中未解析到有效网格（需要 v 与 f 记录）');
  }
  if (ngonCount > 0) warnings.push(`将 ${ngonCount} 个多边形面扇形三角化`);
  const mesh: MeshData = {
    positions: new Float64Array(positions),
    indices: new Uint32Array(indices),
    name: 'imported-obj'
  };
  return { mesh, format: 'obj', warnings };
}

export function parseSTLBuffer(buffer: ArrayBuffer): LoadResult {
  const warnings: string[] = [];
  const bytes = new Uint8Array(buffer);
  // 二进制 STL：80 字节头 + 4 字节三角数 + 每三角 50 字节
  if (bytes.length >= 84) {
    const view = new DataView(buffer);
    const triCount = view.getUint32(80, true);
    const expected = 84 + triCount * 50;
    if (expected === buffer.byteLength && triCount > 0) {
      const positions = new Float64Array(triCount * 9);
      let off = 84;
      for (let t = 0; t < triCount; t++) {
        // normal 3 floats 跳过
        off += 12;
        for (let q = 0; q < 3; q++) {
          positions[t * 9 + q * 3] = view.getFloat32(off, true);
          positions[t * 9 + q * 3 + 1] = view.getFloat32(off + 4, true);
          positions[t * 9 + q * 3 + 2] = view.getFloat32(off + 8, true);
          off += 12;
        }
        off += 2; // attribute byte count
      }
      return {
        mesh: { positions, indices: null, name: 'imported-stl' },
        format: 'stl-binary',
        warnings
      };
    }
  }
  // ASCII STL
  const text = new TextDecoder('utf-8').decode(buffer);
  return parseSTLAscii(text);
}

export function parseSTLAscii(text: string): LoadResult {
  const warnings: string[] = [];
  const positions: number[] = [];
  const vertexRe = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  // 按 facet 分组：每个 facet 内 3 个 vertex
  const facets = text.split(/facet\s+normal/i);
  let triCount = 0;
  for (let fi = 1; fi < facets.length; fi++) {
    const block = facets[fi];
    const verts: Array<[number, number, number]> = [];
    let m: RegExpExecArray | null;
    vertexRe.lastIndex = 0;
    while ((m = vertexRe.exec(block)) !== null) {
      verts.push([parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])]);
      if (verts.length === 3) {
        for (const p of verts) positions.push(p[0], p[1], p[2]);
        triCount++;
        verts.length = 0;
      }
    }
  }
  if (positions.length === 0) throw new Error('STL 解析失败：既不是有效二进制也不是 ASCII STL');
  if (triCount === 0) warnings.push('未找到 facet 三角');
  return {
    mesh: { positions: new Float64Array(positions), indices: null, name: 'imported-stl-ascii' },
    format: 'stl-ascii',
    warnings
  };
}

export async function loadModelFile(file: File): Promise<LoadResult> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.obj')) {
    const text = await file.text();
    return parseOBJ(text);
  }
  if (name.endsWith('.stl')) {
    const buf = await file.arrayBuffer();
    return parseSTLBuffer(buf);
  }
  // 按内容嗅探
  const buf = await file.arrayBuffer();
  const head = new TextDecoder().decode(new Uint8Array(buf.slice(0, 200))).toLowerCase();
  if (head.includes('solid') && head.includes('facet')) return parseSTLAscii(new TextDecoder().decode(buf));
  if (head.startsWith('#') || head.includes('v ')) return parseOBJ(new TextDecoder().decode(buf));
  // 默认尝试 STL 二进制
  return parseSTLBuffer(buf);
}
