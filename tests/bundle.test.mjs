import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bundleSong } from "../dist/format/bundle.js";
import { loadSong, renderSong } from "../dist/index.js";

async function load(text, resolve) {
  const result = await loadSong(text, resolve);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return result.value;
}

test("bundles both expressive examples as deterministic standalone YAML with equivalent audio", async () => {
  for (const name of ["planning", "timbres"]) {
    const url = new URL(`../examples/${name}/song.yaml`, import.meta.url);
    const original = await load(await readFile(url, "utf8"), (path) => readFile(new URL(path, url), "utf8"));
    const yaml = bundleSong(original);
    const bundled = await load(yaml);
    assert.deepEqual(bundled, original, name);
    assert.deepEqual(Object.keys(bundled.instruments), Object.keys(original.instruments), name);
    assert.deepEqual(Object.keys(bundled.tracks), Object.keys(original.tracks), name);
    assert.equal(bundleSong(bundled), yaml, name);
    const options = { sampleRate: 44_100, tailSeconds: 0.02 };
    const before = renderSong(original, options);
    const after = renderSong(bundled, options);
    assert.deepEqual(after.left, before.left, name);
    assert.deepEqual(after.right, before.right, name);
  }
});

const minimalUrl = new URL("../examples/minimal/song.yaml", import.meta.url);
const minimal = await readFile(minimalUrl, "utf8");
const sine = await readFile(new URL("instruments/sine.yaml", minimalUrl), "utf8");
const subnormal = `0.${"0".repeat(323)}5`;

test("bundles exact small decimals, escaped text, silent patterns and enharmonic notes", async () => {
  const text = minimal
    .replace('title: "Porch Lantern"', 'title: "Hello\\u007f\\u2028world"')
    .replace('"0 C4,E4 4 0.7"', `"0 Db4,Cb0,B#8 4 ${subnormal}"`)
    .replace("sequence:", "  quiet:\n    rows: 4\nsequence:\n  - quiet");
  const original = await load(text, () => sine.replace("attack: 0.012", `attack: ${subnormal}`));
  const yaml = bundleSong(original);
  assert.ok(yaml.includes('title: "Hello\\u007f\\u2028world"'));
  assert.ok(yaml.includes(`"0 C#4,Cb0,B#8 4 ${subnormal}"`));
  assert.ok(yaml.includes(`attack: ${subnormal}`));
  assert.deepEqual(await load(yaml), original);
});

test("reports when a valid set of referenced instruments cannot fit into standalone YAML", async () => {
  const references = Array.from({ length: 127 }, (_, index) => `  tone${index}: instruments/sine.yaml`).join("\n");
  const source = minimal.replace("tracks:", `${references}\ntracks:`);
  const instrument = sine.replace('name: "Glass sine"', `name: "${"\\u007f".repeat(128)}"`)
    .replace("attack: 0.012", `attack: ${subnormal}`)
    .replace("decay: 0.08", `decay: ${subnormal}`)
    .replace("release: 0.16", `release: ${subnormal}`)
    .replace("sustain: 0.65", `sustain: ${subnormal}`);
  const original = await load(source, () => instrument);
  assert.equal(Object.keys(original.instruments).length, 128);
  assert.throws(() => bundleSong(original), /256 KiB source limit/);
});
