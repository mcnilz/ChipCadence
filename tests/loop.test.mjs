import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { compileSong, loadSong } from "../dist/index.js";

const instrument = await readFile(new URL("../examples/minimal/instruments/sine.yaml", import.meta.url), "utf8");
const source = [
  "version: 1",
  "kind: song",
  'title: "Loop example"',
  "bpm: 112",
  "instruments:",
  "  bell: instruments/sine.yaml",
  "tracks:",
  "  melody:",
  "    instrument: bell",
  "patterns:",
  "  intro:",
  "    rows: 1",
  "    tracks:",
  "      melody:",
  '        - "0 C4 1"',
  "  first:",
  "    rows: 2",
  "    tracks:",
  "      melody:",
  '        - "0 E4,G4 2"',
  "  second:",
  "    rows: 1",
  "    tracks:",
  "      melody:",
  '        - "0 F4 1"',
  "  outro:",
  "    rows: 2",
  "    tracks:",
  "      melody:",
  '        - "0 C5 2"',
  "sequence:",
  "  - intro",
  "  - first",
  "  - second",
  "  - outro",
].join("\n");

async function load(withLoop = true) {
  const result = await loadSong(source + (withLoop ? "\nloop:\n  start: 1\n  end: 3\n" : "\n"), () => instrument);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.value;
}

function collect(cursor, startFrame, endFrame) {
  const notes = [];
  for (let frame = startFrame; frame < endFrame; frame += 1) {
    for (let note = cursor.takeNote(frame); note !== undefined; note = cursor.takeNote(frame)) {
      assert.equal(note.startFrame, frame);
      notes.push(note);
    }
  }
  return notes;
}

test("finite loop counts repeat the region between the intro and outro", async () => {
  const song = await load();
  const plan = compileSong(song, 48_000, 3);
  assert.equal(plan.rows, 12);
  assert.equal(plan.musicalFrames, 77_143);
  assert.equal(plan.noteCount, 11);
  assert.equal(plan.peakHeldNotes, 2);
  const notes = [...plan.notes()];
  assert.deepEqual(notes.map(({ midiNote, startFrame, endFrame }) => [midiNote, startFrame, endFrame]), [
    [60, 0, 6429],
    [64, 6429, 19_286], [67, 6429, 19_286], [65, 19_286, 25_714],
    [64, 25_714, 38_571], [67, 25_714, 38_571], [65, 38_571, 45_000],
    [64, 45_000, 57_857], [67, 45_000, 57_857], [65, 57_857, 64_286],
    [72, 64_286, 77_143],
  ]);
  assert.deepEqual(plan.sequencePosition(25_713), { pattern: "second", entry: 2, row: 0 });
  assert.deepEqual(plan.sequencePosition(25_714), { pattern: "first", entry: 1, row: 0 });
  assert.deepEqual(plan.sequencePosition(64_286), { pattern: "outro", entry: 3, row: 0 });
  assert.deepEqual(plan.sequencePosition(77_142), { pattern: "outro", entry: 3, row: 1 });
  assert.equal(plan.sequencePosition(77_143), undefined);
  assert.deepEqual(collect(plan.createCursor(), 0, 77_143), notes);
  assert.deepEqual([...compileSong(song, 48_000, 1).notes()], [...compileSong(song, 48_000).notes()]);
});

test("runtime loop toggles take effect at the seam and the absolute clock continues through the outro", async () => {
  const song = await load();
  const cursor = compileSong(song, 48_000).createCursor();
  assert.equal(cursor.musicalEndFrame, 38_571);
  cursor.setLoop(true);
  assert.equal(cursor.musicalEndFrame, undefined);
  const firstPass = collect(cursor, 0, 25_714);
  assert.deepEqual(cursor.position(25_714), { pattern: "first", entry: 1, row: 0 });
  const secondPass = collect(cursor, 25_714, 45_000);
  assert.deepEqual(cursor.position(45_000), { pattern: "first", entry: 1, row: 0 });
  cursor.setLoop(false);
  assert.deepEqual(cursor.position(45_000), { pattern: "outro", entry: 3, row: 0 });
  assert.equal(cursor.musicalEndFrame, 57_857);
  const outro = collect(cursor, 45_000, 57_857);
  assert.equal(cursor.position(57_857), undefined);
  assert.deepEqual([...firstPass, ...secondPass, ...outro], [...compileSong(song, 48_000, 2).notes()]);
});

test("explicit loop count rejects missing regions and nonpositive or fractional counts", async () => {
  const song = await load();
  for (const count of [0, -1, 1.5, Infinity, NaN, 100_001]) {
    assert.throws(() => compileSong(song, 48_000, count), /loop count/i);
  }
  const withoutLoop = await load(false);
  assert.throws(() => compileSong(withoutLoop, 48_000, 1), /loop region/i);
});
