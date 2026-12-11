#!/usr/bin/env node

/**
 * PRTS-CLI - Tactical ANSI Command-line Client for PRTS-Vis
 * Features:
 *  - Auto-spawns background cliServer daemon if not already running
 *  - Authenticated handshake via ~/.prts-vis/cli.token
 *  - Interactive tool confirmation banner ([y/N/a])
 *  - Tactical ANSI styling with automatic NO_COLOR / non-TTY fallback
 *  - ESC interrupt + clean line-buffered streaming
 * @module bin/prts-cli
 */

import net from 'node:net';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { argv, cwd, stdout, stdin, exit } from 'node:process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRTS_DIR = path.join(os.homedir(), '.prts-vis');
const TOKEN_FILE = path.join(PRTS_DIR, 'cli.token');
const SOCKET_PATH = process.platform === 'win32'
  ? '\\\\.\\pipe\\prts-cli'
  : path.join(PRTS_DIR, 'prts-cli.sock');

const USE_COLOR = Boolean(stdout.isTTY) && !process.env.NO_COLOR;
const c = {
  reset: USE_COLOR ? '\x1b[0m' : '',
  bold: USE_COLOR ? '\x1b[1m' : '',
  dim: USE_COLOR ? '\x1b[2m' : '',
  cyan: USE_COLOR ? '\x1b[36m' : '',
  brightCyan: USE_COLOR ? '\x1b[96m' : '',
  amber: USE_COLOR ? '\x1b[33m' : '',
  red: USE_COLOR ? '\x1b[91m' : '',
  bgRed: USE_COLOR ? '\x1b[41m\x1b[97m' : '',
  green: USE_COLOR ? '\x1b[32m' : '',
  gray: USE_COLOR ? '\x1b[90m' : '',
};

const cliArgs = argv.slice(2);
const isInteractive = cliArgs.length === 0;
const singleCommand = cliArgs.join(' ');

let socket = null;
let rlStdin = null;
let isWaiting = false;
let awaitingConfirm = false;
let spinTimer = null;
let spinIdx = 0;
const SPIN_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function readAuthToken() {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

function startSpinner(label = 'PROCESSING') {
  if (!stdout.isTTY || spinTimer) return;
  isWaiting = true;
  spinIdx = 0;
  spinTimer = setInterval(() => {
    const frame = SPIN_FRAMES[spinIdx++ % SPIN_FRAMES.length];
    stdout.write(`\r${c.cyan}[PRTS]${c.reset} ${c.amber}${frame}${c.reset} ${c.dim}${label}...${c.reset}  `);
  }, 90);
}

function stopSpinner() {
  if (!spinTimer) return;
  clearInterval(spinTimer);
  spinTimer = null;
  if (stdout.isTTY) {
    stdout.write('\r\x1b[2K');
  }
}

function formatTacticalText(chunk) {
  if (!USE_COLOR) return chunk;
  return chunk
    .replace(/\[THREAT\]/g, `${c.bgRed} THREAT ${c.reset}${c.red}`)
    .replace(/\b(CRITICAL)\b/g, `${c.bgRed} $1 ${c.reset}`)
    .replace(/\b(HIGH)\b/g, `${c.red}${c.bold}$1${c.reset}`)
    .replace(/\b(MEDIUM)\b/g, `${c.amber}${c.bold}$1${c.reset}`)
    .replace(/\[DATA_SOURCE: ONLINE\]/g, `${c.brightCyan}[DATA_SOURCE: ONLINE]${c.reset}`);
}

function tryConnectOnce() {
  return new Promise((resolve, reject) => {
    const s = net.connect(SOCKET_PATH, () => resolve(s));
    s.once('error', (err) => {
      s.destroy();
      reject(err);
    });
  });
}

async function connectOrAutoStart() {
  try {
    return await tryConnectOnce();
  } catch {
    // Auto-spawn detached background cliServer daemon
    const serverScript = path.resolve(__dirname, '..', 'src', 'main', 'cliServer.js');
    const child = spawn(process.execPath, [serverScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();

    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        return await tryConnectOnce();
      } catch {}
    }
    throw new Error('Unable to connect to PRTS CLI daemon after auto-start');
  }
}

function handleConfirmRequest(msg) {
  stopSpinner();
  awaitingConfirm = true;
  stdout.write(`\n${c.amber}┌─ [AUTHORIZATION REQUIRED] ───────────────────────────${c.reset}\n`);
  stdout.write(`${c.amber}│${c.reset} Tool : ${c.bold}${c.brightCyan}${msg.toolName}${c.reset}\n`);
  stdout.write(`${c.amber}│${c.reset} Args : ${c.dim}${JSON.stringify(msg.args)}${c.reset}\n`);
  if (Array.isArray(msg.warnings) && msg.warnings.length > 0) {
    stdout.write(`${c.amber}│${c.reset} Risk : ${c.red}${msg.warnings.join(' | ')}${c.reset}\n`);
  }
  stdout.write(`${c.amber}└─ Allow execution? [y=once / a=session / N=deny]: ${c.reset}`);

  const responder = (answer) => {
    awaitingConfirm = false;
    const norm = String(answer || '').trim().toLowerCase();
    const approved = norm === 'y' || norm === 'yes' || norm === 'a' || norm === 'all';
    const scope = norm === 'a' || norm === 'all' ? 'session' : 'once';
    socket.write(JSON.stringify({ type: 'confirm_response', requestId: msg.requestId, approved, scope }) + '\n');
    if (approved) startSpinner(`EXEC ${msg.toolName}`);
  };

  if (rlStdin) {
    rlStdin.question('', responder);
  } else {
    const tmpRl = readline.createInterface({ input: stdin, output: stdout });
    tmpRl.question('', (ans) => {
      tmpRl.close();
      responder(ans);
    });
  }
}

function handleServerEvent(evt) {
  if (!evt) return;
  if (evt.type === 'tool_start') {
    stopSpinner();
    stdout.write(`${c.gray}[TOOL] ▶ ${c.cyan}${evt.name}${c.reset}\n`);
    startSpinner(`TOOL ${evt.name}`);
  } else if (evt.type === 'tool_result') {
    stopSpinner();
    const badge = evt.success
      ? `${c.green}OK${c.reset}`
      : (evt.denied ? `${c.amber}DENIED${c.reset}` : `${c.red}ERR${c.reset}`);
    stdout.write(`${c.gray}[TOOL] ■ ${c.cyan}${evt.name}${c.reset} [${badge}] ${c.dim}${evt.durationMs || 0}ms${c.reset}\n`);
    startSpinner('SYNTHESIZING');
  } else if (evt.type === 'status' || evt.type === 'compaction') {
    stopSpinner();
    stdout.write(`${c.dim}${evt.message}${c.reset}\n`);
  }
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case 'init_ack':
      if (!isInteractive) {
        sendExecute(singleCommand);
      } else {
        promptUser();
      }
      break;

    case 'confirm_request':
      handleConfirmRequest(msg);
      break;

    case 'event':
      handleServerEvent(msg.event);
      break;

    case 'chunk':
      stopSpinner();
      isWaiting = false;
      stdout.write(formatTacticalText(msg.data));
      break;

    case 'done':
      stopSpinner();
      isWaiting = false;
      stdout.write('\n');
      if (isInteractive && rlStdin) {
        promptUser();
      } else {
        socket.end();
        exit(0);
      }
      break;

    case 'error':
      stopSpinner();
      isWaiting = false;
      console.error(`${c.red}[PRTS-ERR] ${msg.message}${c.reset}`);
      if (isInteractive && rlStdin) promptUser();
      else { socket.end(); exit(1); }
      break;

    case 'interrupted':
      stopSpinner();
      isWaiting = false;
      stdout.write(`\n${c.amber}[ABORT] Interrupted.${c.reset}\n`);
      if (isInteractive && rlStdin) promptUser();
      else { socket.end(); exit(130); }
      break;

    default:
      break;
  }
}

function sendExecute(text) {
  startSpinner('ANALYZING');
  socket.write(JSON.stringify({ type: 'execute', text, cwd: cwd() }) + '\n');
}

function promptUser() {
  if (!rlStdin || awaitingConfirm) return;
  rlStdin.question(`${c.cyan}PRTS${c.amber}>${c.reset} `, (answer) => {
    const trimmed = (answer || '').trim();
    if (trimmed === 'exit' || trimmed === 'quit') {
      socket.end();
      exit(0);
    }
    if (trimmed === '/clear') {
      socket.write(JSON.stringify({ type: 'clear' }) + '\n');
      stdout.write(`${c.dim}[SYS] Session memory cleared.${c.reset}\n`);
      promptUser();
      return;
    }
    if (trimmed) sendExecute(trimmed);
    else promptUser();
  });
}

async function main() {
  if (isInteractive) {
    stdout.write(`${c.cyan}${c.bold}PRTS-Vis // TACTICAL CLI v1.3.0${c.reset} ${c.dim}(type "/clear" to reset, "exit" to quit, Ctrl+C to abort)${c.reset}\n`);
  }

  try {
    socket = await connectOrAutoStart();

    const rlSocket = readline.createInterface({ input: socket, crlfDelay: Infinity });
    rlSocket.on('line', (line) => {
      if (!line.trim()) return;
      try {
        handleServerMessage(JSON.parse(line));
      } catch {}
    });

    if (isInteractive) {
      rlStdin = readline.createInterface({ input: stdin, output: stdout, crlfDelay: Infinity });
      rlStdin.on('close', () => {
        if (socket) socket.end();
        exit(0);
      });
    }

    process.on('SIGINT', () => {
      if (isWaiting && socket && socket.writable) {
        stopSpinner();
        socket.write(JSON.stringify({ type: 'interrupt' }) + '\n');
      } else {
        if (socket) socket.end();
        exit(130);
      }
    });

    const token = readAuthToken();
    socket.write(JSON.stringify({
      type: 'init',
      token,
      cwd: cwd(),
      terminalSize: { cols: stdout.columns || 80, rows: stdout.rows || 24 },
      clientVersion: '1.3.0',
    }) + '\n');
  } catch (err) {
    console.error(`${c.red}[PRTS-CLI] Failed to connect: ${err.message}${c.reset}`);
    exit(1);
  }
}

main();
