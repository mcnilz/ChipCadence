import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createSongRenderer, createSynth, loadSong, renderSong, validateInstrument } from "chipcadence";

const sampleRate = 48_000;
const flat = { attack: 0, decay: 0, sustain: 1, release: 0 };

function patch(wave, extra = {}) {
  const checked = validateInstrument({ version: 1, kind: "instrument", name: "Test", oscillators: [{ wave }],
    gain: 1, ampEnvelope: flat, ...extra });
  assert.equal(checked.ok, true);
  return checked.value;
}

test("standalone synth plays validated instruments and generates repeatable seeded noise", () => {
  const render = (seed) => {
    const synth = createSynth({ sampleRate, instrument: patch("noise"), seed, gain: 1 });
    const left = new Float32Array(400);
    synth.scheduleNote({ midiNote: 69, startFrame: 0, endFrame: 300, velocity: 1 });
    synth.render(left, new Float32Array(left.length));
    return left;
  };
  const sound = render(0);
  assert.equal(sound[300], 0);
  assert.ok(sound.some((sample) => sample > 0));
  assert.deepEqual(sound, render(0));
  assert.notDeepEqual(sound, render(42));
});

test("polyphony prefers stealing releases, then the oldest still-held note", () => {
  const render = (notes) => {
    const synth = createSynth({ sampleRate, maxVoices: 2, pan: -1,
      instrument: patch("sine", { ampEnvelope: { ...flat, release: 0.1 } }) });
    for (const [midiNote, startFrame, endFrame] of notes) synth.scheduleNote({ midiNote, startFrame, endFrame });
    const left = new Float32Array(256);
    synth.render(left, new Float32Array(left.length));
    return { left, steals: synth.stolenVoices };
  };
  const olderHeld = [57, 0, 256];
  const newerReleased = [69, 30, 60];
  const replacement = [81, 80, 256];
  const withoutRelease = render([olderHeld, replacement]);
  const saturated = render([olderHeld, newerReleased, replacement]);
  assert.equal(saturated.steals, 1);
  assert.deepEqual(saturated.left.subarray(80), withoutRelease.left.subarray(80));
  const newerHeld = [69, 30, 256];
  assert.deepEqual(render([olderHeld, newerHeld, replacement]).left.subarray(80),
    render([newerHeld, replacement]).left.subarray(80));
});

test("planning song renders the same in irregular block sizes and offline", async () => {
  const file = new URL("../examples/planning/song.yaml", import.meta.url);
  const result = await loadSong(await readFile(file, "utf8"), (path) => readFile(new URL(path, file), "utf8"));
  assert.equal(result.ok, true);
  const { value: song } = result;
  const offline = renderSong(song, { sampleRate, tailSeconds: 0.25 });
  assert.equal(offline.musicalFrames, 205_714);
  assert.equal(offline.nonFiniteSamples, 0);
  assert.equal(offline.clippedSamples, 0);
  assert.ok(offline.peak > 0.05);

  const renderer = createSongRenderer(song, { sampleRate });
  const left = new Float32Array(offline.frames);
  const right = new Float32Array(offline.frames);
  const blockSizes = [1, 257, 99, 1024, 17];
  for (let frame = 0, index = 0; frame < offline.frames; index++) {
    const end = Math.min(offline.frames, frame + blockSizes[index % blockSizes.length]);
    renderer.render(left.subarray(frame, end), right.subarray(frame, end));
    frame = end;
  }
  assert.deepEqual(left, offline.left);
  assert.deepEqual(right, offline.right);
  assert.equal(renderer.frame, offline.frames);
});

test("delay repeats a stereo send at the authored frame offset", () => {
  const tracks = { lead: { instrument: "lead", gain: 1, pan: -1, layer: "main", delaySend: 1 } };
  const song = {
    version: 1, kind: "song", title: "Test send", bpm: 300, rowsPerBeat: 16, seed: 1, gain: 1,
    tracks, instruments: { lead: patch("sine") }, delay: { timeSeconds: 0.02, wet: 1, feedback: 0.5 },
    patterns: { phrase: { rows: 1, tracks: { lead: [{ row: 0, length: 1, notes: [69], velocity: 1 }] } } },
    sequence: ["phrase"],
  };
  const { left, right } = renderSong(song, { sampleRate, tailSeconds: 0.1 });
  assert.ok(left[100] !== 0);
  assert.equal(left[700], 0);
  assert.equal(left[1_060], left[100]);
  assert.equal(left[2_020], left[100] / 2);
  assert.ok(right.every((sample) => sample === 0));
});

test("tracker arpeggio changes pitch without retriggering and freezes its final held step", () => {
  const song = {
    version: 1, kind: "song", title: "Test arpeggio", bpm: 120, rowsPerBeat: 4, seed: 1, gain: 1,
    tracks: { lead: { instrument: "lead", gain: 1, pan: -1, layer: "main", delaySend: 0 } },
    instruments: { lead: patch("sine", { ampEnvelope: { ...flat, release: 0.1 } }) },
    patterns: { phrase: { rows: 1, tracks: { lead: [
      { row: 0, length: 1, notes: [69], velocity: 1, effects: { arpeggio: { stepRows: 0.52, offsets: [0, 12] } } },
    ] } } },
    sequence: ["phrase"],
  };
  const { left } = renderSong(song, { sampleRate, tailSeconds: 0.1 });
  const crossings = (from, to) => {
    let upward = 0;
    for (let frame = from; frame < to; frame++) {
      if (left[frame - 1] <= 0 && left[frame] > 0) upward++;
    }
    return upward;
  };
  assert.equal(crossings(500, 2_500), 18);
  assert.ok(Math.abs(crossings(3_500, 5_500) - 37) <= 1);
  assert.ok(Math.abs(crossings(6_500, 8_500) - 37) <= 1);
  assert.ok(Math.abs(left[3_120]) > 0.5);
});
