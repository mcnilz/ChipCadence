import { createAudioMixer } from "../audio-mixer.js";
import type { MarkerEvent } from "../audio-mixer.js";
import { PROCESSOR_NAME, readCommand, validatedSong } from "./protocol.js";
import type { PlayerState, ProcessorMessage } from "./protocol.js";

declare const sampleRate: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const stateInterval = Math.max(1, Math.round(sampleRate / 20));

function forDevice(sample: number): number {
  return Number.isFinite(sample) ? Math.min(1, Math.max(-1, sample)) : 0;
}

class ChipCadenceProcessor extends AudioWorkletProcessor {
  private readonly markers: MarkerEvent[] = [];
  private readonly mixer = createAudioMixer({ sampleRate, onMarker: (event) => this.markers.push(event) });
  private revision = 0;
  private framesSinceState = 0;
  private previousState?: PlayerState;
  private pendingCrossfade?: number;
  private disposed = false;
  private stoppedOnError = false;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => this.command(data);
    this.port.onmessageerror = () => this.diagnostic("WORKLET_COMMAND_INVALID", "Could not read the playback command.");
  }

  private post(message: ProcessorMessage): void {
    this.port.postMessage(message);
  }

  private state(state: PlayerState = this.mixer.state): void {
    this.framesSinceState = 0;
    this.previousState = state;
    this.post({ type: "state", revision: this.revision, state });
  }

  private diagnostic(code: string, message: string): void {
    this.post({ type: "diagnostic", revision: this.revision, diagnostic: { severity: "error", code, message } });
  }

  private finishCrossfade(error?: string): void {
    const request = this.pendingCrossfade;
    if (request === undefined) return;
    this.pendingCrossfade = undefined;
    this.post(error === undefined
      ? { type: "crossfade", revision: this.revision, request }
      : { type: "crossfade", revision: this.revision, request, error });
  }

  private command(payload: unknown): void {
    if (this.disposed) return;
    const command = readCommand(payload);
    if (!command) {
      this.diagnostic("WORKLET_COMMAND_INVALID", "Invalid playback command.");
      return;
    }

    if (command.type === "load") {
      if (command.revision <= this.revision) {
        this.diagnostic("WORKLET_COMMAND_STALE", "Ignored a load command for an earlier revision.");
        return;
      }
    } else if ("revision" in command && command.revision !== this.revision) {
      this.diagnostic("WORKLET_COMMAND_STALE", "Ignored a command for an earlier song.");
      return;
    }

    try {
      switch (command.type) {
        case "dispose":
          this.mixer.dispose();
          this.pendingCrossfade = undefined;
          this.disposed = true;
          return;
        case "load":
          this.mixer.load(validatedSong(command.song));
          this.pendingCrossfade = undefined;
          this.revision = command.revision;
          this.stoppedOnError = false;
          break;
        case "play": this.mixer.play(); break;
        case "pause": this.mixer.pause(); break;
        case "stop":
          this.mixer.stop();
          this.finishCrossfade("Playback was stopped before the crossfade started.");
          break;
        case "gain": this.mixer.setGain(command.gain); break;
        case "musicGain": this.mixer.setMusicGain(command.gain); break;
        case "sfxGain": this.mixer.setSfxGain(command.gain); break;
        case "loop": this.mixer.setLoop(command.enabled); break;
        case "trackGain": this.mixer.setTrackGain(command.id, command.gain, command.seconds); break;
        case "layerGain": this.mixer.setLayerGain(command.id, command.gain, command.seconds); break;
        case "solo": this.mixer.setSolo(command.layer); break;
        case "scene": this.mixer.setScene(command.id); break;
        case "cue": this.mixer.playCue(command.pattern, command.at, command.mode); break;
        case "crossfade":
          this.mixer.crossfade(validatedSong(command.song), command.seconds, command.at);
          this.stoppedOnError = false;
          this.pendingCrossfade = command.request;
          if (!this.mixer.state.pendingCrossfade) this.finishCrossfade();
          break;
        case "playSfx": this.mixer.playSfx(validatedSong(command.song), { tailSeconds: command.tailSeconds }); break;
      }
      this.state();
    } catch (error) {
      const message = error instanceof Error ? error.message : "The audio processor could not apply the command.";
      if (command.type === "crossfade") {
        this.post({ type: "crossfade", revision: this.revision, request: command.request, error: message });
      } else {
        this.diagnostic(command.type === "load" ? "WORKLET_LOAD_FAILED" : "WORKLET_COMMAND_FAILED", message);
      }
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.disposed) return false;
    const output = outputs[0];
    if (!output) return true;
    const [left, right] = output;
    if (!left || !right || this.stoppedOnError) {
      for (const channel of output) channel.fill(0);
      return true;
    }

    try {
      this.mixer.render(left, right);
    } catch (error) {
      left.fill(0);
      right.fill(0);
      this.markers.length = 0;
      this.stoppedOnError = true;
      const message = error instanceof Error ? error.message : "The audio processor could not continue.";
      this.finishCrossfade(message);
      this.diagnostic("WORKLET_RENDER_FAILED", message);
      this.state({ ...this.mixer.state, status: "error" });
      return true;
    }
    for (let index = 0; index < left.length; index++) {
      left[index] = forDevice(left[index]);
      right[index] = forDevice(right[index]);
    }

    const state = this.mixer.state;
    if (!state.pendingCrossfade) this.finishCrossfade();
    for (const event of this.markers) this.post({ type: "marker", revision: this.revision, event });
    this.markers.length = 0;
    const previous = this.previousState;
    if (state.status === "playing" || state.activeSfx > 0) this.framesSinceState += left.length;
    if (state.status !== previous?.status || state.activeSfx !== previous.activeSfx ||
        state.crossfading !== previous.crossfading || state.pendingCrossfade !== previous.pendingCrossfade ||
        state.scene !== previous.scene || state.pendingScene !== previous.pendingScene ||
        state.cue !== previous.cue || state.pendingCue !== previous.pendingCue || state.bridge !== previous.bridge ||
        this.framesSinceState >= stateInterval) this.state(state);
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, ChipCadenceProcessor);
