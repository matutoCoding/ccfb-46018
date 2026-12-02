import { el, toast } from '../dom';
import { store } from '../../app/store';
import { nav, Route } from '../../app/router';
import { Viewer } from '../viewer';
import { buildDimensionSvg, downloadSvg, CardProjectInfo } from '../../core/card';
import { blockCastStats, blockSeamSegments, MATERIALS } from '../../core/analysis';
import { downloadText } from '../download';

export function mountCard(root: HTMLElement, route: Extract<Route, { name: 'card' }>): () => void {
  const project = store.project!;
  const cut = store.cut;
  if (!cut) {
    root.appendChild(el('div', { class: 'page-scroll' }, el('div', { class: 'card card-pad empty-state' }, '无切分数据', el('a', { class: 'btn btn-primary', href: nav.cut(project.id) }, '前往分块'))));
    return () => {};
  }
  const block = cut.blocks.find((b) => b.id === route.blockId) ?? cut.blocks[0];
  const material = MATERIALS.find((m) => m.id === project.materialId) ?? MATERIALS[0];
  const stats = blockCastStats(block, { material, wallOverrides: project.wallOverrides, draftDir: project.draftDir });
  const info: CardProjectInfo = {
    projectName: project.name,
    finalHeight: project.finalHeight,
    materialName: material.name,
    createdAt: new Date().toLocaleString('zh-CN'),
    blockName: block.name
  };
  const svg = buildDimensionSvg(block, stats, info);

  const page = el('div', { class: 'card-page' });
  const toolbar = el('div', { class: 'card-toolbar no-print' },
    el('a', { class: 'btn', href: nav.cast(project.id) }, '← 返回铸造参数'),
    el('div', { class: 'grow' }),
    el('button', {
      class: 'btn btn-primary', onClick: () => {
        downloadSvg(svg, `${project.name}-${block.name}-尺寸图工艺卡.svg`);
        toast('SVG 尺寸图已下载', 'ok');
      }
    }, '⬇ 下载 SVG 尺寸图'),
    el('button', {
      class: 'btn', onClick: () => {
        downloadText(svg, `${project.name}-${block.name}-尺寸图.svg`, 'image/svg+xml');
      }
    }, '下载 SVG(文本)'),
    el('button', { class: 'btn btn-accent', onClick: () => window.print() }, '🖨️ 打印工艺卡')
  );
  const sheet = el('div', { class: 'svg-sheet', html: svg });
  page.appendChild(toolbar);
  page.appendChild(sheet);

  // 明细 + 单块 3D
  const detail = el('div', { class: 'card-detail-grid no-print' });
  const kv: Array<[string, string]> = [
    ['块编号', block.name],
    ['外形尺寸', `${Math.round(stats.size[0] * 1000)} × ${Math.round(stats.size[1] * 1000)} × ${Math.round(stats.size[2] * 1000)} mm`],
    ['采用壁厚', `${(stats.wall * 1000).toFixed(0)} mm（${material.name}）`],
    ['外表面积', `${stats.outerArea.toFixed(2)} m²`],
    ['切割盖面面积', `${stats.capArea.toFixed(2)} m²`],
    ['块实体体积', `${stats.solidVolume.toFixed(4)} m³`],
    ['薄壳铜水体积', `${stats.shellVolume.toFixed(4)} m³`],
    ['铜水用量(含浇冒口)', `${stats.pourVolume.toFixed(4)} m³ / ${(stats.pourWeightKg / 1000).toFixed(3)} t`],
    ['铸件壳重', `${stats.shellWeightKg.toFixed(1)} kg`],
    ['实心当量重量(参考)', `${stats.solidEquivWeightKg.toFixed(1)} kg`],
    ['焊缝长度(本块边界)', `${stats.seamLength.toFixed(2)} m`],
    ['倒扣面积', `${stats.undercutArea.toFixed(2)} m²（${(stats.undercutRatio * 100).toFixed(1)}%）`],
    ['深倒扣面积', `${stats.deepUndercutArea.toFixed(2)} m²`],
    ['吊点坐标', stats.liftSuggestions.map((p) => `(${p.map((x) => x.toFixed(2)).join(',')})`).join(' ；')]
  ];
  detail.appendChild(el('div', { class: 'card card-pad' },
    el('div', { class: 'section-title' }, '工艺参数明细'),
    el('div', { class: 'report-list' }, ...kv.map(([k, v]) => el('div', { class: 'report-line' }, el('span', { style: { minWidth: '130px', color: 'var(--ink-3)' } }, k), el('b', { style: { color: 'var(--ink)' } }, v))))
  ));

  const miniWrap = el('div', {},
    el('div', { class: 'section-title', style: { margin: '0 0 8px 4px' } }, `${block.name} 三维预览（含焊缝环）`),
    el('div', { class: 'mini-viewer', id: 'card-mini-viewer' }));
  detail.appendChild(miniWrap);
  page.appendChild(detail);
  root.appendChild(page);

  const miniHost = document.getElementById('card-mini-viewer')!;
  const viewer = new Viewer(miniHost as HTMLElement);
  viewer.setGround(block.bbox.min[1], 6, 24);
  viewer.setBlocks([block], { colorMode: 'palette', selected: block.id });
  viewer.setSeamSegments(blockSeamSegments(block), 0xdc2626);
  viewer.frameBox(block.bbox, [0.5, 0.35, 1], 1.6);

  return () => viewer.dispose();
}
