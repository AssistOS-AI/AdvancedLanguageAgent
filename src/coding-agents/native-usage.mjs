// Public quota records only. Authentication, account identifiers and native diagnostics stay in the agent.
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const finite = value => typeof value === 'number' && Number.isFinite(value);
export const timestamp = value => typeof value === 'string' ? Date.parse(value) : value;
const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 160) : '';

export function usageLimit({ id, label, usedPercent, remainingPercent, remaining, total, unit,
  resetsAt, durationMs, period, headerEligible = true }) {
  let percent = finite(remainingPercent) ? remainingPercent : finite(usedPercent) ? 100 - usedPercent : null;
  if (percent === null && finite(remaining) && finite(total) && total > 0) percent = 100 * remaining / total;
  return { id: text(id), label: text(label) || 'Usage limit',
    remainingPercent: percent === null ? null : Math.max(0, Math.min(100, percent)),
    remaining: finite(remaining) ? Math.max(0, remaining) : null, unit: text(unit),
    resetsAt: finite(timestamp(resetsAt)) && timestamp(resetsAt) > 0 ? timestamp(resetsAt) : null,
    period: period === 'weekly' || durationMs === WEEK_MS ? 'weekly' : period === 'monthly' ? 'monthly' : 'other',
    headerEligible: headerEligible === true };
}

export function usageResult(limits, state = 'unsupported') {
  return { usageState: limits.length ? 'ready' : state, limits };
}

export function usageController(adapter, { now = Date.now, timeoutMs = 10000 } = {}) {
  let cache, expires = 0, pending, key;
  return async () => {
    let current;
    try { current = await adapter.current?.(); }
    catch { return { ok: true, usageState: 'unavailable', limits: [], fetchedAt: now() }; }
    if (key !== current) { key = current; cache = null; expires = 0; }
    if (cache && now() < expires) return cache;
    if (pending) return pending;
    const selected = key;
    pending = (async () => {
      let timer, result;
      try {
        const raw = await Promise.race([
          Promise.resolve().then(() => adapter.usage?.() ?? usageResult([])),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Usage timeout')), timeoutMs); })
        ]);
        const limits = (Array.isArray(raw?.limits) ? raw.limits : []).slice(0, 64).map(usageLimit);
        const usageState = ['ready', 'unsupported', 'unavailable', 'authentication-required'].includes(raw?.usageState)
          ? raw.usageState : 'unavailable';
        result = { ok: true, usageState, limits, fetchedAt: finite(raw?.fetchedAt) ? raw.fetchedAt : now() };
      } catch { result = { ok: true, usageState: 'unavailable', limits: [], fetchedAt: now() }; }
      finally { clearTimeout(timer); }
      if (key !== selected) return { ok: true, usageState: 'unavailable', limits: [], fetchedAt: now() };
      cache = result; expires = now() + 60000;
      return result;
    })();
    try { return await pending; } finally { pending = null; }
  };
}
