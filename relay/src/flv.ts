import { ByteQueue } from './byte-queue.ts';

export type FlvPacket =
  | { kind: 'video-config'; avcC: Uint8Array }
  | { kind: 'video'; ptsMs: number; key: boolean; avcc: Uint8Array }
  | { kind: 'audio-config'; audioSpecificConfig: Uint8Array }
  | { kind: 'audio'; ptsMs: number; frame: Uint8Array };

const HEADER_LENGTH = 9;
const TAG_HEADER_LENGTH = 11;
const PREVIOUS_TAG_SIZE_LENGTH = 4;
const TAG_AUDIO = 8;
const TAG_VIDEO = 9;
const CODEC_AVC = 7;
const SOUND_FORMAT_AAC = 10;
const FRAME_KEY = 1;
const FRAME_COMMAND = 5;

export function createFlvReader(): { push(chunk: Uint8Array): FlvPacket[] } {
  const queue = new ByteQueue();
  let headerRead = false;

  return {
    push(chunk) {
      queue.push(chunk);
      const packets: FlvPacket[] = [];
      if (!headerRead) {
        const header = queue.peek(HEADER_LENGTH);
        if (!header) return packets;
        const signature = String.fromCharCode(header.getUint8(0), header.getUint8(1), header.getUint8(2));
        if (signature !== 'FLV') throw new Error(`not an FLV stream: starts with ${JSON.stringify(signature)}`);
        const dataOffset = header.getUint32(5);
        if (!queue.peek(dataOffset + PREVIOUS_TAG_SIZE_LENGTH)) return packets;
        queue.take(dataOffset + PREVIOUS_TAG_SIZE_LENGTH);
        headerRead = true;
      }
      for (;;) {
        const header = queue.peek(TAG_HEADER_LENGTH);
        if (!header) return packets;
        const dataSize = (header.getUint8(1) << 16) | header.getUint16(2);
        const total = TAG_HEADER_LENGTH + dataSize + PREVIOUS_TAG_SIZE_LENGTH;
        if (queue.length < total) return packets;
        const tagType = header.getUint8(0) & 0x1f;
        const timestampMs = (header.getUint8(7) << 24) | (header.getUint8(4) << 16) | header.getUint16(5);
        const tag = queue.take(total);
        const data = tag.subarray(TAG_HEADER_LENGTH, TAG_HEADER_LENGTH + dataSize);
        const packet =
          tagType === TAG_VIDEO ? readVideo(data, timestampMs) : tagType === TAG_AUDIO ? readAudio(data, timestampMs) : undefined;
        if (packet) packets.push(packet);
      }
    },
  };
}

function readVideo(data: Uint8Array, dtsMs: number): FlvPacket | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const first = view.getUint8(0);
  if (first & 0x80) throw new Error('enhanced RTMP video (HEVC, AV1 or VP9) is not supported: send H.264');
  const frameType = (first >> 4) & 0x07;
  const codecId = first & 0x0f;
  if (codecId !== CODEC_AVC) throw new Error(`FLV video codec ${codecId} is not supported: send H.264`);
  if (frameType === FRAME_COMMAND) return undefined;
  const packetType = view.getUint8(1);
  const compositionMs = (view.getUint32(1) << 8) >> 8;
  const payload = data.subarray(5);
  if (packetType === 0) {
    const lengthSize = (payload[4] & 0x03) + 1;
    if (payload[0] !== 1 || lengthSize !== 4) {
      throw new Error(`unsupported avcC record: version ${payload[0]}, ${lengthSize}-byte NAL lengths`);
    }
    return { kind: 'video-config', avcC: payload };
  }
  if (packetType === 1) return { kind: 'video', ptsMs: dtsMs + compositionMs, key: frameType === FRAME_KEY, avcc: payload };
  return undefined;
}

function readAudio(data: Uint8Array, ptsMs: number): FlvPacket {
  const soundFormat = data[0] >> 4;
  if (soundFormat !== SOUND_FORMAT_AAC) throw new Error(`FLV sound format ${soundFormat} is not supported: send AAC`);
  const payload = data.subarray(2);
  return data[1] === 0 ? { kind: 'audio-config', audioSpecificConfig: payload } : { kind: 'audio', ptsMs, frame: payload };
}
