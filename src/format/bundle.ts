import type { Instrument, NoteEvent, Oscillator, ResolvedSong } from "./model.js";
import { sourceByteLength, YAML_SOURCE_LIMIT } from "./yaml.js";

type Scalar = number | string;
type Value = Scalar | Fields | Value[];
interface Fields {
  readonly [key: string]: Value | undefined;
}

const pitchNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function pitchName(midi: number): string {
  if (midi === 11) return "Cb0";
  if (midi === 120) return "B#8";
  if (!Number.isInteger(midi) || midi < 12 || midi > 119) {
    throw new RangeError(`MIDI note ${midi} cannot be represented in format v1 pitch notation.`);
  }
  return `${pitchNames[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

function decimalText(value: number): string {
  if (Object.is(value, -0)) return "-0";
  const [mantissa, exponent] = String(value).split("e");
  if (exponent === undefined) return mantissa;
  const negative = mantissa.startsWith("-");
  const [integer, fraction = ""] = (negative ? mantissa.slice(1) : mantissa).split(".");
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  const sign = negative ? "-" : "";
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function quote(value: string): string {
  return JSON.stringify(value).replace(/[\u007f\u2028\u2029]/g, (character) =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

class BundleWriter {
  private readonly lines: string[] = [];
  private bytes = 0;

  line(depth: number, content: string): void {
    const text = `${"  ".repeat(depth)}${content}\n`;
    this.bytes += sourceByteLength(text);
    if (this.bytes > YAML_SOURCE_LIMIT) {
      throw new RangeError("Bundle exceeds the 256 KiB source limit. Reduce the size of the song or instruments.");
    }
    this.lines.push(text);
  }

  field(depth: number, key: string, value: Value | undefined): void {
    if (value !== undefined) this.entry(depth, `${key}:`, value);
  }

  fields(depth: number, fields: Fields): void {
    for (const [key, value] of Object.entries(fields)) this.field(depth, key, value);
  }

  private entry(depth: number, prefix: string, value: Value): void {
    if (typeof value === "string" || typeof value === "number") {
      this.line(depth, `${prefix} ${typeof value === "string" ? quote(value) : decimalText(value)}`);
    } else {
      this.line(depth, prefix);
      if (Array.isArray(value)) {
        for (const item of value) this.entry(depth + 1, "-", item);
      } else {
        this.fields(depth + 1, value);
      }
    }
  }

  toString(): string {
    return this.lines.join("");
  }
}

function oscillatorFields({ wave, gain, transpose, detuneCents, pulseWidth, phaseMod }: Oscillator): Fields {
  return {
    wave, gain,
    ...(wave === "noise" ? {} : { transpose, detuneCents, phaseMod }),
    pulseWidth: wave === "pulse" ? pulseWidth : undefined,
  };
}

function instrumentFields(instrument: Instrument): Fields {
  const { version, kind, name, oscillators, ampEnvelope, gain, filter, pitchEnvelope, filterEnvelope, lfos } = instrument;
  return {
    version, kind, name,
    oscillators: oscillators.map(oscillatorFields),
    ampEnvelope: { ...ampEnvelope }, gain,
    filter: filter && { ...filter },
    pitchEnvelope: pitchEnvelope && { ...pitchEnvelope },
    filterEnvelope: filterEnvelope && { ...filterEnvelope },
    lfos: lfos?.map((lfo) => ({ ...lfo })),
  };
}

function writeNote(writer: BundleWriter, { row, notes, length, velocity, effects }: NoteEvent): void {
  const pitches = notes.map(pitchName).join(",");
  const { slide, vibrato, arpeggio } = effects ?? {};
  if (slide || vibrato || arpeggio) {
    writer.line(4, `- row: ${decimalText(row)}`);
    writer.fields(5, {
      notes: pitches, length, velocity,
      effects: {
        slide,
        vibrato,
        arpeggio: arpeggio && { stepRows: arpeggio.stepRows, offsets: [...arpeggio.offsets] },
      },
    });
  } else {
    const velocityField = velocity === 0.8 ? "" : ` ${decimalText(velocity)}`;
    writer.line(4, `- ${quote(`${decimalText(row)} ${pitches} ${decimalText(length)}${velocityField}`)}`);
  }
}

/** Serializes standalone YAML, preserving declared song and instrument versions. */
export function bundleSong(song: ResolvedSong): string {
  const writer = new BundleWriter();
  const { version, kind, title, bpm, rowsPerBeat, beatsPerBar, seed, gain, markers, scenes } = song;
  writer.fields(0, { version, kind, title, bpm, rowsPerBeat, beatsPerBar, seed, gain });
  writer.line(0, "instruments:");
  for (const [id, instrument] of Object.entries(song.instruments)) {
    writer.field(1, id, instrumentFields(instrument));
  }
  writer.line(0, "tracks:");
  for (const [id, track] of Object.entries(song.tracks)) writer.field(1, id, { ...track });
  writer.line(0, "patterns:");
  for (const [id, pattern] of Object.entries(song.patterns)) {
    writer.line(1, `${id}:`);
    writer.field(2, "rows", pattern.rows);
    const tracks = Object.entries(pattern.tracks);
    if (tracks.length === 0) continue;
    writer.line(2, "tracks:");
    for (const [track, notes] of tracks) {
      writer.line(3, `${track}:`);
      for (const note of notes) writeNote(writer, note);
    }
  }
  writer.fields(0, {
    sequence: [...song.sequence],
    loop: song.loop && { ...song.loop },
    delay: song.delay && { ...song.delay },
  });
  if (markers) {
    writer.line(0, "markers:");
    for (const [id, marker] of Object.entries(markers)) writer.field(1, id, { ...marker });
  }
  if (scenes) {
    writer.line(0, "scenes:");
    for (const [id, { exits, ...scene }] of Object.entries(scenes)) {
      writer.line(1, `${id}:`);
      writer.fields(2, scene);
      if (exits) {
        writer.line(2, "exits:");
        for (const [source, route] of Object.entries(exits)) writer.field(3, source, { ...route });
      }
    }
  }
  return writer.toString();
}
