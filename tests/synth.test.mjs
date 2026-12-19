import assert from "node:assert/strict";
import { test } from "node:test";
import * as chipcadence from "chipcadence";

const sustained = { attack: 0, decay: 0, sustain: 1, release: 0 };

test("a fresh synth overwrites both render buffers with silence", () => {
  const synth = chipcadence.createSynth({
    sampleRate: 48_000,
    envelope: { attack: 0.01, decay: 0.02, sustain: 0.7, release: 0.05 },
  });
  const left = new Float32Array(128).fill(1);
  const right = new Float32Array(128).fill(-1);

  synth.render(left, right);

  assert.deepEqual(left, new Float32Array(128));
  assert.deepEqual(right, left);
});

for (const sampleRate of [44_100, 48_000]) {
  test(`A4 is 440 Hz and begins at the scheduled frame at ${sampleRate} Hz`, () => {
    const synth = chipcadence.createSynth({ sampleRate, envelope: sustained });
    const left = new Float32Array(sampleRate / 5);
    const right = new Float32Array(left.length);
    synth.scheduleNote({ midiNote: 69, startFrame: 29, endFrame: left.length });

    synth.render(left, right);

    assert.deepEqual(left.subarray(0, 30), new Float32Array(30));
    assert.ok(left[31] > 0);
    assert.deepEqual(right, left);
    const crossings = [];
    for (let frame = 30; frame < left.length; frame++) {
      if (left[frame - 1] <= 0 && left[frame] > 0) {
        crossings.push(frame - left[frame] / (left[frame] - left[frame - 1]));
      }
    }
    assert.ok(crossings.length > 80);
    const frequency = sampleRate * (crossings.length - 1) / (crossings.at(-1) - crossings[0]);
    assert.ok(Math.abs(frequency - 440) < 0.02, `Measured ${frequency} Hz`);
  });

  test(`ADSR reaches each stage boundary and ends in silence at ${sampleRate} Hz`, () => {
    const envelope = { attack: 10 / sampleRate, decay: 8 / sampleRate, sustain: 0.25, release: 8 / sampleRate };
    const note = { midiNote: 69, startFrame: 3, endFrame: 26 };
    const reference = renderNote(sampleRate, sustained, { ...note, endFrame: 40 });
    const samples = renderNote(sampleRate, envelope, note);

    for (const [frame, level] of [[8, 0.5], [13, 1], [17, 0.625], [21, 0.25], [25, 0.25], [26, 0.25], [30, 0.125]]) {
      assert.ok(Math.abs(samples[frame] - reference[frame] * level) < 1e-7, `Frame ${frame}`);
    }
    assert.deepEqual(samples.subarray(34), new Float32Array(6));
  });

  test(`rendering in irregular blocks gives identical PCM at ${sampleRate} Hz`, () => {
    const render = (blockSizes) => {
      const synth = chipcadence.createSynth({
        sampleRate,
        envelope: { attack: 0.001, decay: 0.002, sustain: 0.5, release: 0.004 },
        pan: -0.5,
      });
      synth.scheduleNote({ midiNote: 69, startFrame: 165, endFrame: 211, velocity: 0.3 });
      synth.scheduleNote({ midiNote: 69, startFrame: 47, endFrame: 167 });
      synth.scheduleNote({ midiNote: 72, startFrame: 167, endFrame: 284 });
      const frames = blockSizes.reduce((sum, size) => sum + size, 0);
      const left = new Float32Array(frames);
      const right = new Float32Array(frames);
      let offset = 0;
      for (const size of blockSizes) {
        synth.render(left.subarray(offset, offset + size), right.subarray(offset, offset + size));
        offset += size;
      }
      return { left, right };
    };

    const whole = render([700]);
    assert.ok(whole.left.some(sample => sample !== 0));
    assert.deepEqual(render([700]), whole);
    assert.deepEqual(render([0, 47, 1, 119, 17, 128, 1, 257, 130]), whole);
    assert.deepEqual(whole.left.subarray(476), new Float32Array(224));
  });
}

test("note-off during attack or decay releases from the current level", () => {
  const sampleRate = 48_000;
  const envelope = { attack: 12 / sampleRate, decay: 8 / sampleRate, sustain: 0.25, release: 8 / sampleRate };
  const note = { midiNote: 69, startFrame: 0, endFrame: 40 };
  const reference = renderNote(sampleRate, sustained, note);

  for (const [endFrame, levelAtRelease] of [[6, 0.5], [16, 0.625]]) {
    const samples = renderNote(sampleRate, envelope, { ...note, endFrame });
    assert.ok(Math.abs(samples[endFrame] - reference[endFrame] * levelAtRelease) < 1e-7);
    assert.ok(Math.abs(samples[endFrame + 4] - reference[endFrame + 4] * levelAtRelease / 2) < 1e-7);
    assert.deepEqual(samples.subarray(endFrame + 8), new Float32Array(40 - endFrame - 8));
  }
});

test("zero ADSR durations retrigger the sine phase and release immediately", () => {
  const synth = chipcadence.createSynth({ sampleRate: 48_000, envelope: sustained, pan: -1 });
  synth.scheduleNote({ midiNote: 69, startFrame: 0, endFrame: 16 });
  synth.scheduleNote({ midiNote: 69, startFrame: 16, endFrame: 32 });
  const left = new Float32Array(40);
  const right = new Float32Array(40);

  synth.render(left, right);

  assert.ok(left[15] > 0);
  assert.deepEqual(left.subarray(0, 16), left.subarray(16, 32));
  assert.deepEqual(left.subarray(32), new Float32Array(8));
  assert.deepEqual(right, new Float32Array(40));
});

test("invalid options, frame ranges and render buffers are rejected at the public boundary", () => {
  assert.throws(() => chipcadence.createSynth({ sampleRate: NaN, envelope: sustained }), /sampleRate/);
  assert.throws(() => chipcadence.createSynth({
    sampleRate: 48_000,
    envelope: { ...sustained, release: -1 },
  }), /release/);
  const synth = chipcadence.createSynth({ sampleRate: 48_000, envelope: sustained });
  const samples = new Float32Array(12);
  assert.throws(() => synth.render(samples, samples), /overlap/);
  assert.throws(() => synth.render(samples, new Float32Array(1)), /equal lengths/);
  synth.render(samples, new Float32Array(12));
  assert.throws(() => synth.scheduleNote({ midiNote: 69, startFrame: 11, endFrame: 19 }), /startFrame/);
  assert.throws(() => synth.scheduleNote({ midiNote: 69, startFrame: 12, endFrame: 12 }), /endFrame/);
  assert.throws(() => synth.scheduleNote({ midiNote: 128, startFrame: 12, endFrame: 19 }), /midiNote/);
});

function renderNote(sampleRate, envelope, note) {
  const synth = chipcadence.createSynth({ sampleRate, envelope });
  const left = new Float32Array(40);
  synth.scheduleNote(note);
  synth.render(left, new Float32Array(left.length));
  return left;
}
