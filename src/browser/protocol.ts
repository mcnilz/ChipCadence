import type { AudioMixerState, MarkerEvent } from "../audio-mixer.js";
import { isTailSeconds } from "../dsp/limits.js";
import type { ResolvedSong, TransitionGrid } from "../format/model.js";
import { validateResolvedSong } from "../format/validate.js";
import type { Diagnostic } from "../format/yaml.js";
import type { CueMode } from "../tracker.js";

export type PlayerStatus = AudioMixerState["status"] | "error";

export interface PlayerState extends Omit<AudioMixerState, "status"> {
  readonly status: PlayerStatus;
}

export const PROCESSOR_NAME = "chipcadence-player";

export function validatedSong(value: unknown): ResolvedSong {
  const checked = validateResolvedSong(value);
  if (!checked.ok) {
    const { path, message } = checked.diagnostics[0];
    throw new TypeError(path ? `${path}: ${message}` : message);
  }
  return checked.value;
}

export type PlayerCommand =
  | { readonly type: "load"; readonly revision: number; readonly song: unknown }
  | { readonly type: "play" | "pause" | "stop"; readonly revision: number }
  | { readonly type: "gain" | "musicGain" | "sfxGain"; readonly gain: number }
  | { readonly type: "loop"; readonly revision: number; readonly enabled: boolean }
  | { readonly type: "trackGain" | "layerGain"; readonly revision: number; readonly id: string;
      readonly gain: number; readonly seconds: number }
  | { readonly type: "solo"; readonly revision: number; readonly layer: string | null }
  | { readonly type: "scene"; readonly revision: number; readonly id: string }
  | { readonly type: "cue"; readonly revision: number; readonly pattern: string;
      readonly at: TransitionGrid; readonly mode: CueMode }
  | { readonly type: "crossfade"; readonly revision: number; readonly request: number;
      readonly song: unknown; readonly seconds: number; readonly at?: TransitionGrid }
  | { readonly type: "playSfx"; readonly song: unknown; readonly tailSeconds?: number }
  | { readonly type: "dispose" };

export type ProcessorMessage =
  | { readonly type: "state"; readonly revision: number; readonly state: PlayerState }
  | { readonly type: "marker"; readonly revision: number; readonly event: MarkerEvent }
  | { readonly type: "diagnostic"; readonly revision: number; readonly diagnostic: Diagnostic }
  | { readonly type: "crossfade"; readonly revision: number; readonly request: number; readonly error?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isGain(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function isFadeDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 30;
}

export function isTransitionGrid(value: unknown): value is TransitionGrid {
  return value === "beat" || value === "bar" || value === "pattern";
}

export function isCueMode(value: unknown): value is CueMode {
  return value === "insert" || value === "overlay";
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
    case "musicGain":
    case "sfxGain":
      if (isGain(value.gain)) return { type: value.type, gain: value.gain };
      break;
    case "loop":
      if (isUnsignedInteger(value.revision) && typeof value.enabled === "boolean") {
        return { type: value.type, revision: value.revision, enabled: value.enabled };
      }
      break;
    case "trackGain":
    case "layerGain":
      if (isUnsignedInteger(value.revision) && typeof value.id === "string" &&
          isGain(value.gain) && isFadeDuration(value.seconds)) {
        return { type: value.type, revision: value.revision, id: value.id, gain: value.gain, seconds: value.seconds };
      }
      break;
    case "solo":
      if (isUnsignedInteger(value.revision) && (typeof value.layer === "string" || value.layer === null)) {
        return { type: value.type, revision: value.revision, layer: value.layer };
      }
      break;
    case "scene":
      if (isUnsignedInteger(value.revision) && typeof value.id === "string") {
        return { type: value.type, revision: value.revision, id: value.id };
      }
      break;
    case "cue":
      if (isUnsignedInteger(value.revision) && typeof value.pattern === "string" &&
          isTransitionGrid(value.at) && isCueMode(value.mode)) {
        return { type: value.type, revision: value.revision, pattern: value.pattern, at: value.at, mode: value.mode };
      }
      break;
    case "crossfade":
      if (isUnsignedInteger(value.revision) && isUnsignedInteger(value.request) &&
          isRecord(value.song) && isFadeDuration(value.seconds) &&
          (value.at === undefined || isTransitionGrid(value.at))) {
        return { type: value.type, revision: value.revision, request: value.request,
          song: value.song, seconds: value.seconds, at: value.at };
      }
      break;
    case "playSfx":
      if (isRecord(value.song) && (value.tailSeconds === undefined || isTailSeconds(value.tailSeconds))) {
        return { type: value.type, song: value.song, tailSeconds: value.tailSeconds };
      }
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

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

export function readMessage(value: unknown): ProcessorMessage | undefined {
  if (!isRecord(value) || !isUnsignedInteger(value.revision)) return undefined;
  if (value.type === "state" && isRecord(value.state)) {
    const { status, frame, musicalFrames, sampleRate, pattern, looping, activeSfx, crossfading, stolenVoices,
      pendingCrossfade, scene, pendingScene, cue, pendingCue, bridge, row, entry } = value.state;
    if (isStatus(status) && isUnsignedInteger(frame) && isUnsignedInteger(musicalFrames) &&
        isUnsignedInteger(sampleRate) && isOptionalString(pattern) &&
        typeof looping === "boolean" && isUnsignedInteger(activeSfx) && typeof crossfading === "boolean" &&
        isUnsignedInteger(stolenVoices) && (pendingCrossfade === undefined || typeof pendingCrossfade === "boolean") &&
        isOptionalString(scene) && isOptionalString(pendingScene) && isOptionalString(cue) &&
        isOptionalString(pendingCue) && isOptionalString(bridge) && (row === undefined || isUnsignedInteger(row)) &&
        (entry === undefined || isUnsignedInteger(entry))) {
      return {
        type: value.type, revision: value.revision,
        state: { status, frame, musicalFrames, sampleRate, pattern, looping, activeSfx, crossfading, stolenVoices,
          pendingCrossfade, scene, pendingScene, cue, pendingCue, bridge, row, entry },
      };
    }
  }
  if (value.type === "crossfade" && isUnsignedInteger(value.request) &&
      (value.error === undefined || typeof value.error === "string")) {
    return { type: value.type, revision: value.revision, request: value.request, error: value.error };
  }
  if (value.type === "marker" && isRecord(value.event)) {
    const { id, frame, entry, row } = value.event;
    if (typeof id === "string" && id.length > 0 && isUnsignedInteger(frame) &&
        isUnsignedInteger(entry) && isUnsignedInteger(row)) {
      return { type: value.type, revision: value.revision, event: { id, frame, entry, row } };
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
