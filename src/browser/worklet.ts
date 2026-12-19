import type { ResolvedSong } from "../format/model.js";
import { validateResolvedSong } from "../format/validate.js";
import { createSongRenderer } from "../song-renderer.js";
import { PROCESSOR_NAME, readCommand } from "./protocol.js";
import type { PlayerStatus, ProcessorMessage } from "./protocol.js";

declare const sampleRate: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const transitionFrames = Math.max(1, Math.round(sampleRate * 0.005));
const stateInterval = Math.max(1, Math.round(sampleRate / 20));
const tailFrames = Math.round(sampleRate * 2);

class Ramp {
  value = 1;
  private target = 1;
  remaining = 0;
  private step = 0;

  set(target: number, frames: number): void {
    if (frames === 0) {
      this.value = this.target = target;
      this.remaining = 0;
    } else if (target !== this.target) {
      this.target = target;
      this.remaining = frames;
      this.step = (target - this.value) / frames;
    }
  }

  advance(): number {
    if (this.remaining > 0) this.value = --this.remaining === 0 ? this.target : this.value + this.step;
    return this.value;
  }
}

function forDevice(sample: number): number {
  return Number.isFinite(sample) ? Math.min(1, Math.max(-1, sample)) : 0;
}

class ChipCadenceProcessor extends AudioWorkletProcessor {
  private status: PlayerStatus = "idle";
  private revision = 0;
  private song?: ResolvedSong;
  private renderer?: ReturnType<typeof createSongRenderer>;
  private musicalFrames = 0;
  private nextStateFrame = stateInterval;
  private transition?: "paused" | "stopped";
  private readonly master = new Ramp();
  private readonly transport = new Ramp();

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<unknown>) => this.command(data);
    this.port.onmessageerror = () => this.diagnostic("WORKLET_COMMAND_INVALID", "Could not read the playback command.");
  }

  private post(message: ProcessorMessage): void {
    this.port.postMessage(message);
  }

  private state(): void {
    const frame = this.status === "ended" ? this.musicalFrames : Math.min(this.renderer?.frame ?? 0, this.musicalFrames);
    const pattern = this.renderer?.position?.pattern ?? (frame === 0 ? this.song?.sequence[0] : undefined);
    this.post({
      type: "state", revision: this.revision,
      state: { status: this.status, frame, musicalFrames: this.musicalFrames, sampleRate, pattern },
    });
  }

  private diagnostic(code: string, message: string): void {
    this.post({ type: "diagnostic", revision: this.revision, diagnostic: { severity: "error", code, message } });
  }

  private fail(code: string, error: unknown): void {
    this.renderer = undefined;
    this.transition = undefined;
    this.status = "error";
    this.diagnostic(code, error instanceof Error ? error.message : "The audio processor could not continue.");
    this.state();
  }

  private resetRenderer(): void {
    if (!this.song) return;
    this.renderer = createSongRenderer(this.song, { sampleRate });
    this.musicalFrames = this.renderer.musicalFrames;
    this.nextStateFrame = stateInterval;
  }

  private finishTransition(): void {
    if (!this.transition) return;
    this.status = this.transition;
    if (this.transition === "stopped") this.renderer = undefined;
    this.transition = undefined;
    this.state();
  }

  private command(payload: unknown): void {
    if (this.status === "disposed") return;
    const command = readCommand(payload);
    if (!command) {
      this.diagnostic("WORKLET_COMMAND_INVALID", "Invalid playback command.");
      return;
    }
    if (command.type === "dispose") {
      this.song = undefined;
      this.renderer = undefined;
      this.status = "disposed";
      return;
    }
    if (command.type === "gain") {
      this.master.set(command.gain, this.status === "playing" ? transitionFrames : 0);
      return;
    }
    if (command.type === "load") {
      if (command.revision <= this.revision) {
        this.diagnostic("WORKLET_COMMAND_STALE", "Ignored a load command for an earlier revision.");
        return;
      }
      try {
        const checked = validateResolvedSong(command.song);
        if (!checked.ok) throw new TypeError(checked.diagnostics[0].message);
        const renderer = createSongRenderer(checked.value, { sampleRate });
        this.revision = command.revision;
        this.song = checked.value;
        this.renderer = renderer;
        this.musicalFrames = renderer.musicalFrames;
        this.nextStateFrame = stateInterval;
        this.transition = undefined;
        this.transport.set(1, 0);
        this.status = "ready";
        this.state();
      } catch (error) {
        this.diagnostic("WORKLET_LOAD_FAILED", error instanceof Error ? error.message : "Could not load the song.");
      }
      return;
    }
    if (command.revision !== this.revision || !this.song) {
      this.diagnostic("WORKLET_COMMAND_STALE", "Ignored a playback command for an unloaded or earlier song.");
      return;
    }

    switch (command.type) {
      case "play": {
        const resume = this.status === "paused" || this.transition !== undefined;
        this.transition = undefined;
        try {
          if (!this.renderer) this.resetRenderer();
          this.transport.set(1, resume ? transitionFrames : 0);
          this.status = "playing";
          this.state();
        } catch (error) {
          this.fail("WORKLET_PLAY_FAILED", error);
        }
        break;
      }
      case "pause":
        if (this.status === "playing") {
          this.transition = "paused";
          this.transport.set(0, transitionFrames);
        }
        break;
      case "stop":
        this.transition = "stopped";
        if (this.status === "playing") this.transport.set(0, transitionFrames);
        else this.finishTransition();
        break;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.status === "disposed") return false;
    const output = outputs[0];
    if (!output) return true;
    const [left, right] = output;
    if (!left || !right || !this.renderer || this.status !== "playing") {
      for (const channel of output) channel.fill(0);
      return true;
    }

    const remaining = this.musicalFrames + tailFrames - this.renderer.frame;
    const untilTransition = this.transition === undefined ? left.length : this.transport.remaining;
    const frames = Math.min(left.length, remaining, untilTransition);
    try {
      if (frames === left.length) this.renderer.render(left, right);
      else if (frames > 0) this.renderer.render(left.subarray(0, frames), right.subarray(0, frames));
    } catch (error) {
      left.fill(0);
      right.fill(0);
      this.fail("WORKLET_RENDER_FAILED", error);
      return true;
    }

    for (let index = 0; index < frames; index++) {
      const gain = this.transport.advance() * this.master.advance();
      left[index] = forDevice(left[index] * gain);
      right[index] = forDevice(right[index] * gain);
    }
    left.fill(0, frames);
    right.fill(0, frames);

    if (this.transition !== undefined && this.transport.remaining === 0) this.finishTransition();
    else if (frames === remaining) {
      this.renderer = undefined;
      this.transition = undefined;
      this.status = "ended";
      this.state();
    } else if (this.renderer.frame >= this.nextStateFrame) {
      this.nextStateFrame = this.renderer.frame + stateInterval;
      this.state();
    }
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, ChipCadenceProcessor);
