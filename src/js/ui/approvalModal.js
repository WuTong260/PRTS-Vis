/**
 * In-HUD Tactical Authorization Modal & AskUserQuestion Modal
 * Replaces jarring native OS dialog with an authentic PRTS authorization overlay.
 * @module js/ui/approvalModal
 */

const TOOL_FRIENDLY_DESCRIPTIONS = {
  bash: 'AI 申请在当前项目目录中执行本地终端命令，请确认命令内容安全且符合预期。',
  write_file: 'AI 申请在工作区中新建或覆盖写入文件，请核对文件路径与内容。',
  file_edit: 'AI 申请局部修改项目中的文件内容，请确认修改范围。',
  notebook_edit: 'AI 申请编辑 Jupyter Notebook 单元格内容。',
  web_fetch: 'AI 申请访问外部网页抓取内容（已启用内网 SSRF 拦截）。',
};

export function initApprovalModals() {
  if (typeof window === 'undefined' || !window.prtsAPI) return;

  // ── Tool Authorization Modal ───────────────────────────────
  const modal = document.getElementById('approval-modal');
  const toolNameEl = document.getElementById('approval-tool-name');
  const descEl = document.getElementById('approval-desc');
  const warningsEl = document.getElementById('approval-warnings');
  const argsEl = document.getElementById('approval-args');
  const timerEl = document.getElementById('approval-timer');
  const btnDeny = document.getElementById('btn-approve-deny');
  const btnOnce = document.getElementById('btn-approve-once');
  const btnSession = document.getElementById('btn-approve-session');

  let activeRequestId = null;
  let countdownInterval = null;

  function finishApproval(decision) {
    if (!activeRequestId) return;
    const reqId = activeRequestId;
    activeRequestId = null;
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
    modal.classList.add('hidden');
    window.prtsAPI.respondToolConfirm(reqId, decision);
  }

  btnDeny?.addEventListener('click', () => finishApproval({ approved: false, reason: 'Operator denied execution' }));
  btnOnce?.addEventListener('click', () => finishApproval({ approved: true, scope: 'once' }));
  btnSession?.addEventListener('click', () => finishApproval({ approved: true, scope: 'session' }));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeRequestId) {
      e.preventDefault();
      finishApproval({ approved: false, reason: 'Operator pressed Escape' });
    }
  });

  window.prtsAPI.onToolConfirmRequest((payload) => {
    activeRequestId = payload.requestId;
    const rawName = String(payload.toolName || 'unknown');
    toolNameEl.textContent = rawName.toUpperCase();
    if (descEl) {
      descEl.textContent = TOOL_FRIENDLY_DESCRIPTIONS[rawName.toLowerCase()]
        || 'AI 申请执行敏感工具操作，请核对下方参数后再决定是否放行。';
    }
    argsEl.textContent = JSON.stringify(payload.args || {}, null, 2);

    if (Array.isArray(payload.warnings) && payload.warnings.length > 0) {
      warningsEl.textContent = payload.warnings.map((w) => `▲ ${w}`).join('\n');
      warningsEl.classList.remove('hidden');
    } else {
      warningsEl.classList.add('hidden');
    }

    let remain = 60;
    timerEl.textContent = `${remain}s`;
    if (countdownInterval) clearInterval(countdownInterval);
    countdownInterval = setInterval(() => {
      remain--;
      timerEl.textContent = `${Math.max(0, remain)}s`;
      if (remain <= 0) {
        finishApproval({ approved: false, reason: 'Authorization timeout' });
      }
    }, 1000);

    modal.classList.remove('hidden');
    btnOnce?.focus();
  });

  // ── AskUserQuestion Modal ──────────────────────────────────
  const askModal = document.getElementById('ask-modal');
  const askContainer = document.getElementById('ask-questions-container');
  const btnAskCancel = document.getElementById('btn-ask-cancel');
  const btnAskSubmit = document.getElementById('btn-ask-submit');

  let activeAskId = null;
  let activeQuestions = [];

  function finishAsk(answers) {
    if (!activeAskId) return;
    const reqId = activeAskId;
    activeAskId = null;
    activeQuestions = [];
    askModal.classList.add('hidden');
    window.prtsAPI.respondAskQuestion(reqId, answers);
  }

  btnAskCancel?.addEventListener('click', () => finishAsk({}));
  btnAskSubmit?.addEventListener('click', () => {
    const answers = {};
    activeQuestions.forEach((q, idx) => {
      const inputs = askContainer.querySelectorAll(`[name="ask_q_${idx}"]:checked`);
      const values = Array.from(inputs).map((el) => el.value);
      answers[q.header || q.question] = q.multi_select ? values : (values[0] || '');
    });
    finishAsk(answers);
  });

  window.prtsAPI.onAskQuestionRequest?.((payload) => {
    activeAskId = payload.requestId;
    activeQuestions = Array.isArray(payload.questions) ? payload.questions : [];
    askContainer.innerHTML = '';

    activeQuestions.forEach((q, idx) => {
      const block = document.createElement('div');
      block.className = 'config-field';

      const label = document.createElement('label');
      label.textContent = `[${q.header || `Q${idx + 1}`}] ${q.question}`;
      block.appendChild(label);

      const inputType = q.multi_select ? 'checkbox' : 'radio';
      (q.options || []).forEach((opt) => {
        const row = document.createElement('label');
        row.className = 'toggle-row';
        const input = document.createElement('input');
        input.type = inputType;
        input.name = `ask_q_${idx}`;
        input.value = opt.label;
        const span = document.createElement('span');
        span.textContent = opt.description ? `${opt.label} — ${opt.description}` : opt.label;
        row.appendChild(span);
        row.appendChild(input);
        block.appendChild(row);
      });

      askContainer.appendChild(block);
    });

    askModal.classList.remove('hidden');
  });
}
