import './ui/styles.css';
import { store } from './app/store';
import { parseHash, nav, currentPage, Route, PageName } from './app/router';
import { el } from './ui/dom';
import { MATERIALS } from './core/analysis';
import { mountProjects } from './ui/pages/projects';
import { mountImport } from './ui/pages/import';
import { mountScale } from './ui/pages/scale';
import { mountCut } from './ui/pages/cut';
import { mountCast } from './ui/pages/cast';
import { mountAssembly } from './ui/pages/assembly';
import { mountCard } from './ui/pages/card';

type Cleanup = (() => void) | null | void;
let cleanup: Cleanup = null;

const TABS: Array<{ page: PageName; num: number; label: string }> = [
  { page: 'import', num: 1, label: '模型导入' },
  { page: 'scale', num: 2, label: '放大校形' },
  { page: 'cut', num: 3, label: '分块切割' },
  { page: 'cast', num: 4, label: '铸造参数' },
  { page: 'assembly', num: 5, label: '拼装顺序' }
];

function renderTopbar(route: Route): HTMLElement {
  const active = currentPage(route);
  const p = store.project;
  const mat = MATERIALS.find((m) => m.id === p?.materialId);
  const bar = el('header', { class: 'topbar' },
    el('a', { class: 'brand', href: nav.projects() },
      el('span', { class: 'brand-mark' }, '雕塑'),
      el('span', {}, '雕塑分块铸造规划', el('small', {}, 'SCULPTURE · SEGMENT · CASTING PLANNER'))
    )
  );
  if (route.name !== 'projects' && p) {
    const tabs = el('nav', { class: 'nav-tabs' });
    for (const t of TABS) {
      const tab = el('a', {
        class: `nav-tab ${active === t.page ? 'active' : ''}`,
        href: nav[t.page](p.id)
      }, el('span', { class: 'num' }, String(t.num)), t.label);
      tabs.appendChild(tab);
    }
    bar.appendChild(tabs);
    bar.appendChild(el('div', { class: 'topbar-right' },
      el('span', { class: 'project-chip', title: p.name }, el('b', {}, p.name), ` · 最终 ${p.finalHeight}m · ${mat?.name.split('（')[0] ?? ''}`),
      el('a', { class: 'btn btn-sm', href: nav.projects(), style: { color: '#dbe6fa', borderColor: 'rgba(255,255,255,.2)', background: 'rgba(255,255,255,.06)' } }, '项目列表')
    ));
  }
  return bar;
}

async function render(): Promise<void> {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const app = document.getElementById('app')!;
  app.innerHTML = '';
  const route = parseHash(location.hash);

  if (route.name !== 'projects') {
    if (!store.project || store.project.id !== route.id) {
      await store.openProject(route.id);
    }
    if (!store.project) {
      location.hash = nav.projects();
      return;
    }
  }

  app.appendChild(renderTopbar(route));
  const view = el('main', { id: 'view' });
  app.appendChild(view);

  try {
    if (route.name === 'projects') cleanup = mountProjects(view);
    else if (route.name === 'card') cleanup = mountCard(view, route);
    else if (route.page === 'import') cleanup = mountImport(view, route);
    else if (route.page === 'scale') cleanup = mountScale(view, route);
    else if (route.page === 'cut') cleanup = mountCut(view, route);
    else if (route.page === 'cast') cleanup = mountCast(view, route);
    else if (route.page === 'assembly') cleanup = mountAssembly(view, route);
  } catch (err) {
    view.appendChild(el('div', { class: 'page-scroll' },
      el('div', { class: 'card card-pad', style: { color: 'var(--bad)' } }, `页面加载失败：${err instanceof Error ? err.message : String(err)}`)));
    console.error(err);
  }
}

window.addEventListener('hashchange', () => { void render(); });
void store.init().then(() => {
  if (!location.hash) location.hash = '#/';
  void render();
});
