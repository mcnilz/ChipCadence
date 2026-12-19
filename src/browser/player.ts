import type { ResolvedSong } from "../format/model.js";
import { validateResolvedSong } from "../format/validate.js";
import type { Diagnostic } from "../format/yaml.js";
import { PROCESSOR_NAME, isGain, readMessage } from "./protocol.js";
import type { PlayerCommand, PlayerState } from "./protocol.js";

export type { PlayerState, PlayerStatus } from "./protocol.js";

export interface PlayerOptions {
  readonly workletUrl?: string | URL;
  readonly context?: AudioContext;
  readonly onState?: (state: PlayerState) => void;
  readonly onDiagnostic?: (diagnostic: Diagnostic) => void;
}

export interface BrowserPlayer {
  readonly state: PlayerState;
  load(song: ResolvedSong): void;
  /** Call directly from a user gesture to allow audio initialization. */
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  setGain(gain: number): void;
  dispose(): Promise<void>;
}

const defaultWorkletUrl = new URL("./worklet.js", import.meta.url);

class Player implements BrowserPlayer {
  private context?: AudioContext;
  private node?: AudioWorkletNode;
  private initializing?: Promise<AudioWorkletNode | undefined>;
  private song?: ResolvedSong;
  private gain = 1;
  private revision = 0;
  private playRequest = 0;
  private snapshot: PlayerState;

  constructor(private readonly options: PlayerOptions) {
    this.context = options.context;
    this.snapshot = Object.freeze({ status: "idle", frame: 0, musicalFrames: 0, sampleRate: this.context?.sampleRate ?? 0 });
  }

  get state(): PlayerState {
    return this.snapshot;
  }

  private update(state: PlayerState): void {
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
        else this.options.onDiagnostic?.(message.diagnostic);
      };
      node.port.onmessageerror = () => this.diagnostic("WORKLET_MESSAGE_INVALID", "Could not read the audio processor message.");
      node.onprocessorerror = () => {
        if (this.node !== node || this.snapshot.status === "disposed") return;
        this.node = undefined;
        this.initializing = undefined;
        node.disconnect();
        node.port.close();
        this.diagnostic("WORKLET_PROCESSOR_ERROR", "The audio processor stopped unexpectedly.");
        this.update({ ...this.snapshot, status: "error" });
      };
      try {
        node.connect(context.destination);
        this.post({ type: "gain", gain: this.gain }, node);
        if (this.song) this.post({ type: "load", revision: this.revision, song: this.song }, node);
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

  load(song: ResolvedSong): void {
    this.checkState();
    const checked = validateResolvedSong(song);
    if (!checked.ok) {
      const { path, message } = checked.diagnostics[0];
      throw new TypeError(path ? `${path}: ${message}` : message);
    }
    const revision = this.revision + 1;
    this.post({ type: "load", revision, song: checked.value });
    this.playRequest++;
    this.revision = revision;
    this.song = checked.value;
    this.update({
      status: "ready", frame: 0, musicalFrames: 0, sampleRate: this.context?.sampleRate ?? 0, pattern: song.sequence[0],
    });
  }

  async play(): Promise<void> {
    this.checkState();
    if (!this.song) throw new Error("Load a song before playing it.");
    const request = ++this.playRequest;
    try {
      const context = this.getContext();
      if (context.state === "closed") throw new Error("The audio context is closed.");
      const nodeReady = this.prepare(context);
      const resume = context.state === "running" ? Promise.resolve() : context.resume();
      const [node] = await Promise.all([nodeReady, resume]);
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
    if (this.song) this.post({ type: "pause", revision: this.revision });
  }

  stop(): void {
    this.checkState();
    this.playRequest++;
    if (!this.song) return;
    if (this.node) this.post({ type: "stop", revision: this.revision });
    else this.update({ ...this.snapshot, status: "stopped", frame: 0, pattern: this.song.sequence[0] });
  }

  setGain(gain: number): void {
    this.checkState();
    if (!isGain(gain)) throw new RangeError("Gain must be a finite number from 0 to 1.");
    this.gain = gain;
    this.post({ type: "gain", gain });
  }

  async dispose(): Promise<void> {
    if (this.snapshot.status === "disposed") return;
    this.playRequest++;
    const { node, context } = this;
    this.node = undefined;
    this.song = undefined;
    if (node) {
      this.post({ type: "dispose" }, node);
      node.disconnect();
      node.port.close();
    }
    this.update({ status: "disposed", frame: 0, musicalFrames: 0, sampleRate: this.snapshot.sampleRate });
    this.context = undefined;
    if (!this.options.context && context && context.state !== "closed") await context.close();
  }
}

export function createPlayer(options: PlayerOptions = {}): BrowserPlayer {
  return new Player(options);
}
