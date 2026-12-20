export const defaultTailSeconds = 2;
export const maxDurationSeconds = 600;

export function isTailSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maxDurationSeconds;
}

export function checkTailSeconds(value: number): void {
  if (!isTailSeconds(value)) {
    throw new RangeError(`tailSeconds must be finite and between 0 and ${maxDurationSeconds}.`);
  }
}

export function checkRenderBuffers(left: Float32Array, right: Float32Array): void {
  if (left.length !== right.length) throw new RangeError("Render buffers must have equal lengths.");
  if (left.buffer === right.buffer &&
      left.byteOffset < right.byteOffset + right.byteLength &&
      right.byteOffset < left.byteOffset + left.byteLength) {
    throw new RangeError("Render buffers must not overlap.");
  }
}

export function checkVoiceLimit(maxVoices: number): void {
  if (!Number.isInteger(maxVoices) || maxVoices < 1 || maxVoices > 64) {
    throw new RangeError("maxVoices must be an integer from 1 to 64.");
  }
}
