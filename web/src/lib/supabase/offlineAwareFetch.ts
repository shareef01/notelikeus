/**
 * The Supabase client's fetch. A request fails at once while the browser reports no connection,
 * and one still waiting is failed when the connection drops. Firefox otherwise left such requests
 * pending (measured with Playwright's offline mode): pushes run one after another, so a push stuck
 * in flight was never retried after reconnecting and the editor said "Syncing…" for good.
 * Chromium already fails them; the rejection is the same TypeError fetch gives for a lost network.
 */
const waiting = new Set<AbortController>();

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    for (const controller of waiting) controller.abort(new TypeError('Failed to fetch: the network connection was lost'));
  });
}

export const offlineAwareFetch: typeof fetch = async (input, init) => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new TypeError('Failed to fetch: the browser is offline');
  }
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const forward = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) forward();
  else callerSignal?.addEventListener('abort', forward, { once: true });
  waiting.add(controller);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    waiting.delete(controller);
    callerSignal?.removeEventListener('abort', forward);
  }
};
