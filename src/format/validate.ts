import type { AmplitudeEnvelope } from "../synth.js";
import type {
  AssetResolver, Delay, Filter, FormatVersion, Instrument, Lfo, Loop, ModulationEnvelope, NoteEffects, NoteEvent,
  Oscillator, Pattern, ResolvedSong, SceneRoute, Song, SongMarker, SongScene, Track,
} from "./model.js";
import { FORMAT_VERSION } from "./model.js";
import { parseYaml, parseYamlDecimal, sourceByteLength } from "./yaml.js";
import type { Diagnostic, Result, SourceLocation } from "./yaml.js";

type Mapping = Readonly<Record<string, unknown>>;
type Locations = ReadonlyMap<string, SourceLocation>;

const idPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const reservedIds = new Set(["__proto__", "prototype", "constructor"]);
const integerToken = /^-?[0-9]+$/;
const pitch = /^([A-G])([#b]?)([0-8])$/;
const pitchOffsets: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const maxDiagnostics = 100;
const maxEvents = 100_000;
const maxTotalSourceBytes = 4 * 1024 * 1024;
const noMapping: Mapping = Object.freeze(Object.create(null) as Mapping);

function isId(value: string): boolean {
  return idPattern.test(value) && !reservedIds.has(value);
}

function property(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

class Validation {
  private readonly diagnostics: Diagnostic[] = [];

  constructor(private readonly file?: string, private readonly locations?: Locations, readonly normalized = false) {}

  fail(code: string, path: string, message: string): void {
    if (this.diagnostics.length >= maxDiagnostics) return;
    let nearestPath = path;
    let location = this.locations?.get(nearestPath);
    while (!location && nearestPath !== "") {
      const separator = nearestPath.endsWith("]") ? nearestPath.lastIndexOf("[") : nearestPath.lastIndexOf(".");
      nearestPath = separator < 0 ? "" : nearestPath.slice(0, separator);
      location = this.locations?.get(nearestPath);
    }
    this.diagnostics.push({
      severity: "error", code, path, message,
      ...(this.file === undefined ? {} : { file: this.file }),
      ...location,
    });
  }

  result<T>(value: T): Result<T> {
    return this.diagnostics.length
      ? { ok: false, diagnostics: this.diagnostics }
      : { ok: true, value };
  }

  record(value: unknown, path: string, keys?: readonly string[]): Mapping {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
      this.fail("INVALID_TYPE", path, "Expected a mapping.");
      return noMapping;
    }
    if (keys) {
      for (const key of Object.keys(value)) {
        if (!keys.includes(key)) this.fail("UNKNOWN_KEY", property(path, key), `Unknown field "${key}".`);
      }
    }
    return value as Mapping;
  }

  map<T>(
    value: unknown, path: string, max: number, entry: (value: unknown, path: string, id: string) => T, min = 1,
  ): Readonly<Record<string, T>> {
    const record = this.record(value, path);
    const keys = Object.keys(record);
    const entries = Object.create(null) as Record<string, T>;
    if (keys.length < min || keys.length > max) {
      this.fail("INVALID_COUNT", path, `Expected ${min} to ${max} entries.`);
    }
    for (const key of keys.slice(0, max)) {
      const entryPath = property(path, key);
      if (!isId(key)) {
        this.fail("INVALID_ID", entryPath, `Invalid identifier "${key}".`);
        continue;
      }
      entries[key] = entry(record[key], entryPath, key);
    }
    return Object.freeze(entries);
  }

  list(value: unknown, path: string, max: number): readonly unknown[] {
    if (!Array.isArray(value)) {
      this.fail("INVALID_TYPE", path, "Expected a list.");
      return [];
    }
    if (!value.length || value.length > max) {
      this.fail("INVALID_COUNT", path, `Expected 1 to ${max} entries.`);
    }
    return Array.from(value.slice(0, max));
  }

  number(value: unknown, path: string, min: number, max: number, integer = false): number {
    if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value)) ||
        value < min || value > max) {
      this.fail("INVALID_RANGE", path, `Expected ${integer ? "an integer" : "a number"} from ${min} to ${max}.`);
      return min;
    }
    return value;
  }

  requiredNumber(record: Mapping, path: string, key: string, min: number, max: number, integer = false): number {
    if (!Object.hasOwn(record, key)) {
      this.fail("REQUIRED_FIELD", property(path, key), `Missing required field "${key}".`);
      return min;
    }
    return this.number(record[key], property(path, key), min, max, integer);
  }

  optionalNumber(record: Mapping, path: string, key: string, fallback: number, min: number, max: number, integer = false): number {
    return Object.hasOwn(record, key) ? this.number(record[key], property(path, key), min, max, integer) : fallback;
  }

  string(value: unknown, path: string): string {
    if (typeof value === "string" && value.length >= 1 && value.length <= 128) return value;
    this.fail("INVALID_STRING", path, "Expected a string with 1 to 128 characters.");
    return "";
  }

  id(value: unknown, path: string): string {
    if (typeof value === "string" && isId(value)) return value;
    this.fail("INVALID_ID", path, "Expected an identifier beginning with a letter.");
    return "";
  }

  choice<T extends string>(value: unknown, path: string, choices: readonly [T, ...T[]]): T {
    const selected = choices.find((choice) => choice === value);
    if (selected !== undefined) return selected;
    this.fail("INVALID_VALUE", path, `Expected one of ${choices.join(", ")}.`);
    return choices[0];
  }
}

function supportedVersion(value: unknown): value is FormatVersion {
  if (value === 1) return true;
  if (typeof value !== "string" || value.length > 20) return false;
  const match = /^1\.[01]\.(0|[1-9][0-9]*)$/.exec(value);
  return match !== null && match[0] === value && Number.isSafeInteger(Number(match[1]));
}

function checkHeader(
  context: Validation, record: Mapping, path: string, kind: "instrument" | "song",
): FormatVersion | undefined {
  if (record.kind !== kind) {
    context.fail("INVALID_KIND", property(path, "kind"), `Expected a ${kind} document.`);
  }
  if (supportedVersion(record.version)) return record.version;
  context.fail("INVALID_VERSION", property(path, "version"), "Expected an explicit supported YAML format version (legacy integer 1 or stable 1.0.x or 1.1.x).");
  return undefined;
}

function envelope(context: Validation, record: Mapping, path: string): AmplitudeEnvelope {
  return {
    attack: context.requiredNumber(record, path, "attack", 0, 10),
    decay: context.requiredNumber(record, path, "decay", 0, 10),
    sustain: context.requiredNumber(record, path, "sustain", 0, 1),
    release: context.requiredNumber(record, path, "release", 0, 10),
  };
}

const envelopeFields = ["attack", "decay", "sustain", "release"];

function modulationEnvelope(context: Validation, value: unknown, path: string, maxAmount: number): ModulationEnvelope {
  const record = context.record(value, path, [...envelopeFields, "amount"]);
  return Object.freeze({
    ...envelope(context, record, path),
    amount: context.requiredNumber(record, path, "amount", -maxAmount, maxAmount),
  });
}

function oscillator(context: Validation, value: unknown, path: string): Oscillator {
  const record = context.record(value, path, ["wave", "gain", "transpose", "detuneCents", "pulseWidth", "phaseMod"]);
  const wave = context.choice(record.wave, property(path, "wave"), ["sine", "triangle", "sawtooth", "pulse", "noise"]);
  for (const key of ["transpose", "detuneCents", "phaseMod"]) {
    const neutral = context.normalized && key !== "phaseMod" && record[key] === 0;
    if (wave === "noise" && Object.hasOwn(record, key) && !neutral) {
      context.fail("INVALID_COMBINATION", property(path, key), `"${key}" cannot be used with noise.`);
    }
  }
  const defaultPulseWidth = context.normalized && record.pulseWidth === 0.5;
  if (wave !== "pulse" && Object.hasOwn(record, "pulseWidth") && !defaultPulseWidth) {
    context.fail("INVALID_COMBINATION", property(path, "pulseWidth"), "Pulse width requires a pulse oscillator.");
  }
  let phaseMod: Oscillator["phaseMod"];
  if (Object.hasOwn(record, "phaseMod")) {
    const phasePath = property(path, "phaseMod");
    const phase = context.record(record.phaseMod, phasePath, ["ratio", "index"]);
    phaseMod = Object.freeze({
      ratio: context.requiredNumber(phase, phasePath, "ratio", 0.25, 16),
      index: context.requiredNumber(phase, phasePath, "index", 0, 8),
    });
  }
  return Object.freeze({
    wave,
    gain: context.optionalNumber(record, path, "gain", 1, 0, 1),
    transpose: context.optionalNumber(record, path, "transpose", 0, -48, 48, true),
    detuneCents: context.optionalNumber(record, path, "detuneCents", 0, -100, 100),
    pulseWidth: context.optionalNumber(record, path, "pulseWidth", 0.5, 0.05, 0.95),
    ...(phaseMod && { phaseMod }),
  });
}

function filterOptions(context: Validation, value: unknown, path: string): Filter {
  const record = context.record(value, path, ["type", "cutoffHz", "q"]);
  return Object.freeze({
    type: context.choice(record.type, property(path, "type"), ["lowpass", "highpass", "bandpass"]),
    cutoffHz: context.requiredNumber(record, path, "cutoffHz", 20, 20000),
    q: context.optionalNumber(record, path, "q", 0.707, 0.1, 12),
  });
}

const maxLfoDepth: Record<Lfo["target"], number> = {
  pitchCents: 1200, cutoffHz: 12000, pulseWidth: 0.45, amplitude: 1,
};

function lfo(context: Validation, value: unknown, path: string, hasFilter: boolean, hasPulse: boolean): Lfo {
  const record = context.record(value, path, ["target", "rateHz", "depth", "wave"]);
  const targetPath = property(path, "target");
  const target = context.choice(record.target, targetPath, ["pitchCents", "cutoffHz", "pulseWidth", "amplitude"]);
  if (target === "cutoffHz" && !hasFilter) {
    context.fail("INVALID_COMBINATION", targetPath, "Cutoff modulation requires a filter.");
  }
  if (target === "pulseWidth" && !hasPulse) {
    context.fail("INVALID_COMBINATION", targetPath, "Pulse width modulation requires a pulse oscillator.");
  }
  return Object.freeze({
    target,
    rateHz: context.requiredNumber(record, path, "rateHz", 0.1, 30),
    depth: context.requiredNumber(record, path, "depth", 0, maxLfoDepth[target]),
    wave: Object.hasOwn(record, "wave")
      ? context.choice(record.wave, property(path, "wave"), ["sine", "triangle"])
      : "sine",
  });
}

function readInstrument(context: Validation, value: unknown, path: string): Instrument {
  const record = context.record(value, path, [
    "version", "kind", "name", "oscillators", "ampEnvelope", "gain", "filter", "pitchEnvelope", "filterEnvelope", "lfos",
  ]);
  const version = checkHeader(context, record, path, "instrument");
  const oscillatorPath = property(path, "oscillators");
  const oscillators = Object.freeze(context.list(record.oscillators, oscillatorPath, 3)
    .map((item, index) => oscillator(context, item, `${oscillatorPath}[${index}]`)));
  const ampPath = property(path, "ampEnvelope");
  const ampEnvelope = Object.freeze(envelope(context, context.record(record.ampEnvelope, ampPath, envelopeFields), ampPath));
  const filter = Object.hasOwn(record, "filter")
    ? filterOptions(context, record.filter, property(path, "filter"))
    : undefined;
  const pitchEnvelope = Object.hasOwn(record, "pitchEnvelope")
    ? modulationEnvelope(context, record.pitchEnvelope, property(path, "pitchEnvelope"), 4800)
    : undefined;
  let filterEnvelope: ModulationEnvelope | undefined;
  if (Object.hasOwn(record, "filterEnvelope")) {
    const filterEnvelopePath = property(path, "filterEnvelope");
    if (!filter) context.fail("INVALID_COMBINATION", filterEnvelopePath, "Filter envelope requires a filter.");
    filterEnvelope = modulationEnvelope(context, record.filterEnvelope, filterEnvelopePath, 12000);
  }
  let lfos: readonly Lfo[] | undefined;
  if (Object.hasOwn(record, "lfos")) {
    const lfoPath = property(path, "lfos");
    const hasPulse = oscillators.some((item) => item.wave === "pulse");
    lfos = Object.freeze(context.list(record.lfos, lfoPath, 2)
      .map((item, index) => lfo(context, item, `${lfoPath}[${index}]`, !!filter, hasPulse)));
  }
  return Object.freeze({
    version: version ?? FORMAT_VERSION, kind: "instrument",
    name: context.string(record.name, property(path, "name")),
    oscillators, ampEnvelope,
    gain: context.optionalNumber(record, path, "gain", 0.7, 0, 1),
    ...(filter && { filter }),
    ...(pitchEnvelope && { pitchEnvelope }),
    ...(filterEnvelope && { filterEnvelope }),
    ...(lfos && { lfos }),
  });
}

export function validateInstrument(value: unknown, file?: string, locations?: Locations): Result<Instrument> {
  const context = new Validation(file, locations);
  return context.result(readInstrument(context, value, ""));
}

function effects(context: Validation, value: unknown, path: string, length: number): NoteEffects {
  const record = context.record(value, path, ["slide", "vibrato", "arpeggio"]);
  let slide: NoteEffects["slide"];
  let vibrato: NoteEffects["vibrato"];
  let arpeggio: NoteEffects["arpeggio"];
  if (Object.hasOwn(record, "slide")) {
    const slidePath = property(path, "slide");
    const entry = context.record(record.slide, slidePath, ["cents", "rows"]);
    slide = Object.freeze({
      cents: context.requiredNumber(entry, slidePath, "cents", -2400, 2400),
      rows: context.requiredNumber(entry, slidePath, "rows", Number.MIN_VALUE, length),
    });
  }
  if (Object.hasOwn(record, "vibrato")) {
    const vibratoPath = property(path, "vibrato");
    const entry = context.record(record.vibrato, vibratoPath, ["rateHz", "depthCents"]);
    vibrato = Object.freeze({
      rateHz: context.requiredNumber(entry, vibratoPath, "rateHz", 0.1, 30),
      depthCents: context.requiredNumber(entry, vibratoPath, "depthCents", 0, 1200),
    });
  }
  if (Object.hasOwn(record, "arpeggio")) {
    const arpeggioPath = property(path, "arpeggio");
    const entry = context.record(record.arpeggio, arpeggioPath, ["stepRows", "offsets"]);
    const offsetsPath = property(arpeggioPath, "offsets");
    arpeggio = Object.freeze({
      stepRows: context.requiredNumber(entry, arpeggioPath, "stepRows", 0.125, 16),
      offsets: Object.freeze(context.list(entry.offsets, offsetsPath, 16).map((offset, index) =>
        context.number(offset, `${offsetsPath}[${index}]`, -24, 24, true))),
    });
  }
  return Object.freeze({ ...(slide && { slide }), ...(vibrato && { vibrato }), ...(arpeggio && { arpeggio }) });
}

function notePitches(context: Validation, value: unknown, path: string): readonly number[] {
  if (context.normalized) {
    const notes = context.list(value, path, 128).map((note, index) => context.number(note, `${path}[${index}]`, 0, 127, true));
    if (new Set(notes).size !== notes.length) context.fail("DUPLICATE_NOTE", path, "A chord cannot repeat a pitch.");
    return Object.freeze(notes);
  }
  if (typeof value !== "string" || value.length > 127 * 4) {
    context.fail("INVALID_NOTE", path, "Expected one pitch or a comma-separated chord.");
    return [];
  }
  const seen = new Set<number>();
  for (const token of value.split(",")) {
    const match = pitch.exec(token);
    if (!match) {
      context.fail("INVALID_NOTE", path, `Invalid pitch "${token}". Expected a pitch such as C4 or F#3.`);
      continue;
    }
    const accidental = match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0;
    const midi = 12 * (Number(match[3]) + 1) + pitchOffsets[match[1]] + accidental;
    if (midi < 0 || midi > 127) {
      context.fail("INVALID_NOTE", path, `Pitch "${token}" is outside the MIDI note range.`);
    } else if (seen.has(midi)) {
      context.fail("DUPLICATE_NOTE", path, `Pitch "${token}" repeats a pitch in the chord.`);
    } else {
      seen.add(midi);
    }
  }
  return Object.freeze([...seen]);
}

function compactField(token: string | undefined, integer = false): number {
  if (token === undefined || (integer && !integerToken.test(token))) return NaN;
  return parseYamlDecimal(token) ?? NaN;
}

function noteEvent(context: Validation, value: unknown, path: string, rows: number): NoteEvent {
  if (!context.normalized && typeof value === "string") {
    const tokens = value.replace(/^ +| +$/g, "").split(/ +/);
    if (tokens.length < 3 || tokens.length > 4) {
      context.fail("INVALID_NOTE_EVENT", path, "Expected a note in the form row notes length [velocity].");
    }
    const row = context.number(compactField(tokens[0], true), path, 0, rows - 1, true);
    return Object.freeze({
      row,
      notes: notePitches(context, tokens[1], path),
      length: context.number(compactField(tokens[2], true), path, 1, rows - row, true),
      velocity: tokens.length === 4 ? context.number(compactField(tokens[3]), path, 0, 1) : 0.8,
    });
  }

  const record = context.record(value, path, ["row", "notes", "length", "velocity", "effects"]);
  const row = context.requiredNumber(record, path, "row", 0, rows - 1, true);
  const length = context.requiredNumber(record, path, "length", 1, rows - row, true);
  return Object.freeze({
    row,
    notes: notePitches(context, record.notes, property(path, "notes")),
    length,
    velocity: context.optionalNumber(record, path, "velocity", 0.8, 0, 1),
    ...(Object.hasOwn(record, "effects") && { effects: effects(context, record.effects, property(path, "effects"), length) }),
  });
}

function trackOptions(
  context: Validation, value: unknown, path: string, instruments: Song["instruments"], hasDelay: boolean,
): Track {
  const record = context.record(value, path, ["instrument", "gain", "pan", "layer", "delaySend"]);
  const instrumentPath = property(path, "instrument");
  const instrument = context.id(record.instrument, instrumentPath);
  if (instrument && !Object.hasOwn(instruments, instrument)) {
    context.fail("UNKNOWN_INSTRUMENT", instrumentPath, `Instrument "${instrument}" is not declared.`);
  }
  const delaySend = context.optionalNumber(record, path, "delaySend", 0, 0, 1);
  if (delaySend > 0 && !hasDelay) {
    context.fail("INVALID_COMBINATION", property(path, "delaySend"), "A nonzero send requires a song delay bus.");
  }
  return Object.freeze({
    instrument,
    gain: context.optionalNumber(record, path, "gain", 1, 0, 1),
    pan: context.optionalNumber(record, path, "pan", 0, -1, 1),
    layer: Object.hasOwn(record, "layer") ? context.id(record.layer, property(path, "layer")) : "main",
    delaySend,
  });
}

function trackNotes(context: Validation, values: readonly unknown[], path: string, rows: number): readonly NoteEvent[] {
  const startRows = new Set<number>();
  return Object.freeze(values.map((value, index) => {
    const eventPath = `${path}[${index}]`;
    const event = noteEvent(context, value, eventPath, rows);
    if (startRows.has(event.row)) {
      context.fail("DUPLICATE_ROW", eventPath, `Combine notes starting at row ${event.row} into one chord.`);
    }
    startRows.add(event.row);
    return event;
  }));
}

function readPatterns(context: Validation, value: unknown, tracks: Song["tracks"]): Song["patterns"] {
  let eventCount = 0;
  return context.map(value, "patterns", 256, (item, path): Pattern => {
    const record = context.record(item, path, ["rows", "tracks"]);
    const rows = context.requiredNumber(record, path, "rows", 1, 256, true);
    const trackPath = property(path, "tracks");
    const events = Object.hasOwn(record, "tracks")
      ? context.map(record.tracks, trackPath, 64, (item, path, id) => {
        if (!Object.hasOwn(tracks, id)) {
          context.fail("UNKNOWN_TRACK", path, `Track "${id}" is not declared.`);
        }
        const values = context.list(item, path, rows);
        eventCount += values.length;
        if (eventCount > maxEvents) {
          context.fail("EVENT_LIMIT", path, `A song may contain at most ${maxEvents} authored events.`);
          return [];
        }
        return trackNotes(context, values, path, rows);
      }, context.normalized ? 0 : 1)
      : Object.freeze(Object.create(null) as Record<string, readonly NoteEvent[]>);
    return Object.freeze({ rows, tracks: events });
  });
}

function relativeAsset(value: string): string | undefined {
  // Exclude URL escapes and Windows special path forms before passing data to a host.
  if (/[\u0000-\u001f\u007f\\:%?#<>"|*]/.test(value)) return undefined;
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "..") {
      if (!segments.length) return undefined;
      segments.pop();
    } else if (segment !== ".") {
      if (!segment || /[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(segment)) {
        return undefined;
      }
      segments.push(segment);
    }
  }
  return segments.length ? segments.join("/") : undefined;
}

function loopOptions(context: Validation, value: unknown, sequenceLength: number): Loop {
  const record = context.record(value, "loop", ["start", "end"]);
  const start = context.requiredNumber(record, "loop", "start", 0, Math.max(0, sequenceLength - 1), true);
  const end = context.requiredNumber(record, "loop", "end", 1, Math.max(1, sequenceLength), true);
  if (end <= start) context.fail("INVALID_LOOP", "loop.end", "Loop end must be after its start.");
  return Object.freeze({ start, end });
}

function delayOptions(context: Validation, value: unknown): Delay {
  const record = context.record(value, "delay", ["timeSeconds", "feedback", "wet"]);
  return Object.freeze({
    timeSeconds: context.requiredNumber(record, "delay", "timeSeconds", 0.01, 2),
    feedback: context.optionalNumber(record, "delay", "feedback", 0.25, 0, 0.95),
    wet: context.optionalNumber(record, "delay", "wet", 0.25, 0, 1),
  });
}

function readMarkers(
  context: Validation, value: unknown, sequence: Song["sequence"], patterns: Song["patterns"],
): NonNullable<Song["markers"]> {
  const positions = new Map<string, string>();
  return context.map(value, "markers", 256, (item, path, id): SongMarker => {
    const record = context.record(item, path, ["entry", "row"]);
    const entry = context.requiredNumber(record, path, "entry", 0, Math.max(0, sequence.length - 1), true);
    const rows = patterns[sequence[entry]]?.rows ?? 1;
    const row = context.requiredNumber(record, path, "row", 0, rows - 1, true);
    if (record.entry === entry && record.row === row) {
      const position = `${entry}:${row}`;
      const previous = positions.get(position);
      if (previous !== undefined) {
        context.fail("DUPLICATE_MARKER", path, `Marker "${previous}" already identifies sequence entry ${entry}, row ${row}.`);
      } else {
        positions.set(position, id);
      }
    }
    return Object.freeze({ entry, row });
  });
}

function readRoute(
  context: Validation, record: Mapping, path: string, patterns: Song["patterns"], markers: Song["markers"],
): SceneRoute {
  const bridge = Object.hasOwn(record, "bridge") ? context.id(record.bridge, property(path, "bridge")) : undefined;
  const target = Object.hasOwn(record, "target") ? context.id(record.target, property(path, "target")) : undefined;
  if (bridge && !Object.hasOwn(patterns, bridge)) {
    context.fail("UNKNOWN_PATTERN", property(path, "bridge"), `Bridge pattern "${bridge}" is not declared.`);
  }
  if (target && !Object.hasOwn(markers ?? noMapping, target)) {
    context.fail("UNKNOWN_MARKER", property(path, "target"), `Target marker "${target}" is not declared.`);
  }
  return { ...(bridge !== undefined && { bridge }), ...(target !== undefined && { target }) };
}

function readScenes(
  context: Validation, value: unknown, tracks: Song["tracks"], patterns: Song["patterns"],
  sequence: Song["sequence"], markers: Song["markers"],
): NonNullable<Song["scenes"]> {
  const layerIds = new Set(Object.values(tracks).map((track) => track.layer));
  const sequenceIds = new Set(sequence);
  return context.map(value, "scenes", 64, (item, path): SongScene => {
    const record = context.record(item, path, ["at", "layers", "variations", "fadeSeconds", "bridge", "target", "exits"]);
    if (Object.keys(record).length === 0) context.fail("INVALID_COUNT", path, "A scene requires at least one field.");
    const at = Object.hasOwn(record, "at")
      ? context.choice(record.at, property(path, "at"), ["beat", "bar", "pattern"])
      : undefined;
    const fadeSeconds = Object.hasOwn(record, "fadeSeconds")
      ? context.number(record.fadeSeconds, property(path, "fadeSeconds"), 0, 30)
      : undefined;
    const layers = Object.hasOwn(record, "layers")
      ? context.map(record.layers, property(path, "layers"), 64, (gain, gainPath, id) => {
        if (!layerIds.has(id)) context.fail("UNKNOWN_LAYER", gainPath, `Layer "${id}" is not declared by any track.`);
        return context.number(gain, gainPath, 0, 1);
      })
      : undefined;
    const variations = Object.hasOwn(record, "variations")
      ? context.map(record.variations, property(path, "variations"), 256, (item, variationPath, id) => {
        const alternative = context.id(item, variationPath);
        if (!sequenceIds.has(id)) {
          context.fail("UNKNOWN_PATTERN", variationPath, `Pattern "${id}" does not appear in the sequence.`);
        }
        if (alternative && !Object.hasOwn(patterns, alternative)) {
          context.fail("UNKNOWN_PATTERN", variationPath, `Variation pattern "${alternative}" is not declared.`);
        } else if (patterns[alternative] && patterns[id] && patterns[alternative].rows !== patterns[id].rows) {
          context.fail("INVALID_VARIATION", variationPath, "A variation must have the same row count as its sequence pattern.");
        }
        return alternative;
      })
      : undefined;
    const exitsPath = property(path, "exits");
    const exits = Object.hasOwn(record, "exits")
      ? context.map(record.exits, exitsPath, 256, (item, exitPath, id) => {
        if (!Object.hasOwn(markers ?? noMapping, id)) {
          context.fail("UNKNOWN_MARKER", exitPath, `Exit marker "${id}" is not declared.`);
        }
        const exit = context.record(item, exitPath, ["bridge", "target"]);
        if (!Object.hasOwn(exit, "bridge") && !Object.hasOwn(exit, "target")) {
          context.fail("REQUIRED_FIELD", exitPath, "An exit requires a bridge or target.");
        }
        return Object.freeze(readRoute(context, exit, exitPath, patterns, markers));
      })
      : undefined;
    if (at && exits) context.fail("INVALID_COMBINATION", exitsPath, "Use exits or a transition grid specified by at.");
    return Object.freeze({
      ...readRoute(context, record, path, patterns, markers),
      ...(at !== undefined && { at }),
      ...(fadeSeconds !== undefined && { fadeSeconds }),
      ...(layers && { layers }),
      ...(variations && { variations }),
      ...(exits && { exits }),
    });
  });
}

const adaptiveFields = ["beatsPerBar", "markers", "scenes"];

function songModel<Asset extends Instrument | string>(
  context: Validation, value: unknown, readAsset: (value: unknown, path: string) => Asset,
): Song & { readonly instruments: Readonly<Record<string, Asset>> } {
  const record = context.record(value, "", [
    "version", "kind", "title", "bpm", "rowsPerBeat", "seed", "gain", "instruments", "tracks", "patterns",
    "sequence", "loop", "delay", ...adaptiveFields,
  ]);
  const version = checkHeader(context, record, "", "song");
  if (version === 1 || version?.startsWith("1.0.")) {
    for (const field of adaptiveFields) {
      if (Object.hasOwn(record, field)) {
        context.fail("INVALID_VERSION", field, `"${field}" requires YAML format version 1.1.x. Set version to "${FORMAT_VERSION}".`);
      }
    }
  }
  const instruments = context.map(record.instruments, "instruments", 128, readAsset);
  const delay = Object.hasOwn(record, "delay") ? delayOptions(context, record.delay) : undefined;
  const tracks = context.map(record.tracks, "tracks", 64, (item, path) =>
    trackOptions(context, item, path, instruments, !!delay));
  const patterns = readPatterns(context, record.patterns, tracks);
  const sequence = Object.freeze(context.list(record.sequence, "sequence", 1024).map((item, index) => {
    const path = `sequence[${index}]`;
    const id = context.id(item, path);
    if (id && !Object.hasOwn(patterns, id)) {
      context.fail("UNKNOWN_PATTERN", path, `Pattern "${id}" is not declared.`);
    }
    return id;
  }));
  const loop = Object.hasOwn(record, "loop") ? loopOptions(context, record.loop, sequence.length) : undefined;
  const beatsPerBar = Object.hasOwn(record, "beatsPerBar")
    ? context.number(record.beatsPerBar, "beatsPerBar", 1, 16, true)
    : undefined;
  const markers = Object.hasOwn(record, "markers") ? readMarkers(context, record.markers, sequence, patterns) : undefined;
  const scenes = Object.hasOwn(record, "scenes") ? readScenes(context, record.scenes, tracks, patterns, sequence, markers) : undefined;
  return Object.freeze({
    version: version ?? FORMAT_VERSION, kind: "song",
    title: context.string(record.title, "title"),
    bpm: context.requiredNumber(record, "", "bpm", 30, 300),
    rowsPerBeat: context.optionalNumber(record, "", "rowsPerBeat", 4, 1, 16, true),
    seed: context.optionalNumber(record, "", "seed", 1, 0, 4_294_967_295, true),
    gain: context.optionalNumber(record, "", "gain", 0.7, 0, 1),
    instruments, tracks, patterns, sequence,
    ...(loop && { loop }),
    ...(delay && { delay }),
    ...(beatsPerBar !== undefined && { beatsPerBar }),
    ...(markers && { markers }),
    ...(scenes && { scenes }),
  });
}

export function validateSong(value: unknown, file?: string, locations?: Locations): Result<Song> {
  const context = new Validation(file, locations);
  return context.result(songModel<Instrument | string>(context, value, (item, path) => {
    if (typeof item !== "string") return readInstrument(context, item, path);
    const relative = relativeAsset(item);
    if (relative === undefined) {
      context.fail("INVALID_ASSET_PATH", path, "Expected a relative instrument path within the song directory.");
    }
    return relative ?? "";
  }));
}

/** Revalidates detached model data received across a host boundary. */
export function validateResolvedSong(value: unknown): Result<ResolvedSong> {
  const context = new Validation(undefined, undefined, true);
  return context.result(songModel(context, value, (item, path) => readInstrument(context, item, path)));
}

export async function loadSong(source: string, resolver?: AssetResolver, file?: string): Promise<Result<ResolvedSong>> {
  const parsed = parseYaml(source, file);
  if (!parsed.ok) return parsed;
  const song = validateSong(parsed.value, file, parsed.locations);
  if (!song.ok) return song;

  const context = new Validation(file, parsed.locations);
  const instrumentDiagnostics: Diagnostic[] = [];
  const instruments = Object.create(null) as Record<string, Instrument>;
  const cache = new Map<string, Result<Instrument>>();
  const sourceName = file?.split(/[/\\]/).pop();
  let totalSourceBytes = sourceByteLength(source);

  for (const [id, value] of Object.entries(song.value.instruments)) {
    if (typeof value !== "string") {
      instruments[id] = value;
      continue;
    }
    const path = property("instruments", id);
    if (!resolver) {
      context.fail("ASSET_RESOLVER_REQUIRED", path, `Provide a resolver to load "${value}".`);
      continue;
    }
    if (sourceName === value) {
      context.fail("ASSET_CYCLE", path, `Instrument reference "${value}" points to its owning song.`);
      continue;
    }
    const reused = cache.get(value);
    if (reused) {
      if (reused.ok) instruments[id] = reused.value;
      continue;
    }

    let text: string;
    try {
      text = await resolver(value);
      if (typeof text !== "string") throw new TypeError("Expected text content.");
    } catch (error) {
      const detail = error instanceof Error ? ` ${error.message}` : "";
      context.fail("ASSET_READ_FAILED", path, `Could not load instrument "${value}".${detail}`);
      continue;
    }

    totalSourceBytes += text.length > maxTotalSourceBytes - totalSourceBytes ? text.length : sourceByteLength(text);
    if (totalSourceBytes > maxTotalSourceBytes) {
      context.fail("TOTAL_SOURCE_LIMIT", path, "Song and instruments exceed the 4 MiB total source limit.");
      break;
    }
    const parsedInstrument = parseYaml(text, value);
    const instrument = parsedInstrument.ok
      ? validateInstrument(parsedInstrument.value, value, parsedInstrument.locations)
      : parsedInstrument;
    cache.set(value, instrument);
    if (instrument.ok) instruments[id] = instrument.value;
    else instrumentDiagnostics.push(...instrument.diagnostics.slice(0, maxDiagnostics - instrumentDiagnostics.length));
  }

  const result = context.result(Object.freeze({ ...song.value, instruments: Object.freeze(instruments) }));
  if (result.ok && instrumentDiagnostics.length === 0) return result;
  return { ok: false, diagnostics: [...(result.ok ? [] : result.diagnostics), ...instrumentDiagnostics] };
}
