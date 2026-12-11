export class ByteQueue {
  private bytes = new Uint8Array(0);
  private start = 0;

  push(chunk: Uint8Array): void {
    const rest = this.bytes.subarray(this.start);
    const merged = new Uint8Array(rest.length + chunk.length);
    merged.set(rest);
    merged.set(chunk, rest.length);
    this.bytes = merged;
    this.start = 0;
  }

  get length(): number {
    return this.bytes.length - this.start;
  }

  peek(length: number): DataView | undefined {
    if (this.length < length) return undefined;
    return new DataView(this.bytes.buffer, this.bytes.byteOffset + this.start, length);
  }

  take(length: number): Uint8Array {
    if (this.length < length) throw new Error(`asked for ${length} bytes, ${this.length} queued`);
    const out = this.bytes.slice(this.start, this.start + length);
    this.start += length;
    return out;
  }
}

export function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}
