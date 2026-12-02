import { readFileSync } from 'node:fs';
import { parseSTLBuffer, parseOBJ } from '../src/core/loaders';
import { repairMesh } from '../src/core/repair';
import { triangleCount, auditEdges } from '../src/core/mesh';
import { resolve } from 'node:path';

const stlBuf = readFileSync(resolve('test-data/portrait-200k.stl')).buffer.slice(0);
const stl = parseSTLBuffer(stlBuf as ArrayBuffer);
console.log('STL 解析:', stl.format, '三角', triangleCount(stl.mesh), '警告', stl.warnings);
const t0 = Date.now();
const rep = repairMesh(stl.mesh);
console.log(`STL 修补耗时 ${Date.now() - t0}ms`);
console.log('  报告:', JSON.stringify({
  vBefore: rep.report.verticesBefore, vAfter: rep.report.verticesAfter,
  tBefore: rep.report.trianglesBefore, tAfter: rep.report.trianglesAfter,
  deg: rep.report.removedDegenerate, bBefore: rep.report.boundaryEdgesBefore, bAfter: rep.report.boundaryEdgesAfter,
  holes: rep.report.holesFilled, orient: rep.report.orientedOutward, vol: rep.report.signedVolumeAfter.toFixed(4)
}));
const aud = auditEdges(rep.mesh, 1e-5);
console.log('  审计边界边:', aud.boundaryEdges, '非流形:', aud.nonManifoldEdges, '退化:', aud.degenerateTriangles);

const objText = readFileSync(resolve('test-data/portrait-200k.obj'), 'utf-8');
const obj = parseOBJ(objText);
console.log('OBJ 解析:', obj.format, '三角', triangleCount(obj.mesh), '警告', obj.warnings);
const repObj = repairMesh(obj.mesh);
console.log('OBJ 修补后边界边:', repObj.report.boundaryEdgesAfter, '朝外:', repObj.report.orientedOutward, '体积', repObj.report.signedVolumeAfter.toFixed(4));
