import { fullAccessPolicy } from '../../native-interactive.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { openJsonChannel } from '../../json-channel.mjs';
import { executionError, requireSandbox, runProcess } from '../../process.mjs';
import { appendBoundedTail, contentText, createLineDecoder, unseenText } from '../../streaming.mjs';
import { requirePiVersion } from './version.mjs';

export function parsePiOutput(stdout) {
  const parser = createPiEventParser();
  parser.push(Buffer.from(stdout));
  parser.finish();
  return parser.finalText();
}

function assistantError(message) {
  if (!message || message.role !== 'assistant' || message.stopReason !== 'error') return '';
  const diagnostics = Array.isArray(message.diagnostics) ? message.diagnostics : [];
  return [message.errorMessage, message.error?.message,
    ...diagnostics.map((entry) => entry?.errorMessage),
    ...diagnostics.map((entry) => entry?.error?.message)]
    .find((value) => typeof value === 'string' && value.trim())?.trim()
    || 'Pi assistant stopped with an error.';
}

export function createPiEventParser({ onText = () => {} } = {}) {
  const emit = typeof onText === 'function' ? onText : () => {};
  const toolOutput = new Map();
  let currentAssistantText = '';
  let messageSequence = 0;
  const assistantMetadata = () => ({ outputKind: 'assistant', outputId: `pi-${messageSequence}` });
  let finalAssistantText = '';
  let errorMessage = '';
  let failure = null;
  const lines = createLineDecoder((line) => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch {
      emit(`${line}\n`);
      return;
    }
    if (event?.type === 'message_start' && event.message?.role === 'assistant') {
      messageSequence++;
      currentAssistantText = '';
      return;
    }
    if (event?.type === 'message_update') {
      const update = event.assistantMessageEvent;
      if (update?.type === 'text_delta' && typeof update.delta === 'string') {
        currentAssistantText = appendBoundedTail(currentAssistantText, update.delta);
        emit(update.delta, assistantMetadata());
      }
      return;
    }
    if (event?.type === 'message_end' && event.message?.role === 'assistant') {
      const complete = contentText(event.message.content);
      const suffix = unseenText(currentAssistantText, complete);
      emit(suffix, { ...assistantMetadata(), outputComplete: true });
      if (complete) finalAssistantText = appendBoundedTail('', complete);
      errorMessage = assistantError(event.message);
      failure = errorMessage ? event.message.error || null : null;
      currentAssistantText = '';
      return;
    }
    // Newer family RPCs report the provider outcome separately from command acceptance.
    if (event?.type === 'prompt_result') {
      errorMessage = event.status === 'error' ? event.error?.message || 'Native prompt failed.' : '';
      failure = event.status === 'error' ? event.error || null : null;
      return;
    }
    if (event?.type === 'tool_execution_update' || event?.type === 'tool_execution_end') {
      const id = String(event.toolCallId || '');
      const previous = toolOutput.get(id) || '';
      const value = event.type === 'tool_execution_update' ? event.partialResult : event.result;
      const complete = contentText(value);
      const suffix = unseenText(previous, complete);
      if (suffix) emit(suffix);
      if (event.type === 'tool_execution_end') toolOutput.delete(id);
      else toolOutput.set(id, appendBoundedTail(previous, suffix));
    }
  });
  return {
    push: lines.push,
    finish: lines.finish,
    finalText: () => finalAssistantText.trim(),
    errorMessage: () => errorMessage,
    failure: () => failure
  };
}

export function buildPiArguments({ prompt, sessionId, sessionDir, model = null, effort = null }) {
  const args = [
    '--mode', 'json', '--session-id', sessionId, '--session-dir', sessionDir,
    '--no-context-files'
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--thinking', effort);
  args.push(...fullAccessPolicy('pi').args, prompt);
  return args;
}

export async function runPi({
  binary, prompt, workspace, hostWorkspace, continuation, model, effort, env, signal, sandbox, onVisibleText,
  permissionMode = 'full-access'
}) {
  requireSandbox(sandbox);
  await requirePiVersion({ binary, workspace, env, signal, sandbox, permissionMode });
  const sessionId = continuation?.sessionId || randomUUID();
  const hostSessionDir = join(hostWorkspace, '.ala-pi-sessions');
  const sessionDir = join(workspace, '.ala-pi-sessions');
  await mkdir(hostSessionDir, { recursive: true, mode: 0o700 });
  const args = buildPiArguments({ prompt, sessionId, sessionDir, model, effort });
  const parser = createPiEventParser({ onText: onVisibleText });
  const result = await runProcess({
    binary, args, cwd: workspace, env, signal, sandbox,
    onStdout: parser.push,
    onStderr: (chunk) => onVisibleText?.(chunk.toString('utf8'))
  });
  parser.finish();
  const outputText = parser.finalText();
  if (result.code !== 0 || parser.errorMessage()) {
    const error = result.code !== 0
      ? executionError('Pi', result)
      : new Error(`Pi execution failed: ${parser.errorMessage()}`);
    error.continuation = { sessionId };
    if (parser.failure()) error.failure = parser.failure();
    throw error;
  }
  if (!outputText) throw new Error('Pi completed without a final assistant message.');
  return { outputText, continuation: { sessionId } };
}

export function parsePiModels(stdout) {
  const lines = stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines[0]?.startsWith('provider')) lines.shift();
  return lines.map((line) => {
    const [provider, model] = line.split(/\s+/u);
    return provider && model ? `${provider}/${model}` : '';
  }).filter(Boolean);
}

export async function listPiModels({ binary, cwd, env, signal, sandbox, details = false }) {
  if (details) return listPiModelDetails({ binary, workspace: cwd, env, signal, sandbox });
  requireSandbox(sandbox);
  const result = await runProcess({ binary, args: ['--list-models'], cwd, env, signal, sandbox });
  if (result.code !== 0) throw executionError('Pi model listing', result);
  return parsePiModels(result.stdout);
}

export function piModelDetails(model) {
  const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  return { id: model.provider + '/' + model.id, label: model.name || model.id,
    efforts: model.reasoning ? levels.filter((level) => {
      const mapped = model.thinkingLevelMap?.[level];
      return mapped !== null && (!['xhigh', 'max'].includes(level) || mapped !== undefined);
    }) : [] };
}

async function listPiModelDetails(input) {
  const rpc = openJsonChannel(input, ['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills']);
  const abort = () => { void rpc.close(); };
  input.signal?.addEventListener('abort', abort, { once: true });
  try {
    input.signal?.throwIfAborted();
    const result = await rpc.request({ type: 'get_available_models' });
    return (result.models || result).map(piModelDetails);
  } finally {
    input.signal?.removeEventListener('abort', abort);
    await rpc.close();
  }
}
