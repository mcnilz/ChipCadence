import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bundleSong, loadSong, validateInstrument } from "../dist/index.js";
import { parseYaml } from "../dist/format/yaml.js";

const minimalUrl = new URL("../examples/minimal/song.yaml", import.meta.url);
const minimal = await readFile(minimalUrl, "utf8");
const sine = await readFile(new URL("instruments/sine.yaml", minimalUrl), "utf8");

function withVersion(source, version) {
  return source.replace(/^version: \S+/, `version: ${version}`);
}

test("loads and bundles songs and instruments with independently declared format versions", async () => {
  const source = withVersion(minimal, "1.1.3")
    .replace("tracks:", "  extra: instruments/extra.yaml\ntracks:") + "beatsPerBar: 3\n";
  const result = await loadSong(source, (path) => withVersion(sine, path.endsWith("sine.yaml") ? 1 : "1.0.2"));
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.value.version, "1.1.3");
  assert.equal(result.value.instruments.tone.version, 1);
  assert.equal(result.value.instruments.extra.version, "1.0.2");
  const bundled = bundleSong(result.value);
  assert.match(bundled, /^version: "1\.1\.3"/);
  assert.match(bundled, /^    version: 1$/m);
  assert.match(bundled, /^    version: "1\.0\.2"$/m);
  assert.deepEqual(await loadSong(bundled), result);
});

test("requires a supported stable YAML version with a safe integer patch", () => {
  const parsed = parseYaml(sine);
  assert.equal(parsed.ok, true);
  for (const version of [1, "1.0.0", "1.1.0", "1.1.9007199254740991"]) {
    const result = validateInstrument({ ...parsed.value, version });
    assert.equal(result.ok, true, String(version));
    assert.equal(result.value.version, version);
  }
  for (const version of [
    undefined, "1", 1.1, "1.1", "1.2.0", "2.0.0", "01.1.0", "1.01.0", "1.1.01",
    "1.1.9007199254740992", "1.1.0-beta.1", "1.1.0+build", "1.1.0\n",
  ]) {
    const result = validateInstrument({ ...parsed.value, version });
    assert.equal(result.ok, false, JSON.stringify(version));
    assert.ok(result.diagnostics.some(({ code, path }) => code === "INVALID_VERSION" && path === "version"));
  }
});

test("requires an explicit 1.1 format opt-in for adaptive song fields", async () => {
  for (const version of [1, "1.0.0", "1.0.29"]) {
    const legacy = withVersion(minimal, version);
    const result = await loadSong(legacy, () => sine);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.value.version, version);
    const adaptive = legacy + `
beatsPerBar: 3
markers:
  landing:
    entry: 0
    row: 0
scenes:
  calm:
    at: bar
`;
    const rejected = await loadSong(adaptive, () => sine, "legacy.yaml");
    assert.equal(rejected.ok, false);
    for (const field of ["beatsPerBar", "markers", "scenes"]) {
      const diagnostic = rejected.diagnostics.find(({ code, path }) => code === "INVALID_VERSION" && path === field);
      assert.match(diagnostic?.message ?? "", /Set version to "1\.1\.0"/, field);
      assert.equal(diagnostic.file, "legacy.yaml");
      assert.ok(diagnostic.line > 0);
    }
  }
});
