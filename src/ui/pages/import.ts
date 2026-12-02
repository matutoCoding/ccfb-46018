import { el, toast, ProgressMask, badge } from '../dom';
import { store } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { loadModelFile, parseOBJ } from '../../core/loaders';
import { meshAABB, triangleCount } from '../../core/mesh';
import { auditEdges } from '../../core/mesh';

export function mountImport(root: HTMLElement, _route: Route): () => void {
  const page = el('div', { class: 'page' });
  const body = el('div', { class: 'page-body' });
  const vpWrap = el('div', { class: 'viewport-wrap' });
  const panel = el('aside', { class: 'panel' });
  body.appendChild(vpWrap);
  body.appendChild(panel);
  page.appendChild(body);
  root.appendChild(page);

  const viewer = new Viewer(vpWrap);
  viewer.setGround(0, 2, 20);

  // 视口工具条
  const toolbar = el('div', { class: 'vp-toolbar' },
    el('button', { class: 'btn btn-sm tool', id: 'tb-frame' }, '🎯 全屏取景'),
    el('button', { class: 'btn btn-sm tool', id: 'tb-wire' }, '🧵 线框'),
    el('button', { class: 'btn btn-sm tool', id: 'tb-rot' }, '🔄 自转')
  );
  vpWrap.appendChild(toolbar);
  const hint = el('div', { class: 'vp-hint' }, '左键旋转 · 右键平移 · 滚轮缩放');
  vpWrap.appendChild(hint);
  const empty = el('div', { class: 'viewport-empty' }, '尚未导入模型<br/>可导入 OBJ/STL，或一键生成 20 万面测试人像');
  vpWrap.appendChild(empty);

  let wire = false, rot = false;
  toolbar.querySelector('#tb-frame')!.addEventListener('click', () => {
    if (store.asset?.sourceMesh) viewer.frameBox(meshAABB(store.asset.sourceMesh));
  });
  toolbar.querySelector('#tb-wire')!.addEventListener('click', (e) => {
    wire = !wire;
    (e.currentTarget as HTMLElement).classList.toggle('active', wire);
    viewer.setSourceWireframe(wire);
  });
  toolbar.querySelector('#tb-rot')!.addEventListener('click', (e) => {
    rot = !rot;
    (e.currentTarget as HTMLElement).classList.toggle('active', rot);
    viewer.setAutoRotate(rot);
  });

  const reportHost = el('div');
  const actionHost = el('div');

  function showAsset(): void {
    const a = store.asset;
    reportHost.innerHTML = '';
    actionHost.innerHTML = '';
    if (!a?.sourceMesh) {
      viewer.setSourceMesh(null);
      empty.style.display = 'grid';
      return;
    }
    empty.style.display = 'none';
    const bb = meshAABB(a.sourceMesh);
    const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
    viewer.setGround(bb.min[1], Math.max(2, diag * 1.6), 24);
    viewer.setSourceMesh(a.sourceMesh, { color: 0xc9a06b, roughness: 0.85 });
    viewer.frameBox(bb);

    const rep = a.repairReport;
    const aud = auditEdges(a.sourceMesh, 1e-6);
    const tc = triangleCount(a.sourceMesh);
    reportHost.appendChild(el('div', { class: 'card card-pad' },
      el('div', { class: 'section-title' }, '自动检查与修补报告',
        el('span', { class: 'spacer' }),
        rep?.orientedOutward ? badge('法线朝外 ✓', 'ok') : badge('定向异常', 'bad')),
      el('div', { class: 'stat-grid', style: { gridTemplateColumns: '1fr 1fr' } },
        stat('三角面', tc.toLocaleString()),
        stat('顶点', (a.sourceMesh.positions.length / 3).toLocaleString()),
        stat('边界边(修补后)', String(rep?.boundaryEdgesAfter ?? aud.boundaryEdges), (rep?.boundaryEdgesAfter ?? aud.boundaryEdges) === 0 ? 'ok' : 'bad'),
        stat('非流形边', String(rep?.nonManifoldEdges ?? aud.nonManifoldEdges), (rep?.nonManifoldEdges ?? aud.nonManifoldEdges) === 0 ? 'ok' : 'warn'),
        stat('焊接顶点', String(rep?.weldedVertices ?? 0)),
        stat('清除退化', String(rep?.removedDegenerate ?? 0))
      ),
      rep?.holesFilled ? el('div', { class: 'warn-list', style: { marginTop: '10px' } }, `已自动补洞 ${rep.holesFilled} 个三角`) : null,
      el('div', { class: 'report-list', style: { marginTop: '10px' } },
        ...(rep?.messages ?? []).map((m) => el('div', { class: 'report-line' }, el('span', { class: 'ico' }, '•'), m))
      ),
      el('div', { class: 'small muted', style: { marginTop: '8px' } },
        `来源：${a.sourceName}（${a.format}）；包围盒尺寸 ${(bb.max[0] - bb.min[0]).toFixed(3)} × ${(bb.max[1] - bb.min[1]).toFixed(3)} × ${(bb.max[2] - bb.min[2]).toFixed(3)} 原始单位`)
    ));

    actionHost.appendChild(el('a', { class: 'btn btn-primary btn-block', href: nav.scale(store.project!.id) }, '下一步：等比放大与校形 →'));
  }

  function stat(label: string, value: string, tone?: 'ok' | 'bad' | 'warn') {
    return el('div', { class: 'stat-card', style: { padding: '8px 10px' } },
      el('div', { class: 'stat-label', style: { fontSize: '11px' } }, label),
      el('div', {
        class: 'stat-value', style: { fontSize: '17px', color: tone === 'ok' ? 'var(--ok)' : tone === 'bad' ? 'var(--bad)' : tone === 'warn' ? 'var(--warn)' : 'var(--ink)' }
      }, value));
  }

  // ---- 面板内容 ----
  const fileInput = el('input', { type: 'file', accept: '.obj,.stl', style: { display: 'none' } }) as HTMLInputElement;
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const mask = new ProgressMask(`正在导入 ${f.name}…`);
    try {
      mask.set(0.2, '解析文件…');
      const loaded = await loadModelFile(f);
      mask.set(0.6, '焊接顶点 / 检查破面 / 法线定向…');
      await new Promise((r) => setTimeout(r, 30));
      const rep = await store.loadImported(loaded, f.name);
      mask.set(1, '修补完成');
      setTimeout(() => mask.close(), 400);
      toast(`导入成功：${triangleCount(store.asset!.sourceMesh!).toLocaleString()} 面；边界边 ${rep.boundaryEdgesAfter}`, rep.boundaryEdgesAfter === 0 ? 'ok' : 'warn', 5000);
      showAsset();
    } catch (e) {
      mask.close();
      toast('导入失败：' + (e instanceof Error ? e.message : String(e)), 'error', 6000);
    } finally {
      fileInput.value = '';
    }
  });

  panel.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '1 · 导入模型'),
    el('div', { class: 'col' },
      el('label', { class: 'btn btn-primary btn-block', style: { cursor: 'pointer' } }, '📂 选择 OBJ / STL 文件', fileInput),
      el('button', {
        class: 'btn btn-accent btn-block', onClick: async () => {
          const mask = new ProgressMask('正在生成二十万面人像…');
          try {
            mask.set(0.3, '参数化构建头部/肩颈/五官（约 20 万面）…');
            const r = await store.generateDemoModel();
            mask.set(1, '修补与法线定向完成');
            setTimeout(() => mask.close(), 400);
            toast(`测试人像已生成：${r.triangleCount.toLocaleString()} 面`, 'ok');
            showAsset();
          } catch (e) { mask.close(); toast('生成失败：' + String(e), 'error'); }
        }
      }, '🧑‍🎨 生成 20 万面测试人像'),
      el('button', {
        class: 'btn btn-block', onClick: async () => {
          const mask = new ProgressMask('加载内置测试 OBJ…');
          try {
            mask.set(0.3, '下载 public/models/portrait-200k.obj (7.2MB)…');
            const resp = await fetch('models/portrait-200k.obj');
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const text = await resp.text();
            mask.set(0.7, '解析 OBJ 并修补…');
            const loaded = parseOBJ(text);
            const rep = await store.loadImported(loaded, 'portrait-200k.obj（内置）');
            mask.set(1, '完成'); setTimeout(() => mask.close(), 400);
            toast(`内置 OBJ 导入成功：${triangleCount(store.asset!.sourceMesh!).toLocaleString()} 面`, 'ok');
            showAsset();
          } catch (e) { mask.close(); toast('内置模型加载失败：' + (e instanceof Error ? e.message : String(e)), 'error', 6000); }
        }
      }, '📦 载入内置 20 万面 OBJ（测导入链路）'),
      el('div', { class: 'field-hint' }, '支持艺术家泥塑扫描导出的 OBJ/STL；导入后自动焊接重复顶点、清除退化面、追踪并补盖破洞、按连通分量统一法线朝外。')
    )
  ));

  panel.appendChild(reportHost);
  panel.appendChild(actionHost);
  panel.appendChild(el('div', { class: 'card card-pad small muted' },
    el('div', { class: 'section-title' }, '说明'),
    '测试人像为程序化参数曲面：高细节头部含眼窝、鼻、唇、颧骨、双耳与泥塑噪声，加肩颈胸连续车削体与底座，共约 21.6 万三角面，' +
    '并附带面部核心区与眼/口/鼻梁关键线元数据，供焊缝避面分析使用。'));

  showAsset();
  const unsub = store.subscribe(() => showAsset());

  return () => { unsub(); viewer.dispose(); };
}
