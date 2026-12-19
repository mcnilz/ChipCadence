#!/usr/bin/env node
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { encodeWav16, inspectSong, loadSong, parseYaml, renderSong, validateInstrument } from "chipcadence";

const maxSourceBytes = 256 * 1024;
const usage = `Usage:
  chipcadence validate <instrument-or-song.yaml> [--json]
  chipcadence inspect <song.yaml> [--json]
  chipcadence render <song.yaml> -o <output.wav> [--tail <seconds>] [--sample-rate <44100|48000>] [--json]
  chipcadence --help

Render defaults to 48000 Hz with a 2 second tail. Exit codes: 0 success, 1 invalid source, 2 usage or I/O error.`;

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

async function writeWav(output, bytes, inputs) {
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
    const temporary = join(staging, "output.wav");
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function printInspection(summary) {
  console.log(`${summary.title} · ${summary.bpm} BPM · ${summary.rowsPerBeat} rows/beat`);
  console.log(`${summary.rows} rows · ${summary.durationSeconds.toFixed(3)} s · ${summary.musicalFrames} frames`);
  console.log(`Patterns: ${summary.patterns.map(({ id, rows }) => `${id} (${rows} rows)`).join(", ")}`);
  console.log(`Sequence: ${summary.sequence.join(", ")}`);
  console.log(`Tracks: ${summary.tracks.join(", ")}`);
  console.log(`Instruments: ${summary.instruments.join(", ")}`);
  console.log(`Layers: ${summary.layers.join(", ")}`);
  if (summary.loop) console.log(`Loop: sequence [${summary.loop.start}, ${summary.loop.end})`);
  console.log(`${summary.noteCount} notes · ${summary.peakHeldNotes} peak held notes`);
}

function optionsFor(command) {
  const options = { json: { type: "boolean" }, help: { type: "boolean", short: "h" } };
  if (command === "render") {
    options.output = { type: "string", short: "o" };
    options.tail = { type: "string" };
    options["sample-rate"] = { type: "string" };
  }
  return options;
}

async function main(args) {
  const [command, ...arguments_] = args;
  const json = args.includes("--json");
  if (command === "--help" || command === "-h") {
    console.log(usage);
    return 0;
  }

  let file;
  try {
    if (!["validate", "inspect", "render"].includes(command)) {
      throw new CommandError("INVALID_ARGUMENT", "Expected validate, inspect or render. See --help.");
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

    const sampleRate = values["sample-rate"] ?? "48000";
    const tailSeconds = Number(values.tail ?? 2);
    if (command === "render") {
      if (!values.output) throw new CommandError("INVALID_ARGUMENT", "Render requires -o <output.wav>.");
      if (sampleRate !== "44100" && sampleRate !== "48000") {
        throw new CommandError("INVALID_ARGUMENT", "Sample rate must be 44100 or 48000.");
      }
      if (values.tail?.trim() === "" || !Number.isFinite(tailSeconds) || tailSeconds < 0) {
        throw new CommandError("INVALID_ARGUMENT", "Tail must be a nonnegative number of seconds.");
      }
    }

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
      const summary = inspectSong(song);
      if (json) console.log(JSON.stringify(summary));
      else printInspection(summary);
      return 0;
    }

    let rendered;
    try {
      rendered = renderSong(song, { sampleRate: Number(sampleRate), tailSeconds });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      throw new CommandError("RENDER_FAILED", error.message, file);
    }
    const { sampleRate: rate, frames, musicalFrames, left, right, peak, clippedSamples } = rendered;
    const output = values.output;
    file = output;
    await writeWav(output, encodeWav16(rate, left, right), inputs);
    if (json) {
      console.log(JSON.stringify({ output, sampleRate: rate, frames, musicalFrames, peak, clippedSamples }));
    } else {
      console.log(`${output} · ${frames} frames · stereo PCM16 · ${rate} Hz · ${clippedSamples} clipped samples`);
    }
    return 0;
  } catch (error) {
    if (error instanceof CommandError) return emitDiagnostics([error.diagnostic], json, error.status);
    const diagnostic = { severity: "error", code: "IO_ERROR", file, message: error.message };
    return emitDiagnostics([diagnostic], json, 2);
  }
}

process.exitCode = await main(process.argv.slice(2));
