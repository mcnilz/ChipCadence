import type { ResolvedSong } from "./format/model.js";
import { createCompiledSongRenderer } from "./song-renderer.js";
import { compileSong } from "./tracker.js";

export interface RenderOptions {
  readonly sampleRate?: number;
  readonly tailSeconds?: number;
  readonly maxVoices?: number;
  readonly loops?: number;
}

export interface RenderedSong {
  readonly sampleRate: number;
  readonly musicalFrames: number;
  readonly frames: number;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly peak: number;
  readonly rms: number;
  readonly clippedSamples: number;
  readonly nonFiniteSamples: number;
  readonly stolenVoices: number;
}

const blockSize = 1024;
const maxDurationSeconds = 600;
const maxRenderedNotes = 1_000_000;

export function renderSong(
  song: ResolvedSong, { sampleRate = 48_000, tailSeconds = 2, maxVoices, loops }: RenderOptions = {},
): RenderedSong {
  if (sampleRate !== 44_100 && sampleRate !== 48_000) {
    throw new RangeError("sampleRate must be 44100 or 48000.");
  }
  if (!Number.isFinite(tailSeconds) || tailSeconds < 0 || tailSeconds > maxDurationSeconds) {
    throw new RangeError("tailSeconds must be finite and between 0 and 600.");
  }
  const compiled = compileSong(song, sampleRate, loops);
  const { musicalFrames, noteCount } = compiled;
  const frames = musicalFrames + Math.round(tailSeconds * sampleRate);
  if (frames > maxDurationSeconds * sampleRate || noteCount > maxRenderedNotes) {
    throw new RangeError("Render exceeds the limit of 10 minutes or 1,000,000 expanded notes. Shorten the song or tail.");
  }
  const renderer = createCompiledSongRenderer(song, { sampleRate, maxVoices }, compiled);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  let peak = 0;
  let sumSquares = 0;
  let clippedSamples = 0;
  let nonFiniteSamples = 0;
  for (let frame = 0; frame < frames; frame += blockSize) {
    const end = Math.min(frames, frame + blockSize);
    renderer.render(left.subarray(frame, end), right.subarray(frame, end));
    for (let index = frame; index < end; index++) {
      if (!Number.isFinite(left[index])) {
        left[index] = 0;
        nonFiniteSamples++;
      }
      if (!Number.isFinite(right[index])) {
        right[index] = 0;
        nonFiniteSamples++;
      }
      const leftPeak = Math.abs(left[index]);
      const rightPeak = Math.abs(right[index]);
      peak = Math.max(peak, leftPeak, rightPeak);
      sumSquares += leftPeak * leftPeak + rightPeak * rightPeak;
      clippedSamples += Number(leftPeak > 1) + Number(rightPeak > 1);
    }
  }
  const rms = Math.sqrt(sumSquares / (2 * frames));
  return {
    sampleRate, musicalFrames, frames, left, right, peak, rms, clippedSamples, nonFiniteSamples,
    stolenVoices: renderer.stolenVoices,
  };
}
