import { ReadableStream, WritableStream, TransformStream } from 'web-streams-polyfill';
import structuredCloneShim from '@ungap/structured-clone';
import { getRandomValues } from 'expo-crypto';

const g = globalThis as any;

function urlGaps(): string[] {
  const gaps: string[] = [];
  try {
    const u = new URL('https://relay.example/a?jwt=x');
    for (const m of ['has', 'get', 'getAll', 'set', 'delete']) {
      try { (u.searchParams as any)[m]('jwt', 'y'); } catch { gaps.push(`URLSearchParams.${m}`); }
    }
    try { u.pathname = '/b'; if (u.href !== 'https://relay.example/b?jwt=y' && !u.href.includes('/b')) gaps.push('URL.pathname='); } catch { gaps.push('URL.pathname='); }
  } catch { gaps.push('URL'); }
  return gaps;
}

export const missingBeforePolyfills = [
  'ReadableStream', 'WritableStream', 'TransformStream', 'TextEncoder', 'TextDecoder', 'structuredClone',
  'DOMException', 'WebTransport', 'WebSocket', 'performance', 'queueMicrotask', 'BigInt', 'AbortController',
].filter((name) => typeof g[name] === 'undefined')
  .concat(typeof g.crypto?.getRandomValues === 'function' ? [] : ['crypto.getRandomValues'])
  .concat(typeof g.AbortSignal?.any === 'function' ? [] : ['AbortSignal.any'])
  .concat(typeof (Promise as any).withResolvers === 'function' ? [] : ['Promise.withResolvers'])
  .concat(typeof g.AbortSignal?.prototype?.throwIfAborted === 'function' ? [] : ['AbortSignal.throwIfAborted'])
  .concat(typeof g.AbortSignal?.timeout === 'function' ? [] : ['AbortSignal.timeout'])
  .concat(urlGaps());

// url polyfill removed for the minimal-set check

if (g.AbortSignal && !g.AbortSignal.prototype.throwIfAborted) {
  g.AbortSignal.prototype.throwIfAborted = function throwIfAborted(this: AbortSignal) {
    if (this.aborted) throw (this as any).reason ?? new g.DOMException('This operation was aborted', 'AbortError');
  };
}

if (!g.ReadableStream) g.ReadableStream = ReadableStream;
if (!g.WritableStream) g.WritableStream = WritableStream;
if (!g.TransformStream) g.TransformStream = TransformStream;
if (!g.TextEncoder || !g.TextDecoder) require('fast-text-encoding');
if (!g.structuredClone) g.structuredClone = structuredCloneShim;
if (!g.crypto) g.crypto = {};
if (!g.crypto.getRandomValues) g.crypto.getRandomValues = getRandomValues;

if (!g.DOMException) {
  g.DOMException = class DOMException extends Error {
    constructor(message?: string, name = 'Error') {
      super(message);
      this.name = name;
    }
  };
}

if (!(Promise as any).withResolvers) {
  (Promise as any).withResolvers = function withResolvers<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
}

if (g.AbortSignal && !g.AbortSignal.any) {
  g.AbortSignal.any = function any(signals: AbortSignal[]) {
    const controller = new AbortController();
    for (const signal of signals) {
      if (signal.aborted) { controller.abort((signal as any).reason); return controller.signal; }
    }
    for (const signal of signals) {
      signal.addEventListener('abort', () => controller.abort((signal as any).reason), { once: true } as any);
    }
    return controller.signal;
  };
}
