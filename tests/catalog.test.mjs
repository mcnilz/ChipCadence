import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadSong, renderSong } from "chipcadence";

const demos = [
  { style: "electronic", title: "Relay at Dusk", musicalFrames: 743_226 },
  { style: "percussion", title: "Three Solenoids", musicalFrames: 404_211 },
];

for (const { style, title, musicalFrames } of demos) {
  test(`${title} plays from one YAML file and renders with headroom`, async () => {
    const file = new URL(`../examples/${style}/song.yaml`, import.meta.url);
    const song = await loadSong(await readFile(file, "utf8"));
    assert.ok(song.ok, JSON.stringify(song.diagnostics));
    assert.equal(song.value.title, title);
    const render = renderSong(song.value, { sampleRate: 48_000, tailSeconds: 0.5 });
    assert.equal(render.musicalFrames, musicalFrames);
    assert.equal(render.frames, musicalFrames + 24_000);
    assert.equal(render.stolenVoices, 0);
    assert.equal(render.clippedSamples, 0);
    assert.equal(render.nonFiniteSamples, 0);
    assert.ok(render.peak > 0.1 && render.peak < 1, `peak ${render.peak}`);
  });
}

for (const [file, musicalFrames] of [["click", 4_800], ["door", 24_000], ["alert", 40_000]]) {
  test(`the ${file} effect plays as a standalone song`, async () => {
    const url = new URL(`../examples/sfx/${file}.yaml`, import.meta.url);
    const result = await loadSong(await readFile(url, "utf8"));
    assert.ok(result.ok, JSON.stringify(result.diagnostics));
    const render = renderSong(result.value, { tailSeconds: 0.25 });
    assert.equal(render.musicalFrames, musicalFrames);
    assert.ok(render.peak > 0.01 && render.peak < 1);
    assert.equal(render.nonFiniteSamples, 0);
  });
}
