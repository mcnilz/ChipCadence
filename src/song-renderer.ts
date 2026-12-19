import { checkRenderBuffers, checkVoiceLimit } from "./dsp/limits.js";
import { VoicePatch, VoicePool } from "./dsp/voice.js";
import type { Delay, ResolvedSong } from "./format/model.js";
import { compileSong } from "./tracker.js";
import type { CompiledSong } from "./tracker.js";

export interface SongRendererOptions {
  readonly sampleRate: number;
  readonly maxVoices?: number;
}

class StereoDelay {
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private cursor = 0;
  wetLeft = 0;
  wetRight = 0;

  constructor(private readonly config: Delay, sampleRate: number) {
    const frames = Math.round(config.timeSeconds * sampleRate);
    this.left = new Float32Array(frames);
    this.right = new Float32Array(frames);
  }

  mix(sendLeft: number, sendRight: number): void {
    const oldLeft = this.left[this.cursor];
    const oldRight = this.right[this.cursor];
    this.left[this.cursor] = sendLeft + oldLeft * this.config.feedback;
    this.right[this.cursor] = sendRight + oldRight * this.config.feedback;
    this.wetLeft = oldLeft * this.config.wet;
    this.wetRight = oldRight * this.config.wet;
    this.cursor++;
    if (this.cursor === this.left.length) this.cursor = 0;
  }
}

export function createSongRenderer(song: ResolvedSong, options: SongRendererOptions) {
  return createCompiledSongRenderer(song, options, compileSong(song, options.sampleRate));
}

export function createCompiledSongRenderer(
  song: ResolvedSong, { sampleRate, maxVoices = 32 }: SongRendererOptions, compiled: CompiledSong,
) {
  checkVoiceLimit(maxVoices);
  const framesPerRow = sampleRate * 60 / (song.bpm * song.rowsPerBeat);
  const pool = new VoicePool(sampleRate, song.seed, maxVoices);
  const patches = new Map<string, VoicePatch>();
  for (const [id, track] of Object.entries(song.tracks)) {
    patches.set(id, new VoicePatch(song.instruments[track.instrument], sampleRate, track.gain, track.pan, track.delaySend));
  }
  const delay = song.delay === undefined ? undefined : new StereoDelay(song.delay, sampleRate);
  const notes = compiled.notes();
  let next = notes.next();
  let frame = 0;
  return {
    get frame() { return frame; },
    get musicalFrames() { return compiled.musicalFrames; },
    get position() { return compiled.sequencePosition(frame); },
    get stolenVoices() { return pool.steals; },
    get activeVoices() { return pool.activeVoices; },
    render(left: Float32Array, right: Float32Array): void {
      checkRenderBuffers(left, right);
      if (!Number.isSafeInteger(frame + left.length)) {
        throw new RangeError("Render block would exceed the safe frame range.");
      }
      for (let index = 0; index < left.length; index++, frame++) {
        while (!next.done && next.value.startFrame === frame) {
          const note = next.value;
          pool.start(patches.get(note.track)!, frame, note.endFrame, note.midiNote, note.velocity, framesPerRow, note.effects);
          next = notes.next();
        }
        pool.mix(frame);
        delay?.mix(pool.sendLeft, pool.sendRight);
        left[index] = (pool.left + (delay?.wetLeft ?? 0)) * song.gain;
        right[index] = (pool.right + (delay?.wetRight ?? 0)) * song.gain;
      }
    },
  };
}
