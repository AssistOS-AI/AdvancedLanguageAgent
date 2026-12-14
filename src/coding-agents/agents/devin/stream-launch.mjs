import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commandParts, manageChildren } from '../../observation-transport.mjs';
import { streamTerminal } from '../../observation-terminal.mjs';
import { createObservationStream } from '../../observation-stream.mjs';
import { requireVersion, sessionIdentity } from './protocol.mjs';
import { interactiveSession } from './interactive-session.mjs';
import { createTurn } from './turn.mjs';
import { appendHistory } from './history-store.mjs';
import { devinUsage } from './usage.mjs';

export async function launchDevin(argv, emit, startModels) {
  const command = commandParts(argv);
  const { stdout } = await promisify(execFile)(command.binary, ['--version'],
    { env: command.env, timeout: 10000, maxBuffer: 65536 });
  requireVersion(stdout);
  const resumeIndex = command.args.indexOf('--resume');
  const resume = resumeIndex >= 0 ? sessionIdentity(command.args[resumeIndex + 1]) : null;
  let terminal, closeModels, busy = false, activeTurn, closing = false;
  const stream = createObservationStream(emit);
  const turn = createTurn((text, meta) => {
    if (text) { terminal?.write(text); stream.text(meta.outputId, text); }
  });
  const session = interactiveSession(command, { resume, update: record => turn.receive(record),
    signInRequired: message => terminal?.write(`\n${message}\n`),
    failure: error => { terminal?.write(`\n${error.message}\n`); stop(1); } });
  const stop = manageChildren(session.children, () => {
    closing = true; stream.finish({ failed: true }); session.close(); terminal?.close(); closeModels?.();
    if (!process.stdin.isTTY) process.stdin.destroy();
  });
  try {
    const interrupt = async () => {
      if (busy && session.connection) session.connection.notify('session/cancel', { sessionId: session.id });
    };
    const submit = async prompt => {
      if (busy) throw new Error('Devin is already running a turn.');
      busy = true; activeTurn = randomUUID();
      try {
        await session.requireReady();
        const sessionId = session.id;
        await appendHistory(command.env.HOME, sessionId, { role: 'user', text: prompt,
          id: `${activeTurn}-user`, timestamp: Date.now() });
        turn.start(sessionId); stream.start(sessionId, activeTurn, prompt);
        const result = await session.connection.request('session/prompt', {
          sessionId, prompt: [{ type: 'text', text: prompt }],
        }, 0);
        const text = turn.finish(result);
        await appendHistory(command.env.HOME, sessionId, { role: 'assistant', text,
          id: `${activeTurn}-assistant`, timestamp: Date.now() });
        stream.finish({ text, messageId: turn.messageId() });
      } catch (error) { stream.finish({ failed: true, cancelled: error.name === 'AbortError' }); throw error; }
      finally { busy = false; }
    };
    if (startModels) closeModels = await startModels({ ...session, usage: devinUsage, busy: () => busy,
      control: async request => {
        if (closing) throw new Error('Devin session is closed.');
        if (request.action === 'interrupt') { await interrupt(); return { supported: true, stoppedConfirmed: !busy }; }
        await session.requireReady();
        if (busy) throw new Error('Devin is already running a turn.');
        void submit(request.text).catch(() => {});
        return { supported: true, submitted: true };
      },
    });
    terminal = streamTerminal({ close: () => stop(), interrupt, submit,
      command: async (value, write) => {
        if (value === '/status') { write('Devin account usage is unavailable through this adapter.\n'); return true; }
        if (!value.startsWith('/model ')) return false;
        await session.requireReady();
        await session.set(value.slice(7).trim()); write('Model updated.\n'); return true;
      },
    });
    await session.initialize();
  } catch (error) { stop(1); throw error; }
}
