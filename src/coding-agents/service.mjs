import { closeSync, existsSync, fstatSync, realpathSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ALAError, EXIT_CODES } from '../errors.mjs';
import { createPermissionRequestManager, validatePermissionMode } from '../permission-requests.mjs';
import { pinDirectory, pinFolderMounts } from './folders.mjs';
import { sandboxCapabilities as detectSandboxCapabilities } from './sandbox-backend.mjs';
import { createPrivateFolders, UNSUPPORTED_MOUNTS_MESSAGE, usesMountNamespace } from './seatbelt.mjs';
import { parseMcpServers } from './mcp-servers.mjs';
import { AGENTS, AGENT_NAMES, approvalAgentLabels, enumerate, getAgent } from './registry.mjs';

// Embedding tests may inject runners or model listers; otherwise each agent's adapter supplies them.
async function resolveRunner(name, live, runners) {
  if (runners) return runners[name];
  const adapter = await getAgent(name).adapter();
  return (live && adapter.runLive) || adapter.run;
}

async function resolveModelLister(name, modelListers) {
  return modelListers ? modelListers[name] : (await getAgent(name).adapter()).listModels;
}

function fullAccessOnlyMessage() {
  const labels = AGENTS.filter((agent) => !agent.capabilities.approvals).map((agent) => agent.label);
  return `${enumerate(labels, { word: 'and', serial: false })} support full-access only; `
    + `select full-access or use ${approvalAgentLabels()}.`;
}

export function createCodingAgentService({
  agents,
  workspace: requestedWorkspace = null,
  workspaceTarget = null,
  home = null,
  folders = [],
  ignoredPaths = [],
  workspaceIdentity = null,
  folderIdentities = {},
  mcpServers = null,
  models = {},
  efforts = {},
  defaultAgent = null,
  cwd = process.cwd(),
  env = process.env,
  logger = null,
  eventSink = null,
  sessionState = null,
  permissionMode = 'full-access',
  permissionRequests = null,
  runners = null,
  modelListers = null
}) {
  let requestedPermissionMode = validatePermissionMode(permissionMode);
  permissionRequests ??= createPermissionRequestManager({ eventSink, logger });
  let activeController = null;
  const available = agents.filter((record) => record.available);
  const capabilities = detectSandboxCapabilities(env);
  const seatbelt = capabilities.backend === 'seatbelt';
  const bwrap = seatbelt ? null : capabilities.launcher;
  const bindDescriptors = capabilities.bindDescriptors;
  // Seatbelt rules follow paths: it can neither bind a recorded descriptor nor place a folder elsewhere.
  if (seatbelt && (workspaceIdentity || Object.keys(folderIdentities).length)) {
    throw new ALAError('--expect-dir requires descriptor binds, which the macOS Seatbelt sandbox cannot provide.',
      EXIT_CODES.execution);
  }
  if (seatbelt && usesMountNamespace({ workspace: requestedWorkspace, workspaceTarget, folders })) {
    throw new ALAError(UNSUPPORTED_MOUNTS_MESSAGE, EXIT_CODES.execution);
  }
  if (bwrap && !bindDescriptors && (workspaceIdentity || Object.keys(folderIdentities).length)) {
    throw new ALAError('--expect-dir requires a Bubblewrap with --bind-fd.', EXIT_CODES.execution);
  }
  // Each directory is opened once here and bound by descriptor for every process of this service.
  const pins = [];
  const pinnedFolders = pinFolderMounts(folders, cwd, folderIdentities);
  pins.push(...pinnedFolders.map((mount) => mount.fd));
  const workspacePin = requestedWorkspace && (workspaceIdentity || existsSync(requestedWorkspace))
    ? pinDirectory(workspaceIdentity ? requestedWorkspace : realpathSync(requestedWorkspace), workspaceIdentity) : null;
  if (workspacePin) pins.push(workspacePin.fd);
  const releasePins = () => { for (const fd of pins.splice(0)) closeSync(fd); };
  // Seatbelt re-checks each granted directory against the identity it had when it was opened here.
  const identities = seatbelt ? [
    ...(workspacePin ? [{ source: workspacePin.source, identity: workspacePin.identity }] : []),
    ...pinnedFolders.map(({ source, fd }) => {
      const stat = fstatSync(fd, { bigint: true });
      return { source, identity: `${stat.dev}:${stat.ino}` };
    })
  ] : [];
  const privateFolders = seatbelt ? createPrivateFolders() : null;
  // Directories that only exist at spawn time (an auto-created workspace, --home, state folders) are recorded there.
  const recorded = seatbelt ? new Map() : null;
  // An older Bubblewrap binds by path. That remains open only to a caller that recorded no identity.
  const folderMounts = bindDescriptors ? pinnedFolders : pinnedFolders.map(({ fd, ...mount }) => mount);
  if (!bindDescriptors) releasePins();
  const sandboxCapabilities = {
    bwrap,
    privateProc: capabilities.privateProc
  };
  let workspace = workspacePin?.source ?? requestedWorkspace;
  let sandboxWorkspace = workspaceTarget;
  let workspacePrepared = false;
  const configuredMcpServers = parseMcpServers(mcpServers);
  let activeName = sessionState?.record.agent || null;
  let continuation = sessionState?.record.continuation || null;
  let sendLive = null;
  let executing = false;
  const configuredModels = { ...models };
  const configuredEfforts = { ...efforts };
  let outputSink = null;

  async function prepareWorkspace() {
    // A caller-supplied cwd is used as-is. Without one ALA retains an owned
    // temporary directory so the execution can be inspected after it finishes.
    if (!workspace) workspace = await mkdtemp(join(tmpdir(), 'ala-agent-'));
    if (!sandboxWorkspace) sandboxWorkspace = workspace;
    workspacePrepared = true;
  }

  async function ensureWorkspace() {
    if (!workspacePrepared) await prepareWorkspace();
  }

  function select(requested = 'auto') {
    if (activeName) {
      if (requested !== 'auto' && requested !== activeName) {
        throw new ALAError(`Coding-agent session is already pinned to ${activeName}.`, EXIT_CODES.usage);
      }
      const pinned = available.find((record) => record.name === activeName);
      if (!pinned) throw new Error(`Saved coding agent is unavailable: ${activeName}`);
      return pinned;
    }
    // auto: the configured default agent when it is installed, otherwise the first available.
    const selected = requested === 'auto'
      ? available.find((record) => record.name === defaultAgent) || available[0]
      : available.find((record) => record.name === requested);
    if (!selected) throw new ALAError(`Coding agent is not available: ${requested}`, EXIT_CODES.execution);
    return selected;
  }

  function executionContext(selected) {
    return {
      hostWorkspace: workspace,
      workspace: sandboxWorkspace,
      sandbox: {
        hostWorkspace: workspace,
        ...(bindDescriptors && workspacePin ? { workspaceFd: workspacePin.fd } : {}),
        workspaceTarget: sandboxWorkspace,
        backend: selected.name,
        ...(home ? { home } : {}),
        folders: folderMounts,
        ignoredPaths,
        bwrap: sandboxCapabilities.bwrap,
        ...(sandboxCapabilities.privateProc ? { privateProc: true } : {}),
        ...(seatbelt ? { capabilities, identities, privateFolders, recorded } : {})
      }
    };
  }

  return {
    agents,
    permissionRequests,
    async execute(prompt, { agent = 'auto', signal = null } = {}) {
      if (executing) throw new Error('Coding-agent session is already executing.');
      const selected = select(agent);
      const turnPermissionMode = requestedPermissionMode;
      const turnModel = configuredModels[selected.name] || null;
      const turnEffort = configuredEfforts[selected.name] || null;
      if (getAgent(selected.name)?.capabilities.approvals === false && turnPermissionMode === 'ask-for-approval') {
        throw new ALAError(fullAccessOnlyMessage(), EXIT_CODES.usage);
      }
      executing = true;
      const controller = new AbortController();
      activeController = controller;
      const abort = () => {
        controller.abort(signal.reason);
        permissionRequests.cancelAll('cancelled');
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      let emitted = false;
      let nativeCall = false;
      let endsWithNewline = true;
      const onVisibleText = outputSink || eventSink ? (value, metadata = {}) => {
        const text = String(value || '');
        if (!text && !metadata.outputComplete) return;
        if (text) {
          emitted = true;
          endsWithNewline = text.endsWith('\n');
          outputSink?.(text);
        }
        eventSink?.({ type: 'coding-agent-message', agent: selected.name, message: text,
          outputKind: metadata.outputKind === 'assistant' ? 'assistant' : 'output',
          outputComplete: metadata.outputComplete === true,
          ...(typeof metadata.outputId === 'string' ? { outputId: metadata.outputId } : {}) });
      } : null;
      try {
        controller.signal.throwIfAborted();
        await ensureWorkspace();
        controller.signal.throwIfAborted();
        if (turnEffort) {
          const listModels = await resolveModelLister(selected.name, modelListers);
          nativeCall = true;
          const catalog = await listModels({ binary: selected.binary,
            cwd: sandboxWorkspace, env, signal: controller.signal, details: true, ...executionContext(selected) });
          nativeCall = false;
          if (!catalog.find((entry) => entry.id === turnModel)?.efforts?.includes(turnEffort)) {
            throw new ALAError('The selected model does not advertise this effort: ' + turnEffort, EXIT_CODES.usage);
          }
        }
        activeName = selected.name;
        await sessionState?.save({ agent: activeName });
        controller.signal.throwIfAborted();
        logger?.debug?.(`coding-agent: backend=${selected.name}, workspace=${sandboxWorkspace}`);
        eventSink?.({
          type: 'coding-agent-selected',
          agent: selected.name,
          permissionMode: turnPermissionMode,
          ...(configuredModels[selected.name] ? { model: configuredModels[selected.name] } : {})
        });
        const live = Boolean(sessionState) || turnPermissionMode === 'ask-for-approval';
        const runner = await resolveRunner(selected.name, live, runners);
        nativeCall = true;
        const result = await runner({
          binary: selected.binary,
          prompt,
          ...executionContext(selected),
          continuation,
          model: turnModel,
          effort: turnEffort,
          websearch: true,
          permissionMode: turnPermissionMode,
          permissionRequests,
          mcpServers: configuredMcpServers,
          env,
          signal: controller.signal,
          onVisibleText,
          onSession: async (value) => {
            continuation = value;
            await sessionState?.save({ continuation });
          },
          setMessageHandler: (handler) => { sendLive = handler; }
        });
        nativeCall = false;
        controller.signal.throwIfAborted();
        continuation = result.continuation;
        await sessionState?.save({ continuation });
        eventSink?.({ type: 'coding-agent-final', agent: selected.name, message: result.outputText });
        return result.outputText;
      } catch (error) {
        // Only a failed native invocation emits this record; assistant/tool output uses coding-agent-message.
        if (nativeCall && !controller.signal.aborted && error?.name !== 'AbortError' && error?.exitCode !== EXIT_CODES.interrupted) {
          const failure = error?.failure;
          eventSink?.({ type: 'coding-agent-failed', agent: selected.name,
            message: String(error?.message || error).slice(0, 8192),
            ...(failure && typeof failure === 'object' ? { failure: {
              ...(typeof failure.code === 'string' ? { code: failure.code.slice(0, 100) } : {}),
              ...(Number.isInteger(failure.httpStatus) ? { httpStatus: failure.httpStatus } : {})
            } } : {}) });
        }
        if (error?.continuation) {
          continuation = error.continuation;
          await sessionState?.save({ continuation });
        }
        throw error;
      } finally {
        permissionRequests.cancelAll('expired');
        signal?.removeEventListener('abort', abort);
        activeController = null;
        executing = false;
        sendLive = null;
        if (emitted && !endsWithNewline) outputSink?.('\n');
      }
    },
    async sendMessage(message) {
      if (!sendLive) return { delivery: 'queued' };
      return sendLive(message);
    },
    async listModels(name, { signal = null, details = false } = {}) {
      const selected = available.find((record) => record.name === name);
      if (!selected) throw new ALAError(`Coding agent is not available: ${name}`, EXIT_CODES.execution);
      await ensureWorkspace();
      const listModels = await resolveModelLister(name, modelListers);
      return listModels({
        binary: selected.binary,
        details,
        cwd: sandboxWorkspace,
        env,
        signal,
        ...executionContext(selected)
      });
    },
    setModel(name, model, effort = null) {
      if (!AGENT_NAMES.includes(name)) {
        throw new ALAError(`Unknown coding agent: ${name}`, EXIT_CODES.usage);
      }
      if (effort) configuredEfforts[name] = effort;
      else delete configuredEfforts[name];
      if (model === null || model === undefined || String(model).trim() === '') delete configuredModels[name];
      else configuredModels[name] = String(model).trim();
    },
    // Sets or clears the effort of the backend's configured model; support is checked at execution time.
    setEffort(name, effort = null) {
      if (!AGENT_NAMES.includes(name)) {
        throw new ALAError(`Unknown coding agent: ${name}`, EXIT_CODES.usage);
      }
      if (!effort) { delete configuredEfforts[name]; return; }
      if (!configuredModels[name]) throw new ALAError(`${name} effort requires a configured model.`, EXIT_CODES.usage);
      configuredEfforts[name] = effort;
    },
    setDefaultAgent(name) {
      if (!AGENT_NAMES.includes(name)) throw new ALAError(`Unknown coding agent: ${name}`, EXIT_CODES.usage);
      defaultAgent = name;
    },
    setPermissionMode(mode) {
      requestedPermissionMode = validatePermissionMode(mode);
    },
    setOutputSink(nextOutputSink) {
      outputSink = typeof nextOutputSink === 'function' ? nextOutputSink : null;
    },
    cancel(reason = 'cancelled') {
      activeController?.abort(new ALAError(`Execution interrupted: ${reason}`, EXIT_CODES.interrupted));
      permissionRequests.cancelAll('cancelled');
    },
    async close() {
      this.cancel('closed');
      permissionRequests.setReplyCapability(false);
      continuation = null;
      activeName = null;
      releasePins();
      privateFolders?.close();
    }
  };
}
