import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadSong, parseYaml, renderSong, validateInstrument } from "chipcadence";

const directory = new URL("../examples/timbres/", import.meta.url);
const presets = ["lead", "bass", "pad", "kick", "snare", "hi-hat"];

for (const name of presets) {
  test(`the ${name} preset validates as its own instrument document`, async () => {
    const file = `instruments/${name}.yaml`;
    const parsed = parseYaml(await readFile(new URL(file, directory), "utf8"), file);
    assert.ok(parsed.ok, JSON.stringify(parsed.diagnostics));
    const validated = validateInstrument(parsed.value, file, parsed.locations);
    assert.ok(validated.ok, JSON.stringify(validated.diagnostics));
  });
}

test("Lanterns Below the Causeway resolves all six presets and renders with headroom", async () => {
  const file = "song.yaml";
  const loaded = await loadSong(await readFile(new URL(file, directory), "utf8"),
    path => readFile(new URL(path, directory), "utf8"), file);
  assert.ok(loaded.ok, JSON.stringify(loaded.diagnostics));
  assert.deepEqual(Object.keys(loaded.value.instruments), ["lead", "bass", "pad", "kick", "snare", "hat"]);

  const rendered = renderSong(loaded.value, { sampleRate: 48_000, tailSeconds: 1 });
  assert.equal(rendered.musicalFrames, 418_909);
  assert.equal(rendered.frames, 466_909);
  assert.equal(rendered.clippedSamples, 0);
  assert.ok(rendered.peak > 0.05 && rendered.peak < 1, `peak ${rendered.peak}`);
  assert.ok(rendered.left.every(Number.isFinite));
  assert.ok(rendered.right.every(Number.isFinite));
  assert.ok(rendered.left.some((sample, index) => sample !== rendered.right[index]));
});
