import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const extractor = fileURLToPath(new URL('../../skills/handoff/extract-codex.mjs', import.meta.url));
const hook = fileURLToPath(new URL('../ledger-nudge.mjs', import.meta.url));

test('Codex rollout drives recovery and a one-shot Stop reminder', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-handoff-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  const sessions = join(cwd, 'sessions', '2026');
  mkdirSync(sessions, { recursive: true });
  const ledger = join(cwd, 'docs', 'handoffs', 'edge.md');
  mkdirSync(join(cwd, 'docs', 'handoffs'), { recursive: true });
  writeFileSync(ledger, '# Edge\n---\n');

  const transcript = join(sessions, `rollout-test-${id}.jsonl`);
  const rows = [
    { type: 'session_meta', payload: { id } },
    ...Array.from({ length: 40 }, (_, i) => ({
      type: 'event_msg',
      timestamp: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      payload: { type: 'task_started', turn_id: String(i) },
    })),
    { type: 'compacted', payload: { replacement_history: ['excluded summary'] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'preserve edge ID' }] } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'cat docs/handoffs/edge.md' } },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'excluded result' } },
  ];
  writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join('\n') + '\n{"partial":');
  const extract = execFileSync(process.execPath, [extractor, '--current'], {
    env: { ...process.env, CODEX_HOME: cwd, CODEX_THREAD_ID: id }, encoding: 'utf8',
  });
  assert.match(extract, /^== TURNS ==\n40\n== COMPACTIONS ==\n1\n/);
  assert.match(extract, /preserve edge ID/);
  assert.match(extract, /cat docs\/handoffs\/edge\.md/);
  assert.doesNotMatch(extract, /excluded/);

  const invoke = (active) => execFileSync(process.execPath, [hook, '--codex'], {
    input: JSON.stringify({ cwd, transcript_path: transcript, stop_hook_active: active }),
    encoding: 'utf8',
  });
  assert.match(JSON.parse(invoke(false)).reason, /edge\.md.*40 assistant turns/);
  assert.equal(JSON.parse(invoke(false)).decision, 'block');
  assert.equal(invoke(true), '');
});
