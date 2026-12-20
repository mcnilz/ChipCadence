import type { Instrument, Lfo, NoteEffects } from "../format/model.js";
import type { AmplitudeEnvelope } from "../synth.js";
import { VoiceFilter } from "./filter.js";
import { VoiceOscillator } from "./oscillator.js";

const tau = 2 * Math.PI;

interface EnvelopeFrames {
  readonly attack: number;
  readonly decayEnd: number;
  readonly release: number;
  readonly sustain: number;
  readonly amount: number;
}

function envelopeFrames(envelope: AmplitudeEnvelope, sampleRate: number, amount = 1): EnvelopeFrames {
  const attack = Math.round(envelope.attack * sampleRate);
  return {
    attack,
    decayEnd: attack + Math.round(envelope.decay * sampleRate),
    release: Math.round(envelope.release * sampleRate),
    sustain: envelope.sustain,
    amount,
  };
}

function heldLevel(envelope: EnvelopeFrames, age: number): number {
  if (age < envelope.attack) return age / envelope.attack;
  if (age < envelope.decayEnd) {
    return 1 - (1 - envelope.sustain) * (age - envelope.attack) / (envelope.decayEnd - envelope.attack);
  }
  return envelope.sustain;
}

function level(envelope: EnvelopeFrames, age: number, heldFrames: number): number {
  if (age < heldFrames) return heldLevel(envelope, age) * envelope.amount;
  const remaining = heldFrames + envelope.release - age;
  return remaining > 0 ? heldLevel(envelope, heldFrames) * envelope.amount * remaining / envelope.release : 0;
}

function lfoSample(lfo: Lfo, time: number): number {
  const phase = time * lfo.rateHz;
  const cycle = phase - Math.floor(phase);
  if (lfo.wave === "sine") return Math.sin(tau * cycle) * lfo.depth;
  const shifted = cycle + 0.25;
  return (1 - 4 * Math.abs(shifted - Math.floor(shifted) - 0.5)) * lfo.depth;
}

export class VoicePatch {
  readonly amplitude: EnvelopeFrames;
  readonly pitch?: EnvelopeFrames;
  readonly cutoff?: EnvelopeFrames;
  readonly leftGain: number;
  readonly rightGain: number;
  mixGain = 1;

  constructor(
    readonly instrument: Instrument, sampleRate: number, gain: number, pan: number, readonly delaySend = 0,
  ) {
    this.amplitude = envelopeFrames(instrument.ampEnvelope, sampleRate);
    if (instrument.pitchEnvelope) this.pitch = envelopeFrames(instrument.pitchEnvelope, sampleRate, instrument.pitchEnvelope.amount);
    if (instrument.filterEnvelope) this.cutoff = envelopeFrames(instrument.filterEnvelope, sampleRate, instrument.filterEnvelope.amount);
    this.leftGain = instrument.gain * gain * Math.sqrt((1 - pan) / 2);
    this.rightGain = instrument.gain * gain * Math.sqrt((1 + pan) / 2);
  }
}

class Voice {
  // Keep the modulation and output in reusable fields across DSP calls. Returning
  // a floating-point sample from each oscillator can box a number per call.
  pitchRatio = 1;
  pulseWidthOffset = 0;
  private pitch = 0;
  private cutoff = 0;
  private amplitude = 1;
  output = 0;
  private readonly oscillators: readonly VoiceOscillator[];
  private readonly filter: VoiceFilter;
  startFrame = 0;
  endFrame = 0;
  finishFrame = 0;
  order = 0;
  patch?: VoicePatch;
  private velocity = 0;
  private effects?: NoteEffects;
  private framesPerRow = 1;

  constructor(private readonly sampleRate: number, tuning: { cutoffHz: number; g: number }) {
    this.oscillators = Array.from({ length: 3 }, () => new VoiceOscillator(sampleRate));
    this.filter = new VoiceFilter(sampleRate, tuning);
  }

  start(patch: VoicePatch, frame: number, endFrame: number, midiNote: number, velocity: number,
    order: number, seed: number, framesPerRow: number, effects?: NoteEffects): void {
    this.patch = patch;
    this.startFrame = frame;
    this.endFrame = endFrame;
    this.order = order;
    this.velocity = velocity;
    this.effects = effects;
    this.framesPerRow = framesPerRow;
    const releaseLevel = heldLevel(patch.amplitude, endFrame - frame);
    this.finishFrame = endFrame + (releaseLevel > 0 ? patch.amplitude.release : 0);
    const { instrument } = patch;
    for (let index = 0; index < instrument.oscillators.length; index++) {
      const oscillatorSeed = (seed ^ Math.imul(order * 3 + index + 1, 0x9e3779b9)) >>> 0;
      this.oscillators[index].reset(instrument.oscillators[index], midiNote, oscillatorSeed);
    }
    if (instrument.filter) this.filter.reset(instrument.filter);
  }

  advance(frame: number, patch: VoicePatch): void {
    const age = frame - this.startFrame;
    const heldFrames = this.endFrame - this.startFrame;
    const time = age / this.sampleRate;
    this.pitch = patch.pitch ? level(patch.pitch, age, heldFrames) : 0;
    this.cutoff = patch.cutoff ? level(patch.cutoff, age, heldFrames) : 0;
    this.pulseWidthOffset = 0;
    this.amplitude = 1;
    const lfos = patch.instrument.lfos;
    if (lfos) {
      for (let index = 0; index < lfos.length; index++) {
        const lfo = lfos[index];
        const value = lfoSample(lfo, time);
        switch (lfo.target) {
          case "pitchCents": this.pitch += value; break;
          case "cutoffHz": this.cutoff += value; break;
          case "pulseWidth": this.pulseWidthOffset += value; break;
          case "amplitude": this.amplitude += value; break;
        }
      }
    }
    const effects = this.effects;
    if (effects) {
      const elapsed = Math.min(age, heldFrames);
      if (effects.slide) this.pitch += effects.slide.cents * Math.min(1, elapsed / (effects.slide.rows * this.framesPerRow));
      if (effects.vibrato) this.pitch += effects.vibrato.depthCents * Math.sin(tau * elapsed * effects.vibrato.rateHz / this.sampleRate);
      if (effects.arpeggio) {
        const { offsets, stepRows } = effects.arpeggio;
        const step = Math.floor(Math.min(age, heldFrames - 1) / (stepRows * this.framesPerRow));
        this.pitch += 100 * offsets[step % offsets.length];
      }
    }
    this.pitchRatio = this.pitch === 0 ? 1 : 2 ** (this.pitch / 1200);
    let sample = 0;
    for (let index = 0; index < patch.instrument.oscillators.length; index++) {
      const oscillator = this.oscillators[index];
      oscillator.advance(this);
      sample += oscillator.output;
    }
    if (patch.instrument.filter) sample = this.filter.next(sample, this.cutoff);
    this.output = sample * Math.max(0, this.amplitude) * level(patch.amplitude, age, heldFrames) * this.velocity;
  }
}

export class VoicePool {
  private readonly voices: readonly Voice[];
  // Skip unused trailing slots without changing voice order or summation.
  private mixLimit = 0;
  private order = 0;
  left = 0;
  right = 0;
  sendLeft = 0;
  sendRight = 0;
  steals = 0;
  activeVoices = 0;

  constructor(sampleRate: number, private readonly seed: number, limit: number) {
    const tuning = { cutoffHz: -1, g: 0 };
    this.voices = Array.from({ length: limit }, () => new Voice(sampleRate, tuning));
  }

  start(patch: VoicePatch, frame: number, endFrame: number, midiNote: number, velocity: number,
    framesPerRow = 1, effects?: NoteEffects): void {
    let available: Voice | undefined;
    let oldestHeld: Voice | undefined;
    let oldestReleased: Voice | undefined;
    for (let index = 0; index < this.voices.length; index++) {
      const voice = this.voices[index];
      if (voice.finishFrame <= frame) {
        available = voice;
        this.mixLimit = Math.max(this.mixLimit, index + 1);
        break;
      }
      if (voice.endFrame <= frame) {
        if (!oldestReleased || voice.order < oldestReleased.order) oldestReleased = voice;
      } else if (!oldestHeld || voice.order < oldestHeld.order) {
        oldestHeld = voice;
      }
    }
    if (!available) this.steals++;
    const voice = (available ?? oldestReleased ?? oldestHeld)!;
    voice.start(patch, frame, endFrame, midiNote, velocity, this.order++, this.seed, framesPerRow, effects);
  }

  releaseAll(frame: number): void {
    for (let index = 0; index < this.voices.length; index++) {
      const voice = this.voices[index];
      if (voice.patch && voice.endFrame > frame) {
        voice.endFrame = frame;
        voice.finishFrame = frame + voice.patch.amplitude.release;
      }
    }
  }

  mix(frame: number): void {
    let left = 0;
    let right = 0;
    let sendLeft = 0;
    let sendRight = 0;
    let active = 0;
    let limit = 0;
    for (let index = 0; index < this.mixLimit; index++) {
      const voice = this.voices[index];
      if (voice.finishFrame <= frame) continue;
      limit = index + 1;
      active++;
      const patch = voice.patch!;
      voice.advance(frame, patch);
      const sample = voice.output * patch.mixGain;
      const voiceLeft = sample * patch.leftGain;
      const voiceRight = sample * patch.rightGain;
      left += voiceLeft;
      right += voiceRight;
      sendLeft += voiceLeft * patch.delaySend;
      sendRight += voiceRight * patch.delaySend;
    }
    this.left = left;
    this.right = right;
    this.sendLeft = sendLeft;
    this.sendRight = sendRight;
    this.activeVoices = active;
    this.mixLimit = limit;
  }
}
