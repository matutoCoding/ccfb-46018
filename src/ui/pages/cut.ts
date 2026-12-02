import { el, toast, badge, ProgressMask, sliderRow } from '../dom';
import { store, PlaneSpec } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { CutResult } from '../../core/cutter';
import { axisPlane, planeFromPointNormal, Vec3 } from '../../core/math3d';
import { auditEdges } from '../../core/mesh';
import { analyzeSeams, SeamZoneReport } from '../../core/analysis';
import { checkTransport } from '../../core/planner';

export function mountCut(root: HTMLElement, _route: Route): () => void {
  const project = store.project!;
  const page = el('div', { class: 'page' });
  const body = el('div', { class: 'page-body' });
  const vpWrap = el('div', { class: 'viewport-wrap' });
  const panel = el('aside', { class: 'panel wide' });
  body.appendChild(vpWrap); body.appendChild(panel); page.appendChild(body); root.appendChild(page);

  const viewer = new Viewer(vpWrap);
  const empty = el('div', { class: 'viewport-empty' }, '请先在「放大校形」页应用等比放大');
  vpWrap.appendChild(empty);
  if (store.asset?.scaledMesh) empty.style.display = 'none';

  const hint = el('div', { class: 'vp-hint', id: 'cut-hint' }, '添加切割平面后执行切分；红色焊缝表示距面部/关键线过近');
  vpWrap.appendChild(hint);
  const legend = el('div', { class: 'vp-legend' },
    el('div', { class: 'legend-item' }, el('span', { class: 'legend-swatch', style: { background: '#16a34a' } }), '焊缝·安全'),
    el('div', { class: 'legend-item' }, el('span', { class: 'legend-swatch', style: { background: '#f59e0b' } }), '焊缝·注意'),
    el('div', { class: 'legend-item' }, el('span', { class: 'legend-swatch', style: { background: '#dc2626' } }), '焊缝·穿保护区'));
  vpWrap.appendChild(legend);

  // 视口工具条
  const runBtn = el('button', { class: 'btn btn-accent btn-sm tool', id: 'btn-run' }, '⚙️ 执行切分') as HTMLButtonElement;
  const planBtn = el('button', { class: 'btn btn-primary btn-sm tool', id: 'btn-plan' }, '🤖 自动规划') as HTMLButtonElement;
  const pickBtn = el('button', { class: 'btn btn-sm tool', id: 'btn-pick' }, '✏️ 三点画面') as HTMLButtonElement;
  const clearBtn = el('button', { class: 'btn btn-sm tool', id: 'btn-clear' }, '🗑 清空平面');
  const toolbar = el('div', { class: 'vp-toolbar' }, planBtn, runBtn, pickBtn, clearBtn);
  vpWrap.appendChild(toolbar);

  // ---- 状态 ----
  let pickMode = false;
  const pickPts: Vec3[] = [];
  let selectedId: number | null = null;
  let explodeT = 0;
  let seamReports: SeamZoneReport[] = [];
  let overMap = new Map<number, boolean>();
  let lastSig = '';
  let showSeams = true, showZones = true, showPlanes = true;

  const planesHost = el('div', { class: 'col', id: 'planes-host' });
  const resultHost = el('div', { class: 'col', id: 'result-host' });
  const blocksHost = el('div', { id: 'blocks-host' });

  // 轴平面添加控件
  const axisSel = el('select', {},
    el('option', { value: '1' }, 'Y 水平（高度分层）'),
    el('option', { value: '0' }, 'X 竖直（左右分）'),
    el('option', { value: '2' }, 'Z 竖直（前后分）')
  ) as HTMLSelectElement;
  const scaledBB = (() => {
    const m = store.asset?.scaledMesh;
    if (!m) return { min: [0, 0, 0] as Vec3, max: [1, 1, 1] as Vec3 };
    const p = m.positions as ArrayLike<number>;
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length / 3; i++) for (let k = 0; k < 3; k++) {
      const x = p[i * 3 + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x;
    }
    return { min, max };
  })();
  const axisCoord = el('input', { type: 'range', min: '0', max: '1', step: '0.001', value: '0.5', class: 'slider' }) as HTMLInputElement;
  const coordVal = el('span', { class: 'slider-value' }, '0.00 m');
  function axisRange(): { lo: number; hi: number; axis: 0 | 1 | 2 } {
    const axis = parseInt(axisSel.value) as 0 | 1 | 2;
    return { lo: scaledBB.min[axis], hi: scaledBB.max[axis], axis };
  }
  function syncCoordSlider(): void {
    const { lo, hi } = axisRange();
    axisCoord.min = String(lo); axisCoord.max = String(hi);
    axisCoord.value = String((lo + hi) / 2);
    coordVal.textContent = `${((lo + hi) / 2).toFixed(2)} m`;
  }
  axisSel.addEventListener('change', syncCoordSlider);
  axisCoord.addEventListener('input', () => { coordVal.textContent = `${parseFloat(axisCoord.value).toFixed(2)} m`; });
  syncCoordSlider();

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '3 · 切割平面'),
    planesHost,
    el('hr', { class: 'sep' }),
    el('label', { class: 'field', style: { marginBottom: '6px' } }, '添加轴对齐平面'),
    axisSel,
    el('div', { class: 'slider-row', style: { marginTop: '8px' } },
      el('div', { class: 'slider-control' }, axisCoord, coordVal)),
    el('div', { class: 'row', style: { marginTop: '8px' } },
      el('button', {
        class: 'btn btn-sm btn-primary grow', onClick: () => {
          const { axis } = axisRange();
          const c = parseFloat(axisCoord.value);
          const n = store.planes.length + 1;
          store.addPlane({ label: `P${n} ${'XYZ'[axis]}=${c.toFixed(2)}m`, plane: axisPlane(axis, c) });
          toast(`已添加切割平面 ${'XYZ'[axis]}=${c.toFixed(2)}m`, 'ok', 1500);
        }
      }, '＋ 添加平面'),
      el('button', {
        class: 'btn btn-sm', onClick: () => { store.clearPlanes(); }
      }, '清空')
    ),
    el('div', { class: 'field-hint', style: { marginTop: '8px' } },
      '轴平面适合锯切；「三点画面」可定义任意方向切面。平面为无限大，只与模型相交处产生焊缝。')
  ));

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '切分校验与焊缝避面'),
    resultHost));

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '分块清单（点击行高亮）'),
    blocksHost));

  // 视图控制
  const explodeSlider = sliderRow({
    label: '爆炸展开', min: 0, max: 100, step: 1, value: 0, unit: '%',
    onChange: (v) => { explodeT = v / 100; viewer.setExplode(explodeT, [
      (scaledBB.min[0] + scaledBB.max[0]) / 2, (scaledBB.min[1] + scaledBB.max[1]) / 2, (scaledBB.min[2] + scaledBB.max[2]) / 2
    ], 1.8); }
  });
  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '视图'),
    explodeSlider,
    el('div', { class: 'row wrap', style: { marginTop: '10px' } },
      el('label', { class: 'check-row' }, el('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { showSeams = (e.target as HTMLInputElement).checked; viewer.seamsGroup.visible = showSeams; } }), '焊缝'),
      el('label', { class: 'check-row' }, el('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { showZones = (e.target as HTMLInputElement).checked; viewer.zonesGroup.visible = showZones; } }), '保护区'),
      el('label', { class: 'check-row' }, el('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { showPlanes = (e.target as HTMLInputElement).checked; viewer.planesGroup.visible = showPlanes; } }), '平面辅助'),
      el('button', {
        class: 'btn btn-sm', onClick: () => {
          const cut = store.cut; if (!cut) return;
          const bb = unionBB(cut.blocks.map((b) => b.bbox));
          viewer.frameBox(bb);
        }
      }, '全景取景')
    )
  ));

  panel.appendChild(el('a', { class: 'btn btn-primary btn-block', href: nav.cast(project.id), style: { marginTop: 'auto' } }, '下一步：铸造参数与工艺卡 →'));

  // ---- 渲染平面列表 ----
  function renderPlanes(): void {
    planesHost.innerHTML = '';
    if (store.planes.length === 0) {
      planesHost.appendChild(el('div', { class: 'small muted' }, '尚无切割平面。使用上方控件添加，或点击「自动规划」。'));
      return;
    }
    const reports = seamReports;
    store.planes.forEach((p: PlaneSpec, i) => {
      const r = reports[i];
      const row = el('div', {
        class: 'order-item', style: { padding: '6px 8px' }
      },
        el('span', { style: { width: '12px', height: '12px', borderRadius: '3px', background: `#${p.color.toString(16).padStart(6, '0')}`, flexShrink: 0 } }),
        el('span', { class: 'grow small', style: { fontWeight: 600 } }, p.label),
        r ? badge(r.status === 'danger' ? '穿保护区' : r.status === 'warn' ? `距${r.minGap.toFixed(2)}m` : `安全 ${r.length.toFixed(1)}m`,
          r.status === 'danger' ? 'bad' : r.status === 'warn' ? 'warn' : 'ok') : null,
        el('button', {
          class: 'btn btn-sm btn-ghost', title: '删除', onClick: () => store.removePlane(p.id)
        }, '✕')
      );
      planesHost.appendChild(row);
    });
    // 同步视口平面
    viewer.setPlanes(store.planes.map((p) => ({ plane: p.plane, color: p.color, label: p.label })),
      Math.max(6, Math.hypot(scaledBB.max[0] - scaledBB.min[0], scaledBB.max[1] - scaledBB.min[1], scaledBB.max[2] - scaledBB.min[2]) * 0.9));
    if (store.asset?.zonesScaled.length) viewer.setZones(store.asset.zonesScaled);
  }

  // ---- 三点画面 ----
  viewer.canvas.addEventListener('click', (ev) => {
    if (!pickMode) return;
    const hit = viewer.raycastFromEvent(ev, [viewer.blocksGroup, viewer.modelGroup]);
    if (!hit) return;
    pickPts.push(hit.point);
    viewer.setLiftPoints(pickPts.map((p, i) => ({ pos: p, label: `${i + 1}` })));
    hint.textContent = `三点画面：已选 ${pickPts.length}/3 个点（在模型表面点击）`;
    if (pickPts.length === 3) {
      const [p0, p1, p2] = pickPts;
      const n: Vec3 = [
        (p1[1] - p0[1]) * (p2[2] - p0[2]) - (p1[2] - p0[2]) * (p2[1] - p0[1]),
        (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]),
        (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])
      ];
      if (Math.hypot(n[0], n[1], n[2]) < 1e-9) {
        toast('三点共线，请重新选择', 'error');
      } else {
        store.addPlane({ label: `三点切面 ${store.planes.length + 1}`, plane: planeFromPointNormal(p0, n) });
        toast('三点切割面已添加', 'ok');
      }
      pickMode = false; pickPts.length = 0;
      pickBtn.classList.remove('active');
      hint.textContent = '添加切割平面后执行切分；红色焊缝表示距面部/关键线过近';
      viewer.setLiftPoints([]);
    }
  });
  pickBtn.addEventListener('click', () => {
    pickMode = !pickMode;
    pickBtn.classList.toggle('active', pickMode);
    if (pickMode) {
      pickPts.length = 0;
      hint.textContent = '三点画面模式：依次在模型表面点击 3 个点确定切面（点取在可见表面）';
      toast('进入三点画面模式', 'info', 1500);
    } else {
      pickPts.length = 0; viewer.setLiftPoints([]);
      hint.textContent = '添加切割平面后执行切分；红色焊缝表示距面部/关键线过近';
    }
  });

  planBtn.addEventListener('click', () => {
    if (!store.asset?.scaledMesh) { toast('请先完成放大校形', 'error'); return; }
    store.buildRecommendedPlanes();
    toast(`已生成带状避让推荐方案：${store.planes.length} 个平面（避开面部保护区）`, 'ok', 4200);
    renderPlanes();
  });
  clearBtn.addEventListener('click', () => { store.clearPlanes(); });

  // ---- 执行切分 ----
  runBtn.addEventListener('click', async () => {
    if (!store.asset?.scaledMesh) { toast('请先在放大校形页应用等比放大', 'error'); return; }
    if (store.planes.length === 0) { toast('请先添加切割平面', 'error'); return; }
    const mask = new ProgressMask('网格切分计算中…');
    runBtn.disabled = true;
    try {
      const cut = await store.runCut((p, msg) => mask.set(p, msg));
      mask.set(1, '切分完成，正在校验闭合与体积…');
      await new Promise((r) => setTimeout(r, 60));
      mask.close();
      renderCut(cut);
      toast(`切分完成：${cut.blocks.length} 块；体积误差 ${(cut.volumeError * 100).toExponential(2)}%`, cut.volumeError < 0.001 ? 'ok' : 'warn', 5000);
    } catch (e) {
      mask.close();
      toast('切分失败：' + (e instanceof Error ? e.message : String(e)), 'error', 6000);
    } finally {
      runBtn.disabled = false;
    }
  });

  // ---- 切分结果渲染 ----
  function renderCut(cut: CutResult): void {
    lastSig = store.planes.map((p) => p.id).join('|');
    // 切分后以块为准，移除重合的源网格避免共面 z-fighting
    viewer.setSourceMesh(null);
    seamReports = analyzeSeams(cut.seams, store.asset?.zonesScaled ?? [], project.clearance);
    const over = checkTransport(cut.blocks, project.limits);
    overMap = new Map(over.map((o) => {
      const b = cut.blocks.find((x) => x.name === o.name)!;
      return [b.id, true];
    }));
    let maxBoundary = 0;
    for (const b of cut.blocks) maxBoundary = Math.max(maxBoundary, auditEdges(b.mesh, 1e-5).boundaryEdges);

    // 视口
    const bb = unionBB(cut.blocks.map((b) => b.bbox));
    viewer.setGround(bb.min[1], Math.max(6, Math.hypot(bb.max[0] - bb.min[0], bb.max[2] - bb.min[2]) * 1.2), 48);
    viewer.setBlocks(cut.blocks, { colorMode: 'palette', selected: selectedId });
    viewer.setSeams(cut.seams, seamReports.map((r) => r.status === 'danger' ? 0xdc2626 : r.status === 'warn' ? 0xf59e0b : 0x16a34a));
    viewer.setPlanes(store.planes.map((p) => ({ plane: p.plane, color: p.color, label: p.label })),
      Math.max(6, Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) * 0.9));
    if (store.asset?.zonesScaled.length) viewer.setZones(store.asset.zonesScaled);
    viewer.frameBox(bb, [0.55, 0.35, 1], 1.5);
    viewer.seamsGroup.visible = showSeams; viewer.zonesGroup.visible = showZones; viewer.planesGroup.visible = showPlanes;
    viewer.setExplode(explodeT, [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2], 1.8);

    // 校验摘要
    resultHost.innerHTML = '';
    const volOk = cut.volumeError < 0.001;
    const closedOk = maxBoundary === 0;
    resultHost.appendChild(el('div', { class: 'stat-grid' },
      statCard('块数', String(cut.blocks.length), `${store.planes.length} 个切割平面`),
      statCard('体积误差', `${(cut.volumeError * 100).toExponential(2)}%`, `原 ${cut.originalVolume.toFixed(2)} / 块和 ${cut.totalBlockVolume.toFixed(2)} m³`, volOk ? 'tone-ok' : 'tone-bad'),
      statCard('闭合校验', closedOk ? '全部闭合 ✓' : `${maxBoundary} 边界边`, '逐块边审计（焊接容差 1e-5m）', closedOk ? 'tone-ok' : 'tone-bad'),
      statCard('运输超限', over.length ? `${over.length} 块` : '全部满足', `限制 ${project.limits.x}×${project.limits.y}×${project.limits.z} m`, over.length ? 'tone-bad' : 'tone-ok')
    ));
    if (cut.warnings.length) {
      resultHost.appendChild(el('div', { class: 'warn-list' },
        ...cut.warnings.slice(0, 6).map((w) => el('div', {}, '⚠ ' + w))));
    }
    if (over.length) {
      resultHost.appendChild(el('div', { class: 'warn-list danger' },
        el('div', { style: { fontWeight: 700 } }, '超限块（可在平面列表补刀或调整运输限制）：'),
        ...over.slice(0, 8).map((o) => el('div', {}, `${o.name}：${o.violations.join('；')}`))));
    }

    // 焊缝表
    const seamRows = seamReports.map((r, i) =>
      el('tr', {},
        el('td', { style: { fontWeight: 600 } }, store.planes[i]?.label ?? `P${i + 1}`),
        el('td', {}, `${r.length.toFixed(2)} m`),
        el('td', { class: 'small' }, r.nearestZone),
        el('td', {}, badge(
          r.status === 'danger' ? `穿透 ${r.minGap.toFixed(2)}m`
            : r.status === 'warn' ? `过近 ${r.minGap.toFixed(2)}m`
              : `安全 ≥${project.clearance}m`,
          r.status === 'danger' ? 'bad' : r.status === 'warn' ? 'warn' : 'ok'))
      ));
    const seamTable = el('div', { class: 'table-wrap' },
      el('table', { class: 'data' },
        el('thead', {}, el('tr', {},
          el('th', {}, '平面'), el('th', {}, '焊缝长'), el('th', {}, '最近保护区'), el('th', {}, '判定'))),
        el('tbody', {}, ...seamRows)));
    resultHost.appendChild(el('div', { class: 'col', style: { gap: '6px' } },
      el('div', { class: 'small', style: { fontWeight: 700, color: 'var(--ink-2)' } }, '焊缝位置与避面分析'), seamTable));

    renderBlocks(cut);
    renderPlanes();
  }

  function renderBlocks(cut: CutResult): void {
    blocksHost.innerHTML = '';
    const wrap = el('div', { class: 'table-wrap' });
    const rows = cut.blocks.map((b) => {
      const over = overMap.get(b.id);
      const tr = el('tr', {
        class: `clickable ${selectedId === b.id ? 'selected' : ''}`,
        onClick: () => {
          selectedId = b.id;
          viewer.highlightBlock(b.id, true);
          viewer.frameBox(b.bbox, [0.5, 0.3, 1], 1.4);
          renderBlocks(cut);
        }
      },
        el('td', { style: { fontWeight: 800 } }, b.name),
        el('td', { class: 'tiny', style: { fontVariantNumeric: 'tabular-nums' } },
          `${(b.bbox.max[0] - b.bbox.min[0]).toFixed(2)}×${(b.bbox.max[1] - b.bbox.min[1]).toFixed(2)}×${(b.bbox.max[2] - b.bbox.min[2]).toFixed(2)}`),
        el('td', {}, b.volume.toFixed(2)),
        el('td', {}, over ? badge('超限', 'bad') : badge('OK', 'ok')),
        el('td', {}, el('a', {
          class: 'btn btn-sm btn-primary', href: nav.card(project.id, b.id),
          onClick: (e: Event) => e.stopPropagation()
        }, '工艺卡'))
      );
      return tr;
    });
    wrap.appendChild(el('table', { class: 'data' },
      el('thead', {}, el('tr', {},
        el('th', {}, '块'), el('th', {}, '尺寸 m (宽×高×深)'), el('th', {}, '体积 m³'), el('th', {}, '运输'), el('th', {}, '工艺'))),
      el('tbody', {}, ...rows)));
    blocksHost.appendChild(wrap);
  }

  function sizeOf(b: { bbox: { min: Vec3; max: Vec3 } }): Vec3 {
    return [b.bbox.max[0] - b.bbox.min[0], b.bbox.max[1] - b.bbox.min[1], b.bbox.max[2] - b.bbox.min[2]];
  }
  void sizeOf;

  function unionBB(boxes: Array<{ min: Vec3; max: Vec3 }>): { min: Vec3; max: Vec3 } {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const b of boxes) for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]);
    }
    return { min, max };
  }

  // ---- 初始水合：已有切分结果则直接渲染 ----
  if (store.cut) {
    renderCut(store.cut);
  } else {
    // 仅显示源网格 + 保护区
    if (store.asset?.scaledMesh) {
      viewer.setSourceMesh(store.asset.scaledMesh, { color: 0xc9a06b });
      const bb = (() => { const m = store.asset.scaledMesh!; const p = m.positions as ArrayLike<number>; const mn: Vec3 = [Infinity, Infinity, Infinity], mx: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < p.length / 3; i++) for (let k = 0; k < 3; k++) { const x = p[i * 3 + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; } return { min: mn, max: mx }; })();
      viewer.setGround(bb.min[1], 20, 40);
      if (store.asset.zonesScaled.length) viewer.setZones(store.asset.zonesScaled);
      viewer.frameBox(bb);
    }
    renderPlanes();
  }

  const unsub = store.subscribe(() => {
    renderPlanes();
  });

  return () => { unsub(); viewer.dispose(); };
}

function statCard(label: string, value: string, sub?: string, tone = ''): HTMLElement {
  return el('div', { class: `stat-card ${tone}` },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value', style: { fontSize: '18px' } }, value),
    sub ? el('div', { class: 'stat-sub' }, sub) : null);
}
