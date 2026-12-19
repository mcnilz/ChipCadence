import type { Diagnostic } from "../format/yaml.js";

export type PlayerStatus = "idle" | "ready" | "playing" | "paused" | "stopped" | "ended" | "error" | "disposed";

export interface PlayerState {
  readonly status: PlayerStatus;
  readonly frame: number;
  readonly musicalFrames: number;
  readonly sampleRate: number;
  readonly pattern?: string;
}

export const PROCESSOR_NAME = "chipcadence-player";

export type PlayerCommand =
  | { readonly type: "load"; readonly revision: number; readonly song: unknown }
  | { readonly type: "play" | "pause" | "stop"; readonly revision: number }
  | { readonly type: "gain"; readonly gain: number }
  | { readonly type: "dispose" };

export type ProcessorMessage =
  | { readonly type: "state"; readonly revision: number; readonly state: PlayerState }
  | { readonly type: "diagnostic"; readonly revision: number; readonly diagnostic: Diagnostic };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isGain(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isUnsignedInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function readCommand(value: unknown): PlayerCommand | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.type) {
    case "load":
      if (isUnsignedInteger(value.revision) && isRecord(value.song)) {
        return { type: value.type, revision: value.revision, song: value.song };
      }
      break;
    case "play":
    case "pause":
    case "stop":
      if (isUnsignedInteger(value.revision)) return { type: value.type, revision: value.revision };
      break;
    case "gain":
      if (isGain(value.gain)) return { type: value.type, gain: value.gain };
      break;
    case "dispose":
      return { type: value.type };
  }
  return undefined;
}

function isStatus(value: unknown): value is PlayerStatus {
  return value === "idle" || value === "ready" || value === "playing" || value === "paused" ||
    value === "stopped" || value === "ended" || value === "error" || value === "disposed";
}

export function readMessage(value: unknown): ProcessorMessage | undefined {
  if (!isRecord(value) || !isUnsignedInteger(value.revision)) return undefined;
  if (value.type === "state" && isRecord(value.state)) {
    const { status, frame, musicalFrames, sampleRate, pattern } = value.state;
    if (isStatus(status) && isUnsignedInteger(frame) && isUnsignedInteger(musicalFrames) &&
        isUnsignedInteger(sampleRate) && (pattern === undefined || typeof pattern === "string")) {
      return { type: value.type, revision: value.revision, state: { status, frame, musicalFrames, sampleRate, pattern } };
    }
  }
  if (value.type === "diagnostic" && isRecord(value.diagnostic)) {
    const { severity, code, message } = value.diagnostic;
    if (severity === "error" && typeof code === "string" && typeof message === "string") {
      return { type: value.type, revision: value.revision, diagnostic: { severity, code, message } };
    }
  }
  return undefined;
}
