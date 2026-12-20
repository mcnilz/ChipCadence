#!/usr/bin/env node
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  FORMAT_VERSION, LIBRARY_VERSION, bundleSong, encodeWav16, inspectSong, loadSong, parseYaml, renderSong, validateInstrument,
} from "chipcadence";

const maxSourceBytes = 256 * 1024;
const usage = `Usage:
  chipcadence validate <instrument-or-song.yaml> [--json]
  chipcadence inspect <song.yaml> [--audio [render options]] [--json]
  chipcadence render <song.yaml> -o <output.wav> [render options] [--json]
  chipcadence bundle <song.yaml> -o <output.yaml> [--json]
  chipcadence --version [--json]
  chipcadence --help

Render options:
  --sample-rate <44100|48000>  Output sample rate (default 48000)
  --tail <seconds>             Extra time for note releases and echo (default 2)
  --loops <count>              Play intro, the loop region count times, then outro

Render plays the full sequence once when --loops is omitted. inspect --audio adds peak,
RMS, clipping, non-finite sample and voice-stealing statistics to the song summary.
Exit codes: 0 success, 1 invalid source, 2 usage, rendering limit or I/O error.`;

class CommandError extends Error {
  constructor(code, message, file, status = 2) {
    super(message);
    this.diagnostic = { severity: "error", code, file, message };
    this.status = status;
  }
}

function emitDiagnostics(diagnostics, json, status) {
  if (json) {
    console.log(JSON.stringify({ diagnostics }));
  } else {
    for (const diagnostic of diagnostics) {
      const location = [diagnostic.file, diagnostic.line, diagnostic.column]
        .filter(part => part !== undefined).join(":");
      const path = diagnostic.path ? ` (${diagnostic.path})` : "";
      console.error(`${location ? `${location}: ` : ""}${diagnostic.code}${path}: ${diagnostic.message}`);
    }
  }
  return status;
}

async function readSource(file, label) {
  const info = await stat(file);
  if (!info.isFile()) {
    throw new CommandError("IO_ERROR", "Expected a regular source file.", label);
  }
  const oversized = () => new CommandError("SOURCE_TOO_LARGE", "Source exceeds 256 KiB.", label, 1);
  if (info.size > maxSourceBytes) {
    throw oversized();
  }

  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  const bytes = Buffer.alloc(maxSourceBytes + 1);
  let length = 0;
  try {
    const identity = await handle.stat({ bigint: true });
    if (!identity.isFile()) {
      throw new CommandError("IO_ERROR", "Expected a regular source file.", label);
    }
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > maxSourceBytes) throw oversized();
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)), identity };
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      throw new CommandError("INVALID_UTF8", "Source must be valid UTF-8.", label, 1);
    }
  } finally {
    await handle.close();
  }
}

function containsPath(root, candidate) {
  const path = relative(root, candidate);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function writeOutput(output, contents, inputs) {
  const requested = resolve(output);
  const parent = await realpath(dirname(requested));
  const target = join(parent, basename(requested));
  let existing;
  try {
    existing = await stat(target, { bigint: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (inputs.some(({ path, identity }) => relative(path, target) === "" ||
    (existing && existing.dev === identity.dev && existing.ino === identity.ino))) {
    throw new CommandError("OUTPUT_IS_INPUT", "Choose an output path distinct from the song and its instruments.", output);
  }

  const staging = await mkdtemp(join(parent, ".chipcadence-"));
  try {
    const temporary = join(staging, "output");
    await writeFile(temporary, contents, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function printInspection(summary) {
  console.log(`${summary.title} · ${summary.bpm} BPM · ${summary.rowsPerBeat} rows/beat`);
  console.log(`YAML ${summary.formatVersion} · ${summary.beatsPerBar} beats/bar`);
  if (summary.scenes.length) console.log(`Scenes · ${summary.scenes.join(", ")}`);
  if (summary.markers.length) console.log(`Markers · ${summary.markers.join(", ")}`);
  console.log(`Arrangement · ${summary.rows} rows · ${summary.durationSeconds.toFixed(3)} s · ${summary.musicalFrames} frames`);
  console.log(`Patterns: ${summary.patterns.map(({ id, rows }) => `${id} (${rows} rows)`).join(", ")}`);
  console.log(`Sequence: ${summary.sequence.join(", ")}`);
  console.log(`Tracks: ${summary.tracks.map(id => `${id} (${summary.trackNoteCounts[id]} notes)`).join(", ")}`);
  console.log(`Instruments: ${summary.instruments.join(", ")}`);
  console.log(`Layers: ${summary.layers.join(", ")}`);
  if (summary.loop) console.log(`Loop: sequence [${summary.loop.start}, ${summary.loop.end})`);
  console.log(`${summary.noteCount} notes · ${summary.peakHeldNotes} peak held notes`);
}

function optionsFor(command) {
  const options = { json: { type: "boolean" }, help: { type: "boolean", short: "h" } };
  if (command === "render" || command === "bundle") options.output = { type: "string", short: "o" };
  if (command === "inspect") options.audio = { type: "boolean" };
  if (command === "render" || command === "inspect") {
    options.tail = { type: "string" };
    options.loops = { type: "string" };
    options["sample-rate"] = { type: "string" };
  }
  return options;
}

function renderOptions(values) {
  const sampleRate = values["sample-rate"] ?? "48000";
  if (sampleRate !== "44100" && sampleRate !== "48000") {
    throw new CommandError("INVALID_ARGUMENT", "Sample rate must be 44100 or 48000.");
  }
  const tailSeconds = Number(values.tail ?? 2);
  if (values.tail?.trim() === "" || !Number.isFinite(tailSeconds) || tailSeconds < 0) {
    throw new CommandError("INVALID_ARGUMENT", "Tail must be a nonnegative number of seconds.");
  }
  let loops;
  if (values.loops !== undefined) {
    loops = Number(values.loops);
    if (!/^\d+$/.test(values.loops) || !Number.isSafeInteger(loops) || loops < 1) {
      throw new CommandError("INVALID_ARGUMENT", "Loop count must be a positive whole number.");
    }
  }
  return { sampleRate: Number(sampleRate), tailSeconds, loops };
}

function render(song, options, file) {
  if (options.loops !== undefined && song.loop === undefined) {
    throw new CommandError("INVALID_ARGUMENT", "--loops requires a song with an authored loop region.", file);
  }
  try {
    return renderSong(song, options);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new CommandError("RENDER_FAILED", error.message, file);
  }
}

function audioStats(rendered) {
  const { sampleRate, frames, musicalFrames, peak, rms, clippedSamples, nonFiniteSamples, stolenVoices } = rendered;
  return { sampleRate, frames, musicalFrames, durationSeconds: frames / sampleRate, peak, rms, clippedSamples, nonFiniteSamples, stolenVoices };
}

function printAudio(stats) {
  console.log(`Rendered audio · ${stats.durationSeconds.toFixed(3)} s · ${stats.frames} stereo frames · ${stats.sampleRate} Hz`);
  console.log(`Peak ${stats.peak.toFixed(5)} · RMS ${stats.rms.toFixed(5)}`);
  console.log(`${stats.clippedSamples} clipped samples · ${stats.nonFiniteSamples} non-finite samples · ${stats.stolenVoices} stolen voices`);
}

async function main(args) {
  const [command, ...arguments_] = args;
  const json = args.includes("--json");
  if (command === "--version" && (args.length === 1 || (args.length === 2 && json))) {
    console.log(json ? JSON.stringify({ libraryVersion: LIBRARY_VERSION, formatVersion: FORMAT_VERSION })
      : `ChipCadence ${LIBRARY_VERSION} · YAML ${FORMAT_VERSION}`);
    return 0;
  }
  if (command === "--help" || command === "-h") {
    console.log(usage);
    return 0;
  }

  let file;
  try {
    if (!["validate", "inspect", "render", "bundle"].includes(command)) {
      throw new CommandError("INVALID_ARGUMENT", "Expected validate, inspect, render or bundle. See --help.");
    }
    let options;
    try {
      options = parseArgs({ args: arguments_, options: optionsFor(command), allowPositionals: true });
    } catch (error) {
      throw new CommandError("INVALID_ARGUMENT", error.message);
    }
    const { values, positionals } = options;
    if (values.help) {
      console.log(usage);
      return 0;
    }
    if (positionals.length !== 1 || !positionals[0]) {
      throw new CommandError("INVALID_ARGUMENT", "Expected one input file. See --help.");
    }

    if ((command === "render" || command === "bundle") && !values.output) {
      const extension = command === "render" ? "wav" : "yaml";
      throw new CommandError("INVALID_ARGUMENT", `${command} requires -o <output.${extension}>.`);
    }
    if (command === "inspect" && !values.audio && [values.tail, values.loops, values["sample-rate"]].some(value => value !== undefined)) {
      throw new CommandError("INVALID_ARGUMENT", "Inspect render options require --audio.");
    }
    const playbackOptions = command === "render" || values.audio ? renderOptions(values) : undefined;

    file = positionals[0];
    const songPath = await realpath(file);
    const root = dirname(songPath);
    const source = await readSource(songPath, file);
    if (command === "validate") {
      const parsed = parseYaml(source.text, file);
      if (!parsed.ok) return emitDiagnostics(parsed.diagnostics, json, 1);
      if (parsed.value?.kind === "instrument") {
        const result = validateInstrument(parsed.value, file, parsed.locations);
        if (!result.ok) return emitDiagnostics(result.diagnostics, json, 1);
        if (!json) console.log(`Valid instrument: ${result.value.name}`);
        return emitDiagnostics([], json, 0);
      }
    }

    const inputs = [{ path: songPath, identity: source.identity }];
    const loaded = await loadSong(source.text, async path => {
      const assetPath = await realpath(resolve(root, path));
      if (!containsPath(root, assetPath)) throw new Error("Instrument resolves outside the song directory.");
      const asset = await readSource(assetPath, path);
      inputs.push({ path: assetPath, identity: asset.identity });
      return asset.text;
    }, file);
    if (!loaded.ok) return emitDiagnostics(loaded.diagnostics, json, 1);
    const song = loaded.value;
    if (command === "validate") {
      if (!json) console.log(`Valid song: ${song.title}`);
      return emitDiagnostics([], json, 0);
    }
    if (command === "inspect") {
      const summary = inspectSong(song, playbackOptions?.sampleRate);
      const audio = playbackOptions === undefined ? undefined : audioStats(render(song, playbackOptions, file));
      if (json) console.log(JSON.stringify({ ...summary, audio }));
      else {
        printInspection(summary);
        if (audio) printAudio(audio);
      }
      return 0;
    }

    const output = values.output;
    if (command === "bundle") {
      let yaml;
      try {
        yaml = bundleSong(song);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new CommandError("BUNDLE_FAILED", error.message, file);
      }
      file = output;
      await writeOutput(output, yaml, inputs);
      if (json) console.log(JSON.stringify({ output }));
      else console.log(`Bundled ${song.title} to ${output}`);
      return 0;
    }

    const rendered = render(song, playbackOptions, file);
    const stats = audioStats(rendered);
    file = output;
    await writeOutput(output, encodeWav16(stats.sampleRate, rendered.left, rendered.right), inputs);
    if (json) {
      console.log(JSON.stringify({ output, ...stats }));
    } else {
      console.log(`${output} · PCM16 WAV`);
      printAudio(stats);
    }
    return 0;
  } catch (error) {
    if (error instanceof CommandError) return emitDiagnostics([error.diagnostic], json, error.status);
    const diagnostic = { severity: "error", code: "IO_ERROR", file, message: error.message };
    return emitDiagnostics([diagnostic], json, 2);
  }
}

process.exitCode = await main(process.argv.slice(2));
