import type { Loop, NoteEvent, Pattern, ResolvedSong } from "./format/model.js";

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
  createCursor(): TrackerCursor;
}

export interface SongPosition {
  readonly pattern: string;
  readonly entry: number;
  readonly row: number;
}

export interface TrackerCursor {
  /** Drain notes at frame zero and each consecutive frame before advancing. */
  takeNote(frame: number): TrackerNote | undefined;
  /** Query the most recent rendered frame or the next frame before rendering it. */
  position(frame: number): SongPosition | undefined;
  /** Runtime loop changes apply when the cursor next reaches the loop seam. */
  setLoop(enabled: boolean): void;
  /** The current expected end frame, or undefined while looping indefinitely. */
  readonly musicalEndFrame: number | undefined;
}

interface PatternNote {
  readonly track: string;
  readonly event: NoteEvent;
}

interface SequenceEntry extends ReturnType<typeof compilePattern> {
  readonly id: string;
}

const maxLoopCount = 100_000;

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

function searchRow(frame: number, low: number, high: number, framesAt: (row: number) => number): number {
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (framesAt(middle) <= frame) low = middle;
    else high = middle;
  }
  return low;
}

function timedNote({ track, event }: PatternNote, midiNote: number, startFrame: number, endFrame: number): TrackerNote {
  return { track, midiNote, startFrame, endFrame, velocity: event.velocity, effects: event.effects };
}

function createCursor(
  entries: readonly SequenceEntry[], startRows: readonly number[], framesAt: (row: number) => number,
  loop: Loop | undefined, loopRows: number, loopCount: number | undefined,
): TrackerCursor {
  let runtimeLoop = false;
  let repeatsLeft = (loopCount ?? 1) - 1;
  let lastFrame = -1;
  let entryIndex = 0;
  let entryRow = 0;
  let entryEndFrame = framesAt(entries[0].rows);
  let eventIndex = 0;
  let pitchIndex = 0;
  let startFrame = Infinity;
  let endFrame = Infinity;

  function cacheNoteFrames(): void {
    const event = entries[entryIndex]?.notes[eventIndex]?.event;
    startFrame = event === undefined ? Infinity : framesAt(entryRow + event.row);
    endFrame = event === undefined ? Infinity : framesAt(entryRow + event.row + event.length);
  }

  function nextEntry(): number {
    const next = entryIndex + 1;
    return loop && next === loop.end && (runtimeLoop || repeatsLeft > 0) ? loop.start : next;
  }

  cacheNoteFrames();
  return {
    get musicalEndFrame() {
      if (runtimeLoop && loop && entryIndex < loop.end) return undefined;
      const currentOffset = entryRow - startRows[entryIndex];
      return framesAt(startRows[entries.length] + currentOffset + loopRows * repeatsLeft);
    },
    setLoop(enabled) {
      if (loopCount === undefined) runtimeLoop = enabled;
    },
    takeNote(frame) {
      if (frame !== lastFrame) {
        if (frame !== lastFrame + 1 || frame > Number.MAX_SAFE_INTEGER) {
          throw new RangeError("Cursor frames must begin at zero and advance consecutively within the safe frame range.");
        }
        lastFrame = frame;
        if (frame === entryEndFrame) {
          entryRow += entries[entryIndex].rows;
          const next = nextEntry();
          if (next <= entryIndex && repeatsLeft > 0) repeatsLeft--;
          entryIndex = next;
          entryEndFrame = entryIndex === entries.length ? Infinity : framesAt(entryRow + entries[entryIndex].rows);
          eventIndex = 0;
          pitchIndex = 0;
          cacheNoteFrames();
        }
      }
      if (frame !== startFrame) return undefined;
      const note = entries[entryIndex].notes[eventIndex];
      const output = timedNote(note, note.event.notes[pitchIndex++], startFrame, endFrame);
      if (pitchIndex === note.event.notes.length) {
        pitchIndex = 0;
        eventIndex++;
        cacheNoteFrames();
      }
      return output;
    },
    position(frame) {
      if (frame < 0 || (frame !== lastFrame && frame !== lastFrame + 1)) return undefined;
      const seam = frame === entryEndFrame;
      const index = seam ? nextEntry() : entryIndex;
      if (index >= entries.length) return undefined;
      const row = seam ? entryRow + entries[entryIndex].rows : entryRow;
      return { pattern: entries[index].id, entry: index, row: searchRow(frame, row, row + entries[index].rows, framesAt) - row };
    },
  };
}

export function compileSong(song: ResolvedSong, sampleRate: number, loopCount?: number): CompiledSong {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError("sampleRate must be an integer from 8000 to 192000.");
  }
  const loop = song.loop;
  if (loopCount !== undefined) {
    if (!Number.isSafeInteger(loopCount) || loopCount < 1 || loopCount > maxLoopCount) {
      throw new RangeError(`Loop count must be an integer from 1 to ${maxLoopCount}.`);
    }
    if (!loop) throw new RangeError("An explicit loop count requires a loop region.");
  }
  const tracks = Object.keys(song.tracks);
  const patterns = new Map<string, SequenceEntry>();
  const entries = song.sequence.map((id) => {
    let pattern = patterns.get(id);
    if (pattern === undefined) {
      pattern = { id, ...compilePattern(song.patterns[id], tracks) };
      patterns.set(id, pattern);
    }
    return pattern;
  });
  const framesAt = (row: number) => Math.round(row * sampleRate * 60 / (song.bpm * song.rowsPerBeat));
  let rows = 0;
  let noteCount = 0;
  let peakHeldNotes = 0;
  const startRows = [0];
  const startNotes = [0];
  for (const entry of entries) {
    rows += entry.rows;
    startRows.push(rows);
    noteCount += entry.noteCount;
    startNotes.push(noteCount);
    peakHeldNotes = Math.max(peakHeldNotes, entry.peakHeldNotes);
  }
  const loopStartRow = loop ? startRows[loop.start] : 0;
  const loopRows = loop ? startRows[loop.end] - loopStartRow : 0;
  const loopNotes = loop ? startNotes[loop.end] - startNotes[loop.start] : 0;
  const copies = loopCount ?? 1;
  const extraRows = (copies - 1) * loopRows;
  const expandedLoopEndRow = loopStartRow + copies * loopRows;
  rows += extraRows;
  noteCount += (copies - 1) * loopNotes;
  const musicalFrames = framesAt(rows);
  if (!Number.isSafeInteger(musicalFrames) || !Number.isSafeInteger(noteCount)) {
    throw new RangeError("Loop count exceeds the safe frame or note count range. Reduce the count.");
  }

  function* notesIn(from: number, to: number, initialRow: number): IterableIterator<TrackerNote> {
    let entryRow = initialRow;
    for (let index = from; index < to; index++) {
      const entry = entries[index];
      for (const note of entry.notes) {
        const row = entryRow + note.event.row;
        const startFrame = framesAt(row);
        const endFrame = framesAt(row + note.event.length);
        for (const midiNote of note.event.notes) yield timedNote(note, midiNote, startFrame, endFrame);
      }
      entryRow += entry.rows;
    }
  }

  return {
    rows,
    musicalFrames,
    noteCount,
    peakHeldNotes,
    createCursor() { return createCursor(entries, startRows, framesAt, loop, loopRows, loopCount); },
    sequencePosition(frame) {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= musicalFrames) return undefined;
      let row = searchRow(frame, 0, rows, framesAt);
      if (extraRows !== 0 && row >= loopStartRow) {
        row = row < expandedLoopEndRow ? loopStartRow + (row - loopStartRow) % loopRows : row - extraRows;
      }
      let low = 0;
      let high = entries.length;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (startRows[middle] <= row) low = middle;
        else high = middle;
      }
      return { pattern: entries[low].id, entry: low, row: row - startRows[low] };
    },
    *notes() {
      if (!loop || copies === 1) {
        yield* notesIn(0, entries.length, 0);
        return;
      }
      yield* notesIn(0, loop.start, 0);
      if (loopNotes !== 0) {
        for (let copy = 0; copy < copies; copy++) {
          yield* notesIn(loop.start, loop.end, loopStartRow + copy * loopRows);
        }
      }
      yield* notesIn(loop.end, entries.length, expandedLoopEndRow);
    },
  };
}

export function inspectSong(song: ResolvedSong, sampleRate = 48_000) {
  const { rows, musicalFrames, noteCount, peakHeldNotes } = compileSong(song, sampleRate);
  const patternUses = new Map<string, number>();
  for (const id of song.sequence) patternUses.set(id, (patternUses.get(id) ?? 0) + 1);
  const trackNoteCounts = Object.fromEntries(Object.keys(song.tracks).map((id) => [id, 0]));
  for (const [id, uses] of patternUses) {
    for (const [track, events] of Object.entries(song.patterns[id].tracks)) {
      for (const event of events) trackNoteCounts[track] += event.notes.length * uses;
    }
  }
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
    trackNoteCounts,
  };
}
