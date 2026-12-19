import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { compileSong, inspectSong, loadSong, renderSong } from "../dist/index.js";

const example = new URL("../examples/minimal/song.yaml", import.meta.url);
const source = await readFile(example, "utf8");
const resolver = (path) => readFile(new URL(path, example), "utf8");

async function load(text = source) {
  const result = await loadSong(text, resolver);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.value;
}

test("repeated patterns round against absolute rows and preserve chord voices", async () => {
  const song = await load(source.replace("bpm: 120", "bpm: 112"));
  const compiled = compileSong(song, 48_000);
  const notes = [...compiled.notes()];

  assert.equal(compiled.musicalFrames, 205_714);
  assert.deepEqual(notes.slice(0, 3).map((note) => [note.midiNote, note.startFrame, note.endFrame]), [
    [60, 0, 25_714],
    [64, 0, 25_714],
    [67, 25_714, 51_429],
  ]);
  assert.equal(notes.at(-1).endFrame, 205_714);
  const inspection = inspectSong(song, 48_000);
  assert.equal(inspection.rows, 32);
  assert.equal(inspection.noteCount, 10);
  assert.equal(inspection.peakHeldNotes, 2);
  assert.deepEqual(inspection.layers, ["main"]);
});

test("offline PCM has exact stereo and tail boundaries at both rates", async () => {
  const song = await load();
  for (const sampleRate of [44_100, 48_000]) {
    const options = { sampleRate, tailSeconds: 0.25 };
    const rendered = renderSong(song, options);
    assert.equal(rendered.musicalFrames, 4 * sampleRate);
    assert.equal(rendered.left.length, 4.25 * sampleRate);
    assert.equal(rendered.right.length, rendered.left.length);
    assert.ok(rendered.peak > 0.05 && rendered.peak < 1);
    assert.equal(rendered.clippedSamples, 0);
    assert.equal(rendered.left.at(-1), 0);
    assert.equal(rendered.right.at(-1), 0);
    assert.deepEqual(renderSong(song, options).left, rendered.left);
  }
});

test("offline output bounds are checked before allocating PCM", async () => {
  const song = await load();
  assert.throws(() => renderSong(song, { sampleRate: 16_000 }), /sampleRate/);
  assert.throws(() => renderSong(song, { tailSeconds: NaN }), /tailSeconds/);
  const long = await load(source.replace("  - phrase\n  - phrase", "  - phrase\n".repeat(512).trimEnd()));
  assert.throws(() => renderSong(long, { tailSeconds: 0 }), /10 minutes/);
});
