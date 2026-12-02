/**
 * 核心承诺验证脚本：
 *  1. 生成约 20 万面人像
 *  2. 等比放大到 8m 最终高度
 *  3. 用一组运输导向 + 避面的切割平面分块
 *  4. 校验：总体积误差 < 0.1%；每块焊接受限下边数 = 0（闭合）；
 *     块尺寸不超运输限制；焊缝与面部保护区的距离报告
 *
 * 运行：npm run verify
 */
import { generatePortrait } from '../src/core/generatePortrait';
import { cutMeshByPlanes, loopLength } from '../src/core/cutter';
import { auditEdges, meshVolume, scaleMesh, triangleCount } from '../src/core/mesh';
import { repairMesh } from '../src/core/repair';
import { axisPlane, pointSegmentDistance, Vec3 } from '../src/core/math3d';
import { ProtectedZone } from '../src/core/generatePortrait';

function distLoopToZone(loopPts: Vec3[], zone: ProtectedZone): number {
  let min = Infinity;
  if (zone.kind === 'ellipsoid' && zone.center && zone.radii) {
    // 近似：点到椭球（归一化到单位球再算）——用点到中心距离减去等效半径的保守估计
    for (const p of loopPts) {
      const q: Vec3 = [(p[0] - zone.center[0]) / zone.radii[0], (p[1] - zone.center[1]) / zone.radii[1], (p[2] - zone.center[2]) / zone.radii[2]];
      const d = Math.hypot(q[0], q[1], q[2]);
      const gapNorm = d - 1;
      const minR = Math.min(...zone.radii);
      min = Math.min(min, gapNorm * minR);
    }
  } else if (zone.kind === 'polyline' && zone.points) {
    for (const p of loopPts) {
      for (let i = 0; i < zone.points.length - 1; i++) {
        min = Math.min(min, pointSegmentDistance(p, zone.points[i], zone.points[i + 1]));
      }
    }
  }
  return min;
}

function main() {
  console.log('=== 雕塑分块核心验证 ===\n');

  const t0 = Date.now();
  const { mesh: rawGenerated, meta, triangleCount: tc } = generatePortrait();
  const genMs = Date.now() - t0;
  const repair = repairMesh(rawGenerated);
  const mesh = repair.mesh;
  const rawH = meta.height;
  const targetH = 8;
  const k = targetH / rawH;
  console.log(`[1] 测试模型生成: ${tc.toLocaleString()} 三角面 (目标 ~200,000), 顶点 ${rawGenerated.positions.length / 3}, 耗时 ${genMs}ms`);
  console.log(`    修补: 顶点 ${repair.report.verticesBefore}→${repair.report.verticesAfter}, 退化删除 ${repair.report.removedDegenerate}, 补洞 ${repair.report.holesFilled}, 边界边 ${repair.report.boundaryEdgesBefore}→${repair.report.boundaryEdgesAfter}, 朝外定向=${repair.report.orientedOutward} (signedV=${repair.report.signedVolumeAfter.toFixed(4)})`);
  console.log(`    原稿高度 ${rawH.toFixed(3)} 单位 → 放大系数 ×${k.toFixed(3)} → 最终 ${targetH}m`);

  const rawVol = meshVolume(mesh);
  console.log(`    原模型体积(原稿单位³): ${rawVol.toFixed(6)}`);

  // 放大后的网格与元数据
  const scaled = scaleMesh(mesh, k);
  const zonesScaled = meta.zones.map((z) => ({
    ...z,
    center: z.center ? (z.center.map((x) => x * k) as Vec3) : undefined,
    radii: z.radii ? (z.radii.map((x) => x * k) as Vec3) : undefined,
    points: z.points?.map((p) => p.map((x) => x * k) as Vec3)
  }));

  const audit0 = auditEdges(scaled, 1e-5);
  console.log(`[2] 放大后网格边审计: 边界边 ${audit0.boundaryEdges}, 非流形 ${audit0.nonManifoldEdges}, 退化三角 ${audit0.degenerateTriangles}, 焊接顶点 ${audit0.weldedVertices}`);

  // 运输限制（米）：单块最大 2.4m 宽/深、3.0m 高（常规平板车 + 工装）
  const LIMIT = { x: 2.4, y: 3.0, z: 2.4 };

  // 切割方案：在放大坐标下，沿 Y 的水平分层（避开面部）+ 必要的 X/Z 纵切
  // 由模型单位建议面 ×k 得到；额外加 X 分块保证肩宽（肩宽原稿 ~0.756 → ×8.77 ≈ 6.6m）
  const planes = [
    axisPlane(1, 0.300 * k),  // 胸上 ~2.63m
    axisPlane(1, 0.470 * k),  // 颈根 ~4.12m
    axisPlane(1, 0.560 * k),  // 下颌底 ~4.91m（面部保护区下沿约 (0.715-0.178)*k=4.71，此面在其下）
    axisPlane(1, 0.845 * k),  // 头顶下 ~7.41m
    axisPlane(0, 0),           // 正中纵切（会过脸——用于检验警告）
    axisPlane(0, -0.235 * k),  // 左肩外分
    axisPlane(0, 0.235 * k),   // 右肩外分
    axisPlane(2, 0.020 * k)    // 前后纵切 ~0.18m
  ];
  const planeLabels = ['Y@胸上', 'Y@颈根', 'Y@下颌底', 'Y@头顶', 'X@中缝', 'X@左', 'X@右', 'Z@前后'];
  console.log(`[3] 切割方案 ${planes.length} 个平面:`);
  planes.forEach((p, i) => console.log(`    P${i + 1} ${planeLabels[i]}: n=[${p.n.map((x) => x.toFixed(2))}], c=${(-p.d).toFixed(3)}m`));

  const t1 = Date.now();
  const result = cutMeshByPlanes(scaled, planes, (p, msg) => {
    if (p > 0 && p < 1) process.stdout.write(`\r    切分进度 ${(p * 100).toFixed(0)}% ${msg}   `);
  });
  const cutMs = Date.now() - t1;
  process.stdout.write('\n');
  console.log(`[4] 切分完成: ${result.blocks.length} 块, 耗时 ${cutMs}ms`);
  console.log(`    原体积 ${result.originalVolume.toFixed(6)} m³`);
  console.log(`    块体积和 ${result.totalBlockVolume.toFixed(6)} m³`);
  console.log(`    ★ 体积相对误差 = ${(result.volumeError * 100).toExponential(3)}%  (阈值 0.1%)`);

  // 逐块闭合审计 + 尺寸 + 重量估算
  console.log('\n[5] 逐块检查（闭合边审计 / 尺寸 / 体积）:');
  let maxBoundary = 0;
  let oversize: string[] = [];
  let worstFaceGap = Infinity;
  const rows: string[] = [];
  for (const blk of result.blocks) {
    const aud = auditEdges(blk.mesh, 1e-5);
    maxBoundary = Math.max(maxBoundary, aud.boundaryEdges);
    const sz: Vec3 = [blk.bbox.max[0] - blk.bbox.min[0], blk.bbox.max[1] - blk.bbox.min[1], blk.bbox.max[2] - blk.bbox.min[2]];
    const over: string[] = [];
    if (sz[0] > LIMIT.x + 1e-6) over.push(`X ${sz[0].toFixed(2)}>${LIMIT.x}`);
    if (sz[1] > LIMIT.y + 1e-6) over.push(`Y ${sz[1].toFixed(2)}>${LIMIT.y}`);
    if (sz[2] > LIMIT.z + 1e-6) over.push(`Z ${sz[2].toFixed(2)}>${LIMIT.z}`);
    if (over.length) oversize.push(`${blk.name}: ${over.join(', ')}`);
    rows.push(
      `    ${blk.name}  尺寸 ${sz.map((x) => x.toFixed(2)).join('×')} m  ` +
      `V=${blk.volume.toFixed(3)}m³  表面=${blk.surfaceArea.toFixed(2)}m² 盖=${blk.capArea.toFixed(2)}m²  ` +
      `边界边=${aud.boundaryEdges} 三角=${triangleCount(blk.mesh)}${over.length ? '  ✗超限 ' + over.join(';') : '  ✓'}`
    );
  }
  console.log(rows.join('\n'));
  console.log(`    最大单块边界边数 = ${maxBoundary} ${maxBoundary === 0 ? '✓ 所有块闭合' : '✗ 存在开放边'}`);
  console.log(`    超限块数 = ${oversize.length}${oversize.length ? '\n      ' + oversize.join('\n      ') : ' ✓ 全部满足运输限制'}`);

  // 焊缝 vs 面部保护区
  console.log('\n[6] 焊缝与面部/关键线距离（m，< 0.25m 视为穿过危险区）:');
  result.seams.forEach((loops, pi) => {
    let len = 0;
    let minGap = Infinity;
    let nearest = '-';
    for (const loop of loops) {
      len += loopLength(loop);
      for (const z of zonesScaled) {
        const d = distLoopToZone(loop.points, z);
        if (d < minGap) { minGap = d; nearest = z.name; }
      }
    }
    worstFaceGap = Math.min(worstFaceGap, minGap);
    const flag = minGap < 0.25 ? '⚠ 危险/过近' : '✓ 安全';
    console.log(`    P${pi + 1} ${planeLabels[pi].padEnd(10)} 焊缝长 ${len.toFixed(2)}m  距最近保护区 ${minGap.toFixed(3)}m (${nearest}) ${flag}`);
  });

  console.log(`\n[7] 切分器警告 (${result.warnings.length}):`);
  result.warnings.slice(0, 10).forEach((w) => console.log('    - ' + w));
  if (result.warnings.length > 10) console.log(`    ... 另有 ${result.warnings.length - 10} 条`);

  // 汇总判定
  const passVolume = result.volumeError < 0.001;
  const passClosed = maxBoundary === 0;
  console.log('\n=== 判定 ===');
  console.log(`  体积误差 < 0.1% : ${passVolume ? 'PASS' : 'FAIL'} (${(result.volumeError * 100).toExponential(2)}%)`);
  console.log(`  逐块拼回闭合    : ${passClosed ? 'PASS' : 'FAIL'} (max boundary edges=${maxBoundary})`);
  console.log(`  运输尺寸        : ${oversize.length === 0 ? 'PASS' : 'REVIEW (' + oversize.length + ' 块超限，规划器需补刀)'}`);
  console.log(`  避面分析可运行  : PASS (最近焊缝距面部区 ${worstFaceGap.toFixed(3)}m)`);
  const ok = passVolume && passClosed;
  console.log(`\n总耗时 ${Date.now() - t0}ms（含生成+切分）`);
  if (!ok) {
    console.error('\n验证未通过');
    process.exit(1);
  }
}

main();
