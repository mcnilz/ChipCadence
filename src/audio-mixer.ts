import { fadeFrames, GainRamp, gainValue } from "./dsp/gain.js";
import { checkRenderBuffers } from "./dsp/limits.js";
import type { ResolvedSong } from "./format/model.js";
import { createRuntimeSongRenderer } from "./song-renderer.js";

type MusicStatus = "idle" | "ready" | "playing" | "paused" | "stopped" | "ended" | "disposed";
type Renderer = ReturnType<typeof createRuntimeSongRenderer>;

const maxSfxSessions = 4;
const musicVoices = 32;
const sfxVoices = 8;

export interface AudioMixerOptions {
  readonly sampleRate: number;
}

export interface AudioMixerState {
  readonly status: MusicStatus;
  readonly frame: number;
  readonly musicalFrames: number;
  readonly sampleRate: number;
  readonly pattern?: string;
  readonly looping: boolean;
  readonly activeSfx: number;
  readonly crossfading: boolean;
  readonly stolenVoices: number;
}

export function createAudioMixer({ sampleRate }: AudioMixerOptions) {
  if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new RangeError("sampleRate must be an integer from 8000 to 192000.");
  }
  const rampFrames = fadeFrames(0, sampleRate);
  const tailFrames = Math.round(2 * sampleRate);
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
    return createRuntimeSongRenderer(next, { sampleRate, maxVoices: musicVoices, tailFrames });
  }

  function active(): Renderer {
    checkAlive();
    if (!song) throw new Error("Load a song to adjust its track or layer mix.");
    primary ??= start(song);
    return primary;
  }

  return {
    get state(): AudioMixerState {
      const position = primary?.position;
      const frame = status === "ended" ? endedFrame : primary?.elapsedMusicalFrames ?? 0;
      let stolenVoices = retiredSteals + (primary?.stolenVoices ?? 0) + (outgoing?.stolenVoices ?? 0);
      for (const effect of effects) stolenVoices += effect.stolenVoices;
      return {
        status, frame, musicalFrames: nominalFrames, sampleRate, looping: loopEnabled,
        pattern: position?.pattern ?? (frame === 0 ? song?.sequence[0] : undefined),
        activeSfx: effects.length, crossfading: outgoing !== undefined, stolenVoices,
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
    crossfade(next: ResolvedSong, seconds: number): void {
      checkAlive();
      const frames = fadeFrames(seconds, sampleRate);
      if (outgoing) throw new RangeError("Wait for the current crossfade to finish.");
      const renderer = start(next);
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
      transition = undefined;
      transport.set(1, status === "paused" ? rampFrames : 0);
      status = "playing";
    },
    playSfx(effect: ResolvedSong): void {
      checkAlive();
      if (effects.length >= maxSfxSessions) throw new RangeError("Four sound effects are already playing.");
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
      for (let index = 0; index < left.length; index++) {
        let musicLeft = 0;
        let musicRight = 0;
        if (status === "playing" && primary) {
          primary.advance();
          musicLeft = primary.left;
          musicRight = primary.right;
          if (outgoing) {
            outgoing.advance();
            const phase = (1 - remainingFade / fadeDuration) * Math.PI / 2;
            const incomingGain = Math.sin(phase);
            const outgoingGain = Math.cos(phase);
            musicLeft = musicLeft * incomingGain + outgoing.left * outgoingGain;
            musicRight = musicRight * incomingGain + outgoing.right * outgoingGain;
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
          effectLeft += effect.left;
          effectRight += effect.right;
          if (effect.finished) retiredSteals += effect.stolenVoices;
          else effects[continuing++] = effect;
        }
        effects.length = continuing;
        const outputGain = master.advance();
        const effectsGain = sfxGain.advance();
        left[index] = (musicLeft + effectLeft * effectsGain) * outputGain;
        right[index] = (musicRight + effectRight * effectsGain) * outputGain;
      }
    },
  };
}
