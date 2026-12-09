import { codexUsage } from './usage.mjs';
import { codexThreadTracker } from './thread-tracker.mjs';

export function codexModels(request, argv = [], cwd = process.cwd()) {
  const threads = codexThreadTracker(), turns = new Set();
  const modelArg = argv.findIndex(arg => arg === '--model' || arg === '-m');
  const configured = modelArg >= 0 ? argv[modelArg + 1] : argv.find(arg => arg.startsWith('--model='))?.slice(8);
  let root, model, effort, selected, selectedEffort, tuiModel, tuiEffort, defaultModel;
  let initialized = false, hadTurn = false, busy = false;
  let turnId, starting, stopping, onCompletion;
  const control = async input => {
    // Let the TUI establish the first conversation and all its launch settings.
    // Subsequent WebChat prompts and interrupts bypass its keyboard/focus state.
    if (!root) return { supported: false };
    if (input.action === 'send') {
      if (busy || starting || stopping) throw new Error('Wait for the current turn to finish.');
      busy = true;
      starting = request('turn/start', { threadId: root, input: [{ type: 'text', text: input.text }],
        ...(model ? { model } : {}), ...(effort !== undefined ? { effort } : {}) });
      try {
        const result = await starting;
        if (!result?.turn?.id) throw new Error('The native agent did not acknowledge the message.');
        if (busy) turnId = result.turn.id;
        return { supported: true, submitted: true };
      } catch (error) {
        // A timeout may follow acceptance. Keep the turn locked until native completion or interrupt.
        if (error.code !== 'ETIMEDOUT') busy = false;
        throw error;
      } finally { starting = null; }
    }
    if (stopping) return stopping;
    stopping = (async () => {
      if (starting) await starting.catch(() => {});
      if (!busy) return { supported: true, stoppedConfirmed: true };
      if (!turnId) throw new Error('The agent has not acknowledged the turn yet. Try stopping again shortly.');
      const activeTurn = turnId;
      let timer;
      const completed = new Promise(resolve => {
        onCompletion = resolve;
        timer = setTimeout(resolve, 2000);
      });
      try {
        await request('turn/interrupt', { threadId: root, turnId: activeTurn });
        await completed;
        return { supported: true, interruptRequested: true, stoppedConfirmed: !busy };
      } finally { clearTimeout(timer); onCompletion = null; }
    })().finally(() => { stopping = null; });
    return stopping;
  };
  return {
    control,
    ready: () => initialized || Boolean(root),
    usage: async () => codexUsage(await request('account/rateLimits/read', {})),
    async list() {
      const models = []; let cursor = null;
      do {
        const page = await request('model/list', { cursor, limit: 100 });
        if (!Array.isArray(page.data)) throw new Error('Invalid Codex model catalog.');
        const nativeDefault = page.data.find(row => row.isDefault === true);
        if (nativeDefault) defaultModel = nativeDefault.model || nativeDefault.id;
        models.push(...page.data.map(row => ({ id: row.model || row.id, label: row.displayName, description: row.description,
          efforts: (row.supportedReasoningEfforts || []).map(value => value.reasoningEffort), defaultEffort: row.defaultReasoningEffort })));
        if (page.nextCursor && page.nextCursor === cursor || models.length > 10000) throw new Error('Invalid Codex model cursor.');
        cursor = page.nextCursor;
      } while (cursor);
      return models;
    },
    async current() {
      if (root || selected) return model;
      const { config } = await request('config/read', { cwd, includeLayers: false });
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid Codex model configuration.');
      // A new TUI creates its root thread only on the first prompt. Reading its
      // effective config and explicit catalog default must not create that thread.
      if (!root && !selected) {
        model = configured || config.model || defaultModel;
        effort = config.model_reasoning_effort;
      }
      return model;
    },
    effort: () => effort,
    busy: () => busy,
    async set(id, level) {
      // App-server applies model overrides on turn/start. Rejoining a loaded thread does not
      // change its configuration, and a new thread may not have a persisted rollout yet.
      selected = model = id;
      selectedEffort = effort = level ?? null;
      return { pending: true };
    },
    client(record) {
      if (record.method === 'initialized') initialized = true;
      threads.client(record);
      if (record.method === 'turn/start' && record.params?.threadId === root) {
        const nativeModel = record.params.model;
        if (nativeModel && tuiModel && (nativeModel !== tuiModel || hadTurn && record.params.effort !== tuiEffort)) selected = null;
        hadTurn = true;
        tuiModel = nativeModel;
        tuiEffort = record.params.effort;
        if (selected) record.params = { ...record.params, model: selected, effort: selectedEffort };
        busy = true;
        if (record.id !== undefined && turns.size < 100) turns.add(record.id);
      }
      return record;
    },
    receive(record) {
      if (turns.delete(record.id) && record.error) busy = false;
      if (threads.receive(record)) {
        root = threads.current; tuiModel = record.result.model; model = selected || tuiModel;
        tuiEffort = record.result.reasoningEffort; effort = selected ? selectedEffort : tuiEffort;
      }
      if (record.params?.threadId !== root) return;
      if (record.method === 'turn/started') { busy = true; turnId = record.params.turn?.id; }
      if (record.method === 'turn/completed' && record.params.turn?.id === turnId) {
        busy = false; turnId = null; onCompletion?.();
      }
      if (record.method === 'thread/settings/updated' && record.params.model) model = record.params.model;
      if (record.method === 'thread/settings/updated' && Object.hasOwn(record.params, 'reasoningEffort')) effort = record.params.reasoningEffort;
    }
  };
}
