import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadSong, parseYaml, validateInstrument, validateSong } from "../dist/index.js";

const instrument = {
  version: 1,
  kind: "instrument",
  name: "Sine",
  oscillators: [{ wave: "sine" }],
  ampEnvelope: { attack: 0.01, decay: 0, sustain: 1, release: 0.05 },
};

function song() {
  return {
    version: 1,
    kind: "song",
    title: "Test song",
    bpm: 120,
    instruments: { sine: instrument },
    tracks: { first: { instrument: "sine" } },
    patterns: {
      phrase: { rows: 8, tracks: { first: ["2 C4,Eb4 3", "0 C4 1 1"] } },
      silent: { rows: 4 },
    },
    sequence: ["phrase", "silent"],
  };
}

test("validates instrument defaults and returns a detached, immutable model", () => {
  const input = structuredClone(instrument);
  const result = validateInstrument(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.oscillators, [{
    wave: "sine", gain: 1, transpose: 0, detuneCents: 0, pulseWidth: 0.5,
  }]);
  assert.equal(result.value.gain, 0.7);
  input.ampEnvelope.attack = 1;
  assert.equal(result.value.ampEnvelope.attack, 0.01);
  assert.ok(Object.isFrozen(result.value));
  assert.ok(Object.isFrozen(result.value.oscillators[0]));
  assert.ok(Object.isFrozen(result.value.ampEnvelope));
});

test("validates compact chords and preserves declared sparse-note order", () => {
  const result = validateSong(song());
  assert.equal(result.ok, true);
  assert.equal(result.value.rowsPerBeat, 4);
  assert.equal(result.value.tracks.first.layer, "main");
  assert.deepEqual(result.value.patterns.phrase.tracks.first, [
    { row: 2, notes: [60, 63], length: 3, velocity: 0.8 },
    { row: 0, notes: [60], length: 1, velocity: 1 },
  ]);
  assert.equal(Object.keys(result.value.patterns.silent.tracks).length, 0);
  assert.ok(Object.isFrozen(result.value.patterns.phrase.tracks.first[0].notes));
});

test("rejects a compact velocity that only fits after rounding", () => {
  const invalid = song();
  invalid.patterns.phrase.tracks.first = ["0 C4 1 1.00000000000000001"];
  const result = validateSong(invalid);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].path, "patterns.phrase.tracks.first[0]");
});

test("reports invalid notes, duplicate rows and unknown relationships together", () => {
  const invalid = song();
  invalid.tracks.first.instrument = "missing";
  invalid.patterns.phrase.tracks.first = ["0 C#4,Db4 1", "1 E4 1", "1 E4 1", "4 h4 9"];
  invalid.patterns.phrase.tracks.ghost = ["1 C4 1"];
  invalid.sequence.push("unknown");
  invalid.loop = { start: 2, end: 2 };
  const result = validateSong(invalid, "bad.yaml");
  assert.equal(result.ok, false);
  for (const [code, path] of [
    ["UNKNOWN_INSTRUMENT", "tracks.first.instrument"],
    ["DUPLICATE_NOTE", "patterns.phrase.tracks.first[0]"],
    ["DUPLICATE_ROW", "patterns.phrase.tracks.first[2]"],
    ["INVALID_NOTE", "patterns.phrase.tracks.first[3]"],
    ["UNKNOWN_TRACK", "patterns.phrase.tracks.ghost"],
    ["UNKNOWN_PATTERN", "sequence[2]"],
    ["INVALID_LOOP", "loop.end"],
  ]) {
    assert.ok(result.diagnostics.some((diagnostic) => (
      diagnostic.file === "bad.yaml" && diagnostic.code === code && diagnostic.path === path
    )), `${code} at ${path}`);
  }
});

test("attaches source positions to unknown keys and validates incompatible modulation", () => {
  const parsed = parseYaml(`version: 1
kind: instrument
name: Test
oscillators:
  - wave: noise
    phaseMod:
      ratio: 1
      index: 0
    stereo: true
ampEnvelope:
  attack: 0
  decay: 0
  sustain: 1
  release: 0
lfos:
  - target: cutoffHz
    rateHz: 1
    depth: 7
`);
  assert.equal(parsed.ok, true);
  const result = validateInstrument(parsed.value, "test.yaml", parsed.locations);
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics.map(({ code, file, line, column, path }) => ({ code, file, line, column, path })), [
    { code: "UNKNOWN_KEY", file: "test.yaml", line: 9, column: 13, path: "oscillators[0].stereo" },
    { code: "INVALID_COMBINATION", file: "test.yaml", line: 6, column: 5, path: "oscillators[0].phaseMod" },
    { code: "INVALID_COMBINATION", file: "test.yaml", line: 16, column: 13, path: "lfos[0].target" },
  ]);
});

test("resolves both planning instruments and preserves structured tracker effects", async () => {
  const root = new URL("../examples/planning/", import.meta.url);
  const source = await readFile(new URL("song.yaml", root), "utf8");
  const loaded = await loadSong(source, (path) => readFile(new URL(path, root), "utf8"), "song.yaml");
  assert.equal(loaded.ok, true);
  assert.deepEqual(Object.keys(loaded.value.instruments), ["lead", "bass"]);
  assert.equal(loaded.value.instruments.lead.oscillators[0].wave, "pulse");
  assert.deepEqual(loaded.value.patterns.phrase.tracks.lead[2], {
    row: 8, notes: [62, 69], length: 3, velocity: 0.6,
    effects: { vibrato: { rateHz: 4.5, depthCents: 10 } },
  });
  assert.deepEqual(loaded.value.loop, { start: 0, end: 2 });
  assert.deepEqual(loaded.value.delay, { timeSeconds: 0.268, feedback: 0.24, wet: 0.3 });
  assert.ok(Object.isFrozen(loaded.value.instruments));
});

function songSource(instrumentEntries) {
  return `version: 1
kind: song
title: Test
bpm: 120
instruments:
${instrumentEntries.map(([id, path]) => `  ${id}: "${path}"`).join("\n")}
tracks:
  main:
    instrument: ${instrumentEntries[0][0]}
patterns:
  rest:
    rows: 4
sequence:
  - rest
`;
}

const instrumentSource = `version: 1
kind: instrument
name: Test
oscillators:
  - wave: sine
ampEnvelope:
  attack: 0
  decay: 0
  sustain: 1
  release: 0
`;

test("rejects escaping, absolute, remote and self-referencing paths before resolution", async () => {
  let calls = 0;
  for (const [path, code] of [
    ["../tone.yaml", "INVALID_ASSET_PATH"],
    ["/tone.yaml", "INVALID_ASSET_PATH"],
    ["D:/tone.yaml", "INVALID_ASSET_PATH"],
    ["https://example.test/tone.yaml", "INVALID_ASSET_PATH"],
    ["%2e%2e/tone.yaml", "INVALID_ASSET_PATH"],
    ["./song.yaml", "ASSET_CYCLE"],
  ]) {
    const result = await loadSong(songSource([["tone", path]]), () => { calls++; return instrumentSource; }, "song.yaml");
    assert.equal(result.ok, false, path);
    assert.equal(result.diagnostics[0].code, code, path);
    assert.equal(result.diagnostics[0].path, "instruments.tone", path);
    assert.equal(result.diagnostics[0].line, 6, path);
  }
  assert.equal(calls, 0);
});

test("reuses equivalent references and preserves instrument declaration order", async () => {
  const source = songSource([["first", "./instruments/tone.yaml"], ["second", "other/../instruments/tone.yaml"]]);
  const paths = [];
  const result = await loadSong(source, (path) => {
    paths.push(path);
    return instrumentSource;
  });
  assert.equal(result.ok, true);
  assert.deepEqual(paths, ["instruments/tone.yaml"]);
  assert.deepEqual(Object.keys(result.value.instruments), ["first", "second"]);
  assert.equal(result.value.instruments.first, result.value.instruments.second);
});

test("identifies resolver failures at the song and validation failures at the referenced file", async () => {
  const source = songSource([["missing", "missing.yaml"], ["invalid", "invalid.yaml"]]);
  const result = await loadSong(source, (path) => {
    if (path === "missing.yaml") throw new Error("Missing file.");
    return instrumentSource.replace("version: 1", "version: 2");
  }, "song.yaml");
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics.map(({ code, line, file, path }) => ({ code, line, file, path })), [
    { code: "ASSET_READ_FAILED", line: 6, file: "song.yaml", path: "instruments.missing" },
    { code: "INVALID_VERSION", line: 1, file: "invalid.yaml", path: "version" },
  ]);
});

test("refuses a dependency set that exceeds the combined byte limit", async () => {
  const entries = Array.from({ length: 20 }, (_, index) => [`tone${index}`, `tone${index}.yaml`]);
  const padded = instrumentSource + "#" + "x".repeat(256 * 1024 - instrumentSource.length - 1);
  const paths = [];
  const result = await loadSong(songSource(entries), (path) => {
    paths.push(path);
    return padded;
  });
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, "TOTAL_SOURCE_LIMIT");
  assert.equal(paths.length, 16);
});
