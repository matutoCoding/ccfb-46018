// 极简 DOM 构建与通用 UI 工具（无框架）

export type Child = Node | string | null | undefined | false;

export function el<T extends HTMLElement = HTMLElement>(
  tag: string,
  props: Record<string, unknown> = {},
  ...children: Child[]
): T {
  const node = document.createElement(tag) as T;
  for (const [k, val] of Object.entries(props)) {
    if (val === null || val === undefined || val === false) continue;
    if (k === 'class' || k === 'className') node.className = String(val);
    else if (k === 'style' && typeof val === 'object') Object.assign(node.style, val as CSSStyleDeclaration);
    else if (k === 'text') node.textContent = String(val);
    else if (k === 'html') node.innerHTML = String(val);
    else if (k.startsWith('on') && typeof val === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), val as EventListener);
    } else if (k === 'dataset' && typeof val === 'object') {
      Object.assign(node.dataset, val as Record<string, string>);
    } else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'readOnly') {
      if (val) (node as unknown as Record<string, boolean>)[k] = true;
    } else {
      node.setAttribute(k, String(val));
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

export function clear(node: HTMLElement): void {
  node.innerHTML = '';
}

export function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('zh-CN');
}

let toastContainer: HTMLElement | null = null;
export function toast(message: string, kind: 'info' | 'ok' | 'error' | 'warn' = 'info', ms = 3600): void {
  if (!toastContainer) {
    toastContainer = el('div', { class: 'toast-container' });
    document.body.appendChild(toastContainer);
  }
  const t = el('div', { class: `toast toast-${kind}` }, message);
  toastContainer.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

export function confirmDialog(title: string, message: string, okText = '确认删除'): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = el('div', { class: 'modal-overlay' });
    const dialog = el('div', { class: 'modal' },
      el('h3', {}, title),
      el('p', { class: 'modal-msg' }, message),
      el('div', { class: 'modal-actions' },
        el('button', {
          class: 'btn', onClick: () => { overlay.remove(); resolve(false); }
        }, '取消'),
        el('button', {
          class: 'btn btn-danger', onClick: () => { overlay.remove(); resolve(true); }
        }, okText)
      )
    );
    overlay.appendChild(dialog);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) { overlay.remove(); resolve(false); } });
    document.body.appendChild(overlay);
  });
}

/** 带进度条的任务遮罩 */
export class ProgressMask {
  overlay: HTMLElement;
  private bar: HTMLElement;
  private label: HTMLElement;
  constructor(title: string) {
    this.label = el('div', { class: 'progress-label' }, title);
    this.bar = el('div', { class: 'progress-bar-inner', style: { width: '0%' } });
    const barWrap = el('div', { class: 'progress-bar' }, this.bar);
    this.overlay = el('div', { class: 'modal-overlay', style: { zIndex: 100 } },
      el('div', { class: 'modal progress-modal' }, this.label, barWrap,
        el('div', { class: 'progress-hint' }, '大模型计算可能需要数秒…')));
    document.body.appendChild(this.overlay);
  }
  set(p: number, msg?: string): void {
    this.bar.style.width = `${Math.round(p * 100)}%`;
    if (msg) this.label.textContent = msg;
  }
  close(): void { this.overlay.remove(); }
}

/** 滑块行：label + range + 数值 */
export function sliderRow(opts: {
  label: string; min: number; max: number; step: number; value: number; unit?: string;
  onChange: (v: number) => void;
  onInput?: (v: number) => void;
}): HTMLElement {
  const val = el('span', { class: 'slider-value' }, `${opts.value}${opts.unit ?? ''}`);
  const input = el('input', {
    type: 'range', min: String(opts.min), max: String(opts.max), step: String(opts.step), value: String(opts.value),
    class: 'slider',
    onInput: (e: Event) => {
      const v = parseFloat((e.target as HTMLInputElement).value);
      val.textContent = `${v}${opts.unit ?? ''}`;
      opts.onInput?.(v);
    },
    onChange: (e: Event) => opts.onChange(parseFloat((e.target as HTMLInputElement).value))
  }) as HTMLInputElement;
  return el('div', { class: 'slider-row' },
    el('label', {}, opts.label),
    el('div', { class: 'slider-control' }, input, val));
}

export function badge(text: string, kind: 'ok' | 'bad' | 'warn' | 'info' | 'muted' = 'info'): HTMLElement {
  return el('span', { class: `badge badge-${kind}` }, text);
}

export function statCard(label: string, value: string, sub?: string, tone = ''): HTMLElement {
  return el('div', { class: `stat-card ${tone}` },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value' }, value),
    sub ? el('div', { class: 'stat-sub' }, sub) : null);
}
