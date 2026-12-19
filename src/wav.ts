const headerBytes = 44;
const bytesPerFrame = 4;
const maxUint32 = 0xffff_ffff;

export function encodeWav16(sampleRate: number, left: Float32Array, right: Float32Array): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate * bytesPerFrame > maxUint32) {
    throw new RangeError("Invalid sample rate for stereo PCM16.");
  }
  if (left.length !== right.length) {
    throw new RangeError("WAV channels must have equal lengths.");
  }
  const dataBytes = left.length * bytesPerFrame;
  const riffBytes = headerBytes - 8 + dataBytes;
  if (riffBytes > maxUint32) {
    throw new RangeError("PCM data exceeds the RIFF size limit.");
  }

  const bytes = new Uint8Array(headerBytes + dataBytes);
  const header = new DataView(bytes.buffer);
  writeTag(bytes, 0, "RIFF");
  header.setUint32(4, riffBytes, true);
  writeTag(bytes, 8, "WAVE");
  writeTag(bytes, 12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * bytesPerFrame, true);
  header.setUint16(32, bytesPerFrame, true);
  header.setUint16(34, 16, true);
  writeTag(bytes, 36, "data");
  header.setUint32(40, dataBytes, true);

  for (let frame = 0, byte = headerBytes; frame < left.length; frame++, byte += bytesPerFrame) {
    header.setInt16(byte, quantize(left[frame]), true);
    header.setInt16(byte + 2, quantize(right[frame]), true);
  }
  return bytes;
}

function writeTag(bytes: Uint8Array, offset: number, tag: string): void {
  for (let index = 0; index < tag.length; index++) {
    bytes[offset + index] = tag.charCodeAt(index);
  }
}

function quantize(sample: number): number {
  if (!Number.isFinite(sample)) {
    throw new RangeError("WAV samples must be finite.");
  }
  const clamped = Math.max(-1, Math.min(1, sample));
  return Math.round(clamped * (clamped < 0 ? 32768 : 32767));
}
