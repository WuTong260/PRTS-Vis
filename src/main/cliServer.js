/**
 * CLI Server - Authenticated Named Pipe / 0600 Unix Socket server powered by unified AgentEngine
 * Features:
 *  - Per-launch 256-bit local auth token (~/.prts-vis/cli.token, mode 0600)
 *  - Per-connection isolated Session (zero cross-client history/cwd pollution)
 *  - Interactive CLI tool confirmation handshake (confirm_request <-> confirm_response)
 *  - No global process.stdout.write hijacking
 * @module main/cliServer
 */

import net from 'node:net';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { agentEngine, sessionManager } from '../js/agentKernel.js';

const PRTS_DIR = path.join(os.homedir(), '.prts-vis');
export const TOKEN_FILE = path.join(PRTS_DIR, 'cli.token');
export const SOCKET_PATH = process.platform === 'win32'
  ? '\\\\.\\pipe\\prts-cli'
  : path.join(PRTS_DIR, 'prts-cli.sock');

const SERVER_TOKEN = crypto.randomBytes(32).toString('hex');
const VERBOSE = process.env.PRTS_SERVER_VERBOSE === '1';

function logInfo(...args) {
  if (VERBOSE) console.error('[CLI.SERVER]', ...args);
}

function writeTokenFile() {
  if (!fs.existsSync(PRTS_DIR)) {
    fs.mkdirSync(PRTS_DIR, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(TOKEN_FILE, SERVER_TOKEN, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(TOKEN_FILE, 0o600); } catch {}
}

function safeSend(socket, obj) {
  if (socket && socket.writable && !socket.destroyed) {
    socket.write(JSON.stringify(obj) + '\n');
  }
}

function handleConnection(socket) {
  const rl = readline.createInterface({ input: socket, crlfDelay: Infinity });
  const pendingConfirms = new Map();

  const connState = {
    authenticated: false,
    cwd: process.cwd(),
    terminalSize: { cols: 80, rows: 24 },
    sessionId: null,
  };

  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      safeSend(socket, { type: 'error', code: 'BAD_JSON', message: 'Invalid NDJSON frame' });
      return;
    }

    if (msg.type === 'init') {
      handleInit(socket, connState, msg);
      return;
    }

    if (!connState.authenticated) {
      safeSend(socket, { type: 'error', code: 'UNAUTHORIZED', message: 'Authentication required' });
      socket.end();
      return;
    }

    switch (msg.type) {
      case 'execute':
        handleExecute(socket, connState, pendingConfirms, msg);
        break;
      case 'confirm_response': {
        const resolver = pendingConfirms.get(msg.requestId);
        if (resolver) {
          pendingConfirms.delete(msg.requestId);
          resolver({ approved: Boolean(msg.approved), scope: msg.scope || 'once' });
        }
        break;
      }
      case 'interrupt':
        if (connState.sessionId) agentEngine.abort(connState.sessionId);
        safeSend(socket, { type: 'interrupted', message: 'Operation cancelled' });
        break;
      case 'clear':
        if (connState.sessionId) agentEngine.clear(connState.sessionId);
        safeSend(socket, { type: 'cleared' });
        break;
      case 'heartbeat':
        safeSend(socket, { type: 'heartbeat_ack', timestamp: Date.now() });
        break;
      default:
        safeSend(socket, { type: 'error', code: 'UNKNOWN_TYPE', message: `Unknown type: ${msg.type}` });
    }
  });

  socket.on('close', () => {
    for (const resolver of pendingConfirms.values()) {
      resolver({ approved: false, reason: 'Client disconnected' });
    }
    pendingConfirms.clear();
    if (connState.sessionId) {
      agentEngine.abort(connState.sessionId);
    }
  });

  socket.on('error', (err) => {
    logInfo('Socket error:', err.message);
  });
}

function handleInit(socket, connState, msg) {
  const clientToken = typeof msg.token === 'string' ? msg.token : '';
  const validToken =
    clientToken.length === SERVER_TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(clientToken), Buffer.from(SERVER_TOKEN));

  if (!validToken) {
    safeSend(socket, { type: 'error', code: 'AUTH_FAILED', message: 'Invalid CLI authentication token' });
    socket.end();
    return;
  }

  connState.authenticated = true;
  if (msg.cwd) connState.cwd = msg.cwd;
  if (msg.terminalSize) connState.terminalSize = msg.terminalSize;
  connState.sessionId = msg.sessionId || `cli_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  sessionManager.getOrCreate(connState.sessionId, {
    cwd: connState.cwd,
    workspaceRoot: connState.cwd,
  });

  safeSend(socket, {
    type: 'init_ack',
    sessionId: connState.sessionId,
    serverVersion: '1.3.0',
  });
}

async function handleExecute(socket, connState, pendingConfirms, msg) {
  const text = (msg.text || '').trim();
  if (!text) {
    safeSend(socket, { type: 'done', messageId: `msg_${Date.now()}` });
    return;
  }

  const cwd = msg.cwd || connState.cwd;
  const confirmHandler = async (payload) => {
    const requestId = `cf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingConfirms.delete(requestId);
        resolve({ approved: false, reason: 'CLI confirmation timeout' });
      }, 60000);

      pendingConfirms.set(requestId, (decision) => {
        clearTimeout(timer);
        resolve(decision);
      });

      safeSend(socket, {
        type: 'confirm_request',
        requestId,
        toolName: payload.toolName,
        args: payload.args,
        warnings: payload.warnings,
      });
    });
  };

  try {
    await agentEngine.run({
      sessionId: connState.sessionId,
      text,
      context: {
        cwd,
        workspaceRoot: cwd,
        cli: true,
        confirmHandler,
      },
      onEvent: (evt) => {
        if (evt.type === 'text') {
          safeSend(socket, { type: 'chunk', data: evt.data });
        } else if (evt.type === 'tool_start' || evt.type === 'tool_result' || evt.type === 'status' || evt.type === 'compaction') {
          safeSend(socket, { type: 'event', event: evt });
        }
      },
    });

    safeSend(socket, {
      type: 'done',
      messageId: `msg_${Date.now().toString(36)}`,
      context: { cwd, processedAt: Date.now() },
    });
  } catch (e) {
    if (e.name === 'AbortError') {
      safeSend(socket, { type: 'interrupted', message: 'Request cancelled' });
    } else {
      safeSend(socket, { type: 'error', code: 'AGENT_ERROR', message: e.message });
    }
  }
}

export function startServer() {
  writeTokenFile();

  if (process.platform !== 'win32') {
    try { fs.unlinkSync(SOCKET_PATH); } catch {}
  }

  const server = net.createServer(handleConnection);

  server.on('error', (err) => {
    console.error('[CLI.SERVER] Fatal error:', err.message);
    process.exit(1);
  });

  server.listen(SOCKET_PATH, () => {
    if (process.platform !== 'win32') {
      try { fs.chmodSync(SOCKET_PATH, 0o600); } catch {}
    }
    logInfo('Listening on', SOCKET_PATH);
  });

  const shutdown = () => {
    server.close(() => {
      try { if (process.platform !== 'win32') fs.unlinkSync(SOCKET_PATH); } catch {}
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

// Start automatically when executed directly
if (process.argv[1] && path.resolve(process.argv[1]).endsWith('cliServer.js')) {
  startServer();
}
