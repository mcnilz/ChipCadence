import type { NoteEvent, Pattern, ResolvedSong } from "./format/model.js";

export interface TrackerNote {
  readonly track: string;
  readonly midiNote: number;
  readonly velocity: number;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly effects?: NoteEvent["effects"];
}

export interface CompiledSong {
  readonly musicalFrames: number;
  readonly rows: number;
  readonly noteCount: number;
  readonly peakHeldNotes: number;
  sequencePosition(frame: number): SongPosition | undefined;
  notes(): IterableIterator<TrackerNote>;
}

export interface SongPosition {
  readonly pattern: string;
  readonly entry: number;
  readonly row: number;
}

interface PatternNote {
  readonly track: string;
  readonly event: NoteEvent;
}

function compilePattern(pattern: Pattern, tracks: readonly string[]) {
  const notes: PatternNote[] = [];
  const changes = new Int32Array(pattern.rows + 1);
  let noteCount = 0;
  for (const track of tracks) {
    for (const event of pattern.tracks[track] ?? []) {
      notes.push({ track, event });
      changes[event.row] += event.notes.length;
      changes[event.row + event.length] -= event.notes.length;
      noteCount += event.notes.length;
    }
  }
  notes.sort((a, b) => a.event.row - b.event.row);
  let held = 0;
  let peakHeldNotes = 0;
  for (const change of changes) {
    held += change;
    peakHeldNotes = Math.max(peakHeldNotes, held);
  }
  return { rows: pattern.rows, notes, noteCount, peakHeldNotes };
}

export function compileSong(song: ResolvedSong, sampleRate: number): CompiledSong {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError("sampleRate must be an integer from 8000 to 192000.");
  }
  const tracks = Object.keys(song.tracks);
  const patterns = new Map<string, ReturnType<typeof compilePattern>>();
  const entries = song.sequence.map((id) => {
    let pattern = patterns.get(id);
    if (pattern === undefined) {
      pattern = compilePattern(song.patterns[id], tracks);
      patterns.set(id, pattern);
    }
    return pattern;
  });
  const framesAt = (row: number) => Math.round(row * sampleRate * 60 / (song.bpm * song.rowsPerBeat));
  let rows = 0;
  let noteCount = 0;
  let peakHeldNotes = 0;
  const startRows = [0];
  for (const entry of entries) {
    rows += entry.rows;
    startRows.push(rows);
    noteCount += entry.noteCount;
    peakHeldNotes = Math.max(peakHeldNotes, entry.peakHeldNotes);
  }
  const musicalFrames = framesAt(rows);
  return {
    rows,
    musicalFrames,
    noteCount,
    peakHeldNotes,
    sequencePosition(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= musicalFrames) return undefined;
      let low = 0;
      let high = entries.length;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (framesAt(startRows[middle]) <= frame) low = middle;
        else high = middle;
      }
      const entry = low;
      low = startRows[entry];
      high = startRows[entry + 1];
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (framesAt(middle) <= frame) low = middle;
        else high = middle;
      }
      return { pattern: song.sequence[entry], entry, row: low - startRows[entry] };
    },
    *notes() {
      let entryRow = 0;
      for (const entry of entries) {
        for (const { track, event } of entry.notes) {
          const row = entryRow + event.row;
          const startFrame = framesAt(row);
          const endFrame = framesAt(row + event.length);
          for (const midiNote of event.notes) {
            yield { track, midiNote, startFrame, endFrame, velocity: event.velocity, effects: event.effects };
          }
        }
        entryRow += entry.rows;
      }
    },
  };
}

export function inspectSong(song: ResolvedSong, sampleRate = 48_000) {
  const { rows, musicalFrames, noteCount, peakHeldNotes } = compileSong(song, sampleRate);
  return {
    title: song.title,
    bpm: song.bpm,
    rowsPerBeat: song.rowsPerBeat,
    rows,
    musicalFrames,
    durationSeconds: musicalFrames / sampleRate,
    patterns: Object.entries(song.patterns).map(([id, pattern]) => ({ id, rows: pattern.rows })),
    sequence: song.sequence,
    tracks: Object.keys(song.tracks),
    instruments: Object.keys(song.instruments),
    layers: [...new Set(Object.values(song.tracks).map((track) => track.layer))],
    ...(song.loop === undefined ? {} : { loop: song.loop }),
    noteCount,
    peakHeldNotes,
  };
}
