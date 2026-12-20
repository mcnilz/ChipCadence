import type { AmplitudeEnvelope } from "../synth.js";

export const FORMAT_VERSION = "1.1.0" as const;
export type FormatVersion = 1 | `1.${0 | 1}.${bigint}`;

export type Wave = "sine" | "triangle" | "sawtooth" | "pulse" | "noise";

export interface Oscillator {
  readonly wave: Wave;
  readonly gain: number;
  readonly transpose: number;
  readonly detuneCents: number;
  readonly pulseWidth: number;
  readonly phaseMod?: { readonly ratio: number; readonly index: number };
}

export interface Filter {
  readonly type: "lowpass" | "highpass" | "bandpass";
  readonly cutoffHz: number;
  readonly q: number;
}

export interface ModulationEnvelope extends AmplitudeEnvelope {
  readonly amount: number;
}

export interface Lfo {
  readonly target: "pitchCents" | "cutoffHz" | "pulseWidth" | "amplitude";
  readonly wave: "sine" | "triangle";
  readonly rateHz: number;
  readonly depth: number;
}

export interface Instrument {
  readonly version: FormatVersion;
  readonly kind: "instrument";
  readonly name: string;
  readonly oscillators: readonly Oscillator[];
  readonly ampEnvelope: AmplitudeEnvelope;
  readonly gain: number;
  readonly filter?: Filter;
  readonly pitchEnvelope?: ModulationEnvelope;
  readonly filterEnvelope?: ModulationEnvelope;
  readonly lfos?: readonly Lfo[];
}

export interface NoteEffects {
  readonly slide?: { readonly cents: number; readonly rows: number };
  readonly vibrato?: { readonly rateHz: number; readonly depthCents: number };
  readonly arpeggio?: { readonly stepRows: number; readonly offsets: readonly number[] };
}

export interface NoteEvent {
  readonly row: number;
  readonly notes: readonly number[];
  readonly length: number;
  readonly velocity: number;
  readonly effects?: NoteEffects;
}

export interface Pattern {
  readonly rows: number;
  readonly tracks: Readonly<Record<string, readonly NoteEvent[]>>;
}

export interface Track {
  readonly instrument: string;
  readonly gain: number;
  readonly pan: number;
  readonly layer: string;
  readonly delaySend: number;
}

export interface Loop {
  readonly start: number;
  readonly end: number;
}

export interface Delay {
  readonly timeSeconds: number;
  readonly feedback: number;
  readonly wet: number;
}

export interface SongMarker {
  readonly entry: number;
  readonly row: number;
}

export type TransitionGrid = "beat" | "bar" | "pattern";

export interface SceneRoute {
  readonly bridge?: string;
  readonly target?: string;
}

export interface SongScene extends SceneRoute {
  readonly at?: TransitionGrid;
  readonly layers?: Readonly<Record<string, number>>;
  readonly variations?: Readonly<Record<string, string>>;
  readonly fadeSeconds?: number;
  readonly exits?: Readonly<Record<string, SceneRoute>>;
}

export interface Song {
  readonly version: FormatVersion;
  readonly kind: "song";
  readonly title: string;
  readonly bpm: number;
  readonly rowsPerBeat: number;
  readonly beatsPerBar?: number;
  readonly seed: number;
  readonly gain: number;
  readonly instruments: Readonly<Record<string, Instrument | string>>;
  readonly tracks: Readonly<Record<string, Track>>;
  readonly patterns: Readonly<Record<string, Pattern>>;
  readonly sequence: readonly string[];
  readonly loop?: Loop;
  readonly delay?: Delay;
  readonly markers?: Readonly<Record<string, SongMarker>>;
  readonly scenes?: Readonly<Record<string, SongScene>>;
}

export interface ResolvedSong extends Song {
  readonly instruments: Readonly<Record<string, Instrument>>;
}

/** Receives a canonical slash-separated path relative to the owning song. */
export type AssetResolver = (path: string) => string | Promise<string>;
