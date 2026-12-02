import { el, badge, confirmDialog, toast, ProgressMask } from '../dom';
import { store } from '../../app/store';
import { nav } from '../../app/router';
import { MATERIALS } from '../../core/analysis';
import { ProjectRecord } from '../../app/db';

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function mountProjects(root: HTMLElement): () => void {
  const hero = el('div', { class: 'projects-hero' },
    el('h1', {}, '雕塑放大分块与铸造规划系统'),
    el('p', {}, '面向城市雕塑从泥塑小稿扫描、等比放大、网格切分、运输校核、铸造工艺到拼装顺序的全流程规划。' +
      '自研网格切分保证切后各块闭合、总体积误差 < 0.1%；内置 20 万面程序化人像测试模型。'),
    el('div', { class: 'hero-actions' },
      el('button', {
        class: 'btn btn-accent', onClick: async () => {
          const mask = new ProgressMask('正在创建示范项目…');
          try {
            const p = await store.createProject('八米人像示范项目（20万面测试模型）', 8, 'bronze-tin');
            mask.set(0.4, '正在生成 20 万面人像网格…');
            const r = await store.generateDemoModel();
            mask.set(1, `已生成 ${r.triangleCount.toLocaleString()} 面人像并完成修补`);
            setTimeout(() => mask.close(), 500);
            toast(`测试人像 ${r.triangleCount.toLocaleString()} 面已就绪，请进入「模型导入」查看修补报告`, 'ok', 5200);
            location.hash = nav.import(p.id);
          } catch (e) {
            mask.close();
            toast('演示模型生成失败：' + (e instanceof Error ? e.message : String(e)), 'error', 6000);
          }
        }
      }, '⚡ 一键生成 20 万面人像演示'),
      el('button', {
        class: 'btn', style: { background: 'rgba(255,255,255,.12)', color: '#fff', borderColor: 'rgba(255,255,255,.3)' },
        onClick: () => document.getElementById('new-project-form')?.scrollIntoView({ behavior: 'smooth' })
      }, '＋ 新建空白项目')
    )
  );

  // 新建项目表单
  const nameInput = el('input', { type: 'text', value: `城市雕塑项目 ${new Date().getMonth() + 1}/${new Date().getDate()}`, placeholder: '项目名称' }) as HTMLInputElement;
  const heightInput = el('input', { type: 'number', value: '8', min: '0.5', max: '100', step: '0.1' }) as HTMLInputElement;
  const matSelect = el('select', {}, ...MATERIALS.map((m) => el('option', { value: m.id }, m.name))) as HTMLSelectElement;
  const limX = el('input', { type: 'number', value: '2.4', min: '0.5', step: '0.1' }) as HTMLInputElement;
  const limY = el('input', { type: 'number', value: '3.0', min: '0.5', step: '0.1' }) as HTMLInputElement;
  const limZ = el('input', { type: 'number', value: '2.4', min: '0.5', step: '0.1' }) as HTMLInputElement;

  const form = el('div', { class: 'card card-pad', id: 'new-project-form', style: { margin: '22px 38px 0' } },
    el('div', { class: 'section-title' }, '新建项目（按最终高度与材质建立）'),
    el('div', { style: { display: 'grid', gridTemplateColumns: '2fr 1fr 1.4fr 1fr 1fr 1fr auto', gap: '12px', alignItems: 'end' } },
      el('label', { class: 'field' }, '项目名称', nameInput),
      el('label', { class: 'field' }, '最终高度 (m)', heightInput),
      el('label', { class: 'field' }, '铸造材质', matSelect),
      el('label', { class: 'field' }, '运输宽限 (m)', limX),
      el('label', { class: 'field' }, '运输高限 (m)', limY),
      el('label', { class: 'field' }, '运输深限 (m)', limZ),
      el('button', {
        class: 'btn btn-primary', style: { height: '38px' }, onClick: async () => {
          const name = nameInput.value.trim() || '未命名雕塑项目';
          const h = parseFloat(heightInput.value) || 8;
          const p = await store.createProject(name, h, matSelect.value);
          await store.updateProject({
            limits: { x: parseFloat(limX.value) || 2.4, y: parseFloat(limY.value) || 3, z: parseFloat(limZ.value) || 2.4 }
          });
          toast('项目已创建，请导入模型', 'ok');
          location.hash = nav.import(p.id);
        }
      }, '创建并导入模型')
    ),
    el('div', { class: 'small muted', style: { marginTop: '10px' } },
      '运输限制用于分块尺寸校核（中国公路运输常规单件宽/深 ≤ 2.4m、高 ≤ 3m，可按工装与超限审批调整）。')
  );

  const gridHost = el('div', { class: 'projects-grid' });
  const listWrap = el('div', {}, gridHost);

  function renderList(): void {
    gridHost.innerHTML = '';
    const ps: ProjectRecord[] = store.projects;
    if (ps.length === 0) {
      gridHost.appendChild(el('div', { class: 'empty-state', style: { gridColumn: '1/-1' } },
        el('div', { class: 'big' }, '🏛️'),
        el('div', { style: { fontSize: '16px', fontWeight: '700', color: 'var(--ink-2)', marginBottom: '6px' } }, '还没有项目'),
        el('div', {}, '点击上方「一键生成 20 万面人像演示」快速体验完整流程，或新建空白项目导入 OBJ/STL。')));
      return;
    }
    for (const p of ps) {
      const mat = MATERIALS.find((m) => m.id === p.materialId);
      const errOk = p.volumeError !== null && p.volumeError < 0.001;
      const card = el('div', { class: 'card project-card' },
        el('h3', {},
          el('span', { style: { width: '10px', height: '10px', borderRadius: '50%', background: mat?.color ?? '#b45309', display: 'inline-block' } }),
          el('span', { class: 'grow', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, p.name)),
        el('div', { class: 'project-meta' },
          el('div', {}, '最终高度：', el('b', {}, `${p.finalHeight} m`)),
          el('div', {}, '材质：', el('b', {}, mat?.name.split('（')[0] ?? p.materialId)),
          el('div', {}, '运输限制：', el('b', {}, `${p.limits.x}×${p.limits.y}×${p.limits.z} m`)),
          el('div', {}, '更新：', el('b', {}, fmtDate(p.updatedAt)))
        ),
        p.hasCut
          ? el('div', { class: 'row wrap' },
            badge(`${p.blockCount} 块`, 'info'),
            errOk ? badge(`体积误差 ${(p.volumeError! * 100).toExponential(1)}% ✓`, 'ok') : badge('体积误差超标', 'bad'))
          : badge('尚未分块', 'muted'),
        el('div', { class: 'card-actions' },
          el('a', { class: 'btn btn-primary btn-sm grow', href: p.hasCut ? nav.cut(p.id) : nav.import(p.id) }, p.hasCut ? '继续分块规划 →' : '进入导入 →'),
          el('a', { class: 'btn btn-sm', href: nav.cast(p.id) }, '工艺卡'),
          el('button', {
            class: 'btn btn-sm btn-danger', onClick: async (e: Event) => {
              e.preventDefault();
              if (await confirmDialog('删除项目', `将删除「${p.name}」的模型、切分与工艺数据（IndexedDB），且不可恢复。`, '删除项目')) {
                await store.deleteProject(p.id);
                toast('项目已删除', 'info');
              }
            }
          }, '删除')
        )
      );
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('a,button')) return;
        location.hash = p.hasCut ? nav.cut(p.id) : nav.import(p.id);
      });
      gridHost.appendChild(card);
    }
  }

  root.appendChild(hero);
  root.appendChild(form);
  root.appendChild(listWrap);
  renderList();
  const unsub = store.subscribe(() => renderList());
  return unsub;
}
