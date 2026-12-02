/**
 * 生成 20 万面人像测试模型并导出 OBJ + 二进制 STL 到 test-data/。
 * 运行：npm run gen-test-model
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generatePortrait } from '../src/core/generatePortrait';
import { repairMesh } from '../src/core/repair';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '..', 'test-data');
mkdirSync(outDir, { recursive: true });

const { mesh: gen, meta, triangleCount } = generatePortrait();
const repaired = repairMesh(gen).mesh;
const p = repaired.positions as Float64Array;
const idx = repaired.indices as Uint32Array;

// OBJ（焊接后索引网格）
let obj = `# 程序化生成的 20 万面人像胸像测试模型\n# triangles=${triangleCount} height=${meta.height.toFixed(3)}\n`;
for (let i = 0; i < p.length / 3; i++) {
  obj += `v ${p[i * 3].toFixed(6)} ${p[i * 3 + 1].toFixed(6)} ${p[i * 3 + 2].toFixed(6)}\n`;
}
for (let t = 0; t < idx.length / 3; t++) {
  obj += `f ${idx[t * 3] + 1} ${idx[t * 3 + 1] + 1} ${idx[t * 3 + 2] + 1}\n`;
}
const objPath = resolve(outDir, 'portrait-200k.obj');
writeFileSync(objPath, obj, 'utf-8');
console.log(`OBJ 写出: ${objPath} (${(obj.length / 1024 / 1024).toFixed(1)} MB, ${idx.length / 3} 面)`);

// 二进制 STL（三角汤，Float32）
const triN = idx.length / 3;
const buf = new ArrayBuffer(84 + triN * 50);
const dv = new DataView(buf);
const header = new TextEncoder().encode('portrait bust 200k generated');
new Uint8Array(buf, 0, 80).set(header.slice(0, 80));
dv.setUint32(80, triN, true);
let off = 84;
for (let t = 0; t < triN; t++) {
  const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
  const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
  const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
  const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
  // 面法线
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const nl = Math.hypot(nx, ny, nz) || 1;
  dv.setFloat32(off, nx / nl, true); dv.setFloat32(off + 4, ny / nl, true); dv.setFloat32(off + 8, nz / nl, true);
  off += 12;
  for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] as Array<[number, number, number]>) {
    dv.setFloat32(off, x, true); dv.setFloat32(off + 4, y, true); dv.setFloat32(off + 8, z, true);
    off += 12;
  }
  dv.setUint16(off, 0, true);
  off += 2;
}
const stlPath = resolve(outDir, 'portrait-200k.stl');
writeFileSync(stlPath, Buffer.from(buf));
console.log(`STL 写出: ${stlPath} (${(buf.byteLength / 1024 / 1024).toFixed(1)} MB, ${triN} 面)`);
console.log(`模型高度 ${meta.height.toFixed(3)} 单位；在应用中项目最终高度设 8m 即放大 ×${(8 / meta.height).toFixed(2)}`);
