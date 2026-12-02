import { el, toast, badge } from '../dom';
import { store } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { BlockMesh } from '../../core/cutter';
import { Vec3 } from '../../core/math3d';
import { computeAssemblyOrder, suggestLiftPoints } from '../../core/analysis';

export function mountAssembly(root: HTMLElement, _route: Route): () => void {
  const project = store.project!;
  if (!store.cut) {
    root.appendChild(el('div', { class: 'page-scroll' },
      el('div', { class: 'card card-pad empty-state' },
        el('div', { class: 'big' }, '🏗️'),
        el('div', { style: { fontSize: '16px', fontWeight: 700, marginBottom: '8px' } }, '尚未分块'),
        el('div', { class: 'muted', style: { marginBottom: '18px' } }, '拼装顺序基于切分块生成。'),
        el('a', { class: 'btn btn-primary', href: nav.cut(project.id) }, '前往分块切割 →'))));
    return () => {};
  }
  const cut = store.cut;
  const blocksById = new Map<number, BlockMesh>(cut.blocks.map((b) => [b.id, b]));

  let order: number[] = store.assembly?.order?.length === cut.blocks.length
    ? [...store.assembly.order]
    : computeAssemblyOrder(cut.blocks);
  let liftPoints: Record<number, Vec3[]> = {};
  for (const b of cut.blocks) {
    liftPoints[b.id] = store.assembly?.liftPoints?.[b.id]?.map((p) => [...p] as Vec3) ?? suggestLiftPoints(b);
  }
  let selectedId: number = order[0] ?? cut.blocks[0].id;
  let marking = false;
  let playing = false;
  let progress = 0; // 0..1 时间轴
  let raf = 0;
  let lastTs = 0;
  const STAGE_DIST = 2.2;

  const page = el('div', { class: 'page' });
  const body = el('div', { class: 'page-body' });
  const vpWrap = el('div', { class: 'viewport-wrap' });
  const panel = el('aside', { class: 'panel wide' });
  body.appendChild(vpWrap); body.appendChild(panel); page.appendChild(body); root.appendChild(page);

  const viewer = new Viewer(vpWrap);
  const hint = el('div', { class: 'vp-hint', id: 'asm-hint' }, '拼装动画：块按顺序从吊装位归位；点击块或列表可标记吊点');
  vpWrap.appendChild(hint);

  const playBtn = el('button', { class: 'btn btn-accent btn-sm tool', id: 'a-play' }, '▶ 播放拼装') as HTMLButtonElement;
  const markBtn = el('button', { class: 'btn btn-sm tool', id: 'a-mark' }, '📍 标记吊点') as HTMLButtonElement;
  const frameBtn = el('button', { class: 'btn btn-sm tool', id: 'a-frame' }, '🎯 取景');
  const toolbar = el('div', { class: 'vp-toolbar' }, playBtn, markBtn, frameBtn);
  vpWrap.appendChild(toolbar);

  // 底部时间轴浮条
  const scrub = el('input', { type: 'range', min: '0', max: '1000', value: '0', class: 'slider', style: { flex: 1 } }) as HTMLInputElement;
  const timeLabel = el('span', { class: 'slider-value', style: { minWidth: '90px' } }, '组装 0%');
  const timelineBar = el('div', { class: 'timeline', style: { position: 'absolute', left: '12px', right: '12px', bottom: '12px', zIndex: 5, background: 'rgba(255,255,255,.94)', backdropFilter: 'blur(6px)' } },
    el('span', { class: 'small', style: { fontWeight: 700 } }, '拼装进度'), scrub, timeLabel);
  vpWrap.appendChild(timelineBar);

  const bb = (() => {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const b of cut.blocks) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.bbox.min[k]); max[k] = Math.max(max[k], b.bbox.max[k]); }
    return { min, max };
  })();
  const center: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
  viewer.setGround(bb.min[1], 20, 40);
  viewer.setBlocks(cut.blocks, { colorMode: 'palette', selected: selectedId });
  viewer.setSeams(cut.seams, cut.seams.map((_, i) => [0x16a34a, 0xf59e0b, 0xdc2626][i % 3]));
  viewer.frameBox(bb, [0.55, 0.35, 1], 1.5);
  viewer.setLiftPoints(liftPoints[selectedId].map((p, i) => ({ pos: p, label: `吊${i + 1}`, selected: true })));

  frameBtn.addEventListener('click', () => viewer.frameBox(bb));
  markBtn.addEventListener('click', () => {
    marking = !marking;
    markBtn.classList.toggle('active', marking);
    hint.textContent = marking ? '吊点标记模式：点击某块表面即在该位置添加吊点（每块最多 4 个）' : '拼装动画：块按顺序从吊装位归位；点击块或列表可标记吊点';
    viewer.canvas.style.cursor = marking ? 'crosshair' : '';
  });

  // 点击模型：标记吊点或选中块
  viewer.canvas.addEventListener('click', (ev) => {
    const hit = viewer.raycastFromEvent(ev, [viewer.blocksGroup]);
    if (!hit?.blockId) return;
    const id = hit.blockId;
    if (marking) {
      const pts = liftPoints[id] ?? (liftPoints[id] = []);
      if (pts.length >= 4) { toast('每块最多 4 个吊点', 'warn'); return; }
      pts.push(hit.point);
      void persist();
      selectBlock(id, true);
      toast(`${blocksById.get(id)!.name} 已添加吊点 (${hit.point.map((x) => x.toFixed(2)).join(', ')})`, 'ok', 2200);
    } else {
      selectBlock(id, false);
    }
  });

  // ---- 动画 ----
  function applyProgress(p: number): void {
    const N = order.length;
    const span = N + 0.2;
    order.forEach((id, i) => {
      const b = blocksById.get(id)!;
      const local = Math.max(0, Math.min(1, (p * span - i) / 1.2));
      const ease = 1 - Math.pow(1 - local, 3);
      const cx = (b.bbox.min[0] + b.bbox.max[0]) / 2 - center[0];
      const cy = (b.bbox.min[1] + b.bbox.max[1]) / 2 - center[1];
      const cz = (b.bbox.min[2] + b.bbox.max[2]) / 2 - center[2];
      const l = Math.hypot(cx, cy, cz) || 1;
      const k = STAGE_DIST * (1 - ease);
      viewer.setBlockOffset(id, [cx / l * k, cy / l * k * 0.7 + 0.5 * (1 - ease), cz / l * k]);
    });
    scrub.value = String(Math.round(p * 1000));
    timeLabel.textContent = `组装 ${Math.round(p * 100)}%`;
    // 当前正在吊装的块
    const curIdx = Math.min(N - 1, Math.max(0, Math.floor(p * span)));
    const curId = order[curIdx];
    highlightOrderItem(curId);
  }
  function tick(ts: number): void {
    if (!playing) return;
    if (!lastTs) lastTs = ts;
    const dt = (ts - lastTs) / 1000; lastTs = ts;
    progress = Math.min(1, progress + dt / (order.length * 0.7 + 1.4));
    applyProgress(progress);
    if (progress >= 1) { playing = false; playBtn.textContent = '▶ 重播拼装'; cancelAnimationFrame(raf); return; }
    raf = requestAnimationFrame(tick);
  }
  playBtn.addEventListener('click', () => {
    if (playing) { playing = false; playBtn.textContent = '▶ 播放拼装'; cancelAnimationFrame(raf); return; }
    if (progress >= 1) progress = 0;
    playing = true; lastTs = 0;
    playBtn.textContent = '⏸ 暂停';
    raf = requestAnimationFrame(tick);
  });
  scrub.addEventListener('input', () => {
    playing = false; playBtn.textContent = '▶ 播放拼装';
    cancelAnimationFrame(raf);
    progress = parseInt(scrub.value, 10) / 1000;
    applyProgress(progress);
  });

  // ---- 面板：顺序列表 + 吊点 ----
  const orderHost = el('div', { class: 'order-list' });
  const liftHost = el('div', { class: 'lift-point-list' });

  async function persist(): Promise<void> {
    await store.saveAssembly(order, liftPoints, store.assembly?.orderCustom ?? false);
  }

  function selectBlock(id: number, refreshMarkers: boolean): void {
    selectedId = id;
    viewer.highlightBlock(id, true);
    const b = blocksById.get(id)!;
    viewer.frameBox(b.bbox, [0.5, 0.3, 1], 1.4);
    if (refreshMarkers || true) {
      viewer.setLiftPoints((liftPoints[id] ?? []).map((p, i) => ({ pos: p, label: `吊${i + 1}`, selected: true })));
    }
    renderOrder(); renderLift();
  }

  function moveOrder(index: number, dir: -1 | 1): void {
    const j = index + dir;
    if (j < 0 || j >= order.length) return;
    [order[index], order[j]] = [order[j], order[index]];
    void store.saveAssembly(order, liftPoints, true);
    renderOrder();
    toast('拼装顺序已调整并保存', 'info', 1400);
  }

  function renderOrder(): void {
    orderHost.innerHTML = '';
    order.forEach((id, i) => {
      const b = blocksById.get(id)!;
      const item = el('div', { class: `order-item ${id === selectedId ? 'current' : ''}`, dataset: { id: String(id) } },
        el('span', { class: 'order-num' }, String(i + 1)),
        el('div', { class: 'grow' },
          el('div', { style: { fontWeight: 800 } }, b.name),
          el('div', { class: 'tiny muted' }, `${(b.bbox.max[1] - b.bbox.min[1]).toFixed(2)}m 高 · V ${b.volume.toFixed(2)}m³`)),
        el('button', { class: 'btn btn-sm btn-ghost', title: '上移', onClick: (e: Event) => { e.stopPropagation(); moveOrder(i, -1); } }, '↑'),
        el('button', { class: 'btn btn-sm btn-ghost', title: '下移', onClick: (e: Event) => { e.stopPropagation(); moveOrder(i, 1); } }, '↓'));
      item.addEventListener('click', () => selectBlock(id, true));
      orderHost.appendChild(item);
    });
  }
  function highlightOrderItem(id: number): void {
    orderHost.querySelectorAll('.order-item').forEach((n) => {
      n.classList.toggle('current', (n as HTMLElement).dataset.id === String(id) && id !== selectedId ? false : (n as HTMLElement).dataset.id === String(id));
    });
  }

  function renderLift(): void {
    liftHost.innerHTML = '';
    const pts = liftPoints[selectedId] ?? [];
    const b = blocksById.get(selectedId)!;
    liftHost.appendChild(el('div', { class: 'small', style: { fontWeight: 700, marginBottom: '2px' } }, `${b.name} 吊点（${pts.length}）`));
    if (pts.length === 0) liftHost.appendChild(el('div', { class: 'small muted' }, '暂无吊点，点击「标记吊点」后在模型表面添加。'));
    pts.forEach((p, i) => {
      liftHost.appendChild(el('div', { class: 'lift-point-row' },
        el('span', { class: 'lift-dot' }),
        el('span', { class: 'grow tiny', style: { fontVariantNumeric: 'tabular-nums' } }, `吊${i + 1}: (${p.map((x) => x.toFixed(2)).join(', ')}) m`),
        el('button', {
          class: 'btn btn-sm btn-danger', onClick: async () => {
            pts.splice(i, 1);
            await persist();
            viewer.setLiftPoints(pts.map((pp, k) => ({ pos: pp, label: `吊${k + 1}`, selected: true })));
            renderLift();
          }
        }, '删')));
    });
    liftHost.appendChild(el('div', { class: 'row', style: { marginTop: '6px' } },
      el('button', {
        class: 'btn btn-sm grow', onClick: async () => {
          liftPoints[selectedId] = suggestLiftPoints(b);
          await persist();
          viewer.setLiftPoints(liftPoints[selectedId].map((p, i) => ({ pos: p, label: `吊${i + 1}`, selected: true })));
          renderLift(); toast('已恢复为顶部两侧建议吊点', 'ok', 1800);
        }
      }, '恢复建议吊点'),
      el('a', { class: 'btn btn-sm btn-primary', href: nav.card(project.id, selectedId) }, '工艺卡 →')));
  }

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '拼装顺序（自下而上）',
      el('span', { class: 'spacer' }),
      badge(store.assembly?.orderCustom ? '自定义' : '自动排序', store.assembly?.orderCustom ? 'warn' : 'ok')),
    orderHost,
    el('div', { class: 'row', style: { marginTop: '10px' } },
      el('button', {
        class: 'btn btn-sm grow', onClick: async () => {
          order = computeAssemblyOrder(cut.blocks);
          await store.saveAssembly(order, liftPoints, false);
          renderOrder(); applyProgress(progress); toast('已按自下而上 + 方位重新自动排序', 'ok');
        }
      }, '↺ 自动排序'),
      el('a', { class: 'btn btn-sm', href: nav.cast(project.id) }, '返回铸造参数'))));

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '吊点位置'),
    liftHost,
    el('div', { class: 'field-hint', style: { marginTop: '8px' } }, '吊点坐标为项目米制世界坐标，随工艺卡输出；建议布置在块顶部承重区并对称设置。')));

  renderOrder();
  renderLift();
  applyProgress(0);

  return () => { cancelAnimationFrame(raf); viewer.dispose(); };
}
