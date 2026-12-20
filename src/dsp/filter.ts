import type { Filter } from "../format/model.js";

/** A reusable topology-preserving state-variable filter for a validated voice. */
export class VoiceFilter {
  private filter?: Filter;
  private readonly maxCutoffHz: number;
  private cutoffHz = -1;
  private damping = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private integrator1 = 0;
  private integrator2 = 0;

  constructor(private readonly sampleRate: number, private readonly tuning = { cutoffHz: -1, g: 0 }) {
    this.maxCutoffHz = sampleRate * 0.45;
  }

  reset(filter: Filter): void {
    this.filter = filter;
    this.cutoffHz = -1;
    this.damping = 1 / filter.q;
    this.integrator1 = 0;
    this.integrator2 = 0;
  }

  next(input: number, cutoffOffsetHz: number): number {
    const filter = this.filter;
    if (!filter) return input;
    const cutoff = Math.min(this.maxCutoffHz, Math.max(20, filter.cutoffHz + cutoffOffsetHz));
    if (cutoff !== this.cutoffHz) {
      this.cutoffHz = cutoff;
      // Chord voices often sweep together. Share only the exact tangent within
      // this sample-rate pool, keeping resonance and integrators voice-local.
      if (cutoff !== this.tuning.cutoffHz) {
        this.tuning.cutoffHz = cutoff;
        this.tuning.g = Math.tan(Math.PI * cutoff / this.sampleRate);
      }
      const g = this.tuning.g;
      this.a1 = 1 / (1 + g * (g + this.damping));
      this.a2 = g * this.a1;
      this.a3 = g * this.a2;
    }

    // Solve the trapezoidal integrators together so cutoff changes do not reset their state.
    const delta = input - this.integrator2;
    const band = this.a1 * this.integrator1 + this.a2 * delta;
    const low = this.integrator2 + this.a2 * this.integrator1 + this.a3 * delta;
    this.integrator1 = 2 * band - this.integrator1;
    this.integrator2 = 2 * low - this.integrator2;

    switch (filter.type) {
      case "lowpass": return low;
      case "highpass": return input - this.damping * band - low;
      case "bandpass": return band;
    }
  }
}
