/**
 * Compact Monochrome Collapsible Tool Execution Card Renderer (v1.4.0)
 * Visualizes multi-step tool calls (params, live status, duration, redacted output) inside chat stream.
 * @module js/ui/toolCardRenderer
 */

export class ToolCardGroup {
  /**
   * @param {HTMLElement} parentEl
   */
  constructor(parentEl) {
    this.container = document.createElement('div');
    this.container.className = 'tool-cards-stack';
    parentEl.appendChild(this.container);
    this.cards = new Map();
  }

  onToolStart({ id, name, args }) {
    const card = document.createElement('div');
    card.className = 'tool-card status-running';

    const header = document.createElement('div');
    header.className = 'tool-card-header';
    header.addEventListener('click', () => card.classList.toggle('expanded'));

    const left = document.createElement('div');
    left.className = 'tool-card-left';

    const dotEl = document.createElement('span');
    dotEl.className = 'tool-dot';

    const nameEl = document.createElement('span');
    nameEl.className = 'tool-name';
    nameEl.textContent = String(name || 'unknown');

    const statusEl = document.createElement('span');
    statusEl.className = 'tool-status running';
    statusEl.textContent = '执行中';

    left.appendChild(dotEl);
    left.appendChild(nameEl);
    left.appendChild(statusEl);

    const metaEl = document.createElement('span');
    metaEl.className = 'tool-meta';
    metaEl.textContent = '详情';

    header.appendChild(left);
    header.appendChild(metaEl);

    const body = document.createElement('div');
    body.className = 'tool-card-body';

    const argsLabel = document.createElement('div');
    argsLabel.textContent = '输入参数';
    const argsPre = document.createElement('pre');
    argsPre.textContent = JSON.stringify(args || {}, null, 2);

    const outLabel = document.createElement('div');
    outLabel.style.marginTop = '8px';
    outLabel.textContent = '返回结果';
    const outPre = document.createElement('pre');
    outPre.textContent = '等待执行...';

    body.appendChild(argsLabel);
    body.appendChild(argsPre);
    body.appendChild(outLabel);
    body.appendChild(outPre);

    card.appendChild(header);
    card.appendChild(body);
    this.container.appendChild(card);

    this.cards.set(id, { card, statusEl, metaEl, outPre });
  }

  onToolConfirmPending({ id }) {
    const entry = this.cards.get(id);
    if (!entry) return;
    entry.statusEl.textContent = '待确认';
  }

  onToolResult({ id, success, denied, data, error, durationMs }) {
    const entry = this.cards.get(id);
    if (!entry) return;

    const statusClass = success ? 'ok' : (denied ? 'denied' : 'error');
    entry.card.classList.remove('status-running');
    entry.card.classList.add(`status-${statusClass}`);
    entry.statusEl.className = `tool-status ${statusClass}`;
    entry.statusEl.textContent = success ? '完成' : (denied ? '已拒绝' : '失败');
    entry.metaEl.textContent = `${durationMs || 0} ms`;

    if (success) {
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      entry.outPre.textContent = text.length > 2400 ? `${text.slice(0, 2400)}\n...[预览已截断]` : text;
    } else {
      entry.outPre.textContent = `[ERROR] ${error || '执行失败'}`;
    }
  }
}
