import { afterEach, describe, expect, it, vi } from 'vitest';
import { offlineAwareFetch } from '@/lib/supabase/offlineAwareFetch';

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
}

afterEach(() => {
  setOnline(true);
  vi.unstubAllGlobals();
});

describe('offlineAwareFetch', () => {
  it('fails at once while the browser reports no connection', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    setOnline(false);
    await expect(offlineAwareFetch('http://127.0.0.1/rest')).rejects.toBeInstanceOf(TypeError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Firefox left such requests pending; a push stuck in flight blocked every later sync.
  it('fails a request still waiting when the connection drops', async () => {
    vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))));
    const request = offlineAwareFetch('http://127.0.0.1/rest');
    window.dispatchEvent(new Event('offline'));
    await expect(request).rejects.toBeInstanceOf(TypeError);
  });

  it('still honours the caller\'s own abort signal', async () => {
    vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))));
    const caller = new AbortController();
    const request = offlineAwareFetch('http://127.0.0.1/rest', { signal: caller.signal });
    caller.abort(new Error('caller'));
    await expect(request).rejects.toThrow('caller');
  });
});
