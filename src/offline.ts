import type { Instrument, ResolvedSong } from "./format/model.js";
import { createSynth } from "./synth.js";
import type { Synth } from "./synth.js";
import { compileSong } from "./tracker.js";

export interface RenderOptions {
  readonly sampleRate?: number;
  readonly tailSeconds?: number;
}

export interface RenderedSong {
  readonly sampleRate: number;
  readonly musicalFrames: number;
  readonly frames: number;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly peak: number;
  readonly clippedSamples: number;
}

const blockSize = 1024;
const maxDurationSeconds = 600;
const maxRenderedNotes = 1_000_000;

function sineGain(instrument: Instrument): number {
  const [oscillator] = instrument.oscillators;
  if (instrument.oscillators.length !== 1 || oscillator.wave !== "sine" ||
      oscillator.transpose !== 0 || oscillator.detuneCents !== 0 || oscillator.phaseMod !== undefined ||
      instrument.filter !== undefined || instrument.pitchEnvelope !== undefined ||
      instrument.filterEnvelope !== undefined || instrument.lfos !== undefined) {
    throw new RangeError(`Instrument "${instrument.name}" uses synthesis features beyond the single-sine renderer.`);
  }
  return oscillator.gain * instrument.gain;
}

export function renderSong(song: ResolvedSong, { sampleRate = 48_000, tailSeconds = 2 }: RenderOptions = {}): RenderedSong {
  if (sampleRate !== 44_100 && sampleRate !== 48_000) {
    throw new RangeError("sampleRate must be 44100 or 48000.");
  }
  if (!Number.isFinite(tailSeconds) || tailSeconds < 0 || tailSeconds > maxDurationSeconds) {
    throw new RangeError("tailSeconds must be finite and between 0 and 600.");
  }
  const compiled = compileSong(song, sampleRate);
  const { musicalFrames, noteCount } = compiled;
  const frames = musicalFrames + Math.round(tailSeconds * sampleRate);
  if (frames > maxDurationSeconds * sampleRate || noteCount > maxRenderedNotes) {
    throw new RangeError("Render exceeds the limit of 10 minutes or 1,000,000 expanded notes. Shorten the song or tail.");
  }
  if (song.delay !== undefined) throw new RangeError("The single-sine renderer does not support delay.");
  if (Object.values(song.patterns).some((pattern) =>
    Object.values(pattern.tracks).some((events) => events.some((event) => event.effects !== undefined)))) {
    throw new RangeError("The single-sine renderer does not support tracker note effects.");
  }

  const synths = new Map<string, Synth>();
  for (const [id, track] of Object.entries(song.tracks)) {
    const instrument = song.instruments[track.instrument];
    synths.set(id, createSynth({
      sampleRate,
      envelope: instrument.ampEnvelope,
      gain: sineGain(instrument) * track.gain * song.gain,
      pan: track.pan,
    }));
  }
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const scratchLeft = new Float32Array(blockSize);
  const scratchRight = new Float32Array(blockSize);
  const notes = compiled.notes();
  let next = notes.next();
  let peak = 0;
  let clippedSamples = 0;
  for (let frame = 0; frame < frames; frame += blockSize) {
    const end = Math.min(frames, frame + blockSize);
    while (!next.done && next.value.startFrame < end) {
      synths.get(next.value.track)!.scheduleNote(next.value);
      next = notes.next();
    }
    const leftBlock = scratchLeft.subarray(0, end - frame);
    const rightBlock = scratchRight.subarray(0, end - frame);
    for (const synth of synths.values()) {
      synth.render(leftBlock, rightBlock);
      for (let index = 0; index < leftBlock.length; index++) {
        left[frame + index] += leftBlock[index];
        right[frame + index] += rightBlock[index];
      }
    }
    for (let index = frame; index < end; index++) {
      const leftPeak = Math.abs(left[index]);
      const rightPeak = Math.abs(right[index]);
      peak = Math.max(peak, leftPeak, rightPeak);
      clippedSamples += Number(leftPeak > 1) + Number(rightPeak > 1);
    }
  }
  return { sampleRate, musicalFrames, frames, left, right, peak, clippedSamples };
}
