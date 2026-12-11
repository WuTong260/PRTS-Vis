/**
 * Shared requestAnimationFrame Loop with automatic visibility, window focus (blur/focus),
 * and adaptive FPS throttling to minimize background GPU/CPU utilization.
 * @module js/mainLoop
 */

let callbacks = [];
let running = false;
let frameId = null;
let windowActive = true;
let minFrameIntervalMs = 0; // 0 = native 60fps; e.g. 41.6ms = 24fps
let lastFrameTime = 0;

export function register(fn) {
  if (!callbacks.includes(fn)) callbacks.push(fn);
  ensureScheduled();
}

export function unregister(fn) {
  const idx = callbacks.indexOf(fn);
  if (idx !== -1) callbacks.splice(idx, 1);
  if (callbacks.length === 0 && frameId) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
}

export function setTargetFps(fps) {
  if (!fps || fps >= 60) {
    minFrameIntervalMs = 0;
  } else {
    minFrameIntervalMs = 1000 / Math.max(1, fps);
  }
}

function canRun() {
  if (!running || callbacks.length === 0 || !windowActive) return false;
  if (typeof document !== 'undefined' && document.hidden) return false;
  return true;
}

function ensureScheduled() {
  if (canRun() && !frameId) {
    lastFrameTime = 0;
    frameId = requestAnimationFrame(tick);
  } else if (!canRun() && frameId) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
}

export function setWindowActive(active) {
  windowActive = Boolean(active);
  ensureScheduled();
}

export function start() {
  if (running) return;
  running = true;
  ensureScheduled();
}

export function stop() {
  running = false;
  if (frameId) {
    cancelAnimationFrame(frameId);
    frameId = null;
  }
}

function tick(timestamp) {
  if (!canRun()) {
    frameId = null;
    return;
  }

  if (minFrameIntervalMs > 0 && lastFrameTime > 0 && (timestamp - lastFrameTime) < minFrameIntervalMs) {
    frameId = requestAnimationFrame(tick);
    return;
  }
  lastFrameTime = timestamp;

  for (let i = 0; i < callbacks.length; i++) {
    callbacks[i](timestamp);
  }
  frameId = requestAnimationFrame(tick);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    ensureScheduled();
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('blur', () => setWindowActive(false));
  window.addEventListener('focus', () => setWindowActive(true));
}
