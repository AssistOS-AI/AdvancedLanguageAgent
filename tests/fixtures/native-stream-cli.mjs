import readline from 'node:readline';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const args = process.argv.slice(2);
const agent = process.argv[1].split('/').at(-1);
const root = '12345678-1234-1234-1234-123456789abc';
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const lines = fn => readline.createInterface({ input: process.stdin }).on('line', line => {
  if (line.trim()) fn(JSON.parse(line));
});
const delayed = fn => setTimeout(fn, 250);
const models = Array.from({ length: 65 }, (_, i) => `model-${i}`);

if (agent === 'python') {
  const { spawn } = await import('node:child_process');
  if (args[0] !== '-I' || args[1] !== '-c' || !args[2].includes('exec_rust_cli')) process.exit(2);
  // Stand in for Vibe's Python launcher; the real launcher starts its TUI with this app-server command.
  const child = spawn(args[3], [args[4], args[5]], { stdio: ['inherit', 'inherit', 'inherit'] });
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  child.on('close', code => process.exit(code || 0));
} else if (agent === 'vibe-app-server') {
  let eventId = 0, turn = 0, initialized = false;
  const initialize = () => {
    initialized = true;
    send({ id: 1, result: { state: { session: { id: root, parentSessionId: null } } } });
    process.stderr.write('READY\n');
  };
  if (process.env.ALA_TEST_DEFER_VIBE_INIT === '1') process.stderr.write('STARTING\n');
  else initialize();
  lines(record => {
    if (record.fixture === 'initialize') { initialize(); return; }
    if (!initialized) {
      process.stderr.write('PREMATURE_MODEL_REQUEST\n');
      send({ id: record.id, error: { code: -32002, message: 'initialize must be the first request' } }); return;
    }
    if (record.method === 'config/read') { send({ id: record.id, result: { config: {
      activeModel: { alias: 'model-0' }, models: models.map(alias => ({ alias, displayName: alias })) } } }); return; }
    if (record.method === 'config/model/write') {
      if (record.params.sessionId !== root || !record.params.sessionOnly) process.exit(3);
      process.stderr.write(`MODEL:${record.params.modelAlias}\n`); send({ id: record.id, result: {} }); return;
    }
    const turnId = `turn-${++turn}`;
    const event = (method, params) => send({ method, params: { sessionId: root, turnId, eventId: ++eventId, ...params } });
    const entry = (id, role, text) => ({ id, type: 'message', role, sessionId: root, turnId,
      content: [{ type: 'text', text }] });
    event('history/entryAdded', { entry: { ...entry('u', 'user', record.prompt), source: 'turn_start' } });
    event('history/entryAdded', { entry: entry('m', 'assistant', 'Hello ') });
    event('history/entryAdded', { entry: { ...entry('r', 'assistant', 'secret'), type: 'reasoning' } });
    delayed(() => {
      event('history/entryUpdated', { entryId: 'm', patch: [{ op: 'append', path: '/content/0/text', value: 'world' }] });
      event('turn/completed', { turn: { id: turnId, status: 'completed', finalAnswer: 'Hello world' } });
    });
  });
} else if (agent.includes('claude')) {
  let turn = 0, timer;
  const sessionId = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : args[args.indexOf('--session-id') + 1];
  if (!args.includes('--include-partial-messages') || !args.includes('-p')) process.exit(2);
  lines(record => {
    if (record.type === 'control_request') {
      send({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id, response: record.request.subtype === 'initialize' ? { models: models.map(value => ({ value, displayName: value, supportedEffortLevels: ['low', 'high'] })) } : {} } });
      if (record.request.subtype === 'apply_flag_settings') process.stderr.write(`MODEL:${record.request.settings.model}\nEFFORT:${record.request.settings.effortLevel}\n`);
      if (record.request.subtype === 'set_model') process.stderr.write(`MODEL:${record.request.model}\n`);
      if (record.request.subtype === 'interrupt') {
        clearTimeout(timer); send({ type: 'result', session_id: sessionId, subtype: 'error_during_execution', is_error: true });
      }
    } else if (record.type === 'user') {
      const id = `message-${++turn}`;
      const event = value => send({ type: 'stream_event', session_id: sessionId, event: value });
      event({ type: 'message_start', message: { id } });
      event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } });
      timer = delayed(() => {
        event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'world' } });
        send({ type: 'assistant', session_id: sessionId,
          message: { id, role: 'assistant', content: [{ type: 'text', text: 'Hello world' }] } });
        send({ type: 'result', session_id: sessionId, subtype: 'success', result: 'Hello world' });
      });
    }
  });
} else if (agent.includes('agy')) {
  if (args[0] !== 'acp') process.exit(2);
  let promptId, timer;
  lines(record => {
    const reply = result => send({ jsonrpc: '2.0', id: record.id, result });
    if (record.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
    if (record.method === 'session/new') reply({ sessionId: root, models: { currentModelId: 'model-0', availableModels: models.map(modelId => ({ modelId, name: modelId })) } });
    if (record.method === 'session/load') reply({});
    if (record.method === 'session/set_model') { process.stderr.write(`MODEL:${record.params.modelId}\n`); reply({}); }
    if (record.method === 'session/prompt') {
      promptId = record.id;
      const delta = text => send({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: record.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      } });
      delta('Hello '); timer = delayed(() => { delta('world'); reply({ stopReason: 'end_turn' }); });
    }
    if (record.method === 'session/cancel') {
      clearTimeout(timer); send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } });
    }
  });
} else if (args.includes('app-server')) {
  let turn = 0, active;
  lines(record => {
    if (record.method === 'config/read') send({ id: record.id, result: { config: { model: 'model-00', model_reasoning_effort: 'high' } } });
    if (record.method === 'model/list') send({ id: record.id, result: { data: models.map(id => ({ id, supportedReasoningEfforts: [{ reasoningEffort: 'high' }] })), nextCursor: null } });
    if (record.method === 'initialize') send({ id: record.id, result: {} });
    if (record.method === 'thread/start' || record.method === 'thread/resume') send({ id: record.id, result: {
      thread: record.params?.ephemeral ? { id: 'title-helper', ephemeral: true, source: { feature: 'thread_title' } }
        : { id: root }, model: record.params?.ephemeral ? 'title-model' : 'model-00'
    } });
    if (record.method === 'turn/start') {
      if (record.params.threadId === 'title-helper') {
        const event = (method, params) => send({ method, params: { threadId: 'title-helper', turnId: 'title-turn', ...params } });
        send({ id: record.id, result: { turn: { id: 'title-turn' } } });
        event('turn/started', { turn: { id: 'title-turn' } });
        event('item/started', { item: { type: 'userMessage', content: record.params.input } });
        event('item/agentMessage/delta', { itemId: 'title-message', delta: 'Internal title' });
        event('item/completed', { item: { id: 'title-message', type: 'agentMessage', text: 'Internal title' } });
        event('turn/completed', { turn: { id: 'title-turn', status: 'completed' } });
        return;
      }
      process.stderr.write(`MODEL:${record.params.model}\nEFFORT:${record.params.effort}\n`);
      const id = `turn-${++turn}`;
      const event = (method, params) => send({ method, params: { threadId: root, turnId: id, ...params } });
      send({ id: record.id, result: { turn: { id } } });
      event('turn/started', { turn: { id } });
      event('item/started', { item: { type: 'userMessage', content: record.params.input } });
      event('item/agentMessage/delta', { itemId: 'message', delta: 'Hello ' });
      active = { id, timer: delayed(() => {
        event('item/agentMessage/delta', { itemId: 'message', delta: 'world' });
        event('item/completed', { item: { id: 'message', type: 'agentMessage', text: 'Hello world' } });
        event('turn/completed', { turn: { id, status: 'completed' } });
        active = null;
      }) };
    }
    if (record.method === 'turn/interrupt') {
      if (record.params.threadId !== root || record.params.turnId !== active?.id) {
        send({ id: record.id, error: { message: 'Wrong active turn' } }); return;
      }
      clearTimeout(active.timer);
      send({ id: record.id, result: {} });
      send({ method: 'turn/completed', params: { threadId: root, turn: { id: active.id, status: 'interrupted' } } });
      active = null;
    }
  });
} else if (args.includes('--remote')) {
  const resuming = args.includes('resume');
  if (resuming && args.some(arg => ['--sandbox', '-s', '--ask-for-approval', '-a'].includes(arg))) {
    process.stderr.write('Permission overrides are not supported when resuming a remote task.\n');
    process.exit(1);
  }
  const socketPath = args[args.indexOf('--remote') + 1].slice('unix://'.length);
  const request = http.request({ socketPath, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') } });
  request.on('error', () => process.exit(3));
  request.on('upgrade', (res, socket) => {
    let buffer = Buffer.alloc(0), serial = 3, started = false, firstPrompt, titleStarted = false, closing = false;
    const write = record => {
      const bytes = Buffer.from(JSON.stringify(record)), mask = randomBytes(4);
      const header = Buffer.alloc(bytes.length < 126 ? 2 : 4);
      header[0] = 0x81;
      if (header.length === 2) header[1] = 0x80 | bytes.length;
      else { header[1] = 0x80 | 126; header.writeUInt16BE(bytes.length, 2); }
      for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % 4];
      socket.write(Buffer.concat([header, mask, bytes]));
    };
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        let length = buffer[1] & 127, offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        if (buffer.length < offset + length) return;
        const record = JSON.parse(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        if (record.id === 1) {
          write({ method: 'initialized' });
          if (resuming) {
            started = true;
            write({ id: 2, method: 'thread/resume', params: { threadId: args[args.indexOf('resume') + 1] } });
          } else process.stdout.write('READY\n');
          readline.createInterface({ input: process.stdin }).on('line', text => {
            if (text === 'fixture:close-error') {
              closing = true; socket.destroy();
              setTimeout(() => { process.stderr.write('Native startup failure after disconnect\n'); process.exit(7); }, 100);
              return;
            }
            if (!started) {
              started = true; firstPrompt = text;
              write({ id: 2, method: 'thread/start', params: {} });
              return;
            }
            write({ id: ++serial, method: 'turn/start', params: { threadId: root, input: [{ type: 'text', text }] } });
          });
        }
        if (record.id === 2 && resuming) process.stdout.write('RESUMED\nREADY\n');
        if (record.id === 2 && !resuming) write({ id: ++serial, method: 'turn/start', params: {
          threadId: root, input: [{ type: 'text', text: firstPrompt }]
        } });
        if (record.method === 'item/started' && record.params.threadId === root && !titleStarted) {
          titleStarted = true;
          write({ id: 'title-start', method: 'thread/start', params: { ephemeral: true,
            threadSource: { feature: 'thread_title' }, model: 'title-model' } });
        }
        if (record.id === 'title-start') write({ id: 'title-turn', method: 'turn/start', params: {
          threadId: 'title-helper', model: 'title-model', input: [{ type: 'text', text: 'Internal title prompt' }]
        } });
        if (record.method === 'turn/completed' && record.params.threadId === root) process.stdout.write('DONE\n');
      }
    });
    socket.on('close', () => { if (!closing) process.exit(0); });
    write({ id: 1, method: 'initialize', params: {} });
  });
  request.end();
} else process.exit(2);
