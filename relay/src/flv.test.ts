import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { readAacLcConfig } from './aac.ts';
import { avOutputArgs } from './ffmpeg.ts';
import { type FlvPacket, createFlvReader } from './flv.ts';

function readAll(bytes: Uint8Array, chunkSize: number): FlvPacket[] {
  const reader = createFlvReader();
  const packets: FlvPacket[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) packets.push(...reader.push(bytes.subarray(i, i + chunkSize)));
  return packets;
}

function tag(type: number, timestampMs: number, data: number[]): number[] {
  const size = data.length;
  const ts = timestampMs >>> 0;
  return [
    type, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff,
    (ts >> 16) & 0xff, (ts >> 8) & 0xff, ts & 0xff, (ts >> 24) & 0xff, 0, 0, 0,
    ...data, 0, 0, 0, 11 + size,
  ];
}

const FLV_HEADER = [0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0];
const AVC_CONFIG = [1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 0];

test('ffmpeg FLV yields the avcC record, length-prefixed H.264 frames and raw AAC frames', () => {
  const flv = execFileSync('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=r=48000',
    '-t', '2', '-c:v', 'libx264', '-bf', '2', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2',
    '-f', 'flv', '-',
  ], { maxBuffer: 64 * 1024 * 1024 });
  const input = execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-i', '-', ...avOutputArgs('-')], { input: flv, maxBuffer: 64 * 1024 * 1024 });
  const packets = readAll(input, 4093);
  assert.deepEqual(readAll(input, input.length), packets, 'chunking does not change what is read');

  const videoConfig = packets.find((p) => p.kind === 'video-config');
  assert.ok(videoConfig);
  assert.equal(videoConfig.avcC[0], 1, 'avcC configurationVersion');
  assert.equal((videoConfig.avcC[4] & 3) + 1, 4, 'four-byte NAL lengths');
  const audioConfig = packets.find((p) => p.kind === 'audio-config');
  assert.ok(audioConfig);
  assert.deepEqual(readAacLcConfig(audioConfig.audioSpecificConfig), { sampleRate: 48000, channels: 2 });

  const video = packets.filter((p) => p.kind === 'video');
  assert.equal(video.length, 60);
  assert.ok(video[0].key);
  assert.equal(video.filter((v) => v.key).length, 2);
  for (const frame of video) {
    let offset = 0;
    const view = new DataView(frame.avcc.buffer, frame.avcc.byteOffset, frame.avcc.byteLength);
    while (offset < frame.avcc.length) offset += 4 + view.getUint32(offset);
    assert.equal(offset, frame.avcc.length, 'NAL lengths add up to the frame');
  }
  assert.ok(video.some((v, i) => i > 0 && v.ptsMs < video[i - 1].ptsMs), 'B-frames arrive in decode order with their own PTS');

  const audio = packets.filter((p) => p.kind === 'audio');
  assert.ok(Math.abs(audio.length - (2 * 48000) / 1024) <= 2, `${audio.length} AAC frames for 2 s`);
  assert.ok(audio.every((a) => !(a.frame[0] === 0xff && (a.frame[1] & 0xf0) === 0xf0)), 'no ADTS headers');
});

test('a video tag reads its extended timestamp and negative composition time', () => {
  const bytes = new Uint8Array([
    ...FLV_HEADER,
    ...tag(9, 0, [0x17, 0, 0, 0, 0, ...AVC_CONFIG]),
    ...tag(9, 0x01000005, [0x27, 1, 0xff, 0xff, 0xdf, 0, 0, 0, 1, 0x41]),
    ...tag(9, 0x01000006, [0x17, 2, 0, 0, 0]),
    ...tag(18, 0, [2, 0, 0]),
  ]);
  const packets = readAll(bytes, 3);
  assert.deepEqual(
    packets.map((p) => (p.kind === 'video' ? { kind: p.kind, ptsMs: p.ptsMs, key: p.key } : { kind: p.kind })),
    [{ kind: 'video-config' }, { kind: 'video', ptsMs: 0x01000005 - 33, key: false }],
  );
});

test('a source that is not H.264 and AAC is refused', () => {
  const hevc = new Uint8Array([...FLV_HEADER, ...tag(9, 0, [0x90, 0x68, 0x76, 0x63, 0x31])]);
  assert.throws(() => readAll(hevc, hevc.length), /H\.264/);
  const mp3 = new Uint8Array([...FLV_HEADER, ...tag(8, 0, [0x2f, 0xff])]);
  assert.throws(() => readAll(mp3, mp3.length), /AAC/);
  const twoByteLengths = new Uint8Array([...FLV_HEADER, ...tag(9, 0, [0x17, 0, 0, 0, 0, 1, 0x64, 0, 0x1f, 0xfd, 0xe1])]);
  assert.throws(() => readAll(twoByteLengths, twoByteLengths.length), /2-byte NAL lengths/);
});
