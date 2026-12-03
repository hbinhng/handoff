#!/usr/bin/env node
import { createReadStream, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

function currentRollout() {
  const id = process.env.CODEX_THREAD_ID;
  if (!/^[a-f0-9-]{36}$/i.test(id ?? '')) throw new Error('No Codex thread ID; supply the rollout path.');
  const sessions = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const matches = readdirSync(sessions, { recursive: true }).filter(
    (name) => name.split(/[\\/]/).at(-1).startsWith('rollout-') && name.endsWith(`-${id}.jsonl`),
  );
  if (matches.length !== 1) throw new Error('No unique rollout for this thread; supply the rollout path.');
  return join(sessions, matches[0]);
}

async function main() {
  const [path, mode] = process.argv.slice(2);
  if (!path || ![undefined, '--count-only', '--compactions', '--turn-times'].includes(mode)) {
    throw new Error('usage: extract-codex.mjs <rollout.jsonl|--current> [--count-only|--compactions|--turn-times]');
  }
  const file = path === '--current' ? currentRollout() : path;
  const turns = new Map();
  const sections = new Map([['HUMAN', []], ['ASSISTANT', []], ['TOOL INPUTS', []]]);
  let recognized = false;
  let compactions = 0;
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const item = row?.payload;
    if (!item) continue;
    if (row.type === 'session_meta') {
      if (path === '--current' && item.id !== process.env.CODEX_THREAD_ID) {
        throw new Error('Rollout metadata does not match this Codex thread.');
      }
      recognized = true;
    } else if (row.type === 'compacted') {
      compactions += 1;
    } else if (row.type === 'event_msg' && ['task_started', 'turn_started'].includes(item.type) && item.turn_id) {
      turns.set(item.turn_id, row.timestamp ?? '');
    } else if (row.type === 'response_item' && !['--count-only', '--compactions'].includes(mode)) {
      if (['function_call', 'custom_tool_call', 'local_shell_call'].includes(item.type)) {
        const input = item.arguments ?? item.input ?? item.action ?? '';
        sections.get('TOOL INPUTS').push(`${item.name ?? item.type} ${JSON.stringify(input)}`);
      } else if (mode !== '--turn-times' && item.type === 'message' && ['user', 'assistant'].includes(item.role)) {
        const text = (item.content ?? []).filter((part) => typeof part.text === 'string').map((part) => part.text).join('\n');
        if (text) sections.get(item.role === 'user' ? 'HUMAN' : 'ASSISTANT').push(text);
      }
    }
  }
  if (!recognized) throw new Error('Missing Codex rollout metadata.');
  if (mode === '--count-only') return console.log(turns.size);
  if (mode === '--compactions') return console.log(compactions);
  console.log(`== TURNS ==\n${turns.size}\n== COMPACTIONS ==\n${compactions}`);
  for (const [name, lines] of sections) console.log(`== ${name} ==\n${lines.join('\n')}`);
  if (mode === '--turn-times') console.log(`== TURN TIMES ==\n${[...turns.values()].join('\n')}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
