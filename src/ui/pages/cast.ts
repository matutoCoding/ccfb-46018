import { el, toast, badge, statCard } from '../dom';
import { store } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { MATERIALS, blockCastStats, summarizeCast, detectUndercut, BlockCastStats } from '../../core/analysis';
import { checkTransport } from '../../core/planner';
import { downloadText } from '../download';

export function mountCast(root: HTMLElement, _route: Route): () => void {
  const project = store.project!;
  if (!store.cut) {
    root.appendChild(el('div', { class: 'page-scroll' },
      el('div', { class: 'card card-pad empty-state' },
        el('div', { class: 'big' }, '⚙️'),
        el('div', { style: { fontSize: '16px', fontWeight: 700, marginBottom: '8px' } }, '尚未进行分块切分'),
        el('div', { class: 'muted', style: { marginBottom: '18px' } }, '铸造参数基于切分后的块计算，请先在「分块切割」页执行切分。'),
        el('a', { class: 'btn btn-primary', href: nav.cut(project.id) }, '前往分块切割 →'))));
    return () => { /* no viewer */ };
  }
  const cut = store.cut;

  const page = el('div', { class: 'page' });
  const body = el('div', { class: 'page-body' });
  const vpWrap = el('div', { class: 'viewport-wrap' });
  const panel = el('aside', { class: 'panel wide' });
  body.appendChild(vpWrap); body.appendChild(panel); page.appendChild(body); root.appendChild(page);

  const viewer = new Viewer(vpWrap);
  const hint = el('div', { class: 'vp-hint' }, '点击右侧块行或模型高亮；红色叠加为倒扣面（法线背离脱模方向）');
  vpWrap.appendChild(hint);
  const toolbar = el('div', { class: 'vp-toolbar' },
    el('button', { class: 'btn btn-sm tool', id: 'c-frame' }, '🎯 全景'),
    el('label', { class: 'check-row', style: { background: '#fff', padding: '4px 8px', borderRadius: '6px' } },
      el('input', { type: 'checkbox', id: 'c-under' }), '倒扣红色叠加'),
    el('label', { class: 'check-row', style: { background: '#fff', padding: '4px 8px', borderRadius: '6px' } },
      el('input', { type: 'checkbox', id: 'c-seam', checked: true }), '焊缝'));
  vpWrap.appendChild(toolbar);

  // 数据计算
  let material = MATERIALS.find((m) => m.id === project.materialId) ?? MATERIALS[0];
  const wallMap: Record<number, number> = { ...project.wallOverrides };
  for (const b of cut.blocks) if (wallMap[b.id] === undefined) wallMap[b.id] = material.defaultWall;
  const flagsMap = new Map<number, Uint8Array>();
  for (const b of cut.blocks) flagsMap.set(b.id, detectUndercut(b.mesh, project.draftDir).flags);

  let stats: BlockCastStats[] = [];
  let selectedId: number | null = null;
  let underOn = false;

  function recompute(): void {
    stats = cut.blocks.map((b) => blockCastStats(b, { material, wallOverrides: wallMap, draftDir: project.draftDir }));
  }
  recompute();
  const over = checkTransport(cut.blocks, project.limits);
  const overIds = new Set(over.map((o) => cut.blocks.find((b) => b.name === o.name)?.id));

  const bb = (() => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const b of cut.blocks) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.bbox.min[k]); max[k] = Math.max(max[k], b.bbox.max[k]); }
    return { min, max };
  })();
  viewer.setGround(bb.min[1], 20, 40);
  viewer.setBlocks(cut.blocks, { colorMode: 'palette' });
  viewer.setSeams(cut.seams);
  if (store.asset?.zonesScaled.length) viewer.setZones(store.asset.zonesScaled);
  viewer.frameBox(bb, [0.55, 0.35, 1], 1.5);

  toolbar.querySelector('#c-frame')!.addEventListener('click', () => viewer.frameBox(bb));
  toolbar.querySelector('#c-seam')!.addEventListener('change', (e) => { viewer.seamsGroup.visible = (e.target as HTMLInputElement).checked; });
  toolbar.querySelector('#c-under')!.addEventListener('change', (e) => {
    underOn = (e.target as HTMLInputElement).checked;
    if (selectedId !== null) viewer.setUndercutOverlay(selectedId, underOn ? flagsMap.get(selectedId) : undefined);
  });
  viewer.canvas.addEventListener('click', (ev) => {
    const hit = viewer.raycastFromEvent(ev, [viewer.blocksGroup]);
    if (hit?.blockId !== undefined) selectBlock(hit.blockId);
  });

  // ---- 面板：材料与壁厚 ----
  const matSelect = el('select', {}, ...MATERIALS.map((m) => el('option', { value: m.id }, m.name))) as HTMLSelectElement;
  matSelect.value = material.id;
  matSelect.addEventListener('change', async () => {
    material = MATERIALS.find((m) => m.id === matSelect.value) ?? material;
    for (const b of cut.blocks) if (project.wallOverrides[b.id] === undefined) wallMap[b.id] = material.defaultWall;
    await store.updateProject({ materialId: material.id });
    recompute(); renderKpis(); renderTable();
    toast(`材质切换为 ${material.name}，默认壁厚 ${(material.defaultWall * 1000).toFixed(0)}mm`, 'info');
  });

  const globalWall = el('input', { type: 'range', min: '4', max: '40', step: '1', value: String(Math.round(material.defaultWall * 1000)), class: 'slider' }) as HTMLInputElement;
  const globalWallVal = el('span', { class: 'slider-value' }, `${Math.round(material.defaultWall * 1000)} mm`);
  globalWall.addEventListener('input', () => { globalWallVal.textContent = `${globalWall.value} mm`; });
  globalWall.addEventListener('change', async () => {
    const w = parseInt(globalWall.value, 10) / 1000;
    for (const b of cut.blocks) wallMap[b.id] = w;
    await store.updateProject({ wallOverrides: { ...wallMap } });
    recompute(); renderKpis(); renderTable();
    toast(`全部块壁厚统一为 ${globalWall.value}mm`, 'ok', 1600);
  });

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '铸造参数'),
    el('label', { class: 'field' }, '材质（密度 / 默认壁厚 / 浇冒口损耗）', matSelect),
    el('div', { class: 'slider-row', style: { marginTop: '10px' } },
      el('label', {}, '全局壁厚'),
      el('div', { class: 'slider-control' }, globalWall, globalWallVal)),
    el('div', { class: 'small muted', style: { marginTop: '6px' } },
      `密度 ${material.density} kg/m³ · 浇冒口损耗 ${(material.gateLoss * 100).toFixed(0)}% · 线收缩 ${(material.shrinkage * 100).toFixed(1)}%（缩尺参考）`),
    el('div', { class: 'row', style: { marginTop: '10px' } },
      el('button', {
        class: 'btn btn-sm grow', onClick: () => {
          const report = {
            project: { name: project.name, finalHeight: project.finalHeight, material: material.name, limits: project.limits },
            generatedAt: new Date().toISOString(),
            volumeError: cut.volumeError,
            blocks: stats.map((s) => ({ ...s, wallMm: Math.round(s.wall * 1000), pourWeightKg: Math.round(s.pourWeightKg * 10) / 10, shellWeightKg: Math.round(s.shellWeightKg * 10) / 10 }))
          };
          downloadText(JSON.stringify(report, null, 2), `${project.name}-铸造报告.json`, 'application/json');
          toast('铸造报告 JSON 已导出', 'ok');
        }
      }, '⬇ 导出铸造报告 JSON'))
  ));

  const kpiHost = el('div');
  panel.appendChild(kpiHost);

  const tableHost = el('div');
  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '每块工艺量（壁厚可逐块调整）'),
    tableHost));

  function renderKpis(): void {
    const s = summarizeCast(stats);
    kpiHost.innerHTML = '';
    kpiHost.appendChild(el('div', { class: 'stat-grid' },
      statCard('块数', String(stats.length), `焊缝总长 ${s.totalSeamLength.toFixed(1)} m`),
      statCard('铜水总用量', `${(s.totalPourKg / 1000).toFixed(2)} t`, `含浇冒口 ${(material.gateLoss * 100).toFixed(0)}%`, 'tone-accent'),
      statCard('铸件总重(壳)', `${s.totalShellKg.toFixed(0)} kg`, `外表面积 ${s.totalOuterArea.toFixed(1)} m²`),
      statCard('倒扣块', `${s.undercutBlocks} / ${stats.length}`, `深倒扣块 ${s.deepUndercutBlocks}`, s.deepUndercutBlocks ? 'tone-bad' : 'tone-ok')
    ));
  }

  function renderTable(): void {
    tableHost.innerHTML = '';
    const wrap = el('div', { class: 'table-wrap' });
    const rows = stats.map((s) => {
      const wallInput = el('input', {
        type: 'number', min: '3', max: '60', step: '1', value: String(Math.round(s.wall * 1000)),
        onClick: (e: Event) => e.stopPropagation(),
        onChange: async (e: Event) => {
          const mm = parseFloat((e.target as HTMLInputElement).value);
          if (!Number.isFinite(mm) || mm <= 0) return;
          wallMap[s.blockId] = mm / 1000;
          await store.updateProject({ wallOverrides: { ...wallMap } });
          recompute(); renderKpis();
          const ns = stats.find((x) => x.blockId === s.blockId)!;
          (e.target as HTMLInputElement).value = String(Math.round(ns.wall * 1000));
        }
      }) as HTMLInputElement;
      const tr = el('tr', {
        class: `clickable ${selectedId === s.blockId ? 'selected' : ''}`,
        onClick: () => selectBlock(s.blockId)
      },
        el('td', { style: { fontWeight: 800 } }, s.name),
        el('td', { class: 'tiny' }, `${Math.round(s.size[0] * 1000)}×${Math.round(s.size[1] * 1000)}×${Math.round(s.size[2] * 1000)}`),
        el('td', {}, wallInput),
        el('td', {}, `${(s.pourWeightKg / 1000).toFixed(3)}t`),
        el('td', {}, `${s.shellWeightKg.toFixed(0)}kg`),
        el('td', {}, s.undercutArea > 0.01 ? badge(`${(s.undercutRatio * 100).toFixed(1)}%`, s.deepUndercutArea > 0.01 ? 'bad' : 'warn') : badge('无', 'ok')),
        el('td', {}, overIds.has(s.blockId) ? badge('超限', 'bad') : badge('OK', 'ok')),
        el('td', {}, el('a', {
          class: 'btn btn-sm btn-primary', href: nav.card(project.id, s.blockId),
          onClick: (e: Event) => e.stopPropagation()
        }, '工艺卡'))
      );
      return tr;
    });
    wrap.appendChild(el('table', { class: 'data' },
      el('thead', {}, el('tr', {},
        el('th', {}, '块'), el('th', {}, '尺寸 mm'), el('th', {}, '壁厚 mm'), el('th', {}, '铜水'), el('th', {}, '壳重'), el('th', {}, '倒扣'), el('th', {}, '运输'), el('th', {}, '卡'))),
      el('tbody', {}, ...rows)));
    tableHost.appendChild(wrap);
  }

  function selectBlock(id: number): void {
    selectedId = id;
    const b = cut.blocks.find((x) => x.id === id)!;
    viewer.highlightBlock(id, true);
    viewer.frameBox(b.bbox, [0.5, 0.3, 1], 1.4);
    if (underOn) viewer.setUndercutOverlay(id, flagsMap.get(id));
    renderTable();
  }

  renderKpis();
  renderTable();

  panel.appendChild(el('a', { class: 'btn btn-primary btn-block', href: nav.assembly(project.id), style: { marginTop: 'auto' } }, '下一步：拼装顺序与吊点 →'));

  return () => viewer.dispose();
}
