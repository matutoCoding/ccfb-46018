import { el, toast, sliderRow } from '../dom';
import { store } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { meshAABB } from '../../core/mesh';
import { thickenBrush, snapshotPositions, restorePositions } from '../../core/deform';
import { Vec3 } from '../../core/math3d';

export function mountScale(root: HTMLElement, _route: Route): () => void {
  const project = store.project!;
  const page = el('div', { class: 'page' });
  const body = el('div', { class: 'page-body' });
  const vpWrap = el('div', { class: 'viewport-wrap' });
  const panel = el('aside', { class: 'panel' });
  body.appendChild(vpWrap); body.appendChild(panel); page.appendChild(body); root.appendChild(page);

  const viewer = new Viewer(vpWrap);
  const hint = el('div', { class: 'vp-hint' }, '左键旋转 · 右键平移 · 滚轮缩放；开启加厚笔刷后在模型表面拖动');
  vpWrap.appendChild(hint);
  const toolbar = el('div', { class: 'vp-toolbar' },
    el('button', { class: 'btn btn-sm tool', id: 'f-all' }, '全身'),
    el('button', { class: 'btn btn-sm tool', id: 'f-face' }, '面部特写'),
    el('button', { class: 'btn btn-sm tool', id: 'f-top' }, '俯视'),
    el('button', { class: 'btn btn-sm tool', id: 'wf' }, '线框'),
    el('button', { class: 'btn btn-sm tool', id: 'rot' }, '自转')
  );
  vpWrap.appendChild(toolbar);

  // 状态
  let brushOn = false;
  let brushRadius = 0.18;
  let brushAmount = 0.02;
  let stroking = false;
  const undoStack: Float64Array[] = [];
  let activeMesh = store.asset?.scaledMesh ?? store.asset?.sourceMesh ?? null;
  let isScaled = !!store.asset?.scaledMesh;

  function refreshViewer(): void {
    if (!activeMesh) { viewer.setSourceMesh(null); return; }
    const bb = meshAABB(activeMesh);
    const groundY = isScaled ? bb.min[1] : bb.min[1];
    const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
    viewer.setGround(groundY, Math.max(2, diag * 1.5), 24);
    viewer.setSourceMesh(activeMesh, { color: isScaled ? 0xc9a06b : 0xb9a07a, roughness: 0.85 });
    if (isScaled && store.asset?.zonesScaled.length) viewer.setZones(store.asset.zonesScaled);
    else viewer.setZones([]);
    viewer.frameBox(bb);
  }
  refreshViewer();

  function frameFace(): void {
    const z = store.asset?.zonesScaled.find((z) => z.id === 'face-zone');
    if (z?.center && z.radii) {
      viewer.frameBox({
        min: [z.center[0] - z.radii[0] * 1.4, z.center[1] - z.radii[1] * 1.4, z.center[2] - z.radii[2] * 1.4],
        max: [z.center[0] + z.radii[0] * 1.4, z.center[1] + z.radii[1] * 1.4, z.center[2] + z.radii[2] * 1.4]
      }, [0.25, 0.1, 1], 1.2);
    } else if (activeMesh) viewer.frameBox(meshAABB(activeMesh));
  }

  toolbar.querySelector('#f-all')!.addEventListener('click', () => activeMesh && viewer.frameBox(meshAABB(activeMesh)));
  toolbar.querySelector('#f-face')!.addEventListener('click', frameFace);
  toolbar.querySelector('#f-top')!.addEventListener('click', () => {
    if (activeMesh) viewer.frameBox(meshAABB(activeMesh), [0.001, 1, 0.001], 1.5);
  });
  toolbar.querySelector('#wf')!.addEventListener('click', (e) => {
    const on = (e.currentTarget as HTMLElement).classList.toggle('active');
    viewer.setSourceWireframe(on);
  });
  toolbar.querySelector('#rot')!.addEventListener('click', (e) => {
    const on = (e.currentTarget as HTMLElement).classList.toggle('active');
    viewer.setAutoRotate(on);
  });

  // ---- 笔刷交互 ----
  function brushHit(ev: PointerEvent): Vec3 | null {
    if (!activeMesh) return null;
    const hit = viewer.raycastFromEvent(ev, [viewer.modelGroup]);
    return hit?.point ?? null;
  }
  viewer.canvas.addEventListener('pointermove', (ev) => {
    if (!brushOn) return;
    const p = brushHit(ev);
    viewer.setBrush(p, brushRadius);
    if (stroking && p && activeMesh) {
      thickenBrush(activeMesh, p, brushRadius, brushAmount);
      viewer.syncSourceGeometry(activeMesh);
    }
  });
  viewer.canvas.addEventListener('pointerdown', (ev) => {
    if (!brushOn || ev.button !== 0) return;
    const p = brushHit(ev);
    if (!p || !activeMesh) return;
    stroking = true;
    if (undoStack.length >= 12) undoStack.shift();
    undoStack.push(snapshotPositions(activeMesh));
    thickenBrush(activeMesh, p, brushRadius, brushAmount);
    viewer.syncSourceGeometry(activeMesh);
    (ev.target as HTMLElement).setPointerCapture?.(ev.pointerId);
  });
  const endStroke = (): void => {
    if (!stroking) return;
    stroking = false;
    if (isScaled && activeMesh) store.commitScaledMesh(activeMesh);
    toast(`加厚已应用（撤销栈 ${undoStack.length} 步）`, 'ok', 1800);
  };
  viewer.canvas.addEventListener('pointerup', endStroke);
  viewer.canvas.addEventListener('pointercancel', endStroke);
  viewer.canvas.addEventListener('pointerleave', () => { if (!stroking) viewer.setBrush(null, brushRadius); });

  // ---- 面板 ----
  const heightInput = el('input', { type: 'number', value: String(project.finalHeight), min: '0.5', max: '100', step: '0.1' }) as HTMLInputElement;
  const factorLabel = el('span', { class: 'badge badge-info' }, '—');
  const srcH = (() => {
    const m = store.asset?.sourceMesh; if (!m) return 0;
    const bb = meshAABB(m); return bb.max[1] - bb.min[1];
  })();
  function updateFactor(): void {
    const h = parseFloat(heightInput.value) || 0;
    factorLabel.textContent = srcH > 0 ? `放大系数 ×${(h / srcH).toFixed(2)}（原稿高 ${srcH.toFixed(3)}）` : '无源模型';
  }
  heightInput.addEventListener('input', updateFactor);
  updateFactor();

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '2 · 等比放大校形'),
    el('label', { class: 'field' }, '最终成品高度 (m)', heightInput),
    el('div', { class: 'row', style: { margin: '8px 0' } }, factorLabel),
    el('div', { class: 'row wrap' },
      el('button', {
        class: 'btn btn-primary grow', onClick: async () => {
          const h = parseFloat(heightInput.value) || 8;
          await store.updateProject({ finalHeight: h });
          try {
            const k = store.applyScale();
            activeMesh = store.asset!.scaledMesh;
            isScaled = true;
            undoStack.length = 0;
            refreshViewer();
            toast(`已等比放大 ×${k.toFixed(2)} 至 ${h}m，坐标单位为米`, 'ok');
          } catch (e) { toast('放大失败：' + String(e), 'error'); }
        }
      }, '应用等比放大'),
      el('button', {
        class: 'btn', onClick: () => {
          if (!store.asset?.sourceMesh) return;
          const k = store.applyScale();
          activeMesh = store.asset!.scaledMesh; isScaled = true; undoStack.length = 0;
          refreshViewer(); toast(`已重置为纯净等比放大 ×${k.toFixed(2)}`, 'info');
        }
      }, '重置校形')
    ),
    el('div', { class: 'field-hint', style: { marginTop: '8px' } }, '放大后所有切分、运输、重量计算均在米制坐标下进行；琥珀色线框/线为面部保护区与关键线。')
  ));

  // 细节查看
  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '细节检视'),
    el('div', { class: 'row wrap' },
      el('button', { class: 'btn btn-sm', onClick: () => activeMesh && viewer.frameBox(meshAABB(activeMesh)) }, '全身'),
      el('button', { class: 'btn btn-sm', onClick: frameFace }, '面部特写'),
      el('button', { class: 'btn btn-sm', onClick: () => activeMesh && viewer.frameBox(meshAABB(activeMesh), [0.001, 1, 0.001], 1.5) }, '俯视'),
      el('label', { class: 'check-row' }, el('input', {
        type: 'checkbox', onChange: (e: Event) => { const on = (e.target as HTMLInputElement).checked; viewer.setAutoRotate(on); }
      }), '自动旋转')
    ),
    el('div', { class: 'small muted', style: { marginTop: '8px' } }, '滚轮可深入查看鼻、眼、口、耳等细节；20 万面网格在近景下仍保持清晰。')
  ));

  // 局部加厚
  const brushBtn = el('button', { class: 'btn btn-accent btn-block' }, '🖌️ 开启局部加厚笔刷') as HTMLButtonElement;
  brushBtn.addEventListener('click', () => {
    brushOn = !brushOn;
    brushBtn.classList.toggle('active', brushOn);
    brushBtn.textContent = brushOn ? '关闭笔刷（在模型上拖动加厚）' : '🖌️ 开启局部加厚笔刷';
    viewer.canvas.style.cursor = brushOn ? 'crosshair' : '';
    if (!brushOn) viewer.setBrush(null, brushRadius);
  });
  const undoBtn = el('button', {
    class: 'btn btn-block', onClick: () => {
      const snap = undoStack.pop();
      if (!snap || !activeMesh) { toast('没有可撤销的加厚步骤', 'warn'); return; }
      restorePositions(activeMesh, snap);
      viewer.syncSourceGeometry(activeMesh);
      if (isScaled) store.commitScaledMesh(activeMesh);
      toast('已撤销一步加厚', 'info');
    }
  }, '↩ 撤销上一步加厚');
  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '局部加厚（铸造余量/补肉）'),
    brushBtn,
    el('div', { style: { height: '10px' } }),
    sliderRow({ label: '笔刷半径', min: 0.05, max: 0.6, step: 0.01, value: brushRadius, unit: 'm', onChange: (v) => { brushRadius = v; } }),
    sliderRow({ label: '加厚量', min: 0.005, max: 0.1, step: 0.005, value: brushAmount, unit: 'm', onChange: (v) => { brushAmount = v; } }),
    el('div', { style: { height: '8px' } }),
    undoBtn,
    el('div', { class: 'field-hint', style: { marginTop: '8px' } }, '沿顶点法线平滑位移，模拟泥塑局部补肉或为薄细部预留铸造壁厚；每次落笔自动存撤销快照并写入 IndexedDB。')
  ));

  panel.appendChild(el('a', {
    class: 'btn btn-primary btn-block', href: nav.cut(project.id),
    style: { marginTop: 'auto' }
  }, '下一步：画切割面与分块 →'));

  return () => { viewer.dispose(); };
}
