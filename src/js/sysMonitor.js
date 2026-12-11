/**
 * System Hardware Monitor - Static/Dynamic split + HiDPI Dual-Channel Oscilloscope (CPU & RAM)
 * Zero idle rAF loop & demand-driven telemetry: completely halts IPC polling when collapsed or unfocused.
 * @module js/sysMonitor
 */

let cpuEl, ramEl, gpuEl, tempEl, canvas, ctx, historyEl, peakEl;
const cpuHistory = [];
const ramHistory = [];
const MAX_HISTORY = 50;
let pollTimer = null;
let monitorVisible = false;
let windowActive = true;
let specsLoaded = false;

export function appendSysLog(text, level = 'info') {
  if (!historyEl) return;
  const p = document.createElement('p');
  p.textContent = `[${new Date().toTimeString().slice(0, 8)}] ${text}`;
  if (level === 'warn') p.className = 'evt-warn';
  if (level === 'err') p.className = 'evt-err';
  historyEl.appendChild(p);
  while (historyEl.children.length > 60) {
    historyEl.firstChild.remove();
  }
  historyEl.scrollTop = historyEl.scrollHeight;
}

function formatGigabytes(bytes, decimals = 1) {
  return (bytes / (1024 * 1024 * 1024)).toFixed(decimals);
}

function syncCanvasDpr() {
  if (!canvas) return { w: 0, h: 0 };
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return { w: 0, h: 0 };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(100, Math.round(rect.width));
  const h = Math.max(80, Math.round(rect.height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}

function drawSeries(values, w, h, strokeColor, fillTopColor) {
  if (values.length < 2) return;
  const stepX = w / (MAX_HISTORY - 1);
  const startX = w - (values.length - 1) * stepX;

  ctx.beginPath();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = strokeColor;

  let lastX = startX;
  let lastY = h;
  for (let i = 0; i < values.length; i++) {
    const x = startX + i * stepX;
    const y = h - (values[i] / 100) * (h - 24) - 8;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    lastX = x;
    lastY = y;
  }
  ctx.stroke();

  ctx.lineTo(lastX, h);
  ctx.lineTo(startX, h);
  ctx.closePath();

  const grad = ctx.createLinearGradient(0, 14, 0, h);
  grad.addColorStop(0, fillTopColor);
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.arc(lastX, lastY, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = strokeColor;
  ctx.fill();
}

function drawOscilloscope() {
  if (!monitorVisible || !canvas || !ctx) return;
  const { w, h } = syncCanvasDpr();
  if (w === 0 || h === 0) return;

  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  for (const pct of [25, 50, 75]) {
    const gy = Math.round(h - (pct / 100) * (h - 24) - 8) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const isAmber = document.documentElement.getAttribute('data-theme') === 'babel-amber';
  drawSeries(ramHistory, w, h, isAmber ? 'rgba(223, 127, 62, 0.72)' : 'rgba(217, 155, 56, 0.72)', 'rgba(217, 155, 56, 0.10)');
  drawSeries(cpuHistory, w, h, isAmber ? '#D99B38' : '#22C8DC', isAmber ? 'rgba(217, 155, 56, 0.14)' : 'rgba(34, 200, 220, 0.13)');

  if (peakEl && cpuHistory.length > 0) {
    const peak = Math.max(...cpuHistory);
    peakEl.textContent = `PEAK ${peak}%`;
  }
}

function shouldPoll() {
  return monitorVisible && windowActive && !document.hidden;
}

function syncPollingTimer() {
  if (shouldPoll()) {
    if (!specsLoaded) loadStaticSpecs();
    if (!pollTimer) {
      pollDynamicStats();
      pollTimer = setInterval(pollDynamicStats, 2500);
    }
  } else if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function loadStaticSpecs() {
  if (specsLoaded || !window.prtsAPI?.getStaticSpecs) return;
  specsLoaded = true;
  const specsEl = document.getElementById('sys-specs-matrix');
  try {
    const specs = await window.prtsAPI.getStaticSpecs();
    appendSysLog(`HOST ${specs.hostname} (${specs.platform} ${specs.arch})`);
    appendSysLog('系统硬件遥测已就绪。');

    if (specsEl) {
      const cpuName = specs.cpuModel || 'Unknown';
      const gpuName = specs.gpuName || 'N/A';
      const rows = [
        { label: '[CPU]', val: `${cpuName} (${specs.cores}C)` },
        { label: '[OS]', val: `${specs.platform} ${specs.release}` },
        { label: '[IP]', val: specs.ipAddress },
        { label: '[GPU]', val: gpuName },
        { label: '[ENG]', val: `Node ${specs.nodeVer} / E${specs.electronVer}` },
      ];
      specsEl.innerHTML = '';
      for (const r of rows) {
        const div = document.createElement('div');
        div.className = 'spec-row';
        const l = document.createElement('span');
        l.className = 'spec-label';
        l.textContent = r.label;
        const v = document.createElement('span');
        v.className = 'spec-val';
        v.textContent = r.val;
        v.title = r.val;
        div.appendChild(l);
        div.appendChild(v);
        specsEl.appendChild(div);
      }
    }
  } catch {
    specsLoaded = false;
  }
}

async function pollDynamicStats() {
  if (!shouldPoll() || !window.prtsAPI?.getDynamicStats) return;
  try {
    const stats = await window.prtsAPI.getDynamicStats();
    const usedG = formatGigabytes(stats.usedMem, 1);
    const totalG = Math.round(stats.totalMem / (1024 * 1024 * 1024));
    const tempVal = Math.round(Number(stats.temperature) || 0);

    if (cpuEl) cpuEl.textContent = `CPU ${stats.cpu}%`;
    if (ramEl) {
      ramEl.textContent = `RAM ${usedG}/${totalG}G`;
      ramEl.title = `已用 ${usedG} GB / 总计 ${formatGigabytes(stats.totalMem, 1)} GB (${stats.ramPercent}%)`;
    }
    if (gpuEl) gpuEl.textContent = `GPU ${Math.round(stats.gpu?.utilization || 0)}%`;
    if (tempEl) tempEl.textContent = `TEMP ${tempVal > 0 ? `${tempVal}°C` : '--'}`;

    cpuHistory.push(Math.max(0, Math.min(100, stats.cpu || 0)));
    ramHistory.push(Math.max(0, Math.min(100, stats.ramPercent || 0)));
    if (cpuHistory.length > MAX_HISTORY) cpuHistory.shift();
    if (ramHistory.length > MAX_HISTORY) ramHistory.shift();

    drawOscilloscope();
  } catch {
    if (cpuEl) cpuEl.textContent = 'CPU ERR';
  }
}

export function setMonitorVisible(visible) {
  monitorVisible = Boolean(visible);
  syncPollingTimer();
  if (monitorVisible) {
    setTimeout(drawOscilloscope, 220);
  }
}

export function setMonitorWindowActive(active) {
  windowActive = Boolean(active);
  syncPollingTimer();
}

export function initSysMonitor({ initiallyVisible = false } = {}) {
  if (typeof window === 'undefined' || !window.prtsAPI?.getStaticSpecs) return;

  cpuEl = document.querySelector('.sys-metric.cpu');
  ramEl = document.querySelector('.sys-metric.ram');
  gpuEl = document.querySelector('.sys-metric.gpu');
  tempEl = document.querySelector('.sys-metric.temp');
  canvas = document.getElementById('sys-visualizer');
  ctx = canvas?.getContext('2d');
  historyEl = document.getElementById('sys-history');
  peakEl = document.getElementById('visualizer-peak');

  const panel = document.getElementById('sys-monitor-panel');
  if (panel) {
    panel.classList.remove('hidden');
    panel.classList.toggle('collapsed', !initiallyVisible);
  }

  monitorVisible = Boolean(initiallyVisible);

  window.addEventListener('resize', drawOscilloscope);
  document.addEventListener('visibilitychange', syncPollingTimer);
  window.addEventListener('blur', () => setMonitorWindowActive(false));
  window.addEventListener('focus', () => setMonitorWindowActive(true));

  syncPollingTimer();
}
