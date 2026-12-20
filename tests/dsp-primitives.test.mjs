import assert from 'node:assert/strict';
import test from 'node:test';

import { VoiceFilter } from '../dist/dsp/filter.js';
import { VoiceOscillator } from '../dist/dsp/oscillator.js';

function oscillator(sampleRate, config, midiNote = 69, seed = 42) {
  const voice = new VoiceOscillator(sampleRate);
  voice.reset({ wave: 'sine', gain: 1, transpose: 0, detuneCents: 0, pulseWidth: 0.5, ...config }, midiNote, seed);
  const modulation = { pitchRatio: 1, pulseWidthOffset: 0 };
  return {
    next(pitchRatio = 1, pulseWidthOffset = 0) {
      modulation.pitchRatio = pitchRatio;
      modulation.pulseWidthOffset = pulseWidthOffset;
      voice.advance(modulation);
      return voice.output;
    },
  };
}

function positiveCrossings(samples) {
  let crossings = 0;
  for (let index = 1; index < samples.length; index += 1) {
    if (samples[index - 1] <= 0 && samples[index] > 0) crossings += 1;
  }
  return crossings;
}

function meanSquare(samples) {
  return samples.reduce((energy, sample) => energy + sample * sample, 0) / samples.length;
}

function mean(samples) {
  return samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
}

function toneAmplitude(samples, frequency, sampleRate) {
  let real = 0;
  let imaginary = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const phase = 2 * Math.PI * frequency * index / sampleRate;
    real += samples[index] * Math.cos(phase);
    imaginary += samples[index] * Math.sin(phase);
  }
  return 2 * Math.hypot(real, imaginary) / samples.length;
}

test('oscillator starts at zero phase and follows tuning and gain at both sample rates', () => {
  for (const sampleRate of [44_100, 48_000]) {
    const voice = oscillator(sampleRate, { gain: 0.4, transpose: 12, detuneCents: -100 });
    const output = Array.from({ length: sampleRate }, () => voice.next(2 ** (1 / 12)));
    assert.equal(output[0], 0);
    assert.ok(Math.abs(positiveCrossings(output) - 880) <= 1);
    assert.ok(Math.abs(output.reduce((peak, sample) => Math.max(peak, sample), 0) - 0.4) < 0.00001);
  }
});

test('seeded noise reproduces samples and never locks to zero', () => {
  const noise = (seed) => {
    const voice = oscillator(48_000, { wave: 'noise' }, 69, seed);
    return Array.from({ length: 256 }, () => voice.next());
  };
  assert.deepEqual(noise(0), noise(0));
  assert.notDeepEqual(noise(0), noise(1));
  assert.ok(meanSquare(noise(0)) > 0.2);
  assert.ok(noise(0).every((sample) => sample >= -1 && sample < 1));
});

test('pulse width modulation changes duty cycle', () => {
  const pulseMean = (offset) => {
    const voice = oscillator(48_000, { wave: 'pulse', pulseWidth: 0.25 });
    return mean(Array.from({ length: 4800 }, () => voice.next(1, offset)));
  };
  assert.ok(Math.abs(pulseMean(0) - (-0.5)) < 0.001);
  assert.ok(Math.abs(pulseMean(0.05) - (-0.4)) < 0.001);
});

test('saw, pulse and triangle retain waveform harmonics and suppress a folded harmonic', () => {
  const sampleRate = 48_000;
  const frequency = 7040;
  const frames = 4800;
  const cases = [
    { wave: 'sawtooth', naive: (phase) => 2 * phase - 1, fold: 19_840, retained: 2, threshold: 0.1 },
    { wave: 'pulse', naive: (phase) => phase < 0.5 ? 1 : -1, fold: 12_800, retained: 3, threshold: 0.12 },
    { wave: 'triangle', naive: (phase) => 1 - 4 * Math.abs(phase - 0.5), fold: 12_800, retained: 3, threshold: 0.025 },
  ];
  for (const { wave, naive, fold, retained, threshold } of cases) {
    const voice = oscillator(sampleRate, { wave }, 117);
    const output = Array.from({ length: frames }, () => voice.next());
    const raw = Array.from({ length: frames }, (_, index) => naive((index * frequency % sampleRate) / sampleRate));
    assert.ok(toneAmplitude(output, frequency * retained, sampleRate) > threshold, wave);
    // At A8, the raw fourth saw harmonic and the fifth pulse or triangle harmonic fold below Nyquist.
    assert.ok(toneAmplitude(output, fold, sampleRate) < 0.45 * toneAmplitude(raw, fold, sampleRate), wave);
  }
});

test('phase modulation adds an audible sideband and zero index preserves the carrier', () => {
  const tone = (phaseMod) => {
    const voice = oscillator(48_000, { phaseMod });
    return Array.from({ length: 4800 }, () => voice.next());
  };
  const original = tone(undefined);
  assert.deepEqual(tone({ ratio: 2, index: 0 }), original);
  assert.ok(toneAmplitude(original, 1320, 48_000) < 0.00001);
  const modulated = tone({ ratio: 2, index: 0.7 });
  assert.ok(toneAmplitude(modulated, 1320, 48_000) > 0.23);
  assert.ok(modulated.every((sample) => Number.isFinite(sample) && Math.abs(sample) <= 1));
});

test('filter modes select low, high or center frequencies at both sample rates', () => {
  for (const sampleRate of [44_100, 48_000]) {
    function outputEnergy(type, frequency, q = 0.707) {
      const filter = new VoiceFilter(sampleRate);
      filter.reset({ type, cutoffHz: 2000, q });
      const output = Array.from({ length: 6000 }, (_, index) =>
        filter.next(Math.sin(2 * Math.PI * frequency * index / sampleRate), 0));
      return meanSquare(output.slice(2000));
    }
    assert.ok(outputEnergy('lowpass', 200) > 20 * outputEnergy('lowpass', 6000));
    assert.ok(outputEnergy('highpass', 6000) > 20 * outputEnergy('highpass', 200));
    assert.ok(outputEnergy('bandpass', 2000, 3) > 20 * outputEnergy('bandpass', 200, 3));
    assert.ok(outputEnergy('bandpass', 2000, 3) > 20 * outputEnergy('bandpass', 6000, 3));
  }
});

test('resonant filter remains finite during cutoff sweeps and clears all history on reset', () => {
  const config = { type: 'lowpass', cutoffHz: 20_000, q: 12 };
  for (const sampleRate of [8000, 44_100, 48_000]) {
    const filter = new VoiceFilter(sampleRate);
    filter.reset(config);
    const output = Array.from({ length: 24_000 }, (_, index) =>
      filter.next(Math.sin(2 * Math.PI * 1675 * index / sampleRate), -12_000 + 12_000 * Math.sin(index / 200)));
    assert.ok(output.every((sample) => Number.isFinite(sample) && Math.abs(sample) < 30));
    assert.ok(output.some((sample) => Math.abs(sample) > 0.1));
    filter.reset(config);
    assert.equal(filter.next(0, 0), 0);
  }
});
