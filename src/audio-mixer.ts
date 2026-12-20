import { fadeFrames, GainRamp, gainValue } from "./dsp/gain.js";
import { checkRenderBuffers, checkTailSeconds, defaultTailSeconds } from "./dsp/limits.js";
import type { ResolvedSong, TransitionGrid } from "./format/model.js";
import { checkGrid, type CueMode } from "./tracker.js";
import { createRuntimeSongRenderer } from "./song-renderer.js";

type MusicStatus = "idle" | "ready" | "playing" | "paused" | "stopped" | "ended" | "disposed";
type Renderer = ReturnType<typeof createRuntimeSongRenderer>;

const maxSfxSessions = 4;
const musicVoices = 32;
const sfxVoices = 8;

export interface MarkerEvent {
  readonly id: string;
  readonly frame: number;
  readonly entry: number;
  readonly row: number;
}

export interface AudioMixerOptions {
  readonly sampleRate: number;
  readonly onMarker?: (event: MarkerEvent) => void;
}

export interface SfxOptions {
  /** Seconds for releases and delay after the musical end. Defaults to 2. */
  readonly tailSeconds?: number;
}

export interface AudioMixerState {
  readonly status: MusicStatus;
  readonly frame: number;
  readonly musicalFrames: number;
  readonly sampleRate: number;
  readonly pattern?: string;
  readonly entry?: number;
  readonly row?: number;
  readonly scene?: string;
  readonly pendingScene?: string;
  readonly bridge?: string;
  readonly cue?: string;
  readonly pendingCue?: string;
  readonly looping: boolean;
  readonly activeSfx: number;
  readonly crossfading: boolean;
  readonly pendingCrossfade?: boolean;
  readonly stolenVoices: number;
}

export function createAudioMixer(options: AudioMixerOptions) {
  return createMixerRuntime(options).mixer;
}

export function createMixerRuntime({ sampleRate, onMarker }: AudioMixerOptions) {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError("sampleRate must be an integer from 8000 to 192000.");
  }
  const rampFrames = fadeFrames(0, sampleRate);
  const musicTailFrames = Math.round(defaultTailSeconds * sampleRate);
  const master = new GainRamp();
  const musicGain = new GainRamp();
  const sfxGain = new GainRamp();
  const transport = new GainRamp();
  const effects: Renderer[] = [];
  let status: MusicStatus = "idle";
  let transition: "paused" | "stopped" | undefined;
  let song: ResolvedSong | undefined;
  let primary: Renderer | undefined;
  let outgoing: Renderer | undefined;
  let scheduled: { frame: number; song: ResolvedSong; renderer: Renderer; frames: number } | undefined;
  let remainingFade = 0;
  let fadeDuration = 0;
  let nominalFrames = 0;
  let loopEnabled = false;
  let endedFrame = 0;
  let retiredSteals = 0;

  function checkAlive(): void {
    if (status === "disposed") throw new Error("The audio mixer has been disposed.");
  }

  function retireOutgoing(): void {
    if (outgoing) retiredSteals += outgoing.stolenVoices;
    outgoing = undefined;
    remainingFade = 0;
  }

  function retirePrimary(): void {
    scheduled = undefined;
    if (primary) retiredSteals += primary.stolenVoices;
    primary = undefined;
  }

  function finishTransition(): void {
    if (!transition) return;
    status = transition;
    transition = undefined;
    if (status === "stopped") {
      retirePrimary();
      retireOutgoing();
    }
  }

  function start(next: ResolvedSong): Renderer {
    return createRuntimeSongRenderer(next, { sampleRate, maxVoices: musicVoices, tailFrames: musicTailFrames });
  }

  function switchSong(next: ResolvedSong, renderer: Renderer, frames: number): void {
    const pausing = scheduled !== undefined && transition === "paused";
    scheduled = undefined;
    if (status === "playing" && primary) {
      outgoing = primary;
      fadeDuration = remainingFade = frames;
    } else {
      retirePrimary();
    }
    song = next;
    primary = renderer;
    nominalFrames = renderer.musicalFrames;
    loopEnabled = loopEnabled && next.loop !== undefined;
    primary.setLoop(loopEnabled);
    if (!pausing) {
      transition = undefined;
      transport.set(1, status === "paused" ? rampFrames : 0);
    }
    status = "playing";
  }

  function active(): Renderer {
    checkAlive();
    if (!song) throw new Error("Load a song to adjust its track or layer mix.");
    primary ??= start(song);
    return primary;
  }

  // The worklet only needs a new position snapshot on its timer or a state change.
  function changedSince(previous: AudioMixerState): boolean {
    return status !== previous.status || effects.length !== previous.activeSfx ||
      (outgoing !== undefined) !== previous.crossfading || (scheduled !== undefined) !== previous.pendingCrossfade ||
      primary?.scene !== previous.scene || primary?.pendingScene !== previous.pendingScene ||
      primary?.cue !== previous.cue || primary?.pendingCue !== previous.pendingCue || primary?.bridge !== previous.bridge;
  }

  const mixer = {
    get state(): AudioMixerState {
      const position = primary?.position;
      const frame = status === "ended" ? endedFrame : primary?.elapsedMusicalFrames ?? 0;
      let stolenVoices = retiredSteals + (primary?.stolenVoices ?? 0) + (outgoing?.stolenVoices ?? 0);
      for (const effect of effects) stolenVoices += effect.stolenVoices;
      return {
        status, frame, musicalFrames: nominalFrames, sampleRate, looping: loopEnabled,
        entry: position?.entry, row: position?.row,
        scene: primary?.scene, pendingScene: primary?.pendingScene, bridge: primary?.bridge,
        cue: primary?.cue, pendingCue: primary?.pendingCue,
        pattern: position?.pattern ?? (frame === 0 ? song?.sequence[0] : undefined),
        activeSfx: effects.length, crossfading: outgoing !== undefined, stolenVoices,
        pendingCrossfade: scheduled !== undefined,
      };
    },
    load(next: ResolvedSong): void {
      checkAlive();
      const renderer = start(next);
      retirePrimary();
      retireOutgoing();
      song = next;
      primary = renderer;
      nominalFrames = renderer.musicalFrames;
      loopEnabled = false;
      transition = undefined;
      transport.set(1, 0);
      status = "ready";
    },
    play(): void {
      checkAlive();
      if (!song) throw new Error("Load a song before playing it.");
      const resume = status === "paused" || transition !== undefined;
      primary ??= start(song);
      primary.setLoop(loopEnabled);
      transition = undefined;
      transport.set(1, resume ? rampFrames : 0);
      status = "playing";
    },
    pause(): void {
      checkAlive();
      if (status !== "playing") return;
      transition = "paused";
      transport.set(0, rampFrames);
    },
    stop(): void {
      checkAlive();
      scheduled = undefined;
      if (!song) return;
      transition = "stopped";
      if (status === "playing") transport.set(0, rampFrames);
      else finishTransition();
    },
    setGain(gain: number): void {
      checkAlive();
      master.set(gainValue(gain), status === "playing" || effects.length ? rampFrames : 0);
    },
    setMusicGain(gain: number): void {
      checkAlive();
      musicGain.set(gainValue(gain), status === "playing" ? rampFrames : 0);
    },
    setSfxGain(gain: number): void {
      checkAlive();
      sfxGain.set(gainValue(gain), effects.length ? rampFrames : 0);
    },
    setLoop(enabled: boolean): void {
      checkAlive();
      if (typeof enabled !== "boolean") throw new TypeError("Loop must be a boolean.");
      loopEnabled = enabled && song?.loop !== undefined;
      primary?.setLoop(loopEnabled);
      if (!loopEnabled) outgoing?.setLoop(false);
    },
    setTrackGain(track: string, gain: number, seconds = 0.005): void {
      active().setTrackGain(track, gain, seconds);
    },
    setLayerGain(layer: string, gain: number, seconds = 0.005): void {
      active().setLayerGain(layer, gain, seconds);
    },
    setSolo(layer: string | null): void {
      active().setSolo(layer);
    },
    setScene(id: string): void {
      active().setScene(id);
    },
    playCue(pattern: string, at?: TransitionGrid, mode?: CueMode): void {
      active().playCue(pattern, at, mode);
    },
    crossfade(next: ResolvedSong, seconds: number, at?: TransitionGrid): void {
      checkAlive();
      const frames = fadeFrames(seconds, sampleRate);
      if (outgoing || scheduled) throw new RangeError("Wait for the current crossfade to finish.");
      if (at !== undefined) checkGrid(at);
      if (at && status === "playing" && primary) {
        const frame = primary.nextBoundaryFrame(at);
        if (frame > (primary.musicalEndFrame ?? Infinity)) throw new RangeError("No matching grid before the song ends.");
        if (frame > primary.frame) {
          scheduled = { frame, song: next, renderer: start(next), frames };
          return;
        }
      }
      switchSong(next, start(next), frames);
    },
    playSfx(effect: ResolvedSong, { tailSeconds = defaultTailSeconds }: SfxOptions = {}): void {
      checkAlive();
      checkTailSeconds(tailSeconds);
      if (effects.length >= maxSfxSessions) throw new RangeError("Four sound effects are already playing.");
      const tailFrames = Math.round(tailSeconds * sampleRate);
      effects.push(createRuntimeSongRenderer(effect, { sampleRate, maxVoices: sfxVoices, tailFrames }));
    },
    dispose(): void {
      if (status === "disposed") return;
      retirePrimary();
      retireOutgoing();
      effects.length = 0;
      transition = undefined;
      song = undefined;
      nominalFrames = 0;
      loopEnabled = false;
      status = "disposed";
    },
    render(left: Float32Array, right: Float32Array): void {
      checkRenderBuffers(left, right);
      if (status !== "playing" && effects.length === 0 && !master.remaining && !sfxGain.remaining) {
        left.fill(0);
        right.fill(0);
        return;
      }
      for (let index = 0; index < left.length; index++) {
        let musicLeft = 0;
        let musicRight = 0;
        if (status === "playing" && primary) {
          if (scheduled && (primary.frame >= scheduled.frame ||
              primary.frame >= (primary.musicalEndFrame ?? Infinity))) {
            switchSong(scheduled.song, scheduled.renderer, scheduled.frames);
          }
          primary.advance();
          if (onMarker && primary.marker && song) {
            const id = primary.marker;
            const { entry, row } = song.markers![id];
            onMarker({ id, entry, row, frame: primary.frame - 1 });
          }
          musicLeft = primary.stereo[0];
          musicRight = primary.stereo[1];
          if (outgoing) {
            outgoing.advance();
            const phase = (1 - remainingFade / fadeDuration) * Math.PI / 2;
            const incomingGain = Math.sin(phase);
            const outgoingGain = Math.cos(phase);
            musicLeft = musicLeft * incomingGain + outgoing.stereo[0] * outgoingGain;
            musicRight = musicRight * incomingGain + outgoing.stereo[1] * outgoingGain;
            if (--remainingFade === 0) retireOutgoing();
          }
          const gain = transport.advance() * musicGain.advance();
          musicLeft *= gain;
          musicRight *= gain;
          if (transition && transport.remaining === 0) finishTransition();
          else if (primary.finished && !outgoing) {
            endedFrame = primary.elapsedMusicalFrames;
            retirePrimary();
            status = "ended";
            transition = undefined;
          }
        }
        let effectLeft = 0;
        let effectRight = 0;
        let continuing = 0;
        for (let effectIndex = 0; effectIndex < effects.length; effectIndex++) {
          const effect = effects[effectIndex];
          effect.advance();
          effectLeft += effect.stereo[0];
          effectRight += effect.stereo[1];
          if (effect.finished) retiredSteals += effect.stolenVoices;
          else {
            if (continuing !== effectIndex) effects[continuing] = effect;
            continuing++;
          }
        }
        if (effects.length !== continuing) effects.length = continuing;
        const outputGain = master.advance();
        const effectsGain = sfxGain.advance();
        left[index] = (musicLeft + effectLeft * effectsGain) * outputGain;
        right[index] = (musicRight + effectRight * effectsGain) * outputGain;
      }
    },
  };
  return { mixer, changedSince };
}
