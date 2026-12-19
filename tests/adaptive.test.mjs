import assert from "node:assert/strict";
import { test } from "node:test";
import { createAudioMixer, createSongRenderer, renderSong, validateInstrument } from "chipcadence";

const sampleRate = 48_000;
const instrument = validateInstrument({
  version: 1, kind: "instrument", name: "Mix test", oscillators: [{ wave: "sine" }],
  ampEnvelope: { attack: 0, decay: 0, sustain: 1, release: 0.02 }, gain: 0.5,
}).value;

function song(pan = 0, midiNote = 69) {
  const phrase = (notes) => ({ rows: 4, tracks: { voice: [{ row: 0, length: 4, notes, velocity: 0.7 }] } });
  return {
    version: 1, kind: "song", title: "Test", bpm: 120, rowsPerBeat: 4, gain: 1, seed: 1,
    instruments: { tone: instrument },
    tracks: { voice: { instrument: "tone", layer: "melody", gain: 1, pan, delaySend: 0 } },
    patterns: { intro: phrase([midiNote]), loop: phrase([midiNote + 1]), outro: phrase([midiNote + 2]) },
    sequence: ["intro", "loop", "outro"], loop: { start: 1, end: 2 },
  };
}

function block(renderer, frames) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  renderer.render(left, right);
  return { left, right };
}

test("runtime looping matches a finite expansion after disabling at the second seam", () => {
  const score = song();
  const expanded = renderSong(score, { sampleRate, loops: 2, tailSeconds: 0 });
  assert.equal(expanded.musicalFrames, 96_000);
  const runtime = createSongRenderer(score, { sampleRate });
  runtime.setLoop(true);
  const repeated = block(runtime, 72_000);
  assert.equal(runtime.position.pattern, "loop");
  runtime.setLoop(false);
  assert.equal(runtime.position.pattern, "outro");
  assert.equal(runtime.frame, 72_000);
  const outro = block(runtime, 24_000);
  assert.equal(runtime.frame, 96_000);
  assert.deepEqual(repeated.left, expanded.left.subarray(0, 72_000));
  assert.deepEqual(outro.left, expanded.left.subarray(72_000));
});

test("crossfade follows equal-power gains and releases the previous session", () => {
  const previous = song(-1);
  const next = song(1, 76);
  const renderer = createAudioMixer({ sampleRate });
  renderer.load(previous);
  renderer.play();
  block(renderer, 113);
  renderer.crossfade(next, 0.01);
  assert.throws(() => renderer.crossfade(previous, 0.01), /current crossfade/);
  const mixed = block(renderer, 700);
  const dryPrevious = block(createSongRenderer(previous, { sampleRate }), 813);
  const dryNext = block(createSongRenderer(next, { sampleRate }), 700);
  for (const index of [0, 39, 239, 479, 480, 699]) {
    const phase = Math.min(1, index / 480) * Math.PI / 2;
    assert.ok(Math.abs(mixed.left[index] - dryPrevious.left[index + 113] * Math.cos(phase)) < 1e-7);
    assert.ok(Math.abs(mixed.right[index] - dryNext.right[index] * Math.sin(phase)) < 1e-7);
  }
  assert.equal(renderer.state.crossfading, false);
  assert.equal(renderer.state.frame, 700);
});

test("muting a layer ramps drive to zero without interrupting phase or active notes", () => {
  const reference = block(createSongRenderer(song(), { sampleRate }), 1_000);
  const mixer = createAudioMixer({ sampleRate });
  mixer.load(song());
  mixer.play();
  block(mixer, 80);
  mixer.setLayerGain("melody", 0);
  const muted = block(mixer, 500);
  assert.ok(muted.left.subarray(0, 100).some((sample) => sample !== 0));
  assert.ok(muted.left.subarray(240).every((sample) => sample === 0));
  mixer.setLayerGain("melody", 1);
  const restored = block(mixer, 420);
  assert.deepEqual(restored.left.subarray(240), reference.left.subarray(820));
  assert.equal(mixer.state.frame, 1_000);
});

test("SFX is bounded and keeps advancing after a music stop", () => {
  const mixer = createAudioMixer({ sampleRate });
  const cue = song(1, 81);
  mixer.setMusicGain(0);
  mixer.load(song(-1));
  mixer.play();
  for (let index = 0; index < 4; index++) mixer.playSfx(cue);
  assert.throws(() => mixer.playSfx(cue), /already playing/);
  assert.equal(mixer.state.activeSfx, 4);
  mixer.stop();
  const audible = block(mixer, 400);
  assert.equal(mixer.state.status, "stopped");
  assert.ok(audible.right.subarray(240).some((sample) => sample !== 0));
  assert.ok(audible.left.every((sample) => sample === 0));
  mixer.setSfxGain(0);
  assert.ok(block(mixer, 500).right.subarray(240).every((sample) => sample === 0));
  assert.equal(mixer.state.activeSfx, 4);
  mixer.dispose();
  assert.equal(mixer.state.activeSfx, 0);
  assert.throws(() => mixer.playSfx(cue), /disposed/);
  assert.ok(block(mixer, 32).right.every((sample) => sample === 0));
});

test("a sustained release fades to zero before the device tail is disposed", () => {
  const score = song();
  const longRelease = { ...instrument, ampEnvelope: { ...instrument.ampEnvelope, release: 5 } };
  const sustained = { ...score, sequence: ["intro"], loop: undefined, instruments: { tone: longRelease } };
  const mixer = createAudioMixer({ sampleRate });
  mixer.load(sustained);
  mixer.play();
  const tailEnd = 120_000;
  const previous = block(mixer, tailEnd - 250);
  const last = block(mixer, 260).left;
  assert.ok(previous.left.subarray(-128).some((sample) => Math.abs(sample) > 0.1));
  assert.ok(last.subarray(230).every((sample) => Math.abs(sample) < 0.02));
  assert.ok(last.subarray(249).every((sample) => sample === 0));
  assert.equal(mixer.state.status, "ended");
});
