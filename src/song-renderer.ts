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
  readonly scene: GainRamp;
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
  // Give the mixer direct access without boxing each channel through the public getters.
  const stereo = new Float64Array(2);
  const renderer = makeRenderer(song, options, compileSong(song, options.sampleRate), options.tailFrames, stereo);
  return Object.assign(renderer, { stereo });
}

function makeRenderer(
  song: ResolvedSong, { sampleRate, maxVoices = 32 }: SongRendererOptions, compiled: CompiledSong, tailFrames: number,
  stereo = new Float64Array(2),
) {
  checkVoiceLimit(maxVoices);
  const framesPerRow = sampleRate * 60 / (song.bpm * song.rowsPerBeat);
  const pool = new VoicePool(sampleRate, song.seed, maxVoices);
  const tracks = new Map<string, TrackMix>();
  const layers = new Map<string, LayerMix>();
  for (const [id, track] of Object.entries(song.tracks)) {
    let layer = layers.get(track.layer);
    if (!layer) {
      layer = { gain: new GainRamp(), solo: new GainRamp(), scene: new GainRamp() };
      layers.set(track.layer, layer);
    }
    const patch = new VoicePatch(song.instruments[track.instrument], sampleRate, track.gain, track.pan, track.delaySend);
    tracks.set(id, { patch, gain: new GainRamp(), layer });
  }
  const trackMixes = [...tracks.values()];
  const layerMixes = [...layers.entries()];
  const delay = song.delay === undefined ? undefined : new StereoDelay(song.delay, sampleRate);
  const cursor = compiled.createCursor();
  // For very short tails the fade begins inside the last musical row.
  const endRampFrames = fadeFrames(0, sampleRate);
  let musicalEnd = cursor.musicalEndFrame ?? Infinity;
  let rampEnd = 0;
  let frame = 0;
  let appliedScene: string | undefined;

  function ramp(control: GainRamp, gain: number, seconds: number): void {
    const frames = fadeFrames(seconds, sampleRate);
    control.set(gainValue(gain), frames);
    rampEnd = Math.max(rampEnd, frame + frames);
  }

  function advance(): void {
    if (frame >= musicalEnd + tailFrames) {
      stereo[0] = stereo[1] = 0;
      return;
    }
    let note = cursor.takeNote(frame);
    if (frame === cursor.rowStartFrame) {
      if (frame === cursor.releaseFrame) pool.releaseAll(frame);
      musicalEnd = cursor.musicalEndFrame ?? Infinity;
      if (cursor.scene !== appliedScene) {
        appliedScene = cursor.scene;
        const scene = appliedScene ? song.scenes![appliedScene] : undefined;
        const frames = frame === 0 ? 0 : fadeFrames(scene?.fadeSeconds ?? 0.05, sampleRate);
        for (let index = 0; index < layerMixes.length; index++) {
          const pair = layerMixes[index];
          pair[1].scene.set(scene?.layers?.[pair[0]] ?? 1, frames);
        }
        rampEnd = Math.max(rampEnd, frame + Math.max(1, frames));
      }
    }
    if (frame < rampEnd) {
      for (let index = 0; index < layerMixes.length; index++) {
        const layer = layerMixes[index][1];
        layer.gain.advance();
        layer.solo.advance();
        layer.scene.advance();
      }
      for (let index = 0; index < trackMixes.length; index++) {
        const { patch, gain, layer } = trackMixes[index];
        patch.mixGain = gain.advance() * layer.gain.value * layer.scene.value * layer.solo.value;
      }
    }
    for (; note !== undefined; note = cursor.takeNote(frame)) {
      pool.start(tracks.get(note.track)!.patch, frame, note.endFrame, note.midiNote, note.velocity, framesPerRow, note.effects);
    }
    pool.mix(frame);
    delay?.mix(pool.sendLeft, pool.sendRight);
    const remaining = musicalEnd + tailFrames - frame;
    const endGain = remaining <= endRampFrames ? (remaining - 1) / endRampFrames : 1;
    const gain = song.gain * endGain;
    stereo[0] = (pool.left + (delay?.wetLeft ?? 0)) * gain;
    stereo[1] = (pool.right + (delay?.wetRight ?? 0)) * gain;
    frame++;
  }

  return {
    get frame() { return frame; },
    get musicalFrames() { return compiled.musicalFrames; },
    get elapsedMusicalFrames() { return Math.min(frame, musicalEnd); },
    get musicalEndFrame() { return musicalEnd === Infinity ? undefined : musicalEnd; },
    nextBoundaryFrame: cursor.nextBoundaryFrame,
    get position() { return cursor.position(frame); },
    get scene() { return cursor.scene; },
    get pendingScene() { return cursor.pendingScene; },
    get bridge() { return cursor.bridge; },
    get marker() { return cursor.marker; },
    get cue() { return cursor.cue; },
    get pendingCue() { return cursor.pendingCue; },
    playCue: cursor.playCue,
    setScene: cursor.setScene,
    get finished() { return frame >= musicalEnd + tailFrames; },
    get stolenVoices() { return pool.steals; },
    get activeVoices() { return pool.activeVoices; },
    get left() { return stereo[0]; },
    get right() { return stereo[1]; },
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
        left[index] = stereo[0];
        right[index] = stereo[1];
      }
    },
  };
}
