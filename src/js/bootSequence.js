/**
 * PRTS-Vis v1.4.0 Silky GPU-Composited Zoom-Split Boot Sequence (2.3s)
 * Zero layout thrash: pure CSS compositor transform/opacity transitions,
 * no per-frame width mutations, cold-start settle delay before frame 1.
 * @module js/bootSequence
 */

import { STATES, transition, is } from './stateMachine.js';

let stageEl = null;
let phaseTextEl = null;
let pctEl = null;
let pctTimer = null;
const timers = [];

function clearAll() {
  while (timers.length > 0) {
    clearTimeout(timers.pop());
  }
  if (pctTimer !== null) {
    clearInterval(pctTimer);
    pctTimer = null;
  }
}

function schedule(fn, delayMs) {
  const id = setTimeout(fn, delayMs);
  timers.push(id);
  return id;
}

function removeStage() {
  if (stageEl && stageEl.parentNode) {
    stageEl.remove();
  }
}

function startPctCounter(durationMs) {
  const startAt = performance.now();
  let lastVal = -1;
  pctTimer = setInterval(() => {
    const raw = Math.min(1, Math.max(0, (performance.now() - startAt) / durationMs));
    const eased = 1 - Math.pow(1 - raw, 3);
    const pct = Math.round(eased * 100);
    if (pct !== lastVal && pctEl) {
      lastVal = pct;
      pctEl.textContent = `${String(pct).padStart(3, '0')}%`;
    }
    if (raw >= 1) {
      clearInterval(pctTimer);
      pctTimer = null;
    }
  }, 45);
}

/**
 * Initialize DOM references for the boot stage.
 * @param {{ bootStage?: HTMLElement | null }} refs
 */
export function initBootSequence(refs = {}) {
  stageEl = refs.bootStage || document.getElementById('boot-stage');
  phaseTextEl = document.getElementById('bootPhaseText');
  pctEl = document.getElementById('bootPct');
}

/**
 * Start the 2.3s GPU-composited Zoom-Split boot reveal (auto-enters HUD).
 */
export function startBootSequence() {
  if (!is(STATES.BOOTING)) return;
  if (!stageEl) {
    skipBootSequence();
    return;
  }

  clearAll();

  const reducedMotion = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (reducedMotion) {
    stageEl.classList.add('phase-frame', 'phase-trace', 'phase-ignite', 'phase-brand', 'phase-lock');
    if (pctEl) pctEl.textContent = '100%';
    schedule(() => {
      if (is(STATES.BOOTING)) transition(STATES.LOADING);
      if (is(STATES.LOADING)) transition(STATES.READY);
      if (is(STATES.READY)) transition(STATES.TRANSITIONING);
      stageEl?.classList.add('fade-exit');
      if (is(STATES.TRANSITIONING)) transition(STATES.SYSTEM_ONLINE);
    }, 120);
    schedule(removeStage, 300);
    return;
  }

  // Wait 140ms cold-start settle so initial Chromium font/GPU warmup finishes before frame 1
  schedule(() => {
    stageEl?.classList.add('phase-frame');
  }, 60);

  // T+160ms: Rings lock + white door leaves glide in + pure-CSS scaleX progress starts
  schedule(() => {
    stageEl?.classList.add('phase-trace');
    if (phaseTextEl) phaseTextEl.textContent = '01  INIT SANDBOX KERNEL';
    startPctCounter(1120);
    if (is(STATES.BOOTING)) transition(STATES.LOADING);
  }, 160);

  // T+520ms: Center optical cyan seam & vertical door seam ignite
  schedule(() => {
    stageEl?.classList.add('phase-ignite');
    if (phaseTextEl) phaseTextEl.textContent = '02  VERIFYING 19 AUDIT TOOLS';
  }, 520);

  // T+760ms: Commanding PRTS-Vis wordmark + hairline divider reveal
  schedule(() => {
    stageEl?.classList.add('phase-brand');
  }, 760);

  // T+1320ms: 100% anticipation lock
  schedule(() => {
    stageEl?.classList.add('phase-lock');
    if (pctEl) pctEl.textContent = '100%';
    if (phaseTextEl) phaseTextEl.textContent = '03  SYSTEMS NOMINAL // OPENING';
    if (is(STATES.LOADING)) transition(STATES.READY);
  }, 1320);

  // T+1560ms: Twin white slabs simultaneously zoom & split outward + stepped dark doors open
  schedule(() => {
    if (is(STATES.READY)) transition(STATES.TRANSITIONING);
    stageEl?.classList.add('phase-open');
  }, 1560);

  // T+2260ms: Doors completely clear -> remove boot stage & kick off deferred HUD IPC/particles
  schedule(() => {
    removeStage();
    if (is(STATES.TRANSITIONING)) transition(STATES.SYSTEM_ONLINE);
  }, 2260);
}

/**
 * Immediately cancel timers, remove boot DOM, and advance FSM to SYSTEM_ONLINE.
 */
export function skipBootSequence() {
  clearAll();
  removeStage();

  if (is(STATES.IDLE)) transition(STATES.BOOTING);
  if (is(STATES.BOOTING)) transition(STATES.LOADING);
  if (is(STATES.LOADING)) transition(STATES.READY);
  if (is(STATES.READY)) transition(STATES.TRANSITIONING);
  if (is(STATES.TRANSITIONING)) transition(STATES.SYSTEM_ONLINE);
}
