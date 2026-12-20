import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bundleSong, loadSong } from "../dist/index.js";
import { validateResolvedSong } from "../dist/format/validate.js";

const minimalUrl = new URL("../examples/minimal/song.yaml", import.meta.url);
const minimal = await readFile(minimalUrl, "utf8");
const sine = await readFile(new URL("instruments/sine.yaml", minimalUrl), "utf8");
const adaptive = minimal.replace(/^version: .+/, "version: 1.1.0").replace("sequence:", [
  "  variation:",
  "    rows: 16",
  "  fill:",
  "    rows: 4",
  "sequence:",
].join("\n")) + `
beatsPerBar: 3
markers:
  landing:
    entry: 0
    row: 0
  turn:
    entry: 1
    row: 12
scenes:
  calm:
    at: bar
  racing:
    at: beat
    layers:
      main: 0
    variations:
      phrase: variation
    fadeSeconds: 0
  arrival:
    bridge: fill
    target: landing
    exits:
      turn:
        target: turn
`;

test("loads adaptive scenes and preserves their explicit fields across standalone bundling", async () => {
  const result = await loadSong(adaptive, () => sine);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const song = result.value;
  assert.equal(song.beatsPerBar, 3);
  assert.deepEqual({ ...song.markers.turn }, { entry: 1, row: 12 });
  assert.deepEqual({ ...song.scenes.calm }, { at: "bar" });
  assert.equal(song.scenes.racing.layers.main, 0);
  assert.equal(song.scenes.racing.variations.phrase, "variation");
  assert.equal(song.scenes.racing.fadeSeconds, 0);
  assert.equal(song.scenes.arrival.bridge, "fill");
  assert.equal(song.scenes.arrival.target, "landing");
  assert.equal(song.scenes.arrival.exits.turn.target, "turn");
  assert.deepEqual(await loadSong(bundleSong(song)), result);
  assert.deepEqual(validateResolvedSong(structuredClone(song)), result);
});

test("reports invalid adaptive coordinates, routes and mappings at their source paths", async () => {
  const invalid = adaptive.replace("beatsPerBar: 3", "beatsPerBar: 3.5")
    .replace("entry: 0", "entry: 2")
    .replace("row: 12", "row: 16")
    .replace("at: bar", "at: measure")
    .replace("main: 0", "missingLayer: 2")
    .replace("phrase: variation", "phrase: fill\n      fill: missingPattern")
    .replace("fadeSeconds: 0", "fadeSeconds: 30.1")
    .replace("bridge: fill", "at: pattern\n    bridge: missingBridge")
    .replace("target: landing", "target: missingTarget")
    .replace("      turn:\n        target: turn", "      unknownSource:\n        extra: 1");
  const result = await loadSong(invalid, () => sine, "adaptive.yaml");
  assert.equal(result.ok, false);
  const expected = new Map([
    ["beatsPerBar", "INVALID_RANGE"],
    ["markers.landing.entry", "INVALID_RANGE"],
    ["markers.turn.row", "INVALID_RANGE"],
    ["scenes.calm.at", "INVALID_VALUE"],
    ["scenes.racing.layers.missingLayer", "UNKNOWN_LAYER"],
    ["scenes.racing.variations.phrase", "INVALID_VARIATION"],
    ["scenes.racing.variations.fill", "UNKNOWN_PATTERN"],
    ["scenes.racing.fadeSeconds", "INVALID_RANGE"],
    ["scenes.arrival.bridge", "UNKNOWN_PATTERN"],
    ["scenes.arrival.target", "UNKNOWN_MARKER"],
    ["scenes.arrival.exits", "INVALID_COMBINATION"],
    ["scenes.arrival.exits.unknownSource", "REQUIRED_FIELD"],
    ["scenes.arrival.exits.unknownSource.extra", "UNKNOWN_KEY"],
  ]);
  for (const [path, code] of expected) {
    const diagnostic = result.diagnostics.find((entry) => entry.path === path && entry.code === code);
    assert.ok(diagnostic, `Missing ${code} at ${path}`);
    assert.equal(diagnostic.file, "adaptive.yaml");
    assert.ok(diagnostic.line > 0 && diagnostic.column > 0, path);
  }
});

test("leaves adaptive fields absent in existing songs and standalone bundles", async () => {
  const result = await loadSong(minimal, () => sine);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const bundled = bundleSong(result.value);
  for (const key of ["beatsPerBar", "markers", "scenes"]) {
    assert.equal(Object.hasOwn(result.value, key), false, key);
    assert.doesNotMatch(bundled, new RegExp(`^${key}:`, "m"));
  }
});

test("revalidates adaptive fields from a detached resolved song", async () => {
  const result = await loadSong(adaptive, () => sine);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const detached = structuredClone(result.value);
  detached.markers.turn = { ...detached.markers.landing };
  detached.scenes.racing.variations.phrase = "fill";
  detached.scenes.racing.fadeSeconds = Infinity;
  detached.scenes.arrival.exits.turn = { layers: { main: 1 } };
  const checked = validateResolvedSong(detached);
  assert.equal(checked.ok, false);
  for (const [path, code] of [
    ["markers.turn", "DUPLICATE_MARKER"],
    ["scenes.racing.variations.phrase", "INVALID_VARIATION"],
    ["scenes.racing.fadeSeconds", "INVALID_RANGE"],
    ["scenes.arrival.exits.turn", "REQUIRED_FIELD"],
    ["scenes.arrival.exits.turn.layers", "UNKNOWN_KEY"],
  ]) {
    assert.ok(checked.diagnostics.some((entry) => entry.path === path && entry.code === code), path);
  }
});
