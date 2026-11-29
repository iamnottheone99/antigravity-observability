#!/usr/bin/env node

/**
 * SessionStart Hook for Agent Observability
 * Injects session notice announcing active observability, telemetry, and loop radar monitoring.
 */

import { getEconomyState } from './economy.js';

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
  await readStdin();

  const economy = getEconomyState();
  let notice =
    'agent-observability active: Live session telemetry, loop detection, and token economics are monitored in real time.';

  if (economy.active) {
    notice += ` NOTE: Token Economy Mode is ACTIVE (Quota at ${economy.lowestPercent}%). Keep file reads bounded (maximum ${economy.config?.maxLines || 250} lines) and avoid unbounded terminal commands to preserve model quota.`;
  }

  const response = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: notice,
        },
      },
    ],
  };

  process.stdout.write(JSON.stringify(response) + '\n');
}

main().catch(() => {
  process.stdout.write(JSON.stringify({}) + '\n');
});
