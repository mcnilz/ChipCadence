import type { Oscillator } from "../format/model.js";

const tau = 2 * Math.PI;
const maxPhaseStep = 0.45;

/** Local correction for a unit step, on either side of the wrap. */
function polyBlep(phase: number, step: number): number {
  if (phase < step) {
    const distance = 1 - phase / step;
    return -distance * distance;
  }
  if (phase > 1 - step) {
    const distance = 1 - (1 - phase) / step;
    return distance * distance;
  }
  return 0;
}

/** Integral of the step correction, used for the triangle's changes of slope. */
function polyBlamp(phase: number, step: number): number {
  const distance = Math.min(phase, 1 - phase);
  if (distance >= step) return 0;
  const weight = 1 - distance / step;
  return step * weight * weight * weight / 3;
}

function phaseAfterEdge(phase: number, edge: number): number {
  return phase < edge ? phase - edge + 1 : phase - edge;
}

function advancePhase(phase: number, step: number): number {
  const next = phase + step;
  return next >= 1 ? next - 1 : next;
}

/** A reusable oscillator for a voice pool. Its configuration was validated upstream. */
export class VoiceOscillator {
  output = 0;
  private oscillator?: Oscillator;
  private phase = 0;
  private modulatorPhase = 0;
  private basePhaseStep = 0;
  private noiseState = 1;

  constructor(private readonly sampleRate: number) {}

  reset(oscillator: Oscillator, midiNote: number, seed: number): void {
    this.oscillator = oscillator;
    this.phase = 0;
    this.modulatorPhase = 0;
    if (oscillator.wave === "noise") {
      this.noiseState = (seed >>> 0) || 0x6d2b79f5;
    } else {
      const semitones = midiNote + oscillator.transpose - 69 + oscillator.detuneCents / 100;
      this.basePhaseStep = 440 * 2 ** (semitones / 12) / this.sampleRate;
    }
  }

  advance(modulation: { readonly pitchRatio: number; readonly pulseWidthOffset: number }): void {
    const oscillator = this.oscillator;
    if (!oscillator) return;
    if (oscillator.wave === "noise") {
      // xorshift32 (13, 17, 5), interpreted as unsigned and mapped to [-1, 1).
      let state = this.noiseState;
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      this.noiseState = state;
      this.output = ((state >>> 0) / 0x80000000 - 1) * oscillator.gain;
      return;
    }
    const phaseStep = Math.min(maxPhaseStep, this.basePhaseStep * modulation.pitchRatio);
    let phase = this.phase;
    this.phase = advancePhase(phase, phaseStep);
    let edgeStep = phaseStep;
    const phaseMod = oscillator.phaseMod;
    if (phaseMod && phaseMod.index !== 0) {
      const angle = tau * this.modulatorPhase;
      const modulatorStep = Math.min(maxPhaseStep, phaseStep * phaseMod.ratio);
      this.modulatorPhase = advancePhase(this.modulatorPhase, modulatorStep);
      phase += Math.sin(angle) * phaseMod.index / tau;
      phase -= Math.floor(phase);
      if (oscillator.wave !== "sine") {
        // Adapt edge smoothing to the local speed through the modulated phase.
        edgeStep = Math.min(maxPhaseStep, Math.abs(phaseStep + Math.cos(angle) * phaseMod.index * modulatorStep));
      }
    }
    let output: number;
    switch (oscillator.wave) {
      case "sine":
        output = Math.sin(tau * phase);
        break;
      case "sawtooth":
        output = 2 * phase - 1 - polyBlep(phase, edgeStep);
        break;
      case "pulse": {
        const width = Math.min(0.95, Math.max(0.05, oscillator.pulseWidth + modulation.pulseWidthOffset));
        output = (phase < width ? 1 : -1) + polyBlep(phase, edgeStep) - polyBlep(phaseAfterEdge(phase, width), edgeStep);
        break;
      }
      case "triangle":
        output = 1 - 4 * Math.abs(phase - 0.5) + 4 * (polyBlamp(phase, edgeStep) - polyBlamp(phaseAfterEdge(phase, 0.5), edgeStep));
        break;
    }
    this.output = output * oscillator.gain;
  }
}
