import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const executable = fileURLToPath(new URL("../cli/chipcadence.mjs", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../", import.meta.url));

function cli(cwd, ...arguments_) {
  const result = spawnSync(process.execPath, [executable, ...arguments_], { cwd, encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

async function workspace(t) {
  const directory = await mkdtemp(join(workspaceRoot, ".chipcadence-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const instrument = `version: 1
kind: instrument
name: Sine
oscillators:
  - wave: sine
ampEnvelope:
  attack: 0.01
  decay: 0
  sustain: 1
  release: 0.05
`;

const song = `version: 1
kind: song
title: "A short phrase"
bpm: 120
instruments:
  tone: tone.yaml
tracks:
  voice:
    instrument: tone
patterns:
  phrase:
    rows: 4
    tracks:
      voice:
        - "0 A4,C5 2"
sequence:
  - phrase
  - phrase
`;

async function writeSong(directory, text = song) {
  await writeFile(join(directory, "tone.yaml"), instrument);
  await writeFile(join(directory, "song.yaml"), text);
}

async function createLink(t, create) {
  try {
    await create();
    return true;
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) throw error;
    t.skip(`The test filesystem does not permit creating this link (${error.code}).`);
    return false;
  }
}

test("validate accepts a standalone instrument and prints structured errors for malformed YAML", async t => {
  const directory = await workspace(t);
  const input = join(directory, "tone.yaml");
  await writeFile(input, instrument);

  const valid = cli(directory, "validate", "tone.yaml", "--json");
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { diagnostics: [] });
  assert.equal(valid.stderr, "");

  await writeFile(input, instrument + "version: 1\n");
  const invalid = cli(directory, "validate", "tone.yaml", "--json");
  assert.equal(invalid.status, 1, invalid.stderr);
  const { diagnostics } = JSON.parse(invalid.stdout);
  assert.equal(diagnostics[0].severity, "error");
  assert.equal(diagnostics[0].line, 11);
  assert.equal(diagnostics[0].file, "tone.yaml");
  assert.equal(invalid.stderr, "");
});

test("inspect resolves the song and reports its sequence timing without rendering", async t => {
  const directory = await workspace(t);
  await writeSong(directory);
  const result = cli(directory, "inspect", "song.yaml", "--json");
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.title, "A short phrase");
  assert.equal(summary.musicalFrames, 48_000);
  assert.deepEqual(summary.sequence, ["phrase", "phrase"]);
  assert.deepEqual(summary.instruments, ["tone"]);
  assert.deepEqual(summary.layers, ["main"]);
  assert.equal(summary.noteCount, 4);
  assert.equal(summary.peakHeldNotes, 2);
});

test("render emits stereo PCM16 with exact sequence and tail frames", async t => {
  const directory = await workspace(t);
  await writeSong(directory);
  const result = cli(directory, "render", "song.yaml", "-o", "out.wav", "--tail", "0.25", "--sample-rate", "44100", "--json");
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.musicalFrames, 44_100);
  assert.equal(report.frames, 55_125);
  assert.equal(report.clippedSamples, 0);
  assert.ok(report.peak > 0);

  const wav = await readFile(join(directory, "out.wav"));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 44_100);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 220_500);
  assert.equal(wav.length, 220_544);
  const offset = 44 + 128 * 4;
  assert.notEqual(wav.readInt16LE(offset), 0);
  assert.equal(wav.readInt16LE(offset), wav.readInt16LE(offset + 2));
});

test("invalid sources report stderr diagnostics and usage or I/O errors exit separately", async t => {
  const directory = await workspace(t);
  await writeSong(directory, song.replace("tone.yaml", "missing.yaml"));
  const invalid = cli(directory, "validate", "song.yaml");
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /missing\.yaml/);

  const missing = cli(directory, "validate", "missing.yaml", "--json");
  assert.equal(missing.status, 2, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).diagnostics[0].code, "IO_ERROR");
  assert.equal(missing.stderr, "");

  await writeSong(directory);
  const invalidRate = cli(directory, "render", "song.yaml", "-o", "out.wav", "--sample-rate", "22050");
  assert.equal(invalidRate.status, 2, invalidRate.stderr);
  assert.match(invalidRate.stderr, /44100 or 48000/);
  const long = cli(directory, "render", "song.yaml", "-o", "out.wav", "--tail", "601");
  assert.equal(long.status, 2, long.stderr);
  assert.match(long.stderr, /RENDER_FAILED/);
  const unwritable = cli(directory, "render", "song.yaml", "-o", join("absent", "out.wav"));
  assert.equal(unwritable.status, 2, unwritable.stderr);
  assert.match(unwritable.stderr, /IO_ERROR/);
});

test("output cannot replace the song or an instrument", async t => {
  const directory = await workspace(t);
  await writeSong(directory);
  for (const [file, contents] of [["song.yaml", song], ["tone.yaml", instrument]]) {
    const result = cli(directory, "render", "song.yaml", "-o", file);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /OUTPUT_IS_INPUT/);
    assert.equal(await readFile(join(directory, file), "utf8"), contents);
  }
});

test("output cannot replace a hard link to an input", async t => {
  const directory = await workspace(t);
  await writeSong(directory);
  const alias = join(directory, "alias.wav");
  if (!await createLink(t, () => link(join(directory, "tone.yaml"), alias))) return;
  const result = cli(directory, "render", "song.yaml", "-o", alias);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /OUTPUT_IS_INPUT/);
  assert.equal(await readFile(alias, "utf8"), instrument);
});

test("a local instrument path cannot escape the song directory through a link", async t => {
  const directory = await workspace(t);
  const inside = join(directory, "inside");
  const outside = join(directory, "outside");
  await mkdir(inside);
  await mkdir(outside);
  await writeFile(join(inside, "song.yaml"), song.replace("tone.yaml", "assets/tone.yaml"));
  await writeFile(join(outside, "tone.yaml"), instrument);
  if (!await createLink(t, () => symlink(outside, join(inside, "assets"), process.platform === "win32" ? "junction" : "dir"))) return;

  const result = cli(inside, "validate", "song.yaml", "--json");
  assert.equal(result.status, 1, result.stderr);
  const { diagnostics } = JSON.parse(result.stdout);
  assert.ok(diagnostics.some(diagnostic => /outside the song directory/.test(diagnostic.message)), result.stdout);
});

test("render and inspect --audio use the same finite loop expansion", async t => {
  const directory = await workspace(t);
  const loopSong = song.slice(0, song.indexOf("sequence:")) + `  intro:
    rows: 2
  outro:
    rows: 3
sequence:
  - intro
  - phrase
  - outro
loop:
  start: 1
  end: 2
`;
  await writeSong(directory, loopSong);
  const options = ["--loops", "3", "--tail", "0", "--sample-rate", "44100", "--json"];
  const render = cli(directory, "render", "song.yaml", "-o", "out.wav", ...options);
  assert.equal(render.status, 0, render.stderr || render.stdout);
  const report = JSON.parse(render.stdout);
  assert.equal(report.musicalFrames, 93_713);
  assert.equal(report.frames, 93_713);
  assert.equal(report.nonFiniteSamples, 0);

  const inspect = cli(directory, "inspect", "song.yaml", "--audio", ...options);
  assert.equal(inspect.status, 0, inspect.stderr || inspect.stdout);
  const summary = JSON.parse(inspect.stdout);
  assert.equal(summary.rows, 9);
  assert.equal(summary.audio.frames, report.frames);
  assert.equal(summary.audio.durationSeconds, 93_713 / 44_100);
  assert.equal(summary.audio.peak, report.peak);
  assert.ok(summary.audio.rms > 0 && summary.audio.rms < summary.audio.peak);
  assert.equal(summary.audio.clippedSamples, 0);

  const human = cli(directory, "inspect", "song.yaml", "--audio", "--loops", "3", "--tail", "0");
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Arrangement · 9 rows · 1\.125 s/);
  assert.match(human.stdout, /Rendered audio · 2\.125 s/);

  await writeSong(directory);
  const denied = cli(directory, "render", "song.yaml", "-o", "out.wav", "--loops", "2", "--json");
  assert.equal(denied.status, 2, denied.stderr || denied.stdout);
  assert.match(JSON.parse(denied.stdout).diagnostics[0].message, /loop/i);
});

test("bundle is deterministic, is protected from input aliases, and renders without its source assets", async t => {
  const directory = await workspace(t);
  await writeSong(directory);
  for (const output of ["one.yaml", "two.yaml"]) {
    const result = cli(directory, "bundle", "song.yaml", "-o", output);
    assert.equal(result.status, 0, result.stderr);
  }
  const one = await readFile(join(directory, "one.yaml"), "utf8");
  assert.equal(one, await readFile(join(directory, "two.yaml"), "utf8"));
  assert.doesNotMatch(one, /tone\.yaml/);
  const denied = cli(directory, "bundle", "song.yaml", "-o", "./tone.yaml");
  assert.equal(denied.status, 2, denied.stderr);
  assert.match(denied.stderr, /OUTPUT_IS_INPUT/);
  assert.equal(await readFile(join(directory, "tone.yaml"), "utf8"), instrument);

  const original = cli(directory, "render", "song.yaml", "-o", "original.wav");
  assert.equal(original.status, 0, original.stderr);
  await unlink(join(directory, "tone.yaml"));
  const bundled = cli(directory, "render", "one.yaml", "-o", "bundled.wav");
  assert.equal(bundled.status, 0, bundled.stderr);
  assert.deepEqual(await readFile(join(directory, "bundled.wav")), await readFile(join(directory, "original.wav")));
});

test("the CLI reports both supported versions and inspects a score's declared version", async () => {
  const manifest = JSON.parse(await readFile(join(workspaceRoot, "package.json"), "utf8"));
  const result = cli(workspaceRoot, "--version", "--json");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { libraryVersion: manifest.version, formatVersion: "1.1.0" });
  const inspect = cli(workspaceRoot, "inspect", "examples/game/rooms.yaml", "--json");
  assert.equal(inspect.status, 0, inspect.stdout);
  const score = JSON.parse(inspect.stdout);
  assert.equal(score.formatVersion, "1.1.0");
  assert.deepEqual(score.scenes, ["atrium", "garden", "vault"]);
  assert.deepEqual(score.markers, ["north", "south"]);
});
