/**
 * Particle Engine - Pre-rendered offscreen glow sprite, reusable spatial grid,
 * HUD particle budget reduction, and low-power static mode.
 * @module js/particleEngine
 */

import { register, unregister } from './mainLoop.js';

const particles = [];
let canvas, ctx;
let spriteCanvas = null;
let gridCols = 0;
let gridRows = 0;
let grid = [];
const CELL_SIZE = 150;
let prevW = 0;
let prevH = 0;
let hudMode = false;
let lowPowerMode = false;

function createGlowSprite() {
  const size = 64;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  const half = size / 2;
  const grd = octx.createRadialGradient(half, half, 1, half, half, half);
  grd.addColorStop(0, 'rgba(214, 226, 238, 0.36)');
  grd.addColorStop(0.28, 'rgba(180, 202, 220, 0.12)');
  grd.addColorStop(0.6, 'rgba(140, 170, 194, 0.03)');
  grd.addColorStop(1, 'rgba(140, 170, 194, 0)');
  octx.fillStyle = grd;
  octx.fillRect(0, 0, size, size);
  return off;
}

function targetCount(w, h) {
  if (hudMode) {
    return Math.min(55, Math.max(24, Math.round((w * h) / 28000)));
  }
  return Math.min(120, Math.max(40, Math.round((w * h) / 14000)));
}

function createParticle(w, h) {
  return {
    x: Math.random() * w,
    y: Math.random() * h,
    r: 0.7 + Math.random() * 1.6,
    vx: (Math.random() - 0.5) * 0.28,
    vy: (Math.random() - 0.5) * 0.28 - 0.12,
    alpha: 0.28 + Math.random() * 0.45,
    pulse: Math.random() * Math.PI * 2,
    pulseSpeed: 0.005 + Math.random() * 0.018,
  };
}

function allocateGrid(rows, cols) {
  grid = new Array(rows);
  for (let r = 0; r < rows; r++) {
    grid[r] = new Array(cols);
    for (let c = 0; c < cols; c++) {
      grid[r][c] = [];
    }
  }
}

function syncParticlePool(w, h) {
  const count = targetCount(w, h);
  while (particles.length < count) particles.push(createParticle(w, h));
  if (particles.length > count) particles.length = count;
}

function resize() {
  if (!canvas) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (w === prevW && h === prevH) return;

  canvas.width = w;
  canvas.height = h;
  gridCols = Math.ceil(w / CELL_SIZE) + 1;
  gridRows = Math.ceil(h / CELL_SIZE) + 1;
  allocateGrid(gridRows, gridCols);
  syncParticlePool(w, h);

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.x = (p.x / (prevW || w)) * w;
    p.y = (p.y / (prevH || h)) * h;
  }

  prevW = w;
  prevH = h;
}

function populateGrid() {
  for (let r = 0; r < gridRows; r++) {
    for (let c = 0; c < gridCols; c++) {
      grid[r][c].length = 0;
    }
  }
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    const col = Math.floor(p.x / CELL_SIZE);
    const row = Math.floor(p.y / CELL_SIZE);
    if (col >= 0 && col < gridCols && row >= 0 && row < gridRows) {
      grid[row][col].push(i);
    }
  }
}

function drawConnections() {
  const maxDistSq = CELL_SIZE * CELL_SIZE;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.strokeStyle = 'rgba(200, 218, 234, 0.025)';

  for (let r = 0; r < gridRows; r++) {
    for (let c = 0; c < gridCols; c++) {
      const cell = grid[r][c];
      if (cell.length === 0) continue;

      const neighbors = [
        [r, c],
        [r, c + 1],
        [r + 1, c - 1],
        [r + 1, c],
        [r + 1, c + 1],
      ];

      for (let ni = 0; ni < neighbors.length; ni++) {
        const nr = neighbors[ni][0];
        const nc = neighbors[ni][1];
        if (nr < 0 || nr >= gridRows || nc < 0 || nc >= gridCols) continue;
        const other = grid[nr][nc];
        if (other.length === 0) continue;

        for (let a = 0; a < cell.length; a++) {
          const startJ = nr === r && nc === c ? a + 1 : 0;
          const pi = particles[cell[a]];
          for (let b = startJ; b < other.length; b++) {
            const pj = particles[other[b]];
            const dx = pi.x - pj.x;
            const dy = pi.y - pj.y;
            if (dx * dx + dy * dy < maxDistSq) {
              ctx.moveTo(pi.x, pi.y);
              ctx.lineTo(pj.x, pj.y);
            }
          }
        }
      }
    }
  }
  ctx.stroke();
}

function draw() {
  if (!canvas || !ctx || lowPowerMode) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    p.pulse += p.pulseSpeed;
    const flicker = p.alpha * (0.5 + 0.5 * Math.sin(p.pulse));
    const drawSize = p.r * 12;

    ctx.globalAlpha = flicker;
    ctx.drawImage(spriteCanvas, p.x - drawSize / 2, p.y - drawSize / 2, drawSize, drawSize);

    p.x += p.vx;
    p.y += p.vy;

    if (p.x < -10) p.x = canvas.width + 10;
    if (p.x > canvas.width + 10) p.x = -10;
    if (p.y < -10) p.y = canvas.height + 10;
    if (p.y > canvas.height + 10) p.y = -10;
  }

  ctx.globalAlpha = 1;
  populateGrid();
  drawConnections();
}

export function setHudMode(inHud) {
  hudMode = Boolean(inHud);
  if (canvas) {
    syncParticlePool(canvas.width || window.innerWidth, canvas.height || window.innerHeight);
  }
}

export function setLowPowerMode(enabled) {
  lowPowerMode = Boolean(enabled);
  if (!canvas || !ctx) return;
  if (lowPowerMode) {
    unregister(draw);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    canvas.style.display = 'none';
  } else {
    canvas.style.display = '';
    register(draw);
  }
}

export function initParticles(canvasEl) {
  canvas = canvasEl;
  ctx = canvas.getContext('2d');
  spriteCanvas = createGlowSprite();

  prevW = window.innerWidth;
  prevH = window.innerHeight;
  canvas.width = prevW;
  canvas.height = prevH;
  gridCols = Math.ceil(prevW / CELL_SIZE) + 1;
  gridRows = Math.ceil(prevH / CELL_SIZE) + 1;
  allocateGrid(gridRows, gridCols);
  syncParticlePool(prevW, prevH);

  window.addEventListener('resize', resize);
  if (!lowPowerMode) {
    register(draw);
  } else {
    canvas.style.display = 'none';
  }
}
