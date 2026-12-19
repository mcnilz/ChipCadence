export function gainValue(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError("Gain must be a finite number from 0 to 1.");
  }
  return value;
}

export function fadeFrames(seconds: number, sampleRate: number): number {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 30) {
    throw new RangeError("Fade duration must be from 0 to 30 seconds.");
  }
  return Math.max(Math.round(sampleRate * (seconds || 0.005)), 1);
}

export class GainRamp {
  value: number;
  remaining = 0;
  private goal: number;
  private increment = 0;

  constructor(value = 1) {
    this.value = this.goal = value;
  }

  set(target: number, frames: number): void {
    if (frames === 0) {
      this.goal = this.value = target;
      this.remaining = 0;
    } else {
      this.goal = target;
      this.increment = (target - this.value) / frames;
      this.remaining = frames;
    }
  }

  advance(): number {
    if (this.remaining > 0) this.value = --this.remaining === 0 ? this.goal : this.value + this.increment;
    return this.value;
  }
}
