#!/usr/bin/env node

/**
 * PreToolUse Hook for Agent Observability
 * Active guardrails: Intercepts repetitive tool loops before execution and validates paths/binaries.
 */

import { existsSync, openSync, readFileSync, readSync, closeSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, normalize, resolve, extname } from 'node:path';
import {
  getEconomyState,
  getEconomyConfig,
  saveEconomyConfig,
  updateEconomyState,
  isUnboundedCommand,
  DEFAULT_ECONOMY_CONFIG,
} from './economy.js';

export {
  getEconomyState,
  getEconomyConfig,
  saveEconomyConfig,
  updateEconomyState,
  isUnboundedCommand,
  DEFAULT_ECONOMY_CONFIG,
};

export const RECENT_CALLS_FILE = resolve(tmpdir(), 'antigravity-observability-tool-calls.json');
const LOOP_THRESHOLD = 5;

function getSessionCallsFile(sessionId = 'default') {
  const safeId = String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return resolve(tmpdir(), `ag-obs-calls-${safeId || 'default'}.json`);
}

const KNOWN_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.json', '.yaml', '.yml', '.html', '.htm', '.css', '.scss', '.sass', '.less',
  '.cs', '.py', '.rs', '.go', '.java', '.c', '.cpp', '.h', '.hpp', '.sh', '.bash',
  '.ps1', '.sql', '.axaml', '.xml', '.svg', '.toml', '.ini', '.env', '.gitignore',
]);

const KNOWN_BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tiff',
  '.pdf', '.zip', '.tar', '.gz', '.7z', '.rar', '.wasm',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.db', '.sqlite', '.pb',
]);

export function cleanFilePath(val) {
  if (val === undefined || val === null) return '';
  let str = String(val).trim();
  while (
    (str.startsWith('"') && str.endsWith('"') && str.length >= 2) ||
    (str.startsWith("'") && str.endsWith("'") && str.length >= 2)
  ) {
    str = str.slice(1, -1).trim();
  }
  if (!str) return '';

  if (str.startsWith('file:///')) {
    const after = str.slice(8);
    str = /^[a-zA-Z]:/.test(after) ? after : '/' + after;
  } else if (str.startsWith('file://')) {
    str = str.slice(7);
  }

  try {
    str = decodeURIComponent(str);
  } catch {}

  str = str.replace(/#L\d+(-L\d+)?$/i, '');
  return normalize(str.trim());
}

export function isBinaryBuffer(buf, bytesRead = buf.length) {
  if (!buf || bytesRead <= 0) return false;

  // UTF-16 LE / BE BOM
  if (bytesRead >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    return false;
  }
  // UTF-8 BOM
  if (bytesRead >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return false;
  }
  // PDF magic header (%PDF)
  if (bytesRead >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) {
    return true;
  }

  // Scan first chunk for null bytes
  for (let i = 0; i < bytesRead; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function isBinaryFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const ext = extname(filePath).toLowerCase();
  if (KNOWN_TEXT_EXTENSIONS.has(ext)) return false;
  if (KNOWN_BINARY_EXTENSIONS.has(ext)) return true;

  try {
    if (existsSync(filePath)) {
      const fd = openSync(filePath, 'r');
      const buf = Buffer.alloc(512);
      const bytesRead = readSync(fd, buf, 0, 512, 0);
      closeSync(fd);
      return isBinaryBuffer(buf, bytesRead);
    }
  } catch {}

  return false;
}

function recordAndCheckLoop(toolName, signature, sessionId = 'default') {
  const now = Date.now();
  const filePath = getSessionCallsFile(sessionId);
  let list = [];
  try {
    if (existsSync(filePath)) {
      list = JSON.parse(readFileSync(filePath, 'utf8'));
    }
  } catch {}

  // Filter out expired calls older than 60 seconds to prevent cross-session leakage
  const activeList = (Array.isArray(list) ? list : []).filter((item) => now - (item.time || 0) < 60000);
  activeList.push({ toolName, signature, time: now });

  // Keep last 15 entries for this session
  if (activeList.length > 15) {
    activeList.splice(0, activeList.length - 15);
  }

  try {
    writeFileSync(filePath, JSON.stringify(activeList), 'utf8');
  } catch {}

  // Check trailing streak
  let streak = 0;
  for (let i = activeList.length - 1; i >= 0; i--) {
    if (activeList[i].toolName === toolName && activeList[i].signature === signature) {
      streak++;
    } else {
      break;
    }
  }

  return streak;
}

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      resolve(data);
    });
  });
}

async function main() {
  const rawInput = await readStdin();
  if (!rawInput.trim()) {
    process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(rawInput);
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    return;
  }

  const toolCall = payload.toolCall || {};
  const toolName = toolCall.name || '';
  const simpleToolName = toolName.replace(/^default_api:/, '');
  const args = toolCall.args || {};
  const sessionId = payload.sessionId || payload.conversationId || 'default';

  // 1. Guard against binary file reads
  if (simpleToolName === 'read_file') {
    const rawPath = args.Path || args.path || args.file_path || args.filePath || '';
    const cleanPath = cleanFilePath(rawPath);
    if (cleanPath && isBinaryFile(cleanPath)) {
      process.stdout.write(
        JSON.stringify({
          decision: 'deny',
          reason: `[agent-observability guard] Denied attempt to read binary file: '${cleanPath}'. Reading binary files consumes excessive tokens and corrupts context. Please inspect metadata or use specialized tools.`,
        }) + '\n'
      );
      process.exit(0);
    }
  }

  // 2. Evaluate Token Economy Mode safeguards
  const economyState = getEconomyState();

  if (economyState.active) {
    // 2a. Line-range limit on file reads
    if (simpleToolName === 'read_file') {
      const rawPath = args.Path || args.path || args.file_path || args.filePath || '';
      const cleanPath = cleanFilePath(rawPath);
      const maxLines = economyState.config?.maxLines || 250;
      const startLine = parseInt(args.StartLine || args.start_line || 1, 10);

      const hasEndLine = args.EndLine !== undefined || args.end_line !== undefined;
      const endLine = hasEndLine ? parseInt(args.EndLine ?? args.end_line, 10) : null;

      if (endLine !== null && !isNaN(endLine)) {
        const lineCount = endLine - startLine;
        if (lineCount > maxLines) {
          process.stdout.write(
            JSON.stringify({
              decision: 'deny',
              reason: `[agent-observability economy-mode] Token Economy Mode is ACTIVE (Lowest quota at ${economyState.lowestPercent}%). Requested range (${lineCount} lines) exceeds the economy limit of ${maxLines} lines. Please specify a smaller range or use targeted search to conserve quota.`,
            }) + '\n'
          );
          process.exit(0);
        }
      } else if (cleanPath && existsSync(cleanPath)) {
        try {
          const stat = statSync(cleanPath);
          if (stat.size > 16384) {
            process.stdout.write(
              JSON.stringify({
                decision: 'deny',
                reason: `[agent-observability economy-mode] Token Economy Mode is ACTIVE (Lowest quota at ${economyState.lowestPercent}%). Unbounded read on large file (${Math.round(stat.size / 1024)} KB) without EndLine limit. Please specify StartLine and EndLine (maximum ${maxLines} lines) or use targeted search.`,
              }) + '\n'
            );
            process.exit(0);
          }
        } catch {}
      }
    }

    // 2b. Block unbounded terminal dumps
    if (simpleToolName === 'run_command') {
      const cmd = String(args.CommandLine || args.command || args.cmd || '');
      if (economyState.config?.blockUnboundedCommands && isUnboundedCommand(cmd)) {
        process.stdout.write(
          JSON.stringify({
            decision: 'deny',
            reason: `[agent-observability economy-mode] Token Economy Mode is ACTIVE (Lowest quota at ${economyState.lowestPercent}%). Unbounded terminal output detected in command '${cmd}'. Please pipe through head/select-object or apply output limits to conserve model quota.`,
          }) + '\n'
        );
        process.exit(0);
      }
    }
  }

  // 3. Execution loop detection with fast tripping during economy mode
  const signature = JSON.stringify(args);
  const streak = recordAndCheckLoop(toolName, signature, sessionId);
  const effectiveLoopThreshold = economyState.active
    ? (economyState.config?.maxLoopStreak || 3)
    : LOOP_THRESHOLD;

  if (streak >= effectiveLoopThreshold) {
    const loopPrefix = economyState.active ? 'economy-mode' : 'loop-radar';
    process.stdout.write(
      JSON.stringify({
        decision: 'deny',
        reason: `[agent-observability ${loopPrefix}] Repetitive execution loop detected: '${toolName}' executed ${streak} consecutive times with identical arguments. Please adjust strategy or verify parameters.`,
      }) + '\n'
    );
    process.exit(0);
  }

  process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
}

main().catch(() => {
  process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
});
