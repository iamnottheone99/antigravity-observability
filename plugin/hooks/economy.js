import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

export const ECONOMY_STATE_FILE = resolve(tmpdir(), 'ag-obs-economy-state.json');
export const ECONOMY_CONFIG_FILE = resolve(tmpdir(), 'ag-obs-economy-config.json');

export const DEFAULT_ECONOMY_CONFIG = Object.freeze({
  mode: 'auto', // 'auto' | 'always' | 'never'
  thresholdPercent: 20,
  maxLines: 250,
  maxLoopStreak: 3,
  blockUnboundedCommands: true,
  blockBinaryReads: true,
});

/**
 * Read user economy mode configuration or return defaults.
 * @returns {object} Economy configuration.
 */
export function getEconomyConfig() {
  try {
    if (existsSync(ECONOMY_CONFIG_FILE)) {
      const data = JSON.parse(readFileSync(ECONOMY_CONFIG_FILE, 'utf8'));
      return { ...DEFAULT_ECONOMY_CONFIG, ...data };
    }
  } catch {}
  return { ...DEFAULT_ECONOMY_CONFIG };
}

/**
 * Persist updated economy mode configuration.
 * @param {object} updates - Key-value configuration overrides.
 * @returns {object} Complete updated configuration.
 */
export function saveEconomyConfig(updates = {}) {
  const current = getEconomyConfig();
  const merged = { ...current, ...updates };
  try {
    writeFileSync(ECONOMY_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch {}
  return merged;
}

/**
 * Evaluate current economy mode status based on quota metrics and configuration.
 * @returns {object} Economy status including active flag, lowest quota percent, and config.
 */
export function getEconomyState() {
  const config = getEconomyConfig();

  if (config.mode === 'always') {
    return {
      active: true,
      mode: 'always',
      lowestPercent: 0,
      lowestModel: 'Enforced',
      lowestBucketName: 'Manual Override',
      thresholdPercent: config.thresholdPercent,
      config,
    };
  }

  if (config.mode === 'never') {
    return {
      active: false,
      mode: 'never',
      lowestPercent: 100,
      lowestModel: '',
      lowestBucketName: '',
      thresholdPercent: config.thresholdPercent,
      config,
    };
  }

  // mode === 'auto': read state file written by sidecar
  try {
    if (existsSync(ECONOMY_STATE_FILE)) {
      const data = JSON.parse(readFileSync(ECONOMY_STATE_FILE, 'utf8'));
      const lowestPercent = typeof data.lowestPercent === 'number' ? data.lowestPercent : 100;
      const isStale = (Date.now() - (data.updatedAt || 0)) > 300000; // 5 minute TTL
      const active = !isStale && lowestPercent < (config.thresholdPercent || 20);

      return {
        active,
        mode: 'auto',
        lowestPercent,
        lowestModel: data.lowestModel || '',
        lowestBucketName: data.lowestBucketName || '',
        updatedAt: data.updatedAt || 0,
        thresholdPercent: config.thresholdPercent,
        config,
      };
    }
  } catch {}

  return {
    active: false,
    mode: 'auto',
    lowestPercent: 100,
    lowestModel: '',
    lowestBucketName: '',
    updatedAt: 0,
    thresholdPercent: config.thresholdPercent,
    config,
  };
}

/**
 * Update shared economy quota state cache from Language Server quota response.
 * @param {object} quotaData - Parsed quota payload from /api/quota.
 * @returns {object} Updated economy status.
 */
export function updateEconomyState(quotaData) {
  if (!quotaData || quotaData.status === 'unavailable') {
    return getEconomyState();
  }

  let lowestPercent = 100;
  let lowestBucketName = '';
  let lowestModel = '';

  for (const g of quotaData.groups || []) {
    for (const b of g.buckets || []) {
      const pct = b.remainingPercent ?? Math.round((b.remainingFraction || 0) * 100);
      if (pct < lowestPercent) {
        lowestPercent = pct;
        lowestBucketName = b.name || '';
        lowestModel = b.groupName || g.name || '';
      }
    }
  }

  for (const m of quotaData.models || []) {
    const pct = m.remainingPercent ?? Math.round((m.remainingFraction || 0) * 100);
    if (pct < lowestPercent) {
      lowestPercent = pct;
      lowestModel = m.label || m.modelId || '';
    }
  }

  const payload = {
    lowestPercent,
    lowestBucketName,
    lowestModel,
    updatedAt: Date.now(),
  };

  try {
    writeFileSync(ECONOMY_STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch {}

  return getEconomyState();
}

/**
 * Detect commands that perform unbounded shell dumps without limiting or pagination.
 * @param {string} cmd - Terminal command string.
 * @returns {boolean} True if command produces unbounded output.
 */
export function isUnboundedCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return false;
  const trimmed = cmd.trim();

  // If command already has a pipe to a limiter or filter, allow it
  if (/\|\s*(head|tail|grep|findstr|Select-Object|select\s+-first|more|Out-Host)/i.test(trimmed)) {
    return false;
  }

  // PowerShell Get-Content / gc without bounds
  if (/^(Get-Content|gc)\s+[^\s|><]+/i.test(trimmed)) {
    if (/-(TotalCount|Head|Tail|First)\b/i.test(trimmed)) {
      return false;
    }
    return true;
  }

  // Unix cat or type on a single file without pipe
  if (/^(cat|type)\s+[^\s|><]+$/i.test(trimmed)) {
    return true;
  }

  // git log without count limits or oneline
  if (/^git\s+log(\s+--[a-z-]+)*$/i.test(trimmed) && !/(-n\s*\d+|-\d+|--max-count|--oneline)/i.test(trimmed)) {
    return true;
  }

  return false;
}
