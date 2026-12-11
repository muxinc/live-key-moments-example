import { ReadableStream, WritableStream, TransformStream } from 'web-streams-polyfill';
import structuredCloneShim from '@ungap/structured-clone';
import { getRandomValues } from 'expo-crypto';

const g = globalThis as any;

// Hermes has no WebTransport, crypto.getRandomValues or AbortSignal.prototype.throwIfAborted.
// The Web Streams, TextEncoder and the rest are guarded because they vary by React Native version.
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
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

if (g.AbortSignal && !g.AbortSignal.any) {
  g.AbortSignal.any = function any(signals: AbortSignal[]) {
    const controller = new AbortController();
    for (const signal of signals) {
      if (signal.aborted) {
        controller.abort((signal as any).reason);
        return controller.signal;
      }
    }
    for (const signal of signals) {
      signal.addEventListener('abort', () => controller.abort((signal as any).reason), { once: true } as any);
    }
    return controller.signal;
  };
}
