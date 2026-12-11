/**
 * Append-only Local Audit Logger - Records every tool call and security decision to JSONL
 * @module core/auditLogger
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { redactObject } from './redactor.js';

const AUDIT_DIR = path.join(os.homedir(), '.prts-vis', 'audit-logs');

function getDailyLogPath() {
  const dateStr = new Date().toISOString().slice(0, 10);
  return path.join(AUDIT_DIR, `${dateStr}.jsonl`);
}

/**
 * Append an audit event record to the daily JSONL audit log.
 * Never throws so auditing never breaks primary execution.
 * @param {Object} event
 */
export async function logAuditEvent(event) {
  try {
    await fs.mkdir(AUDIT_DIR, { recursive: true, mode: 0o700 });
    const record = {
      timestamp: new Date().toISOString(),
      ...redactObject(event, { enabled: true }),
    };
    const filePath = getDailyLogPath();
    await fs.appendFile(filePath, JSON.stringify(record) + '\n', { encoding: 'utf-8', mode: 0o600 });
  } catch {
    // Best-effort audit logging
  }
}

/**
 * Read the most recent N audit events from today's log.
 * @param {number} [limit=50]
 * @returns {Promise<Object[]>}
 */
export async function readRecentAuditEvents(limit = 50) {
  try {
    const filePath = getDailyLogPath();
    const raw = await fs.readFile(filePath, 'utf-8');
    const lines = raw.trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}
