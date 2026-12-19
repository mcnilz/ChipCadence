import { checkRenderBuffers, checkVoiceLimit } from "./dsp/limits.js";
import { VoicePatch, VoicePool } from "./dsp/voice.js";
import type { Instrument } from "./format/model.js";

export interface AmplitudeEnvelope {
  readonly attack: number;
  readonly decay: number;
  readonly sustain: number;
  readonly release: number;
}

export type SynthOptions = {
  readonly sampleRate: number;
  readonly gain?: number;
  readonly pan?: number;
  readonly maxVoices?: number;
  readonly seed?: number;
} & (
  { readonly envelope: AmplitudeEnvelope; readonly instrument?: never } |
  { readonly instrument: Instrument; readonly envelope?: never }
);

export interface ScheduledNote {
  readonly midiNote: number;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly velocity?: number;
}

export interface Synth {
  readonly stolenVoices: number;
  scheduleNote(note: ScheduledNote): void;
  render(left: Float32Array, right: Float32Array): void;
}

const maxPendingNotes = 65_536;

function checkRange(value: number, min: number, max: number, name: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}.`);
  }
}

function sineInstrument(ampEnvelope: AmplitudeEnvelope): Instrument {
  return {
    version: 1, kind: "instrument", name: "Sine", gain: 1, ampEnvelope,
    oscillators: [{ wave: "sine", gain: 1, transpose: 0, detuneCents: 0, pulseWidth: 0.5 }],
  };
}

export function createSynth({
  sampleRate, envelope, instrument, gain = 0.25, pan = 0, maxVoices = 32, seed = 1,
}: SynthOptions): Synth {
  if (!Number.isInteger(sampleRate)) throw new RangeError("sampleRate must be an integer.");
  checkRange(sampleRate, 1, 192_000, "sampleRate");
  checkRange(gain, 0, 1, "gain");
  checkRange(pan, -1, 1, "pan");
  checkVoiceLimit(maxVoices);
  if (!Number.isInteger(seed)) throw new RangeError("seed must be an integer.");
  checkRange(seed, 0, 0xffff_ffff, "seed");
  const sound = instrument ?? sineInstrument(envelope);
  const { attack, decay, sustain, release } = sound.ampEnvelope;
  checkRange(attack, 0, 10, "attack");
  checkRange(decay, 0, 10, "decay");
  checkRange(sustain, 0, 1, "sustain");
  checkRange(release, 0, 10, "release");
  const patch = new VoicePatch(sound, sampleRate, gain, pan);
  const pool = new VoicePool(sampleRate, seed, maxVoices);
  const pending: Required<ScheduledNote>[] = [];
  let frame = 0;

  return {
    get stolenVoices() { return pool.steals; },
    scheduleNote({ midiNote, startFrame, endFrame, velocity = 0.8 }) {
      if (!Number.isInteger(midiNote)) throw new RangeError("midiNote must be an integer.");
      checkRange(midiNote, 0, 127, "midiNote");
      checkRange(velocity, 0, 1, "velocity");
      if (!Number.isSafeInteger(startFrame) || startFrame < frame) {
        throw new RangeError("startFrame must be an integer at or after the next render frame.");
      }
      if (!Number.isSafeInteger(endFrame) || endFrame <= startFrame) {
        throw new RangeError("endFrame must be an integer after startFrame.");
      }
      if (instrument === undefined && 440 * 2 ** ((midiNote - 69) / 12) >= sampleRate / 2) {
        throw new RangeError("Note frequency must be below half the sample rate.");
      }
      if (!Number.isSafeInteger(endFrame + patch.amplitude.release)) {
        throw new RangeError("Release would exceed the safe frame range.");
      }
      if (pending.length >= maxPendingNotes) throw new RangeError("Pending note limit reached. Render a block before scheduling more.");

      let low = 0;
      let high = pending.length;
      while (high > low) {
        const middle = Math.floor((low + high) / 2);
        if (pending[middle].startFrame <= startFrame) low = middle + 1;
        else high = middle;
      }
      pending.splice(low, 0, { midiNote, startFrame, endFrame, velocity });
    },

    render(left, right) {
      checkRenderBuffers(left, right);
      if (!Number.isSafeInteger(frame + left.length)) {
        throw new RangeError("Render block would exceed the safe frame range.");
      }
      let nextNote = 0;
      for (let index = 0; index < left.length; index++, frame++) {
        while (nextNote < pending.length && pending[nextNote].startFrame === frame) {
          const note = pending[nextNote++];
          pool.start(patch, frame, note.endFrame, note.midiNote, note.velocity);
        }
        pool.mix(frame);
        left[index] = pool.left;
        right[index] = pool.right;
      }
      if (nextNote > 0) pending.splice(0, nextNote);
    },
  };
}
