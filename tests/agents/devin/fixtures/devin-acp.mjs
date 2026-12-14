#!/usr/bin/env node
import readline from 'node:readline';
import fs from 'node:fs';

if (process.argv.includes('--version')) { console.log('devin 3000.17.16'); process.exit(0); }
if (process.argv.includes('auth')) { console.log(fs.existsSync('devin-login-required') ? 'Not logged in.' : 'Logged in.'); process.exit(0); }
if (!process.argv.includes('in-process')) process.exit(8);
const id = 'devin-native-1';
let model = 'model-a', mode = 'accept-edits', active;
const config = () => [
  { id: 'model', currentValue: model, options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
  { id: 'mode', currentValue: mode, options: ['accept-edits', 'bypass'].map(value => ({ value, name: value })) },
];
const send = record => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
const update = (kind, text, sessionId = id, meta = {}) => send({ method: 'session/update', params: {
  sessionId, update: { sessionUpdate: kind, content: { type: 'text', text }, ...meta },
} });
for await (const line of readline.createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.method === 'initialize') {
    if (JSON.stringify(r.params.clientCapabilities) !== '{}') process.exit(9);
    if (fs.existsSync('devin-login-required')) {
      send({ id: r.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: 'login' }] } });
      process.stdout.end(() => process.exit(0));
      break;
    }
    send({ id: r.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
  } else if (['session/new', 'session/load'].includes(r.method)) {
    if (r.method === 'session/load' && r.params.sessionId !== id) { send({ id: r.id, error: { code: -32602 } }); continue; }
    fs.appendFileSync('devin-calls.jsonl', JSON.stringify({ method: r.method, params: r.params,
      home: process.env.HOME, forbidden: process.env.UNRELATED_SECRET || null,
      mcp: Object.keys((fs.existsSync(`${process.env.HOME}/.config/devin/mcp_config.json`) ? JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/devin/mcp_config.json`, 'utf8')) : {mcpServers:{}}).mcpServers),
      argv: process.argv.slice(2) }) + '\n');
    update('agent_message_chunk', 'OLD', id, { _meta: { 'cognition.ai/replay': true } });
    send({ id: r.id, result: { ...(r.method === 'session/new' ? { sessionId: id } : {}), configOptions: config() } });
  } else if (r.method === 'session/set_config_option') {
    if (r.params.configId === 'model') model = r.params.value;
    if (r.params.configId === 'mode') mode = r.params.value;
    send({ id: r.id, result: { configOptions: config() } });
  } else if (r.method === 'session/prompt') {
    active = r;
    const prompt = r.params.prompt[0].text;
    if (prompt === 'malformed') { process.stdout.write('private provider text: not JSON\n'); continue; }
    if (prompt === 'fail') { send({ id: r.id, error: { code: -32001, message: 'do not expose secret provider diagnostics' } }); active = null; continue; }
    if (prompt === 'wait') continue;
    update('agent_thought_chunk', 'PRIVATE');
    update('agent_message_chunk', 'CHILD', 'child-session');
    update('agent_message_chunk', 'planning');
    update('tool_call', 'tool details');
    if (mode !== 'bypass') process.exit(10);
    if (prompt === 'policy') {
      send({ id: 'permission-1', method: 'session/request_permission', params: {
        sessionId: id, options: [{ kind: 'allow_once', optionId: 'native-allow' }],
      } });
    } else {
      update('agent_message_chunk', `answer:${model}`);
      send({ id: active.id, result: { stopReason: 'end_turn' } }); active = null;
    }
  } else if (r.method === 'session/cancel' && active) {
    send({ id: active.id, result: { stopReason: 'cancelled' } }); active = null;
  }
}
