// OpenCode 2.5 TUI contract: HTTP session APIs plus synchronous UI selection.
export function openCodeContext({ model = 'one', variant, resumed = false } = {}) {
  const calls = [], sessions = new Map(), active = {}, inbox = [];
  let route = resumed ? { type: 'session', sessionID: 'root' } : { type: 'home' };
  let selection = { providerID: 'vendor', modelID: model, variant };
  const ref = () => ({ providerID: selection.providerID, id: selection.modelID, ...(selection.variant ? { variant: selection.variant } : {}) });
  if (resumed) sessions.set('root', { id: 'root', model: ref() });
  const ctx = { location: { directory: '/workspace/project' },
    ui: { model: { current: () => selection }, router: {
      current: () => route, navigate: value => { route = value; calls.push(['navigate', value]); }
    } },
    data: { session: { get: id => sessions.get(id) } },
    client: { model: {
      list: async () => ({ data: [{ providerID: 'vendor', id: model, variants: [{ id: 'high' }] },
        { providerID: 'vendor', id: 'other' }] }),
      default: async () => ({ data: { providerID: 'vendor', id: 'native-default' } })
    }, session: {
      get: async ({ sessionID }) => { assertSession(sessionID); return sessions.get(sessionID); },
      create: async input => { calls.push(['create', input]); const session = { id: 'root', ...input }; sessions.set('root', session); return session; },
      switchModel: async input => { calls.push(['switchModel', input]); assertSession(input.sessionID); sessions.get(input.sessionID).model = input.model; },
      active: async () => ({ ...active }),
      prompt: async input => { calls.push(['prompt', input]); assertSession(input.sessionID); active[input.sessionID] = { type: 'running' }; return { id: 'message' }; },
      interrupt: async input => { calls.push(['interrupt', input]); delete active[input.sessionID]; return { interrupted: true }; },
      inbox: { list: async () => [...inbox], cancel: async input => { calls.push(['cancel', input]); inbox.splice(inbox.findIndex(item => item.id === input.inboxID), 1); } }
    } }
  };
  const assertSession = id => { if (!sessions.has(id)) throw new Error('Unknown session'); };
  return { ctx, calls, sessions, active, inbox, select: value => { selection = value; } };
}
