import { ByteQueue, fourCC } from './byte-queue.ts';

export type SmjpegFrame = { ptsMs: number; jpeg: Uint8Array };

const MAGIC = '\0\nSMJPEG';
const PREAMBLE_LENGTH = 16;

export function createSmjpegReader(): { push(chunk: Uint8Array): SmjpegFrame[] } {
  const queue = new ByteQueue();
  let phase: 'preamble' | 'header' | 'frames' | 'done' = 'preamble';

  return {
    push(chunk) {
      queue.push(chunk);
      const frames: SmjpegFrame[] = [];
      for (;;) {
        if (phase === 'done') return frames;
        if (phase === 'preamble') {
          const preamble = queue.peek(PREAMBLE_LENGTH);
          if (!preamble) return frames;
          const magic = new TextDecoder().decode(queue.take(PREAMBLE_LENGTH).subarray(0, 8));
          if (magic !== MAGIC) throw new Error(`not an SMJPEG stream: starts with ${JSON.stringify(magic)}`);
          phase = 'header';
          continue;
        }
        const head = queue.peek(4);
        if (!head) return frames;
        const tag = fourCC(head, 0);
        if (phase === 'header') {
          if (tag === 'HEND') {
            queue.take(4);
            phase = 'frames';
            continue;
          }
          const sized = queue.peek(8);
          if (!sized || queue.length < 8 + sized.getUint32(4)) return frames;
          queue.take(8 + sized.getUint32(4));
          continue;
        }
        if (tag === 'DONE') {
          queue.take(4);
          phase = 'done';
          continue;
        }
        const chunkHeader = queue.peek(12);
        if (!chunkHeader) return frames;
        const ptsMs = chunkHeader.getUint32(4);
        const size = chunkHeader.getUint32(8);
        if (queue.length < 12 + size) return frames;
        const data = queue.take(12 + size).subarray(12);
        if (tag === 'vidD') frames.push({ ptsMs, jpeg: data });
      }
    },
  };
}
