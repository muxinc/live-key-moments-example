const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const AAC_LC = 2;

export function readAacLcConfig(asc: Uint8Array): { sampleRate: number; channels: number } {
  if (asc.length < 2) throw new Error(`AudioSpecificConfig of ${asc.length} bytes is too short`);
  const objectType = asc[0] >> 3;
  if (objectType !== AAC_LC) throw new Error(`audio object type ${objectType} is not AAC-LC (2): send AAC-LC`);
  const sampleRate = SAMPLE_RATES[((asc[0] & 0x07) << 1) | (asc[1] >> 7)];
  if (sampleRate === undefined) throw new Error('AAC sample rate index is not a standard rate');
  const channelConfiguration = (asc[1] >> 3) & 0x0f;
  if (channelConfiguration < 1 || channelConfiguration > 7) {
    throw new Error(`AAC channel configuration ${channelConfiguration} is not supported`);
  }
  return { sampleRate, channels: channelConfiguration === 7 ? 8 : channelConfiguration };
}
