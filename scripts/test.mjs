import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// Dynamic import of node:sqlite for backwards compatibility with Node.js < 22.5.0
let DatabaseSync = null;
try {
  const sqlite = await import('node:sqlite');
  DatabaseSync = sqlite.DatabaseSync || null;
} catch {}

import {
  calculateCacheHitRate,
  calculateCacheSavings,
  calculateContextSavings,
  cleanFilePath,
  isBinaryBuffer,
  isBinaryFile,
  calculateCost,
  detectRepetitionLoop,
  escapeHtml,
  formatTokens,
  getToolCategory,
  parseTranscript,
  redactSecrets,
  COGNITIVE_PHASES,
  PHASE_METADATA,
  analyzeSessionCognition,
  classifyStepPhase,
  detectSemanticLoop,
  ERROR_CATEGORIES,
  classifyError,
  calculateAgentHealth,
  extractProjectFolder,
} from '../plugin/sidecars/panel/telemetry.mjs';

import {
  initFtsIndex,
  sanitizeFtsQuery,
  indexSessionSteps,
  searchTranscripts,
} from '../plugin/sidecars/panel/fts.mjs';

import {
  getEconomyConfig,
  saveEconomyConfig,
  getEconomyState,
  updateEconomyState,
  isUnboundedCommand,
  DEFAULT_ECONOMY_CONFIG,
} from '../plugin/hooks/economy.js';

import {
  cosineSimilarity,
  computeNgramSimilarity,
  getStepSemanticSignature,
  getEmbeddingEngineStatus,
} from '../plugin/sidecars/panel/classifier.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PLUGIN = join(ROOT, 'plugin');

console.log('[Test Suite] Running Antigravity Observability Test Suite...\n');

let failed = false;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(`    Error: ${err.message}`);
    failed = true;
  }
}

// -----------------------------------------------------------------------------
// 1. Manifest & File Validation
// -----------------------------------------------------------------------------
console.log('[Manifest & Structure Checks]');

runTest('plugin.json is valid and contains expected metadata', () => {
  const data = JSON.parse(readFileSync(join(PLUGIN, 'plugin.json'), 'utf8'));
  assert.equal(data.name, 'agent-observability');
  assert.equal(data.version, '1.5.0');
  assert.ok(data.description && data.description.length > 0);
  assert.equal(data.logo, 'assets/logo.svg');
});

runTest('sidecar.json defines auxiliary pane entrypoint', () => {
  const data = JSON.parse(readFileSync(join(PLUGIN, 'sidecars/panel/sidecar.json'), 'utf8'));
  assert.equal(data.has_web_ui, true);
  assert.equal(data.command, 'node');
  assert.deepEqual(data.args, ['main.mjs']);
  const auxView = data.ui_config?.views?.find(v => v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
  assert.ok(auxView, 'Missing SIDECAR_UI_ENTRYPOINT_AUX_PANE in sidecar.json');
});

runTest('sidecars package.json defines ES module and matches version', () => {
  const data = JSON.parse(readFileSync(join(PLUGIN, 'sidecars/panel/package.json'), 'utf8'));
  assert.equal(data.type, 'module');
  assert.equal(data.version, '1.5.0');
});

runTest('sidecar main.mjs status route matches version 1.5.0', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes("version: '1.5.0'"), 'main.mjs status version is not 1.5.0');
});

runTest('sidecar main.mjs defines transcript cache TTL and expiry pruning', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes('TRANSCRIPT_TTL_MS = 60000'), 'Missing TRANSCRIPT_TTL_MS constant');
  assert.ok(code.includes('now < cached.expiresAt'), 'Missing cache expiry verification check');
  assert.ok(code.includes('transcriptCache.delete(id)'), 'Missing cache pruning logic');
});

runTest('CI workflow restricts GITHUB_TOKEN permissions to read-only', () => {
  const ciYaml = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.ok(/permissions:\s*[\r\n]+\s*contents:\s*read/.test(ciYaml), 'Missing read-only permissions in ci.yml');
});

runTest('sidecar main.mjs injects HTTP security headers and permits IDE iframe embedding', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes("'X-Content-Type-Options': 'nosniff'"), 'Missing X-Content-Type-Options');
  assert.ok(!code.includes("'X-Frame-Options'"), 'X-Frame-Options must not be set as it breaks IDE iframe embedding');
  assert.ok(code.includes("new Response(readLocal('index.html')"), 'index.html not wrapped in Response with headers');
});

runTest('root package.json is valid and declares engines', () => {
  const data = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(data.name, 'antigravity-observability');
  assert.equal(data.version, '1.5.0');
  assert.equal(data.type, 'module');
  assert.ok(data.engines?.node, 'Missing engines.node definition');
});

runTest('sidecar main.mjs defines /api/quota and /api/cache endpoints', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes("app.api('/api/quota'"), 'Missing /api/quota route');
  assert.ok(code.includes("app.api('/api/cache'"), 'Missing /api/cache route');
  assert.ok(code.includes('UUID_REGEX'), 'Missing UUID validation regex');
  assert.ok(code.includes('fetchLanguageServerRpc'), 'Missing fetchLanguageServerRpc helper');
  assert.ok(code.includes('getBrainCacheInfo'), 'Missing getBrainCacheInfo helper');
  assert.ok(code.includes('handleCacheAction'), 'Missing handleCacheAction helper');
});

runTest('HTML layout contains Quota & Cache tab, system pane, and quota snapshot components', () => {
  const html = readFileSync(join(PLUGIN, 'sidecars/panel/index.html'), 'utf8');
  assert.ok(html.includes('id="nav-tab-system"'), 'Missing nav-tab-system button');
  assert.ok(html.includes('id="pane-system"'), 'Missing pane-system tab');
  assert.ok(html.includes('class="quota-snapshot-section"'), 'Missing quota-snapshot-section');
  assert.ok(html.includes('id="quota-bars-grid"'), 'Missing quota-bars-grid');
  assert.ok(html.includes('id="quota-plan-pill"'), 'Missing quota-plan-pill');
  assert.ok(html.includes('id="quota-prompt-credits"'), 'Missing quota-prompt-credits');
  assert.ok(html.includes('id="quota-flow-credits"'), 'Missing quota-flow-credits');
  assert.ok(html.includes('id="val-storage-total"'), 'Missing val-storage-total');
  assert.ok(html.includes('id="val-storage-brain"'), 'Missing val-storage-brain');
  assert.ok(html.includes('id="btn-prune-stale"'), 'Missing btn-prune-stale');
  assert.ok(html.includes('id="cache-tasks-feed"'), 'Missing cache-tasks-feed');
});

runTest('HTML layout contains all 4 tabs, CSP, ARIA roles, and cognitive phase components', () => {
  const html = readFileSync(join(PLUGIN, 'sidecars/panel/index.html'), 'utf8');
  assert.ok(html.includes('id="pane-overview"'), 'Missing pane-overview');
  assert.ok(html.includes('id="pane-traces"'), 'Missing pane-traces');
  assert.ok(html.includes('id="pane-files"'), 'Missing pane-files');
  assert.ok(html.includes('id="pane-steer"'), 'Missing pane-steer');
  assert.ok(html.includes('id="btn-toggle-monitor"'), 'Missing power toggle');
  assert.ok(html.includes('id="btn-refresh"'), 'Missing refresh button');
  assert.ok(html.includes('id="val-context"'), 'Missing Context Window tile value');
  assert.ok(html.includes('id="spectrum-skills"'), 'Missing spectrum-skills container');
  assert.ok(html.includes('id="val-current-phase"'), 'Missing val-current-phase element');
  assert.ok(html.includes('id="cognitive-phase-bar"'), 'Missing cognitive-phase-bar element');
  assert.ok(html.includes('id="cognitive-phase-legend"'), 'Missing cognitive-phase-legend element');
  assert.ok(html.includes('id="val-classifier-engine"'), 'Missing val-classifier-engine element');
  assert.ok(html.includes('id="btn-copy-report"'), 'Missing copy report button');
  assert.ok(html.includes('Content-Security-Policy'), 'Missing Content-Security-Policy meta tag');
  assert.ok(html.includes('id="val-health-score"'), 'Missing val-health-score element');
  assert.ok(html.includes('id="badge-health-grade"'), 'Missing badge-health-grade element');
  assert.ok(html.includes('id="bar-health-fill"'), 'Missing bar-health-fill element');
  assert.ok(html.includes('class="health-scorecard-section"'), 'Missing health-scorecard-section');
  assert.ok(html.includes('class="error-taxonomy-section"'), 'Missing error-taxonomy-section');
  assert.ok(html.includes('id="error-clusters-filter"'), 'Missing error-clusters-filter');
  assert.ok(html.includes('role="tablist"'), 'Missing role="tablist"');
  assert.ok(html.includes('role="tabpanel"'), 'Missing role="tabpanel"');
  assert.ok(html.includes('aria-label="Select conversation to observe"'), 'Missing select aria-label');
  assert.ok(html.includes('aria-label="Type instruction for agent"'), 'Missing steer input aria-label');
});

// -----------------------------------------------------------------------------
// 2. Syntax Verification
// -----------------------------------------------------------------------------
console.log('\n[Syntax Verification]');

function checkJsSyntax(relPath) {
  runTest(`Syntax OK: ${relPath}`, () => {
    execFileSync(process.execPath, ['-c', join(ROOT, relPath)]);
  });
}

checkJsSyntax('plugin/sidecars/panel/main.mjs');
checkJsSyntax('plugin/sidecars/panel/telemetry.mjs');
checkJsSyntax('plugin/sidecars/panel/classifier.mjs');
checkJsSyntax('plugin/sidecars/panel/fts.mjs');
checkJsSyntax('plugin/sidecars/panel/app.js');
checkJsSyntax('plugin/hooks/session-start.js');
checkJsSyntax('plugin/hooks/pre-tool-use.js');
checkJsSyntax('plugin/hooks/economy.js');
checkJsSyntax('scripts/install.mjs');
checkJsSyntax('scripts/test.mjs');
checkJsSyntax('tests/panel.test.js');

// -----------------------------------------------------------------------------
// 3. Telemetry Engine Unit Tests
// -----------------------------------------------------------------------------
console.log('\n[Telemetry Engine Unit Tests]');

runTest('calculateCacheHitRate handles zero and invalid values', () => {
  assert.equal(calculateCacheHitRate(0, 0), '0%');
  assert.equal(calculateCacheHitRate(0, 100), '0%');
  assert.equal(calculateCacheHitRate(-10, 100), '0%');
  assert.equal(calculateCacheHitRate(null, undefined), '0%');
});

runTest('calculateCacheHitRate computes bounded percentage accurately', () => {
  assert.equal(calculateCacheHitRate(50, 100), '50.0%');
  assert.equal(calculateCacheHitRate(1, 3), '33.3%');
  assert.equal(calculateCacheHitRate(8000, 10000), '80.0%');
  assert.equal(calculateCacheHitRate(150, 100), '100.0%'); // clamped
});

runTest('calculateCost handles zero tokens', () => {
  assert.equal(calculateCost(0, 0, 0), '$0.0000');
  assert.equal(calculateCost(), '$0.0000');
});

runTest('calculateCost applies Gemini benchmark pricing formula', () => {
  assert.equal(calculateCost(1000000, 0, 0), '$0.1500');
  assert.equal(calculateCost(0, 1000000, 0), '$0.0375');
  assert.equal(calculateCost(0, 0, 1000000), '$0.6000');
  assert.equal(calculateCost(10000, 20000, 5000), '$0.0053');
});

runTest('calculateCacheSavings computes 75% prompt cache discount savings', () => {
  assert.equal(calculateCacheSavings(0), '$0.0000');
  assert.equal(calculateCacheSavings(1000000), '$0.1125');
  assert.equal(calculateCacheSavings(500000), '$0.0562');
});

runTest('detectRepetitionLoop detects strictly consecutive identical tool calls', () => {
  const calls = [
    { name: 'view_file', signature: 'view_file:foo.txt' },
    { name: 'view_file', signature: 'view_file:foo.txt' },
    { name: 'view_file', signature: 'view_file:foo.txt' },
  ];
  const loop = detectRepetitionLoop(calls, 3);
  assert.ok(loop);
  assert.equal(loop.tool, 'view_file');
  assert.equal(loop.repetitions, 3);
  assert.equal(loop.signature, 'view_file:foo.txt');
});

runTest('detectRepetitionLoop does not trigger false positives on alternating patterns', () => {
  const alternating = [
    { name: 'view_file', signature: 'view_file:foo.txt' },
    { name: 'replace_file_content', signature: 'replace_file_content:foo.txt' },
    { name: 'view_file', signature: 'view_file:foo.txt' },
    { name: 'replace_file_content', signature: 'replace_file_content:foo.txt' },
    { name: 'view_file', signature: 'view_file:foo.txt' },
  ];
  assert.equal(detectRepetitionLoop(alternating, 3), null);
});

runTest('detectRepetitionLoop ignores trailing calls without arguments', () => {
  const emptySig = [
    { name: 'run_command', signature: 'run_command:' },
    { name: 'run_command', signature: 'run_command:' },
    { name: 'run_command', signature: 'run_command:' },
  ];
  assert.equal(detectRepetitionLoop(emptySig, 3), null);
});

runTest('parseTranscript handles empty or malformed input safely', () => {
  const res = parseTranscript('', { conversationId: 'conv-123', activeTitle: 'Test Chat' });
  assert.equal(res.status, 'active');
  assert.equal(res.conversationId, 'conv-123');
  assert.equal(res.activeTitle, 'Test Chat');
  assert.equal(res.totalSteps, 0);
  assert.equal(res.totalTokens, 0);
  assert.equal(res.estimatedCost, '$0.0000');
  assert.equal(res.cacheHitRate, '0%');
  assert.equal(res.errorCount, 0);
  assert.equal(res.currentPhase, 'SYNTHESIS');
  assert.deepEqual(res.filesTouched, []);
  assert.ok(res.healthScorecard, 'Missing healthScorecard in empty session fallback');
  assert.equal(res.healthScorecard.score, 100);
  assert.ok(res.errorTaxonomy, 'Missing errorTaxonomy in empty session fallback');
  assert.deepEqual(res.errorTaxonomy, {});
});

runTest('parseTranscript aggregates token metrics, steps, latencies, and touched files', () => {
  const sampleLog = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-10-10T12:00:00.000Z',
      input_tokens: 100,
      cache_read_tokens: 0,
      output_tokens: 0,
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-10-10T12:00:02.500Z',
      input_tokens: 200,
      cache_read_tokens: 300,
      output_tokens: 50,
      tool_calls: [
        {
          name: 'write_to_file',
          args: { TargetFile: 'c:/project/src/index.js', toolSummary: 'Write file' },
        },
        {
          name: 'run_command',
          args: { CommandLine: 'npm test', toolSummary: 'Run tests' },
        },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      source: 'SYSTEM',
      type: 'TOOL_RESPONSE',
      status: 'ERROR',
      content: 'Process terminated with exit status 1',
      created_at: '2026-10-10T12:00:05.000Z',
      input_tokens: 0,
      output_tokens: 0,
    }),
    'invalid-json-line-to-ignore',
  ].join('\n');

  const report = parseTranscript(sampleLog, { conversationId: 'test-conv' });

  assert.equal(report.totalSteps, 3);
  assert.equal(report.inputTokens, 300);
  assert.equal(report.cacheReadTokens, 300);
  assert.equal(report.totalPromptTokens, 600);
  assert.equal(report.outputTokens, 50);
  assert.equal(report.totalTokens, 650);
  assert.equal(report.cacheHitRate, '50.0%');
  assert.equal(report.cacheSavings, '$0.0000');
  assert.equal(report.latestContextTokens, 500);
  assert.equal(report.contextLoadPercent, '0.1%');
  assert.equal(report.activeModel, 'Unknown');
  assert.equal(report.toolSuccessRate, '50.0%');
  assert.equal(report.avgStepDuration, '2.5s');
  assert.equal(report.errorCount, 1);
  assert.equal(report.failedSteps.length, 1);
  assert.deepEqual(report.filesTouched, ['c:/project/src/index.js']);
  assert.equal(report.toolCounts['write_to_file'], 1);
  assert.equal(report.toolCounts['run_command'], 1);

  // Cognitive fields in report
  assert.ok(report.currentPhase);
  assert.ok(report.phaseDistribution);
  assert.ok(report.cognitiveEngine);

  // Duration checks
  assert.equal(report.recentSteps[2].durationSeconds, 0);
  assert.equal(report.recentSteps[1].durationSeconds, 2.5);
  assert.equal(report.recentSteps[0].durationSeconds, 2.5);
});

runTest('parseTranscript captures rich arguments, tool outputs, thinking, and per-step economics', () => {
  const sampleLog = [
    JSON.stringify({
      step_index: 10,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-10-10T12:00:00.000Z',
      input_tokens: 500,
      cache_read_tokens: 1500,
      output_tokens: 100,
      thinking: 'Need to check git branch first.',
      tool_calls: [
        {
          name: 'run_command',
          args: { CommandLine: 'git status', toolAction: 'Checking git status' },
        },
      ],
    }),
    JSON.stringify({
      step_index: 11,
      source: 'SYSTEM',
      type: 'GENERIC',
      status: 'DONE',
      content: 'On branch main\nnothing to commit',
      created_at: '2026-10-10T12:00:01.000Z',
    }),
  ].join('\n');

  const report = parseTranscript(sampleLog, { conversationId: 'conv-detail' });
  const step = report.recentSteps[1]; // step 10 in reversed array

  assert.equal(step.stepIndex, 10);
  assert.equal(step.thinking, 'Need to check git branch first.');
  assert.equal(step.outputSnippet, 'On branch main\nnothing to commit');
  assert.equal(step.totalStepTokens, 2100);
  assert.equal(step.tools[0].primaryArg, '$ git status');
  assert.equal(step.tools[0].args.CommandLine, 'git status');
  assert.equal(step.tools[0].category, 'shell');
  assert.equal(step.phase, 'VERIFICATION');
});

runTest('parseTranscript detects model settings changes, compactions, and subagents', () => {
  const log = [
    JSON.stringify({
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      content: 'The user changed setting `Model Selection` from None to Gemini 3.8 Flash (High).\n<CONTEXT_SUMMARY>Compacted session</CONTEXT_SUMMARY>',
    }),
    JSON.stringify({
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      input_tokens: 1500,
      cache_read_tokens: 3500,
      output_tokens: 200,
      tool_calls: [
        { name: 'invoke_subagent', args: { TypeName: 'research' } },
        { name: 'call_mcp_tool', args: { ServerName: 'engram' } },
        { name: 'view_file', args: { AbsolutePath: 'c:/Users/test/.gemini/config/skills/graphify/SKILL.md' } },
        { name: 'write_to_file', args: { TargetFile: 'c:/brain/plan.md' } },
      ],
    }),
  ].join('\n');

  const report = parseTranscript(log, { conversationId: 'c1' });
  assert.equal(report.activeModel, 'Gemini 3.8 Flash (High)');
  assert.equal(report.compactionsCount, 1);
  assert.equal(report.subagentCalls, 1);
  assert.equal(report.mcpCalls, 1);
  assert.deepEqual(report.mcpServers, { engram: 1 });
  assert.ok(report.activeSkills.includes('engram'));
  assert.ok(report.activeSkills.includes('graphify'));

  // Empty "from" value in Model Selection change
  const emptyFromLog = JSON.stringify({
    step_index: 0,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    content: 'The user changed setting `Model Selection` from  to Dynamic Test Model (Medium). No need to comment.',
  });
  assert.equal(parseTranscript(emptyFromLog, { conversationId: 'c2' }).activeModel, 'Dynamic Test Model (Medium)');

  // Structured step.model field
  const structuredLog = JSON.stringify({
    step_index: 0,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    model: 'Structured Test Model',
  });
  assert.equal(parseTranscript(structuredLog, { conversationId: 'c3' }).activeModel, 'Structured Test Model');
  assert.equal(report.artifactsCount, 1);
  assert.equal(report.latestContextTokens, 5000);
  assert.equal(report.contextLoadPercent, '0.5%');
  assert.equal(report.cacheSavings, '$0.0004');
});

runTest('parseTranscript ignores CONTEXT_SUMMARY mentions in assistant turns', () => {
  const log = [
    JSON.stringify({
      step_index: 0,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      content: 'Here is a discussion mentioning <CONTEXT_SUMMARY> in normal text.',
    }),
  ].join('\n');
  const report = parseTranscript(log, { conversationId: 'c-compaction' });
  assert.equal(report.compactionsCount, 0);
});

runTest('parseTranscript recognizes modern Antigravity 2.0 tool calls with Path argument', () => {
  const log = [
    JSON.stringify({
      step_index: 0,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        {
          name: 'read_file',
          args: { Path: 'c:/project/index.js', StartLine: 10, EndLine: 50 },
        },
        {
          name: 'edit_file',
          args: { Path: 'c:/project/index.js', Target: 'foo', Replacement: 'bar' },
        },
        {
          name: 'write_file',
          args: { Path: 'c:/brain/spec.md', Content: '# Spec' },
        },
      ],
    }),
  ].join('\n');

  const report = parseTranscript(log, { conversationId: 'c-modern-tools' });
  assert.equal(report.filesTouched.length, 2);
  assert.ok(report.filesTouched.includes('c:/project/index.js'));
  assert.ok(report.filesTouched.includes('c:/brain/spec.md'));
  assert.equal(report.artifactsCount, 1);
  assert.equal(report.toolCounts['read_file'], 1);
  assert.equal(report.toolCounts['edit_file'], 1);
  assert.equal(report.toolCounts['write_file'], 1);

  const step = report.recentSteps[0];
  assert.equal(step.tools[0].primaryArg, 'c:/project/index.js:10-50');
  assert.equal(step.tools[0].category, 'read');
  assert.equal(step.tools[1].primaryArg, 'Edit c:/project/index.js');
  assert.equal(step.tools[1].category, 'file');
  assert.equal(step.tools[2].primaryArg, 'Create c:/brain/spec.md');
  assert.equal(step.tools[2].category, 'file');
});

runTest('redactSecrets sanitizes Bearer tokens, GitHub PATs, and URL credentials', () => {
  assert.equal(
    redactSecrets('Authorization: Bearer ya29.a0AWY7C1234567890abcdef'),
    'Authorization: Bearer [REDACTED]'
  );
  assert.equal(
    redactSecrets('token: ghp_1234567890abcdefghijklmnopqrstuvwxyz'),
    'token: [REDACTED_GH_TOKEN]'
  );
  assert.equal(
    redactSecrets('git clone https://x-access-token:ghs_secret123456789@github.com/repo.git'),
    'git clone https://x-access-token:[REDACTED]@github.com/repo.git'
  );
  assert.equal(
    redactSecrets('apiKey="AIzaSyA1234567890abcdef"'),
    'apiKey="[REDACTED]"'
  );
  assert.equal(
    redactSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0...\n-----END RSA PRIVATE KEY-----'),
    '[REDACTED_PRIVATE_KEY]'
  );
  assert.equal(
    redactSecrets('AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE'),
    'AWS_ACCESS_KEY_ID=[REDACTED_AWS_KEY]'
  );
  assert.equal(
    redactSecrets('xo' + 'xb-123456789012-1234567890123-abcdef1234567890'),
    '[REDACTED_SLACK_TOKEN]'
  );
  assert.equal(
    redactSecrets('jwt: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozG4BfWBq_m_p_z_w'),
    'jwt: [REDACTED_JWT]'
  );
});

runTest('parseTranscript redacts sensitive credentials from tool args and outputs', () => {
  const log = [
    JSON.stringify({
      step_index: 0,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      thinking: 'Connecting with Bearer ya29.a0AWY7C1234567890abcdef',
      tool_calls: [
        {
          name: 'run_command',
          args: { CommandLine: 'curl -H "Authorization: Bearer secret-token-123456789" https://api.example.com' },
        },
      ],
    }),
    JSON.stringify({
      step_index: 1,
      source: 'SYSTEM',
      type: 'TOOL_RESPONSE',
      content: 'Output contains apiKey="AIzaSyA1234567890abcdef" successfully',
    }),
  ].join('\n');

  const report = parseTranscript(log, { conversationId: 'c-secret' });
  assert.ok(!report.recentSteps[0].outputSnippet.includes('AIzaSyA1234567890abcdef'));
  assert.ok(report.recentSteps[0].outputSnippet.includes('[REDACTED]'));
  assert.ok(!report.recentSteps[1].thinking.includes('ya29.a0AWY7C1234567890abcdef'));
  assert.ok(report.recentSteps[1].thinking.includes('[REDACTED]'));
  assert.ok(!report.recentSteps[1].tools[0].primaryArg.includes('secret-token-123456789'));
  assert.ok(report.recentSteps[1].tools[0].primaryArg.includes('[REDACTED]'));
});

runTest('classifyError categorizes all 8 error taxonomy categories accurately', () => {
  // 1. Path not found
  const pathErr1 = classifyError('GetFileAttributesEx c:\\Users\\test\\missing.txt: The system cannot find the path specified.');
  assert.equal(pathErr1.id, ERROR_CATEGORIES.PATH_NOT_FOUND.id);
  assert.equal(pathErr1.summary, 'File not found: missing.txt');

  const pathErr2 = classifyError('ENOENT: no such file or directory, open "c:/project/foo.js"');
  assert.equal(pathErr2.id, ERROR_CATEGORIES.PATH_NOT_FOUND.id);

  // 2. Edit conflict
  const editErr1 = classifyError('target content not found in file chunk 1');
  assert.equal(editErr1.id, ERROR_CATEGORIES.EDIT_CONFLICT.id);

  const editErr2 = classifyError('TargetContent chunk mismatch: Could not successfully apply any edits');
  assert.equal(editErr2.id, ERROR_CATEGORIES.EDIT_CONFLICT.id);

  // 3. MCP Protocol error
  const mcpErr1 = classifyError('{"error": {"code": -32603, "message": "unknown_project"}}', 'call_mcp_tool');
  assert.equal(mcpErr1.id, ERROR_CATEGORIES.MCP_ERROR.id);

  const mcpErr2 = classifyError('Encountered error in tool execution from MCP server');
  assert.equal(mcpErr2.id, ERROR_CATEGORIES.MCP_ERROR.id);

  // 4. Permission error
  const permErr = classifyError('EACCES: permission denied, open /etc/shadow');
  assert.equal(permErr.id, ERROR_CATEGORIES.PERMISSION.id);

  // 5. Validation error
  const valErr = classifyError('invalid tool call: missing required parameter TargetFile');
  assert.equal(valErr.id, ERROR_CATEGORIES.VALIDATION.id);

  // 6. Timeout error
  const timeErr = classifyError('ETIMEDOUT: operation timed out after 30000ms');
  assert.equal(timeErr.id, ERROR_CATEGORIES.TIMEOUT.id);

  // 7. Command failed
  const cmdErr = classifyError('Process terminated with exit status 1', 'run_command');
  assert.equal(cmdErr.id, ERROR_CATEGORIES.COMMAND_FAILED.id);
  assert.equal(cmdErr.summary, 'Process terminated with exit status 1');

  // 8. General runtime fallback
  const runtimeErr = classifyError('TypeError: Cannot read properties of undefined');
  assert.equal(runtimeErr.id, ERROR_CATEGORIES.RUNTIME.id);
});

runTest('calculateAgentHealth computes weighted scorecards, grades, and diagnostics', () => {
  // Baseline clean execution (Optimal A+)
  const cleanHealth = calculateAgentHealth({
    totalSteps: 10,
    toolCounts: { run_command: 5, view_file: 5 },
    failedSteps: [],
  });
  assert.equal(cleanHealth.score, 100);
  assert.equal(cleanHealth.grade, 'Optimal');
  assert.equal(cleanHealth.pillars.toolReliability, 100);
  assert.equal(cleanHealth.pillars.loopRadar, 100);
  assert.equal(cleanHealth.pillars.phaseBalance, 100);
  assert.equal(cleanHealth.pillars.contextEconomy, 100);

  // Tool reliability penalty with recovery credit
  const errHealth = calculateAgentHealth({
    totalSteps: 10,
    toolCounts: { run_command: 8, view_file: 2 },
    failedSteps: [{ content: 'exit status 1' }, { content: 'exit status 1' }],
  });
  // 10 calls, 2 errors, 2 recovered: rawRate = 80, recoveryBonus = 10 -> reliability = 90
  assert.equal(errHealth.pillars.toolReliability, 90);

  // Loop radar penalty on consecutive repetitions
  const loopHealth = calculateAgentHealth({
    loopDetected: { repetitions: 4, tool: 'run_command' },
  });
  // 100 - (4 * 12) = 52
  assert.equal(loopHealth.pillars.loopRadar, 52);

  // Phase imbalance penalty (unverified execution)
  const unverifiedHealth = calculateAgentHealth({
    cognition: {
      phaseDistribution: { execution: 30, verification: 0, exploration: 70 },
    },
  });
  assert.equal(unverifiedHealth.pillars.phaseBalance, 70); // 100 - 30
  assert.ok(unverifiedHealth.deductions.some(d => d.includes('Unverified modifications')));

  // Context economy penalty (compactions and near-capacity load)
  const contextHeavyHealth = calculateAgentHealth({
    compactionsCount: 2,
    latestContextTokens: 900000,
    contextLimit: 1000000, // 90% load
  });
  // compactions: 100 - 30 = 70; load >= 85%: 70 - 25 = 45
  assert.equal(contextHeavyHealth.pillars.contextEconomy, 45);
  assert.ok(contextHeavyHealth.deductions.some(d => d.includes('2 context compactions')));
  assert.ok(contextHeavyHealth.deductions.some(d => d.includes('saturation')));

  // Clamped and degraded grade
  const degradedHealth = calculateAgentHealth({
    toolCounts: { run_command: 5 },
    failedSteps: [1, 2, 3, 4, 5],
    loopDetected: { repetitions: 8 },
    compactionsCount: 4,
  });
  assert.ok(degradedHealth.score < 60);
  assert.equal(degradedHealth.grade, 'Degraded');
});

runTest('parseTranscript embeds health scorecard and error taxonomy clusters', () => {
  const log = [
    JSON.stringify({
      step_index: 0,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'view_file', args: { AbsolutePath: 'missing.txt' } }],
    }),
    JSON.stringify({
      step_index: 1,
      source: 'SYSTEM',
      type: 'TOOL_RESPONSE',
      status: 'ERROR',
      content: 'GetFileAttributesEx c:\\test\\missing.txt: The system cannot find the path specified.',
    }),
    JSON.stringify({
      step_index: 2,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }],
    }),
    JSON.stringify({
      step_index: 3,
      source: 'SYSTEM',
      type: 'TOOL_RESPONSE',
      status: 'ERROR',
      content: 'Process terminated with exit status 1',
    }),
  ].join('\n');

  const report = parseTranscript(log, { conversationId: 'conv-health-taxonomy' });

  // Health Scorecard assertions
  assert.ok(report.healthScorecard);
  assert.ok(typeof report.healthScorecard.score === 'number');
  assert.ok(report.healthScorecard.grade);
  assert.ok(report.healthScorecard.pillars);
  assert.ok(report.healthScorecard.pillars.toolReliability >= 0);
  assert.ok(report.healthScorecard.pillars.loopRadar >= 0);
  assert.ok(report.healthScorecard.pillars.phaseBalance >= 0);
  assert.ok(report.healthScorecard.pillars.contextEconomy >= 0);

  // Error Taxonomy assertions
  assert.ok(report.errorTaxonomy);
  assert.equal(report.errorCount, 2);
  assert.equal(report.errorTaxonomy.path_not_found.count, 1);
  assert.equal(report.errorTaxonomy.command_failed.count, 1);
  assert.equal(report.failedSteps[0].errorTaxonomy.id, 'command_failed');
  assert.equal(report.failedSteps[1].errorTaxonomy.id, 'path_not_found');
});

// -----------------------------------------------------------------------------
// 4. Cognitive Classifier & Semantic Loop Unit Tests
// -----------------------------------------------------------------------------
console.log('\n[Cognitive Classifier & Semantic Loop Tests]');

runTest('cosineSimilarity computes normalized vector dot-products accurately', () => {
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0, 0]), 1.0);
  assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity(null, undefined), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0); // length mismatch

  const vA = [0.5, 0.5, 0.5, 0.5];
  const vB = [0.5, 0.5, 0.5, 0.5];
  assert.equal(cosineSimilarity(vA, vB).toFixed(4), '1.0000');
});

runTest('computeNgramSimilarity matches strings and slices proportionally', () => {
  assert.equal(computeNgramSimilarity('identical text', 'identical text'), 1.0);
  assert.equal(computeNgramSimilarity('', 'test'), 0);
  assert.equal(computeNgramSimilarity('apple banana', 'xyz 1234'), 0);

  const slice1 = 'view_file c:/project/telemetry.mjs:1-50 Reading telemetry';
  const slice2 = 'view_file c:/project/telemetry.mjs:51-100 Reading telemetry';
  const sim = computeNgramSimilarity(slice1, slice2, 3);
  assert.ok(sim > 0.80, `Expected similarity > 0.80 for slices, got ${sim}`);
});

runTest('classifyStepPhase categorizes each cognitive phase accurately', () => {
  // Exploration
  const exploreStep = {
    tools: [{ name: 'view_file', primaryArg: 'src/main.js' }],
  };
  assert.equal(classifyStepPhase(exploreStep).phase, COGNITIVE_PHASES.EXPLORATION);

  const readFileStep = {
    tools: [{ name: 'read_file', primaryArg: 'src/main.js' }],
  };
  assert.equal(classifyStepPhase(readFileStep).phase, COGNITIVE_PHASES.EXPLORATION);

  // Execution
  const editStep = {
    tools: [{ name: 'replace_file_content', primaryArg: 'src/main.js' }],
  };
  assert.equal(classifyStepPhase(editStep).phase, COGNITIVE_PHASES.EXECUTION);

  const editFileStep = {
    tools: [{ name: 'edit_file', primaryArg: 'Edit src/main.js' }],
  };
  assert.equal(classifyStepPhase(editFileStep).phase, COGNITIVE_PHASES.EXECUTION);

  const writeFileStep = {
    tools: [{ name: 'write_file', primaryArg: 'Create src/main.js' }],
  };
  assert.equal(classifyStepPhase(writeFileStep).phase, COGNITIVE_PHASES.EXECUTION);

  // Verification
  const verifyStep = {
    tools: [{ name: 'run_command', primaryArg: '$ npm test' }],
  };
  assert.equal(classifyStepPhase(verifyStep).phase, COGNITIVE_PHASES.VERIFICATION);

  // Recovery
  const errStep = {
    status: 'ERROR',
    content: 'Process terminated with exit status 1',
  };
  assert.equal(classifyStepPhase(errStep).phase, COGNITIVE_PHASES.RECOVERY);

  // Synthesis
  const synthStep = {
    source: 'MODEL',
    thinking: 'Planning out the architectural refactoring steps.',
    tools: [],
  };
  assert.equal(classifyStepPhase(synthStep).phase, COGNITIVE_PHASES.SYNTHESIS);
});

runTest('detectSemanticLoop catches repetitive slice loops and command variations', () => {
  // Repeated slice reads
  const sliceSteps = [
    { tools: [{ name: 'view_file', primaryArg: 'foo.js:1-50' }] },
    { tools: [{ name: 'view_file', primaryArg: 'foo.js:51-100' }] },
    { tools: [{ name: 'view_file', primaryArg: 'foo.js:101-150' }] },
  ];
  const sliceLoop = detectSemanticLoop(sliceSteps, 0.75, 3);
  assert.ok(sliceLoop);
  assert.equal(sliceLoop.detected, true);
  assert.equal(sliceLoop.tool, 'view_file');
  assert.equal(sliceLoop.phase, 'EXPLORATION');
  assert.ok(sliceLoop.similarity >= 0.75);

  // Varied command loops
  const cmdSteps = [
    { tools: [{ name: 'run_command', primaryArg: '$ npm test' }] },
    { tools: [{ name: 'run_command', primaryArg: '$ npm test -- --verbose' }] },
    { tools: [{ name: 'run_command', primaryArg: '$ npm test -- --bail' }] },
  ];
  const cmdLoop = detectSemanticLoop(cmdSteps, 0.75, 3);
  assert.ok(cmdLoop);
  assert.equal(cmdLoop.tool, 'run_command');
  assert.equal(cmdLoop.phase, 'VERIFICATION');

  // Alternating cycle should NOT trigger
  const healthyCycle = [
    { tools: [{ name: 'view_file', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'replace_file_content', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'view_file', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'replace_file_content', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'view_file', primaryArg: 'foo.js' }] },
  ];
  assert.equal(detectSemanticLoop(healthyCycle, 0.75, 3), null);
});

runTest('analyzeSessionCognition annotates steps and computes distribution percentages', () => {
  const steps = [
    { tools: [{ name: 'view_file', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'replace_file_content', primaryArg: 'foo.js' }] },
    { tools: [{ name: 'run_command', primaryArg: '$ npm test' }] },
    { status: 'ERROR', content: 'exit status 1' },
    { type: 'USER_INPUT', content: 'Please fix the failing tests.' },
  ];

  const analysis = analyzeSessionCognition(steps);
  assert.equal(analysis.currentPhase, 'SYNTHESIS');
  assert.equal(analysis.phaseCounts.EXPLORATION, 1);
  assert.equal(analysis.phaseCounts.EXECUTION, 1);
  assert.equal(analysis.phaseCounts.VERIFICATION, 1);
  assert.equal(analysis.phaseCounts.RECOVERY, 1);
  assert.equal(analysis.phaseCounts.SYNTHESIS, 1);

  assert.equal(analysis.phaseDistribution.exploration, 20.0);
  assert.equal(analysis.phaseDistribution.execution, 20.0);
  assert.equal(analysis.phaseDistribution.verification, 20.0);
  assert.equal(analysis.phaseDistribution.recovery, 20.0);
  assert.equal(analysis.phaseDistribution.synthesis, 20.0);

  // Each step was annotated with badge and color
  assert.equal(steps[0].phase, 'EXPLORATION');
  assert.ok(steps[0].phaseColor);
  assert.ok(steps[0].phaseBadge);
});

// -----------------------------------------------------------------------------
// 5. Frontend Helper Unit Tests
// -----------------------------------------------------------------------------
console.log('\n[Frontend Helper Unit Tests]');

runTest('getToolCategory classifies tools into proper categories', () => {
  assert.equal(getToolCategory('replace_file_content').id, 'file');
  assert.equal(getToolCategory('write_to_file').id, 'file');
  assert.equal(getToolCategory('edit_file').id, 'file');
  assert.equal(getToolCategory('write_file').id, 'file');
  assert.equal(getToolCategory('run_command').id, 'shell');
  assert.equal(getToolCategory('view_file').id, 'read');
  assert.equal(getToolCategory('read_file').id, 'read');
  assert.equal(getToolCategory('search_web').id, 'read');
  assert.equal(getToolCategory('invoke_subagent').id, 'agent');
  assert.equal(getToolCategory('send_message').id, 'agent');
  assert.equal(getToolCategory('call_mcp_tool').id, 'mcp');
  assert.equal(getToolCategory('unknown_custom_tool').id, 'other');
});

runTest('formatTokens formats values with k and M units correctly', () => {
  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(null), '0');
  assert.equal(formatTokens(NaN), '0');
  assert.equal(formatTokens(850), '850');
  assert.equal(formatTokens(1500), '1.5k');
  assert.equal(formatTokens(24000), '24.0k');
  assert.equal(formatTokens(1250000), '1.25M');
});

runTest('escapeHtml escapes dangerous HTML entities including single quotes', () => {
  assert.equal(escapeHtml('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml('foo & bar'), 'foo &amp; bar');
  assert.equal(escapeHtml("it's a test"), 'it&#39;s a test');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

runTest('cache UUID validator rejects path traversal attempts and invalid formats', () => {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  assert.equal(uuidRegex.test('11111111-2222-3333-4444-555555555555'), true);
  assert.equal(uuidRegex.test('db66e817-f6a4-4e58-9db0-7e27d8c1bffe'), true);
  assert.equal(uuidRegex.test('../../../etc/passwd'), false);
  assert.equal(uuidRegex.test('..\\..\\windows\\system32'), false);
  assert.equal(uuidRegex.test('invalid-id'), false);
  assert.equal(uuidRegex.test(''), false);
});

runTest('formatBytes converts raw byte values into human-readable units', () => {
  function formatBytes(bytes) {
    if (!bytes || isNaN(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const val = bytes / Math.pow(1024, i);
    return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  }
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(null), '0 B');
  assert.equal(formatBytes(500), '500 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(1048576), '1.0 MB');
  assert.equal(formatBytes(1073741824), '1.0 GB');
});

runTest('extractProjectFolder parses file URIs, paths and edge cases', () => {
  assert.equal(extractProjectFolder('file:///c%3A/Users/ashmi/Documents/Projects/antigravity-observability'), 'antigravity-observability');
  assert.equal(extractProjectFolder('file:///c%3A%5CUsers%5Cashmi%5CDocuments%5CProjects%5Cgynaeconsult'), 'gynaeconsult');
  assert.equal(extractProjectFolder(['file:///c%3A/Users/ashmi/Projects/p1', 'file:///c%3A/Users/ashmi/Projects/p2']), 'p1, p2');
  assert.equal(extractProjectFolder(['file:///c%3A/Users/ashmi/Projects/p1', 'file:///c%3A/Users/ashmi/Projects/p2', 'file:///c%3A/Users/ashmi/Projects/p3']), 'p1, p2 (+1 more)');
  assert.equal(extractProjectFolder([]), '');
  assert.equal(extractProjectFolder('outside-of-project'), 'Global');
  assert.equal(extractProjectFolder('global'), 'Global');
  assert.equal(extractProjectFolder('c:/Users/someone/Projects/my-app/'), 'my-app');
  assert.equal(extractProjectFolder('712a165b-ee9d-4c3e-8fa9-b829671d1e4c'), '');
  assert.equal(extractProjectFolder(''), '');
  assert.equal(extractProjectFolder(null), '');
});

runTest('panel UI test suite executes all component functions cleanly', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'tests/panel.test.js')], { encoding: 'utf8' });
  assert.ok(out.includes('panel functions executed and verified successfully'), 'Panel tests failed');
});

// -----------------------------------------------------------------------------
// 6. Extracted Context-Mode Features
// -----------------------------------------------------------------------------
console.log('\n[Extracted Context-Mode Features]');

// Feature 1: Lifecycle Hooks
runTest('Feature 1: hooks.json defines valid PreToolUse and SessionStart hooks', () => {
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks.json'), 'utf8'));
  assert.ok(hooks['agent-observability']);
  assert.ok(Array.isArray(hooks['agent-observability'].PreToolUse));
  assert.ok(Array.isArray(hooks['agent-observability'].SessionStart));
});

runTest('Feature 1: session-start.js and pre-tool-use.js execute cleanly', () => {
  const ssOut = execFileSync(process.execPath, [join(PLUGIN, 'hooks/session-start.js')], {
    input: '',
    encoding: 'utf8',
  });
  const parsedSs = JSON.parse(ssOut);
  assert.ok(parsedSs.injectSteps?.[0]?.systemMessage?.systemMessage.includes('agent-observability active'));

  const testSessionId = `test-ptu-${Date.now()}`;
  const ptuOut = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
    input: JSON.stringify({ sessionId: testSessionId, toolCall: { name: 'test_tool', args: { a: 1 } } }),
    encoding: 'utf8',
  });
  const parsedPtu = JSON.parse(ptuOut);
  assert.equal(parsedPtu.decision, 'allow');

  // Verify loop radar trigger on 5 consecutive identical calls
  let lastDecision = 'allow';
  for (let i = 0; i < 4; i++) {
    const loopOut = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
      input: JSON.stringify({ sessionId: testSessionId, toolCall: { name: 'test_tool', args: { a: 1 } } }),
      encoding: 'utf8',
    });
    lastDecision = JSON.parse(loopOut).decision;
  }
  assert.equal(lastDecision, 'deny');
});

// Feature 2: Context Savings and Token Economy Telemetry
runTest('Feature 2: calculateContextSavings computes exact offloaded tokens and financial savings', () => {
  const savings = calculateContextSavings(40000, 8000);
  assert.equal(savings.rawBytes, 40000);
  assert.equal(savings.returnedBytes, 8000);
  assert.equal(savings.keptOutBytes, 32000);
  assert.equal(savings.tokensKeptOut, 8000); // 32000 / 4
  assert.equal(savings.savingsPercent, 80);
  assert.equal(savings.dollarSavings, '$0.0012'); // 8000 * 0.00000015
});

runTest('Feature 2: parseTranscript embeds contextSavings in telemetry output', () => {
  const report = parseTranscript('', { conversationId: 'conv-savings' });
  assert.ok(report.contextSavings);
  assert.equal(typeof report.contextSavings.keptOutBytes, 'number');
  assert.equal(typeof report.contextSavings.tokensKeptOut, 'number');
  assert.equal(typeof report.contextSavings.dollarSavings, 'string');
});

// Feature 3: Application Session Scoping
runTest('Feature 3: sidecar main.mjs implements application session scoping', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes('appStartTime'), 'Missing appStartTime detection');
  assert.ok(code.includes("sessionScopes: ['conversation', 'app', 'lifetime']"), 'Missing sessionScopes in /api/status');
});

// Feature 4: Robust Binary Sniffing and Path Sanitization
runTest('Feature 4: cleanFilePath strips URI schemes, anchors, and surrounding quotes', () => {
  assert.equal(cleanFilePath('file:///c:/project/file.js#L10-L25'), normalize('c:/project/file.js'));
  assert.equal(cleanFilePath('"file:///var/log/app.log"'), normalize('/var/log/app.log'));
  assert.equal(cleanFilePath("'/usr/src/main.ts#L42'"), normalize('/usr/src/main.ts'));
  assert.equal(cleanFilePath('file://c%3A/Users/test/doc.txt'), normalize('c:/Users/test/doc.txt'));
  assert.equal(cleanFilePath(''), '');
  assert.equal(cleanFilePath(null), '');
});

runTest('Feature 4: isBinaryBuffer and isBinaryFile accurately detect binary vs text formats', () => {
  // UTF-8 / UTF-16 text BOMs
  const utf8Buf = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x62, 0x63]);
  assert.equal(isBinaryBuffer(utf8Buf), false);

  const utf16Buf = Buffer.from([0xff, 0xfe, 0x61, 0x00]);
  assert.equal(isBinaryBuffer(utf16Buf), false);

  // PDF Magic Header
  const pdfBuf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  assert.equal(isBinaryBuffer(pdfBuf), true);

  // Null byte in binary buffer
  const binBuf = Buffer.from([0x48, 0x65, 0x00, 0x6c, 0x6f]);
  assert.equal(isBinaryBuffer(binBuf), true);

  // Plain text buffer
  const txtBuf = Buffer.from('Hello world');
  assert.equal(isBinaryBuffer(txtBuf), false);

  // Extension checking
  assert.equal(isBinaryFile('doc.pdf'), true);
  assert.equal(isBinaryFile('image.png'), true);
  assert.equal(isBinaryFile('archive.zip'), true);
  assert.equal(isBinaryFile('program.exe'), true);
  assert.equal(isBinaryFile('script.js'), false);
  assert.equal(isBinaryFile('README.md'), false);
  assert.equal(isBinaryFile('data.json'), false);
});

// Feature 5: SQLite FTS5 Indexing Architecture
runTest('Feature 5: SQLite FTS5 engine indexes traces and searches with BM25 trigram ranking', () => {
  assert.equal(sanitizeFtsQuery('test search "query"'), '"test" "search" "query"');

  if (!DatabaseSync) {
    // node:sqlite is available in Node.js >= 22.5.0; skip in-memory DB tests on Node 20.x
    return;
  }

  const db = new DatabaseSync(':memory:');
  initFtsIndex(db);

  const steps = [
    { stepIndex: 0, source: 'USER', content: 'Please investigate memory leak in payment module' },
    { stepIndex: 1, source: 'MODEL', content: 'Running diagnostic search for memory leak stack trace' },
    { stepIndex: 2, source: 'MODEL', content: 'Fixed connection pooling leak in database driver' },
  ];

  const indexed = indexSessionSteps(db, 'conv-test-fts', steps);
  assert.equal(indexed, 3);

  const hits = searchTranscripts(db, 'memory leak', 10);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].conversationId, 'conv-test-fts');
  assert.ok(hits[0].snippet.includes('memory'));
  assert.ok(typeof hits[0].score === 'number');
  db.close();
});

// Feature 6: Runtime Diagnostic Checks
runTest('Feature 6: sidecar main.mjs defines /api/search and /api/doctor diagnostic endpoints', () => {
  const code = readFileSync(join(PLUGIN, 'sidecars/panel/main.mjs'), 'utf8');
  assert.ok(code.includes("app.api('/api/search'"), 'Missing /api/search route');
  assert.ok(code.includes("app.api('/api/doctor'"), 'Missing /api/doctor route');
  assert.ok(code.includes('runDiagnostics()'), 'Missing runDiagnostics helper');
});

// Feature 7: Automatic Token Economy Mode and Safeguards
runTest('Feature 7: Token Economy configuration and state management', () => {
  saveEconomyConfig({ mode: 'auto', thresholdPercent: 20, maxLines: 250, maxLoopStreak: 3 });
  const defaults = getEconomyConfig();
  assert.equal(defaults.mode, 'auto');
  assert.equal(defaults.thresholdPercent, 20);
  assert.equal(defaults.maxLines, 250);

  // Update config
  const updated = saveEconomyConfig({ thresholdPercent: 25 });
  assert.equal(updated.thresholdPercent, 25);

  // Calculate lowest quota and evaluate state
  const mockQuotaHigh = {
    status: 'ok',
    groups: [{ name: 'Gemini', buckets: [{ remainingPercent: 85, name: 'Weekly' }] }],
    models: [{ label: 'Pro', remainingPercent: 90 }]
  };
  const stateHigh = updateEconomyState(mockQuotaHigh);
  assert.equal(stateHigh.active, false);
  assert.equal(stateHigh.lowestPercent, 85);

  const mockQuotaLow = {
    status: 'ok',
    groups: [{ name: 'Gemini', buckets: [{ remainingPercent: 12, name: 'Five Hour' }] }],
    models: [{ label: 'Pro', remainingPercent: 70 }]
  };
  const stateLow = updateEconomyState(mockQuotaLow);
  assert.equal(stateLow.active, true);
  assert.equal(stateLow.lowestPercent, 12);
  assert.equal(stateLow.lowestBucketName, 'Five Hour');

  // Models/buckets at 0% (e.g. unavailable in plan) must be ignored in auto mode
  const mockQuotaWithZero = {
    status: 'ok',
    groups: [
      { name: 'Unavailable', buckets: [{ remainingPercent: 0, name: 'Weekly' }] },
      { name: 'Gemini', buckets: [{ remainingPercent: 80, name: 'Weekly' }] }
    ],
    models: [
      { label: 'Locked Model', remainingPercent: 0 },
      { label: 'Pro', remainingPercent: 90 }
    ]
  };
  const stateWithZero = updateEconomyState(mockQuotaWithZero);
  assert.equal(stateWithZero.active, false);
  assert.equal(stateWithZero.lowestPercent, 80);

  const mockQuotaAllZero = {
    status: 'ok',
    groups: [{ name: 'Unavailable', buckets: [{ remainingPercent: 0, name: 'Weekly', resetTime: null }] }],
    models: [{ label: 'Locked Model', remainingPercent: 0, resetTime: null }]
  };
  const stateAllZero = updateEconomyState(mockQuotaAllZero);
  assert.equal(stateAllZero.active, false);
  assert.equal(stateAllZero.lowestPercent, 100);

  // Exhausted model at 0% WITH resetTime must trigger economy mode
  const mockQuotaExhausted = {
    status: 'ok',
    groups: [],
    models: [
      { label: 'Locked Model', remainingPercent: 0, resetTime: null },
      { label: 'Gemini 2.5 Flash', remainingPercent: 0, resetTime: new Date(Date.now() + 3600000).toISOString() }
    ]
  };
  const stateExhausted = updateEconomyState(mockQuotaExhausted, { activeModel: 'Gemini 2.5 Flash' });
  assert.equal(stateExhausted.active, true);
  assert.equal(stateExhausted.lowestPercent, 0);
  assert.equal(stateExhausted.lowestModel, 'Gemini 2.5 Flash');

  // Active model matching ignores unrelated low-quota models
  const mockQuotaMixed = {
    status: 'ok',
    groups: [],
    models: [
      { label: 'Claude Sonnet 4.5', remainingPercent: 5, resetTime: new Date(Date.now() + 3600000).toISOString() },
      { label: 'Gemini 2.5 Flash', remainingPercent: 75, resetTime: new Date(Date.now() + 3600000).toISOString() }
    ]
  };
  const stateActiveHealthy = updateEconomyState(mockQuotaMixed, { activeModel: 'Gemini 2.5 Flash (Medium)' });
  assert.equal(stateActiveHealthy.active, false);
  assert.equal(stateActiveHealthy.lowestPercent, 75);
  assert.equal(stateActiveHealthy.lowestModel, 'Gemini 2.5 Flash');

  // Reset back to defaults for clean test state
  saveEconomyConfig({ mode: 'auto', thresholdPercent: 20 });
});

runTest('Feature 7: isUnboundedCommand detects unbounded terminal output dumps', () => {
  assert.equal(isUnboundedCommand('cat file.txt'), true);
  assert.equal(isUnboundedCommand('type logs.txt'), true);
  assert.equal(isUnboundedCommand('Get-Content huge.log'), true);
  assert.equal(isUnboundedCommand('gc big.json'), true);
  assert.equal(isUnboundedCommand('git log'), true);

  // Piped or bounded commands should NOT be flagged
  assert.equal(isUnboundedCommand('cat file.txt | head -n 30'), false);
  assert.equal(isUnboundedCommand('Get-Content huge.log -TotalCount 50'), false);
  assert.equal(isUnboundedCommand('gc big.json -Head 20'), false);
  assert.equal(isUnboundedCommand('git log -n 5'), false);
  assert.equal(isUnboundedCommand('git log --oneline -10'), false);
  assert.equal(isUnboundedCommand('node scripts/test.mjs'), false);
});

runTest('Feature 7: pre-tool-use.js intercepts binary files and economy limits', () => {
  // Test binary file rejection
  const ptuBin = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
    input: JSON.stringify({
      sessionId: `test-bin-${Date.now()}`,
      toolCall: { name: 'read_file', args: { Path: 'image.png' } },
    }),
    encoding: 'utf8',
  });
  const binDecision = JSON.parse(ptuBin);
  assert.equal(binDecision.decision, 'deny');
  assert.ok(binDecision.reason.includes('binary file'));

  // Force economy mode active to test line limits
  saveEconomyConfig({ mode: 'always', maxLines: 200, maxLoopStreak: 3 });

  const ptuLineExceeded = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
    input: JSON.stringify({
      sessionId: `test-lines-${Date.now()}`,
      toolCall: { name: 'read_file', args: { Path: 'code.js', StartLine: 1, EndLine: 500 } },
    }),
    encoding: 'utf8',
  });
  const lineDecision = JSON.parse(ptuLineExceeded);
  assert.equal(lineDecision.decision, 'deny');
  assert.ok(lineDecision.reason.includes('exceeds the economy limit'));

  // Test unbounded command interception
  const ptuUnbounded = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
    input: JSON.stringify({
      sessionId: `test-cmd-${Date.now()}`,
      toolCall: { name: 'run_command', args: { CommandLine: 'cat huge.log' } },
    }),
    encoding: 'utf8',
  });
  const cmdDecision = JSON.parse(ptuUnbounded);
  assert.equal(cmdDecision.decision, 'deny');
  assert.ok(cmdDecision.reason.includes('Unbounded terminal output detected'));

  // Test faster loop trip in economy mode (3 consecutive calls)
  const loopSession = `test-fast-loop-${Date.now()}`;
  let lastLoopDecision = 'allow';
  for (let i = 0; i < 3; i++) {
    const loopOut = execFileSync(process.execPath, [join(PLUGIN, 'hooks/pre-tool-use.js')], {
      input: JSON.stringify({ sessionId: loopSession, toolCall: { name: 'loop_tool', args: { x: 1 } } }),
      encoding: 'utf8',
    });
    lastLoopDecision = JSON.parse(loopOut).decision;
  }
  assert.equal(lastLoopDecision, 'deny');

  // Reset config to auto
  saveEconomyConfig({ mode: 'auto', thresholdPercent: 20, maxLines: 250, maxLoopStreak: 3 });
});

// -----------------------------------------------------------------------------
// Summary
// -----------------------------------------------------------------------------
if (failed) {
  console.error('\nFAILURE: Test suite finished with failures.');
  process.exit(1);
} else {
  console.log('\nSUCCESS: All checks and unit tests passed successfully!');
}
