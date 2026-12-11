import type { StillHeader } from './messages.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeStill(header: StillHeader, jpeg: Uint8Array): Uint8Array {
  const json = encoder.encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.length + jpeg.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(jpeg, 4 + json.length);
  return out;
}

export function decodeStill(payload: Uint8Array): { header: StillHeader; jpeg: Uint8Array } {
  if (payload.length < 4) throw new Error(`still payload too short: ${payload.length} bytes`);
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const headerLength = view.getUint32(0);
  if (4 + headerLength > payload.length) {
    throw new Error(`still header length ${headerLength} exceeds payload of ${payload.length} bytes`);
  }
  const header = JSON.parse(decoder.decode(payload.subarray(4, 4 + headerLength))) as StillHeader;
  return { header, jpeg: payload.subarray(4 + headerLength) };
}
