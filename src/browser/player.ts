import type { MarkerEvent, SfxOptions } from "../audio-mixer.js";
import { checkTailSeconds, defaultTailSeconds } from "../dsp/limits.js";
import type { ResolvedSong, TransitionGrid } from "../format/model.js";
import type { Diagnostic } from "../format/yaml.js";
import type { CueMode } from "../tracker.js";
import { PROCESSOR_NAME, isCueMode, isFadeDuration, isGain, isTransitionGrid, readMessage, validatedSong } from "./protocol.js";
import type { PlayerCommand, PlayerState } from "./protocol.js";

export type { PlayerState, PlayerStatus } from "./protocol.js";

export interface PlayerOptions {
  readonly workletUrl?: string | URL;
  readonly context?: AudioContext;
  readonly onState?: (state: PlayerState) => void;
  readonly onDiagnostic?: (diagnostic: Diagnostic) => void;
  readonly onMarker?: (event: MarkerEvent) => void;
}

export interface BrowserPlayer {
  readonly state: PlayerState;
  load(song: ResolvedSong): void;
  /** Call directly from a user gesture to allow audio initialization. */
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  setGain(gain: number): void;
  setMusicGain(gain: number): void;
  setSfxGain(gain: number): void;
  setLoop(enabled: boolean): void;
  setTrackGain(track: string, gain: number, seconds?: number): void;
  setLayerGain(layer: string, gain: number, seconds?: number): void;
  setSolo(layer: string | null): void;
  setScene(id: string): void;
  playCue(pattern: string, at?: TransitionGrid, mode?: CueMode): void;
  crossfade(song: ResolvedSong, seconds: number, at?: TransitionGrid): Promise<void>;
  playSfx(song: ResolvedSong, options?: SfxOptions): Promise<void>;
  dispose(): Promise<void>;
}

const defaultWorkletUrl = new URL("./worklet.js", import.meta.url);

interface MixGain {
  readonly gain: number;
  readonly seconds: number;
}

interface CrossfadeRequest {
  readonly request: number;
  readonly song: ResolvedSong;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  posted: boolean;
}

function checkGain(gain: number): void {
  if (!isGain(gain)) throw new RangeError("Gain must be a finite number from 0 to 1.");
}

function checkDuration(seconds: number): void {
  if (!isFadeDuration(seconds)) throw new RangeError("Fade duration must be from 0 to 30 seconds.");
}

class Player implements BrowserPlayer {
  private context?: AudioContext;
  private node?: AudioWorkletNode;
  private initializing?: Promise<AudioWorkletNode | undefined>;
  private song?: ResolvedSong;
  private gain = 1;
  private musicGain = 1;
  private sfxGain = 1;
  private looping = false;
  private readonly trackGains = new Map<string, MixGain>();
  private readonly layerGains = new Map<string, MixGain>();
  private solo: string | null = null;
  private scene?: string;
  private revision = 0;
  private playRequest = 0;
  private crossfadeRequest = 0;
  private pendingCrossfade?: CrossfadeRequest;
  private snapshot: PlayerState;

  constructor(private readonly options: PlayerOptions) {
    this.context = options.context;
    this.snapshot = Object.freeze({
      status: "idle", frame: 0, musicalFrames: 0, sampleRate: this.context?.sampleRate ?? 0,
      looping: false, crossfading: false, activeSfx: 0, stolenVoices: 0,
    });
  }

  get state(): PlayerState {
    return this.snapshot;
  }

  private update(state: PlayerState): void {
    if (state.status === "ended" && this.snapshot.status !== "ended") {
      this.clearTrackMix();
      this.scene = undefined;
    }
    this.snapshot = Object.freeze(state);
    this.options.onState?.(this.snapshot);
  }

  private checkState(): void {
    if (this.snapshot.status === "disposed") throw new Error("The audio player has been disposed.");
  }

  private diagnostic(code: string, message: string): void {
    this.options.onDiagnostic?.({ severity: "error", code, message });
  }

  private post(command: PlayerCommand, node = this.node): void {
    node?.port.postMessage(command);
  }

  private clearTrackMix(): void {
    this.trackGains.clear();
    this.layerGains.clear();
    this.solo = null;
  }

  private cancelCrossfade(error: unknown): void {
    const request = this.pendingCrossfade;
    this.pendingCrossfade = undefined;
    request?.reject(error);
  }

  private getContext(): AudioContext {
    if (this.context) return this.context;
    if (globalThis.isSecureContext === false) {
      throw new Error("Audio playback requires a secure context such as localhost or HTTPS.");
    }
    if (typeof AudioContext === "undefined") {
      throw new Error("This browser does not support Web Audio.");
    }
    this.context = new AudioContext();
    return this.context;
  }

  private prepare(context: AudioContext): Promise<AudioWorkletNode | undefined> {
    if (this.node) return Promise.resolve(this.node);
    if (this.initializing) return this.initializing;
    if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") {
      throw new Error("AudioWorklet is unavailable. Use a supported browser on localhost or HTTPS.");
    }
    const url = this.options.workletUrl ?? defaultWorkletUrl;
    this.initializing = context.audioWorklet.addModule(String(url)).then(() => {
      if (this.snapshot.status === "disposed") return undefined;
      const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (this.node !== node || this.snapshot.status === "disposed") return;
        const message = readMessage(data);
        if (!message) {
          this.diagnostic("WORKLET_MESSAGE_INVALID", "Received an invalid audio processor message.");
          return;
        }
        if (message.revision !== this.revision) return;
        if (message.type === "state") this.update(message.state);
        else if (message.type === "diagnostic") this.options.onDiagnostic?.(message.diagnostic);
        else if (message.type === "marker") this.options.onMarker?.(message.event);
        else {
          const request = this.pendingCrossfade;
          if (!request || request.request !== message.request) return;
          if (message.error !== undefined) this.cancelCrossfade(new Error(message.error));
          else {
            this.song = request.song;
            this.looping = this.looping && this.song.loop !== undefined;
            this.clearTrackMix();
            this.scene = undefined;
            this.pendingCrossfade = undefined;
            request.resolve();
          }
        }
      };
      node.port.onmessageerror = () => this.diagnostic("WORKLET_MESSAGE_INVALID", "Could not read the audio processor message.");
      node.onprocessorerror = () => {
        if (this.node !== node || this.snapshot.status === "disposed") return;
        this.node = undefined;
        this.initializing = undefined;
        node.disconnect();
        node.port.close();
        this.cancelCrossfade(new Error("The audio processor stopped before accepting the crossfade."));
        this.diagnostic("WORKLET_PROCESSOR_ERROR", "The audio processor stopped unexpectedly.");
        this.update({ ...this.snapshot, status: "error" });
      };
      try {
        node.connect(context.destination);
        this.post({ type: "gain", gain: this.gain }, node);
        this.post({ type: "musicGain", gain: this.musicGain }, node);
        this.post({ type: "sfxGain", gain: this.sfxGain }, node);
        if (this.song) {
          this.post({ type: "load", revision: this.revision, song: this.song }, node);
          if (this.looping) this.post({ type: "loop", revision: this.revision, enabled: true }, node);
          for (const [id, mix] of this.trackGains) this.post({ type: "trackGain", revision: this.revision, id, ...mix }, node);
          for (const [id, mix] of this.layerGains) this.post({ type: "layerGain", revision: this.revision, id, ...mix }, node);
          if (this.solo !== null) this.post({ type: "solo", revision: this.revision, layer: this.solo }, node);
          if (this.scene !== undefined) this.post({ type: "scene", revision: this.revision, id: this.scene }, node);
        }
      } catch (error) {
        node.disconnect();
        node.port.close();
        throw error;
      }
      this.node = node;
      return node;
    }).finally(() => { this.initializing = undefined; });
    return this.initializing;
  }

  private async audioReady(): Promise<AudioWorkletNode | undefined> {
    const context = this.getContext();
    if (context.state === "closed") throw new Error("The audio context is closed.");
    const nodeReady = this.prepare(context);
    const resume = context.state === "running" ? Promise.resolve() : context.resume();
    const [node] = await Promise.all([nodeReady, resume]);
    return node;
  }

  load(song: ResolvedSong): void {
    this.checkState();
    const checked = validatedSong(song);
    const revision = this.revision + 1;
    this.post({ type: "load", revision, song: checked });
    this.playRequest++;
    this.revision = revision;
    this.song = checked;
    this.looping = false;
    this.clearTrackMix();
    this.scene = undefined;
    this.cancelCrossfade(new Error("A different song was loaded before the crossfade completed."));
    this.update({
      status: "ready", frame: 0, musicalFrames: 0, sampleRate: this.context?.sampleRate ?? 0,
      pattern: checked.sequence[0], looping: false, crossfading: false,
      activeSfx: this.snapshot.activeSfx, stolenVoices: this.snapshot.stolenVoices,
    });
  }

  async play(): Promise<void> {
    this.checkState();
    if (!this.song) throw new Error("Load a song before playing it.");
    const request = ++this.playRequest;
    try {
      const node = await this.audioReady();
      if (node && request === this.playRequest) this.post({ type: "play", revision: this.revision }, node);
    } catch (error) {
      if (request !== this.playRequest) return;
      const message = error instanceof Error ? error.message : "Could not initialize browser audio.";
      this.diagnostic("BROWSER_AUDIO_ERROR", message);
      this.update({ ...this.snapshot, status: "error" });
      throw error;
    }
  }

  pause(): void {
    this.checkState();
    this.playRequest++;
    if (this.pendingCrossfade && !this.pendingCrossfade.posted) {
      this.cancelCrossfade(new Error("Playback was paused before the crossfade started."));
    }
    if (this.song) this.post({ type: "pause", revision: this.revision });
  }

  stop(): void {
    this.checkState();
    this.playRequest++;
    if (!this.song) return;
    this.clearTrackMix();
    this.scene = undefined;
    if (this.pendingCrossfade && !this.pendingCrossfade.posted) {
      this.cancelCrossfade(new Error("Playback was stopped before the crossfade started."));
    }
    if (this.node) this.post({ type: "stop", revision: this.revision });
    else this.update({
      status: "stopped", frame: 0, musicalFrames: this.snapshot.musicalFrames, sampleRate: this.snapshot.sampleRate,
      pattern: this.song.sequence[0], looping: this.looping, crossfading: false,
      activeSfx: this.snapshot.activeSfx, stolenVoices: this.snapshot.stolenVoices,
    });
  }

  setGain(gain: number): void {
    this.checkState();
    checkGain(gain);
    this.gain = gain;
    this.post({ type: "gain", gain });
  }

  setMusicGain(gain: number): void {
    this.checkState();
    checkGain(gain);
    this.musicGain = gain;
    this.post({ type: "musicGain", gain });
  }

  setSfxGain(gain: number): void {
    this.checkState();
    checkGain(gain);
    this.sfxGain = gain;
    this.post({ type: "sfxGain", gain });
  }

  setLoop(enabled: boolean): void {
    this.checkState();
    if (typeof enabled !== "boolean") throw new TypeError("Loop must be a boolean.");
    this.looping = enabled && this.song?.loop !== undefined;
    if (this.node) this.post({ type: "loop", revision: this.revision, enabled: this.looping });
    else this.update({ ...this.snapshot, looping: this.looping });
  }

  private checkLayer(layer: string): void {
    if (!this.song || !Object.values(this.song.tracks).some((track) => track.layer === layer)) {
      throw new RangeError(`Unknown layer "${layer}".`);
    }
  }

  setTrackGain(track: string, gain: number, seconds = 0.005): void {
    this.checkState();
    checkGain(gain);
    checkDuration(seconds);
    if (!this.song || !Object.hasOwn(this.song.tracks, track)) throw new RangeError(`Unknown track "${track}".`);
    this.trackGains.set(track, { gain, seconds });
    this.post({ type: "trackGain", revision: this.revision, id: track, gain, seconds });
  }

  setLayerGain(layer: string, gain: number, seconds = 0.005): void {
    this.checkState();
    checkGain(gain);
    checkDuration(seconds);
    this.checkLayer(layer);
    this.layerGains.set(layer, { gain, seconds });
    this.post({ type: "layerGain", revision: this.revision, id: layer, gain, seconds });
  }

  setSolo(layer: string | null): void {
    this.checkState();
    if (layer !== null) this.checkLayer(layer);
    this.solo = layer;
    if (this.song) this.post({ type: "solo", revision: this.revision, layer });
  }

  setScene(id: string): void {
    this.checkState();
    if (typeof id !== "string" || !this.song?.scenes || !Object.hasOwn(this.song.scenes, id)) {
      throw new RangeError(`Unknown scene "${id}".`);
    }
    this.scene = id;
    this.post({ type: "scene", revision: this.revision, id });
  }

  playCue(pattern: string, at: TransitionGrid = "beat", mode: CueMode = "insert"): void {
    this.checkState();
    if (typeof pattern !== "string" || !this.song || !Object.hasOwn(this.song.patterns, pattern)) {
      throw new RangeError(`Unknown pattern "${pattern}".`);
    }
    if (!isTransitionGrid(at)) throw new RangeError("Cue grid must be beat, bar or pattern.");
    if (!isCueMode(mode)) throw new RangeError("Cue mode must be insert or overlay.");
    if (!this.node) throw new Error("Start playback before requesting a cue.");
    this.post({ type: "cue", revision: this.revision, pattern, at, mode });
  }

  async crossfade(song: ResolvedSong, seconds: number, at?: TransitionGrid): Promise<void> {
    this.checkState();
    checkDuration(seconds);
    if (at !== undefined && !isTransitionGrid(at)) throw new RangeError("Crossfade grid must be beat, bar or pattern.");
    if (this.pendingCrossfade || this.snapshot.crossfading) throw new RangeError("Wait for the current crossfade to finish.");
    if (!this.song) {
      this.load(song);
      return this.play();
    }
    const next = validatedSong(song);
    const request = ++this.crossfadeRequest;
    return new Promise((resolve, reject) => {
      const pending = { request, song: next, resolve, reject, posted: false };
      this.pendingCrossfade = pending;
      void this.audioReady().then((node) => {
        if (this.pendingCrossfade !== pending) return;
        if (!node) throw new Error("Could not start the audio processor.");
        this.post({ type: "crossfade", revision: this.revision, request, song: next, seconds,
          ...(at === undefined ? {} : { at }) }, node);
        pending.posted = true;
      }).catch((error: unknown) => {
        if (this.pendingCrossfade === pending) this.cancelCrossfade(error);
      });
    });
  }

  async playSfx(song: ResolvedSong, { tailSeconds = defaultTailSeconds }: SfxOptions = {}): Promise<void> {
    this.checkState();
    checkTailSeconds(tailSeconds);
    const effect = validatedSong(song);
    const node = this.node && this.context?.state === "running" ? this.node : await this.audioReady();
    if (node && this.snapshot.status !== "disposed") this.post({ type: "playSfx", song: effect, tailSeconds }, node);
  }

  async dispose(): Promise<void> {
    if (this.snapshot.status === "disposed") return;
    this.playRequest++;
    const { node, context } = this;
    this.node = undefined;
    this.song = undefined;
    this.clearTrackMix();
    this.scene = undefined;
    this.cancelCrossfade(new Error("The audio player has been disposed."));
    if (node) {
      this.post({ type: "dispose" }, node);
      node.disconnect();
      node.port.close();
    }
    this.update({
      status: "disposed", frame: 0, musicalFrames: 0, sampleRate: this.snapshot.sampleRate,
      looping: false, crossfading: false, activeSfx: 0, stolenVoices: this.snapshot.stolenVoices,
    });
    this.context = undefined;
    if (!this.options.context && context && context.state !== "closed") await context.close();
  }
}

export function createPlayer(options: PlayerOptions = {}): BrowserPlayer {
  return new Player(options);
}
