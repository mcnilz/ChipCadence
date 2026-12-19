import { inspectSong, loadSong } from "../../dist/index.js";
import type { AssetResolver, Diagnostic, ResolvedSong } from "../../dist/index.js";
import { createPlayer } from "../../dist/browser/index.js";
import type { BrowserPlayer, PlayerState } from "../../dist/browser/index.js";
import type { ExportResult } from "./wav-worker.js";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing player element #${id}.`);
  return found as T;
}

const examples = element<HTMLSelectElement>("example");
const files = element<HTMLInputElement>("files");
const folder = element<HTMLInputElement>("folder");
const songChoice = element("song-choice");
const localSong = element<HTMLSelectElement>("local-song");
const title = element("song-title");
const status = element("status");
const tempo = element("tempo");
const pattern = element("pattern");
const position = element("position");
const progress = element<HTMLProgressElement>("progress");
const play = element<HTMLButtonElement>("play");
const pause = element<HTMLButtonElement>("pause");
const stop = element<HTMLButtonElement>("stop");
const loop = element<HTMLInputElement>("loop");
const gain = element<HTMLInputElement>("gain");
const gainValue = element<HTMLOutputElement>("gain-value");
const musicGain = element<HTMLInputElement>("music-gain");
const sfxGain = element<HTMLInputElement>("sfx-gain");
const download = element<HTMLButtonElement>("download");
const exportStatus = element("export-status");
const diagnostics = element("diagnostics");
const diagnosticsList = element("diagnostics-list");
const target = element<HTMLSelectElement>("target");
const crossfade = element<HTMLButtonElement>("crossfade");
const fadeTime = element<HTMLInputElement>("fade-time");
const transitionStatus = element("transition-status");
const playSfx = element<HTMLButtonElement>("play-sfx");
const soundEffect = element<HTMLSelectElement>("sound-effect");
const sfxStatus = element("sfx-status");
const songMix = element("song-mix");
const solo = element<HTMLSelectElement>("solo");
const layers = element("layers");
const tracks = element("tracks");
const voiceWarning = element("voice-warning");

const sourceLimit = 256 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const exampleCatalog = new Map([
  ["minimal", "Porch Lantern"],
  ["planning", "Lantern Harbour"],
  ["timbres", "Lanterns Below the Causeway"],
  ["electronic", "Relay at Dusk"],
  ["percussion", "Three Solenoids"],
]);
const effectNames = new Set(["click", "door", "alert"]);
const exampleRoot = new URL("../../examples/", import.meta.url);
const statusMessages: Record<PlayerState["status"], string> = {
  idle: "Choose an example or local YAML.",
  ready: "Ready to play.",
  playing: "Playing",
  paused: "Paused",
  stopped: "Stopped",
  ended: "Finished",
  error: "Playback failed.",
  disposed: "Playback closed.",
};

let player: BrowserPlayer | undefined;
let song: ResolvedSong | undefined;
let lastState: PlayerState | undefined;
let playPending = false;
let exportPending = false;
let fadePending = false;
let sfxPending = false;
let loadRevision = 0;
let targetRevision = 0;
let effectRevision = 0;
let targetSong: ResolvedSong | undefined;
let selectedEffect: ResolvedSong | undefined;
let selection = new Map<string, File>();
let duration = 0;
let firstPattern = "";

function showDiagnostics(values: readonly Diagnostic[]): void {
  diagnosticsList.replaceChildren();
  for (const diagnostic of values) {
    const item = document.createElement("li");
    const location = [diagnostic.file, diagnostic.line, diagnostic.column]
      .filter(part => part !== undefined).join(":");
    const prefix = [location, diagnostic.path, diagnostic.code].filter(Boolean).join(" · ");
    item.textContent = `${prefix}: ${diagnostic.message}`;
    diagnosticsList.append(item);
  }
  diagnostics.hidden = values.length === 0;
}

function showError(code: string, error: unknown, file?: string): void {
  showDiagnostics([{ severity: "error", code, file, message: error instanceof Error ? error.message : String(error) }]);
}

function time(seconds: number): string {
  const tenths = Math.floor(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const remainder = ((tenths % 600) / 10).toFixed(1).padStart(4, "0");
  return `${minutes}:${remainder}`;
}

function updateControls(): void {
  const playing = lastState?.status === "playing";
  play.disabled = !song || playPending || playing;
  pause.disabled = !song || !playing;
  stop.disabled = !song || (!playing && !playPending && lastState?.status !== "paused" && lastState?.status !== "ended");
  download.disabled = !song || exportPending;
  loop.disabled = !song?.loop;
  crossfade.disabled = !targetSong || fadePending || lastState?.crossfading === true;
  playSfx.disabled = !selectedEffect || sfxPending;
}

function setPosition(state?: PlayerState): void {
  const elapsed = state && state.sampleRate > 0 ? state.frame / state.sampleRate : 0;
  const length = state && state.sampleRate > 0 && state.musicalFrames > 0
    ? state.musicalFrames / state.sampleRate : duration;
  pattern.textContent = state?.pattern ?? (firstPattern || "—");
  const beyondNominal = state?.looping || elapsed > length;
  position.textContent = !song ? "—" : beyondNominal ? `${time(elapsed)} elapsed` : `${time(elapsed)} / ${time(length)}`;
  progress.hidden = Boolean(beyondNominal);
  progress.value = length > 0 ? Math.min(1, elapsed / length) : 0;
}

function showPlayerState(state: PlayerState): void {
  if (song && lastState?.status !== state.status && (state.status === "stopped" || state.status === "ended")) {
    resetMixControls();
  }
  lastState = state;
  if (song) {
    status.textContent = statusMessages[state.status];
    loop.checked = state.looping;
    setPosition(state);
  }
  if (selectedEffect) {
    sfxStatus.textContent = state.activeSfx > 0 ? `Active sound effects: ${state.activeSfx}` : "";
  }
  if (state.stolenVoices > 0) {
    voiceWarning.hidden = false;
    voiceWarning.textContent = `Voice limit reached · ${state.stolenVoices} stolen voices`;
  }
  if (state.crossfading) setTransitionStatus("Crossfading…");
  else if (!fadePending && transitionStatus.textContent === "Crossfading…") setTransitionStatus("");
  updateControls();
}

function setTransitionStatus(message: string): void {
  transitionStatus.textContent = message;
  transitionStatus.hidden = message === "";
}

function channelControl(id: string, label: string, apply: (value: number) => void, canMute: boolean): HTMLElement {
  const row = document.createElement("div");
  row.className = "mix-channel";
  const name = document.createElement("label");
  name.htmlFor = id;
  name.textContent = label;
  const sliderRow = document.createElement("div");
  sliderRow.className = "gain-row";
  const input = document.createElement("input");
  input.id = id;
  input.type = "range";
  input.min = "0";
  input.max = "1";
  input.step = "0.01";
  input.value = "1";
  const value = document.createElement("output");
  value.htmlFor.add(id);
  value.value = "100%";
  sliderRow.append(input, value);
  row.append(name, sliderRow);
  const mute = canMute ? document.createElement("button") : undefined;
  const rampGain = () => apply(mute?.getAttribute("aria-pressed") === "true" ? 0 : input.valueAsNumber);
  input.addEventListener("input", () => {
    value.value = `${Math.round(input.valueAsNumber * 100)}%`;
    rampGain();
  });
  if (mute) {
    mute.type = "button";
    mute.textContent = "Mute";
    mute.setAttribute("aria-pressed", "false");
    mute.setAttribute("aria-label", `Mute ${label}`);
    mute.addEventListener("click", () => {
      const muted = mute.getAttribute("aria-pressed") !== "true";
      mute.setAttribute("aria-pressed", String(muted));
      mute.textContent = muted ? "Muted" : "Mute";
      rampGain();
    });
    row.append(mute);
  }
  return row;
}

function resetMixControls(): void {
  solo.value = "";
  for (const range of songMix.querySelectorAll("input")) range.value = "1";
  for (const output of songMix.querySelectorAll("output")) output.value = "100%";
  for (const mute of layers.querySelectorAll("button")) {
    mute.setAttribute("aria-pressed", "false");
    mute.textContent = "Mute";
  }
}

function showSong(next: ResolvedSong): void {
  const summary = inspectSong(next);
  song = next;
  duration = summary.durationSeconds;
  firstPattern = summary.sequence[0];
  title.textContent = song.title;
  status.textContent = "Ready to play.";
  tempo.textContent = `${song.bpm} BPM`;
  solo.replaceChildren(new Option("All layers", ""), ...summary.layers.map(id => new Option(id, id)));
  layers.replaceChildren(...summary.layers.map(id =>
    channelControl(`layer-${id}`, id, value => getPlayer().setLayerGain(id, value), true)));
  tracks.replaceChildren(...summary.tracks.map(id =>
    channelControl(`track-${id}`, id, value => getPlayer().setTrackGain(id, value), false)));
  songMix.hidden = false;
  loop.checked = false;
  setPosition();
  updateControls();
}

function startLoad(message: string): number {
  const revision = ++loadRevision;
  song = undefined;
  lastState = undefined;
  duration = 0;
  firstPattern = "";
  player?.stop();
  songMix.hidden = true;
  loop.checked = false;
  title.textContent = "No song loaded";
  status.textContent = message;
  tempo.textContent = "—";
  exportStatus.textContent = "";
  setPosition();
  showDiagnostics([]);
  updateControls();
  return revision;
}

async function load(file: string, read: () => Promise<string>, resolveInstrument: AssetResolver): Promise<void> {
  const revision = startLoad("Loading song…");
  try {
    const result = await loadSong(await read(), resolveInstrument, file);
    if (revision !== loadRevision) return;
    if (!result.ok) {
      status.textContent = "Could not load song.";
      showDiagnostics(result.diagnostics);
      return;
    }
    showSong(result.value);
    player?.load(result.value);
  } catch (error) {
    if (revision !== loadRevision) return;
    song = undefined;
    status.textContent = "Could not load song.";
    showError("SOURCE_READ_FAILED", error, file);
    updateControls();
  }
}

function decodeSource(buffer: ArrayBuffer): string {
  if (buffer.byteLength > sourceLimit) throw new Error("YAML source exceeds 256 KiB.");
  return decoder.decode(buffer);
}

async function readFile(file: File): Promise<string> {
  if (file.size > sourceLimit) throw new Error("YAML source exceeds 256 KiB.");
  return decodeSource(await file.arrayBuffer());
}

async function readExample(url: URL, root: URL): Promise<string> {
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) {
    throw new Error("Example instrument reference is outside its song directory.");
  }
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`Could not read ${url.pathname} (HTTP ${response.status}).`);
  if (Number(response.headers.get("Content-Length")) > sourceLimit) throw new Error("YAML source exceeds 256 KiB.");
  return decodeSource(await response.arrayBuffer());
}

function chooseExample(): void {
  if (!exampleCatalog.has(examples.value)) return;
  const path = `${examples.value}/song.yaml`;
  songChoice.hidden = true;
  selection.clear();
  const url = new URL(path, exampleRoot);
  const root = new URL("./", url);
  void load(path, () => readExample(url, root), instrument => readExample(new URL(instrument, root), root));
}

async function loadControlledSong(path: string) {
  const url = new URL(path, exampleRoot);
  const root = new URL("./", url);
  return loadSong(await readExample(url, root), instrument => readExample(new URL(instrument, root), root), path);
}

async function chooseTarget(): Promise<void> {
  const revision = ++targetRevision;
  const path = exampleCatalog.has(target.value) ? `${target.value}/song.yaml` : undefined;
  targetSong = undefined;
  updateControls();
  setTransitionStatus(path ? "Loading target…" : "");
  if (!path) return;
  try {
    const result = await loadControlledSong(path);
    if (revision !== targetRevision) return;
    if (!result.ok) {
      showDiagnostics(result.diagnostics);
      setTransitionStatus("Could not load target.");
      return;
    }
    targetSong = result.value;
    setTransitionStatus("");
    updateControls();
  } catch (error) {
    if (revision !== targetRevision) return;
    showError("SOURCE_READ_FAILED", error, path);
    setTransitionStatus("Could not load target.");
  }
}

async function startCrossfade(): Promise<void> {
  if (!targetSong || fadePending || !fadeTime.reportValidity()) return;
  const next = targetSong;
  const targetId = target.value;
  const revision = loadRevision;
  fadePending = true;
  setTransitionStatus("Starting transition…");
  updateControls();
  showDiagnostics([]);
  try {
    const active = getPlayer();
    await active.crossfade(next, fadeTime.valueAsNumber);
    if (revision !== loadRevision) return;
    showSong(next);
    examples.value = targetId;
    songChoice.hidden = true;
    showPlayerState(active.state);
    setTransitionStatus(active.state.crossfading ? "Crossfading…" : "");
  } catch (error) {
    setTransitionStatus("Could not start transition.");
    showError("CROSSFADE_FAILED", error);
  } finally {
    fadePending = false;
    updateControls();
  }
}

async function prepareSfx(): Promise<void> {
  const revision = ++effectRevision;
  selectedEffect = undefined;
  updateControls();
  if (!effectNames.has(soundEffect.value)) return;
  const path = `sfx/${soundEffect.value}.yaml`;
  sfxStatus.textContent = "Loading effect…";
  try {
    const result = await loadControlledSong(path);
    if (revision !== effectRevision) return;
    if (result.ok) {
      selectedEffect = result.value;
      const active = player?.state.activeSfx ?? 0;
      sfxStatus.textContent = active > 0 ? `Active sound effects: ${active}` : "";
      updateControls();
    } else {
      sfxStatus.textContent = "Sound effect is unavailable.";
      showDiagnostics(result.diagnostics);
    }
  } catch (error) {
    if (revision !== effectRevision) return;
    sfxStatus.textContent = "Sound effect is unavailable.";
    showError("SOURCE_READ_FAILED", error, path);
  }
}

async function triggerSfx(): Promise<void> {
  if (!selectedEffect || sfxPending) return;
  sfxPending = true;
  showDiagnostics([]);
  updateControls();
  try {
    await getPlayer().playSfx(selectedEffect);
  } catch (error) {
    showError("SFX_PLAYBACK_FAILED", error);
  } finally {
    sfxPending = false;
    updateControls();
  }
}

function loadSelectedSong(): void {
  const path = localSong.value;
  const chosen = selection.get(path);
  if (!chosen) return;
  const chosenSet = selection;
  const directory = path.slice(0, path.lastIndexOf("/") + 1);
  void load(path, () => readFile(chosen), instrument => {
    const file = chosenSet.get(directory + instrument);
    if (!file) throw new Error(`Could not find ${directory + instrument} in the selected files.`);
    return readFile(file);
  });
}

function chooseLocal(input: HTMLInputElement): void {
  const chosen = [...(input.files ?? [])];
  input.value = "";
  if (chosen.length === 0) return;
  examples.value = "";
  selection = new Map();
  songChoice.hidden = true;
  localSong.replaceChildren();
  try {
    for (const file of chosen) {
      const path = file.webkitRelativePath || file.name;
      if (!/\.ya?ml$/i.test(path)) continue;
      if (path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) {
        throw new Error(`Invalid selected file path: ${path}.`);
      }
      if (selection.has(path)) throw new Error(`More than one selected file is named ${path}. Use a folder to preserve paths.`);
      selection.set(path, file);
    }
    if (selection.size === 0) throw new Error("Select at least one .yaml or .yml file.");
    const paths = [...selection.keys()].sort();
    const conventionalSong = paths.find(path => /(^|\/)song\.ya?ml$/i.test(path));
    for (const path of paths) {
      const option = document.createElement("option");
      option.value = path;
      option.textContent = path;
      localSong.append(option);
    }
    songChoice.hidden = paths.length === 1;
    localSong.value = conventionalSong ?? paths[0];
    loadSelectedSong();
  } catch (error) {
    startLoad("Could not select files.");
    showError("INVALID_FILE_SELECTION", error);
  }
}

async function playSong(): Promise<void> {
  if (!song || playPending) return;
  const revision = loadRevision;
  playPending = true;
  updateControls();
  showDiagnostics([]);
  status.textContent = "Starting audio…";
  try {
    await getPlayer().play();
  } catch (error) {
    if (revision === loadRevision) {
      status.textContent = "Playback failed.";
      showError("PLAYBACK_FAILED", error);
    }
  } finally {
    playPending = false;
    updateControls();
  }
}

function getPlayer(): BrowserPlayer {
  if (!player) {
    player = createPlayer({
      onState: showPlayerState,
      onDiagnostic: diagnostic => showDiagnostics([diagnostic]),
    });
    player.setGain(gain.valueAsNumber);
    player.setMusicGain(musicGain.valueAsNumber);
    player.setSfxGain(sfxGain.valueAsNumber);
    if (song) {
      const looping = loop.checked;
      player.load(song);
      if (looping) player.setLoop(true);
    }
  }
  return player;
}

function finishExport(): void {
  exportPending = false;
  updateControls();
}

function exportWav(): void {
  if (!song || exportPending) return;
  const filename = song.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "chipcadence";
  exportPending = true;
  updateControls();
  exportStatus.textContent = "Rendering WAV…";
  try {
    const worker = new Worker(new URL("./wav-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<ExportResult>) => {
      worker.terminate();
      if (data.ok) {
        const url = URL.createObjectURL(new Blob([data.wav], { type: "audio/wav" }));
        const anchor = document.createElement("a");
        anchor.download = `${filename}.wav`;
        anchor.href = url;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        exportStatus.textContent = data.clippedSamples > 0
          ? `WAV ready · ${data.clippedSamples} clipped samples` : "WAV ready.";
      } else {
        exportStatus.textContent = "Could not render WAV.";
        showError("WAV_EXPORT_FAILED", data.message);
      }
      finishExport();
    };
    worker.onerror = event => {
      worker.terminate();
      exportStatus.textContent = "Could not render WAV.";
      showError("WAV_EXPORT_FAILED", event.message || "The WAV renderer could not start.");
      finishExport();
    };
    worker.postMessage(song);
  } catch (error) {
    exportStatus.textContent = "Could not render WAV.";
    showError("WAV_EXPORT_FAILED", error);
    finishExport();
  }
}

for (const [id, title] of exampleCatalog) {
  examples.add(new Option(title, id));
  target.add(new Option(title, id));
}
examples.addEventListener("change", chooseExample);
target.addEventListener("change", () => void chooseTarget());
crossfade.addEventListener("click", () => void startCrossfade());
playSfx.addEventListener("click", () => void triggerSfx());
soundEffect.addEventListener("change", () => void prepareSfx());
localSong.addEventListener("change", loadSelectedSong);
element("open-files").addEventListener("click", () => files.click());
const openFolder = element<HTMLButtonElement>("open-folder");
openFolder.hidden = !("webkitdirectory" in folder);
openFolder.addEventListener("click", () => folder.click());
files.addEventListener("change", () => chooseLocal(files));
folder.addEventListener("change", () => chooseLocal(folder));
play.addEventListener("click", () => void playSong());
pause.addEventListener("click", () => player?.pause());
stop.addEventListener("click", () => player?.stop());
loop.addEventListener("change", () => {
  const enabled = loop.checked;
  getPlayer().setLoop(enabled);
});
solo.addEventListener("change", () => getPlayer().setSolo(solo.value || null));
gain.addEventListener("input", () => {
  const value = gain.valueAsNumber;
  gainValue.value = `${Math.round(value * 100)}%`;
  player?.setGain(value);
});
musicGain.addEventListener("input", () => {
  const value = musicGain.valueAsNumber;
  element<HTMLOutputElement>("music-gain-value").value = `${Math.round(value * 100)}%`;
  player?.setMusicGain(value);
});
sfxGain.addEventListener("input", () => {
  const value = sfxGain.valueAsNumber;
  element<HTMLOutputElement>("sfx-gain-value").value = `${Math.round(value * 100)}%`;
  player?.setSfxGain(value);
});
download.addEventListener("click", exportWav);
window.addEventListener("pagehide", event => {
  if (!event.persisted) void player?.dispose();
});
void prepareSfx();
