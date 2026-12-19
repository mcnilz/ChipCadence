import { fadeFrames, GainRamp, gainValue } from "./dsp/gain.js";
import { checkRenderBuffers, checkVoiceLimit } from "./dsp/limits.js";
import { VoicePatch, VoicePool } from "./dsp/voice.js";
import type { Delay, ResolvedSong } from "./format/model.js";
import { compileSong } from "./tracker.js";
import type { CompiledSong } from "./tracker.js";

export interface SongRendererOptions {
  readonly sampleRate: number;
  readonly maxVoices?: number;
}

interface LayerMix {
  readonly gain: GainRamp;
  readonly solo: GainRamp;
}

interface TrackMix {
  readonly patch: VoicePatch;
  readonly gain: GainRamp;
  readonly layer: LayerMix;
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
  song: ResolvedSong, options: SongRendererOptions, compiled: CompiledSong,
) {
  return makeRenderer(song, options, compiled, Infinity);
}

export function createRuntimeSongRenderer(
  song: ResolvedSong, options: SongRendererOptions & { readonly tailFrames: number },
) {
  return makeRenderer(song, options, compileSong(song, options.sampleRate), options.tailFrames);
}

function makeRenderer(
  song: ResolvedSong, { sampleRate, maxVoices = 32 }: SongRendererOptions, compiled: CompiledSong, tailFrames: number,
) {
  checkVoiceLimit(maxVoices);
  const framesPerRow = sampleRate * 60 / (song.bpm * song.rowsPerBeat);
  const pool = new VoicePool(sampleRate, song.seed, maxVoices);
  const tracks = new Map<string, TrackMix>();
  const layers = new Map<string, LayerMix>();
  for (const [id, track] of Object.entries(song.tracks)) {
    let layer = layers.get(track.layer);
    if (!layer) {
      layer = { gain: new GainRamp(), solo: new GainRamp() };
      layers.set(track.layer, layer);
    }
    const patch = new VoicePatch(song.instruments[track.instrument], sampleRate, track.gain, track.pan, track.delaySend);
    tracks.set(id, { patch, gain: new GainRamp(), layer });
  }
  const trackMixes = [...tracks.values()];
  const layerMixes = [...layers.values()];
  const delay = song.delay === undefined ? undefined : new StereoDelay(song.delay, sampleRate);
  const cursor = compiled.createCursor();
  const endRampFrames = Math.min(tailFrames, fadeFrames(0, sampleRate));
  let musicalEnd = cursor.musicalEndFrame ?? Infinity;
  let rampEnd = 0;
  let frame = 0;
  let leftSample = 0;
  let rightSample = 0;

  function ramp(control: GainRamp, gain: number, seconds: number): void {
    const frames = fadeFrames(seconds, sampleRate);
    control.set(gainValue(gain), frames);
    rampEnd = Math.max(rampEnd, frame + frames);
  }

  function advance(): void {
    if (frame >= musicalEnd + tailFrames) {
      leftSample = rightSample = 0;
      return;
    }
    if (frame < rampEnd) {
      for (let index = 0; index < layerMixes.length; index++) {
        layerMixes[index].gain.advance();
        layerMixes[index].solo.advance();
      }
      for (let index = 0; index < trackMixes.length; index++) {
        const { patch, gain, layer } = trackMixes[index];
        patch.mixGain = gain.advance() * layer.gain.value * layer.solo.value;
      }
    }
    for (let note = cursor.takeNote(frame); note !== undefined; note = cursor.takeNote(frame)) {
      pool.start(tracks.get(note.track)!.patch, frame, note.endFrame, note.midiNote, note.velocity, framesPerRow, note.effects);
    }
    pool.mix(frame);
    delay?.mix(pool.sendLeft, pool.sendRight);
    const remaining = musicalEnd + tailFrames - frame;
    const endGain = remaining <= endRampFrames ? (remaining - 1) / endRampFrames : 1;
    const gain = song.gain * endGain;
    leftSample = (pool.left + (delay?.wetLeft ?? 0)) * gain;
    rightSample = (pool.right + (delay?.wetRight ?? 0)) * gain;
    frame++;
  }

  return {
    get frame() { return frame; },
    get musicalFrames() { return compiled.musicalFrames; },
    get elapsedMusicalFrames() { return Math.min(frame, musicalEnd); },
    get position() { return cursor.position(frame); },
    get finished() { return frame >= musicalEnd + tailFrames; },
    get stolenVoices() { return pool.steals; },
    get activeVoices() { return pool.activeVoices; },
    get left() { return leftSample; },
    get right() { return rightSample; },
    advance,
    setLoop(enabled: boolean): void {
      cursor.setLoop(enabled);
      musicalEnd = cursor.musicalEndFrame ?? Infinity;
    },
    setTrackGain(track: string, gain: number, seconds = 0.005): void {
      const mix = tracks.get(track);
      if (!mix) throw new RangeError(`Unknown track "${track}".`);
      ramp(mix.gain, gain, seconds);
    },
    setLayerGain(layer: string, gain: number, seconds = 0.005): void {
      const mix = layers.get(layer);
      if (!mix) throw new RangeError(`Unknown layer "${layer}".`);
      ramp(mix.gain, gain, seconds);
    },
    setSolo(layer: string | null): void {
      if (layer !== null && !layers.has(layer)) throw new RangeError(`Unknown layer "${layer}".`);
      for (const [id, mix] of layers) ramp(mix.solo, layer === null || id === layer ? 1 : 0, 0.005);
    },
    render(left: Float32Array, right: Float32Array): void {
      checkRenderBuffers(left, right);
      if (!Number.isSafeInteger(frame + left.length)) {
        throw new RangeError("Render block would exceed the safe frame range.");
      }
      for (let index = 0; index < left.length; index++) {
        advance();
        left[index] = leftSample;
        right[index] = rightSample;
      }
    },
  };
}
