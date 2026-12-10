// Native admission and interruption do not depend on terminal focus or key bindings.
export function openCodeControl({ client, readRoot, ensureRoot, options, changing }) {
  let starting, stopping;
  const busy = async () => {
    if (starting || stopping) return true;
    const session = await readRoot();
    return Boolean(session && (await client.session.active(options()))[session.id]);
  };
  return { busy, async control(input) {
    if (input.action === 'send') {
      if (starting || stopping || changing()) throw new Error('Wait for the current turn to finish.');
      starting = (async () => {
        const session = await ensureRoot();
        if ((await client.session.active(options()))[session.id]) throw new Error('Wait for the current turn to finish.');
        const admitted = await client.session.prompt({ sessionID: session.id, text: input.text }, options());
        if (!admitted?.id) throw new Error('The native agent did not acknowledge the message.');
        return { supported: true, submitted: true };
      })();
      try { return await starting; } finally { starting = null; }
    }
    if (stopping) return stopping;
    stopping = (async () => {
      // Wait for bounded admission so an interrupt cannot race ahead of this prompt.
      if (starting) await starting.catch(() => {});
      const session = await readRoot();
      if (!session) return { supported: true, stoppedConfirmed: true };
      const request = { sessionID: session.id };
      const stopOptions = { signal: AbortSignal.timeout(6000) };
      await client.session.interrupt({ ...request, resume: false }, stopOptions);
      const queued = await client.session.inbox.list(request, stopOptions);
      for (const item of queued) await client.session.inbox.cancel({ ...request, inboxID: item.id }, stopOptions);
      const deadline = Date.now() + 2000;
      do {
        const active = await client.session.active(stopOptions);
        if (!active[session.id]) return { supported: true, stoppedConfirmed: true };
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (Date.now() < deadline);
      return { supported: true, stoppedConfirmed: false };
    })().finally(() => { stopping = null; });
    return stopping;
  } };
}
