import type { Loop, NoteEvent, Pattern, ResolvedSong, TransitionGrid } from "./format/model.js";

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

export type CueMode = "insert" | "overlay";

export interface TrackerCursor {
  /** Marker on the frame just consumed, undefined between row boundaries. */
  readonly marker: string | undefined;
  readonly cue: string | undefined;
  readonly pendingCue: string | undefined;
  playCue(pattern: string, at?: TransitionGrid, mode?: CueMode): void;
  readonly scene: string | undefined;
  readonly pendingScene: string | undefined;
  readonly bridge: string | undefined;
  readonly releaseFrame: number;
  readonly rowStartFrame: number;
  nextBoundaryFrame(at: TransitionGrid): number;
  setScene(id: string): void;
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
  const first = new Uint32Array(pattern.rows + 1);
  let index = 0;
  for (let row = 0; row <= pattern.rows; row++) {
    while (index < notes.length && notes[index].event.row < row) index++;
    first[row] = index;
  }
  return { rows: pattern.rows, notes, first, noteCount, peakHeldNotes };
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

export function checkGrid(at: TransitionGrid): void {
  if (at !== "beat" && at !== "bar" && at !== "pattern") throw new RangeError("Invalid musical grid.");
}

function createCursor(
  song: ResolvedSong, patterns: ReadonlyMap<string, SequenceEntry>, entries: readonly SequenceEntry[],
  startRows: readonly number[], framesAt: (row: number) => number, loopRows: number, loopCount: number | undefined,
): TrackerCursor {
  const { loop, rowsPerBeat, beatsPerBar = 4 } = song;
  let runtimeLoop = false;
  let repeatsLeft = (loopCount ?? 1) - 1;
  let lastFrame = -1;
  let entry = 0;
  let row = -1;
  let absoluteRow = -1;
  let rowStartFrame = -1;
  let nextRowFrame = 0;
  let scene: string | undefined;
  let pendingScene: string | undefined;
  let destination: string | undefined;
  let insert: SequenceEntry | undefined;
  let insertRow = 0;
  let pendingCue: { pattern: SequenceEntry; at: TransitionGrid; mode: CueMode } | undefined;
  let overlay: SequenceEntry | undefined;
  let overlayRow = 0;
  let overlayIndex = 0;
  let releaseFrame = -1;
  const markers = new Map<number, string>();
  for (const [id, point] of Object.entries(song.markers ?? {})) {
    markers.set(startRows[point.entry] + point.row, id);
  }
  let current = entries[0];
  let eventIndex = 0;
  let pitchIndex = 0;

  function nextEntry(): number {
    const next = entry + 1;
    return loop && next === loop.end && (runtimeLoop || repeatsLeft > 0) ? loop.start : next;
  }

  function arrangement(index: number): SequenceEntry {
    const base = entries[index];
    const variation = scene && song.scenes![scene].variations?.[base.id];
    return variation ? patterns.get(variation)! : base;
  }

  function matches(grid: TransitionGrid): boolean {
    if (grid === "pattern") return row === 0;
    return absoluteRow % (rowsPerBeat * (grid === "bar" ? beatsPerBar : 1)) === 0;
  }

  function reachable(id: string): boolean {
    if (entry === entries.length) return false;
    const exits = song.scenes![id].exits;
    if (!exits) return true;
    const from = startRows[entry] + row + (insert ? 0 : 1);
    for (const name of Object.keys(exits)) {
      const marker = song.markers![name];
      const position = startRows[marker.entry] + marker.row;
      if (loop && entry < loop.end && (runtimeLoop || repeatsLeft > 0) &&
          marker.entry >= loop.start && marker.entry < loop.end) return true;
      if (position >= from && (!runtimeLoop || !loop || entry >= loop.end || marker.entry < loop.end)) return true;
    }
    return false;
  }

  function changeScene(id: string): void {
    const next = song.scenes![id];
    const marker = markers.get(startRows[entry] + row);
    const route = marker && next.exits ? next.exits[marker] : undefined;
    if (next.exits ? !route : !matches(next.at ?? "bar")) return;
    pendingScene = undefined;
    const target = route?.target ?? next.target;
    const bridge = route?.bridge ?? next.bridge;
    if (target || bridge) releaseFrame = rowStartFrame;
    if (target) {
      const point = song.markers![target];
      entry = point.entry;
      row = point.row;
    }
    if (bridge) {
      destination = id;
      insert = patterns.get(bridge)!;
      insertRow = 0;
    } else scene = id;
  }

  function beginRow(frame: number): void {
    rowStartFrame = frame;
    absoluteRow++;
    if (overlay && ++overlayRow === overlay.rows) overlay = undefined;
    // An inserted pattern borrows the transport, keeping the return row unconsumed.
    if (insert) {
      if (++insertRow === insert.rows) {
        insert = undefined;
        if (destination) scene = destination;
        destination = undefined;
      }
    } else if (++row === entries[entry].rows) {
      const next = nextEntry();
      if (next <= entry && repeatsLeft > 0) repeatsLeft--;
      entry = next;
      row = 0;
    }
    if (entry === entries.length) {
      nextRowFrame = Infinity;
      pendingScene = undefined;
      pendingCue = undefined;
      overlay = undefined;
      return;
    }
    if (!insert && !overlay && pendingScene) changeScene(pendingScene);
    if (!insert && !overlay && pendingCue && matches(pendingCue.at)) {
      if (pendingCue.mode === "insert") {
        insert = pendingCue.pattern;
        insertRow = 0;
        releaseFrame = frame;
      } else {
        overlay = pendingCue.pattern;
        overlayRow = 0;
      }
      pendingCue = undefined;
    }
    if (overlay) overlayIndex = overlay.first[overlayRow];
    current = insert ?? arrangement(entry);
    eventIndex = current.first[insert ? insertRow : row];
    pitchIndex = 0;
    nextRowFrame = framesAt(absoluteRow + 1);
  }

  return {
    get marker() {
      return rowStartFrame >= 0 && lastFrame === rowStartFrame && !insert && entry < entries.length
        ? markers.get(startRows[entry] + row) : undefined;
    },
    nextBoundaryFrame(at) {
      checkGrid(at);
      if (entry === entries.length) throw new RangeError("The music has already ended.");
      if (at === "pattern") {
        const remaining = insert ? insert.rows - insertRow : entries[entry].rows - row;
        return absoluteRow < 0 ? 0 : framesAt(absoluteRow + remaining);
      }
      const step = rowsPerBeat * (at === "bar" ? beatsPerBar : 1);
      return framesAt(Math.ceil((absoluteRow + 1) / step) * step);
    },
    get cue() { return overlay?.id ?? (destination ? undefined : insert?.id); },
    get pendingCue() { return pendingCue?.pattern.id; },
    playCue(id, at = "beat", mode = "insert") {
      if (entry === entries.length) throw new RangeError("The music has already ended.");
      checkGrid(at);
      if (mode !== "insert" && mode !== "overlay") throw new RangeError("Invalid cue mode.");
      const pattern = patterns.get(id);
      if (!pattern) throw new RangeError("Unknown cue pattern.");
      pendingCue = { pattern, at, mode };
    },
    get scene() { return scene; },
    get pendingScene() { return pendingScene ?? destination; },
    get bridge() { return destination ? insert?.id : undefined; },
    get releaseFrame() { return releaseFrame; },
    get rowStartFrame() { return rowStartFrame; },
    setScene(id) {
      if (entry === entries.length) throw new RangeError("The music has already ended.");
      if (!song.scenes || typeof id !== "string" || !Object.hasOwn(song.scenes, id)) {
        throw new RangeError("Unknown music scene.");
      }
      if (lastFrame < 0) {
        scene = id;
        return;
      }
      if ((destination ?? scene) === id) pendingScene = undefined;
      else {
        if (!reachable(id)) throw new RangeError("No reachable exit for this scene.");
        pendingScene = id;
      }
    },
    get musicalEndFrame() {
      if (runtimeLoop && loop && entry < loop.end) return undefined;
      const offset = absoluteRow - row - startRows[entry] + (insert ? insert.rows - insertRow : 0);
      return framesAt(startRows[entries.length] + offset + loopRows * repeatsLeft);
    },
    setLoop(enabled) {
      if (loopCount === undefined) runtimeLoop = enabled;
      if (pendingScene && !reachable(pendingScene)) pendingScene = undefined;
    },
    takeNote(frame) {
      if (frame !== lastFrame) {
        if (frame !== lastFrame + 1 || frame > Number.MAX_SAFE_INTEGER) {
          throw new RangeError("Cursor frames must begin at zero and advance consecutively within the safe frame range.");
        }
        lastFrame = frame;
        if (frame === nextRowFrame) beginRow(frame);
      }
      if (frame !== rowStartFrame || entry === entries.length) return undefined;
      const main = eventIndex < current.first[(insert ? insertRow : row) + 1];
      if (!main && (!overlay || overlayIndex >= overlay.first[overlayRow + 1])) return undefined;
      const note = main ? current.notes[eventIndex] : overlay!.notes[overlayIndex];
      const output = timedNote(note, note.event.notes[pitchIndex++], frame, framesAt(absoluteRow + note.event.length));
      if (pitchIndex === note.event.notes.length) {
        pitchIndex = 0;
        if (main) eventIndex++;
        else overlayIndex++;
      }
      return output;
    },
    position(frame) {
      if (frame < 0 || (frame !== lastFrame && frame !== lastFrame + 1) || entry >= entries.length) return undefined;
      if (insert) {
        const index = insertRow + (frame === nextRowFrame ? 1 : 0);
        if (index < insert.rows) return { pattern: insert.id, entry, row: index };
      }
      const nextRow = row + (!insert && frame === nextRowFrame ? 1 : 0);
      const seam = nextRow === entries[entry].rows;
      const index = seam ? nextEntry() : entry;
      if (index >= entries.length) return undefined;
      return { pattern: arrangement(index).id, entry: index, row: seam ? 0 : nextRow };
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
  for (const [id, pattern] of Object.entries(song.patterns)) {
    patterns.set(id, { id, ...compilePattern(pattern, tracks) });
  }
  const entries = song.sequence.map(id => patterns.get(id)!);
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
    createCursor() { return createCursor(song, patterns, entries, startRows, framesAt, loopRows, loopCount); },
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
    formatVersion: song.version === 1 ? "1.0.0" : song.version,
    beatsPerBar: song.beatsPerBar ?? 4,
    scenes: Object.keys(song.scenes ?? {}),
    markers: Object.keys(song.markers ?? {}),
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
