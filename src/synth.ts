export interface AmplitudeEnvelope {
  readonly attack: number;
  readonly decay: number;
  readonly sustain: number;
  readonly release: number;
}

export interface SynthOptions {
  readonly sampleRate: number;
  readonly envelope: AmplitudeEnvelope;
  readonly gain?: number;
  readonly pan?: number;
}

export interface ScheduledNote {
  readonly midiNote: number;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly velocity?: number;
}

export interface Synth {
  scheduleNote(note: ScheduledNote): void;
  render(left: Float32Array, right: Float32Array): void;
}

interface Voice {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly finishFrame: number;
  readonly phaseStep: number;
  readonly releaseLevel: number;
  readonly velocity: number;
  phase: number;
}

const tau = 2 * Math.PI;

function checkRange(value: number, min: number, max: number, name: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}.`);
  }
}

export function createSynth({ sampleRate, envelope, gain = 0.25, pan = 0 }: SynthOptions): Synth {
  if (!Number.isInteger(sampleRate)) {
    throw new RangeError("sampleRate must be an integer.");
  }
  checkRange(sampleRate, 1, 192_000, "sampleRate");
  checkRange(gain, 0, 1, "gain");
  checkRange(pan, -1, 1, "pan");
  const { attack, decay, sustain, release } = envelope;
  checkRange(attack, 0, 10, "attack");
  checkRange(decay, 0, 10, "decay");
  checkRange(sustain, 0, 1, "sustain");
  checkRange(release, 0, 10, "release");
  const attackFrames = Math.round(attack * sampleRate);
  const decayFrames = Math.round(decay * sampleRate);
  const sustainFrame = attackFrames + decayFrames;
  const releaseFrames = Math.round(release * sampleRate);

  const leftGain = gain * Math.sqrt((1 - pan) / 2);
  const rightGain = gain * Math.sqrt((1 + pan) / 2);
  const pending: Voice[] = [];
  const active: Voice[] = [];
  let frame = 0;

  function heldLevel(age: number): number {
    if (age < attackFrames) return age / attackFrames;
    if (age < sustainFrame) return 1 - (1 - sustain) * (age - attackFrames) / decayFrames;
    return sustain;
  }

  return {
    scheduleNote({ midiNote, startFrame, endFrame, velocity = 0.8 }) {
      if (!Number.isInteger(midiNote)) {
        throw new RangeError("midiNote must be an integer.");
      }
      checkRange(midiNote, 0, 127, "midiNote");
      checkRange(velocity, 0, 1, "velocity");
      if (!Number.isSafeInteger(startFrame) || startFrame < frame) {
        throw new RangeError("startFrame must be an integer at or after the next render frame.");
      }
      if (!Number.isSafeInteger(endFrame) || endFrame <= startFrame) {
        throw new RangeError("endFrame must be an integer after startFrame.");
      }
      const frequency = 440 * 2 ** ((midiNote - 69) / 12);
      if (frequency >= sampleRate / 2) {
        throw new RangeError("Note frequency must be below half the sample rate.");
      }

      const releaseLevel = heldLevel(endFrame - startFrame);
      const finishFrame = releaseLevel > 0 ? endFrame + releaseFrames : endFrame;
      if (!Number.isSafeInteger(finishFrame)) {
        throw new RangeError("Release would exceed the safe frame range.");
      }

      pending.push({ startFrame, endFrame, finishFrame, phaseStep: tau * frequency / sampleRate, releaseLevel, velocity, phase: 0 });
      pending.sort((first, second) => first.startFrame - second.startFrame);
    },

    render(left, right) {
      if (left.length !== right.length) {
        throw new RangeError("Render buffers must have equal lengths.");
      }
      if (left.buffer === right.buffer &&
          left.byteOffset < right.byteOffset + right.byteLength &&
          right.byteOffset < left.byteOffset + left.byteLength) {
        throw new RangeError("Render buffers must not overlap.");
      }
      if (!Number.isSafeInteger(frame + left.length)) {
        throw new RangeError("Render block would exceed the safe frame range.");
      }

      let nextNote = 0;
      for (let index = 0; index < left.length; index++, frame++) {
        while (nextNote < pending.length && pending[nextNote].startFrame === frame) {
          active.push(pending[nextNote++]);
        }

        let sample = 0;
        let continuingVoices = 0;
        for (let voiceIndex = 0; voiceIndex < active.length; voiceIndex++) {
          const voice = active[voiceIndex];
          if (frame >= voice.finishFrame) continue;

          const level = frame < voice.endFrame
            ? heldLevel(frame - voice.startFrame)
            : voice.releaseLevel * (voice.finishFrame - frame) / releaseFrames;
          sample += Math.sin(voice.phase) * level * voice.velocity;
          voice.phase += voice.phaseStep;
          if (voice.phase >= tau) voice.phase -= tau;
          active[continuingVoices++] = voice;
        }
        active.length = continuingVoices;
        left[index] = sample * leftGain;
        right[index] = sample * rightGain;
      }
      if (nextNote > 0) pending.splice(0, nextNote);
    },
  };
}
