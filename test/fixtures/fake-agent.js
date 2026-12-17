#!/usr/bin/env node
'use strict';
// Stand-in for claude / codex / gemini in tests: reads the prompt from stdin and answers in that CLI's JSON format.
const path = require('path');
const name = path.basename(process.argv[1]).replace(/\.(js|cmd)$/, '') === 'fake-agent' ? process.env.FAKE_AGENT : path.basename(process.argv[1]);
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const resumed = args.includes('--resume') || args.includes('resume');
  const reply = 'echo: ' + input.trim() + (resumed ? ' (resumed)' : '');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  if (name === 'claude') {
    out({ type: 'system', subtype: 'init', session_id: '11111111-2222-3333-4444-555555555555' });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
    out({ type: 'result', session_id: '11111111-2222-3333-4444-555555555555', usage: { input_tokens: 10, output_tokens: 5 } });
  } else if (name === 'codex') {
    out({ type: 'thread.started', thread_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    out({ type: 'item.completed', item: { type: 'command_execution', command: 'ls', exit_code: 0 } });
    out({ type: 'item.completed', item: { type: 'agent_message', text: reply } });
    out({ type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } });
  } else {
    out({ type: 'init', session_id: 'gem-1' });
    out({ type: 'message', role: 'assistant', content: reply, delta: true });
    out({ type: 'result', stats: { total_tokens: 9 } });
  }
});
