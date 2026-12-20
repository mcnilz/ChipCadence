import { loadSong } from "../../dist/index.js";
import { createPlayer } from "../../dist/browser/index.js";

const start = document.querySelector("#start");
const transition = document.querySelector("#transition");
const stop = document.querySelector("#stop");
const effect = document.querySelector("#effect");
const status = document.querySelector("#status");
const error = document.querySelector("#error");

function showError(value) {
  error.textContent = value instanceof Error ? value.message : String(value);
}

async function read(url) {
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`Could not read ${url.pathname}: HTTP ${response.status}`);
  return response.text();
}

async function readSong(path) {
  const url = new URL(path, import.meta.url);
  const root = new URL("./", url);
  const result = await loadSong(await read(url), reference => read(new URL(reference, root)), path);
  if (!result.ok) throw new Error(result.diagnostics.map(({ message }) => message).join(" "));
  return result.value;
}

async function setup() {
  const songs = await Promise.all([readSong("../planning/song.yaml"), readSong("../timbres/song.yaml")]);
  const click = await readSong("../sfx/click.yaml");
  let scene = 0;
  let transitioning = false;
  let frame = 0;
  let effects = 0;
  let playback = "ready";

  const showState = () => {
    status.textContent = `${songs[scene].title} · ${playback} · frame ${frame} · active effects ${effects}`;
  };
  const audio = createPlayer({
    onState(state) {
      playback = state.status;
      frame = state.frame;
      effects = state.activeSfx;
      transition.disabled = transitioning || state.crossfading;
      showState();
    },
    onDiagnostic(diagnostic) { showError(diagnostic.message); },
  });
  audio.setGain(0.7);
  audio.load(songs[scene]);
  audio.setLoop(true);

  start.onclick = () => { void audio.play().catch(showError); };
  stop.onclick = () => audio.stop();
  effect.onclick = () => { void audio.playSfx(click, { tailSeconds: 0.1 }).catch(showError); };
  transition.onclick = async () => {
    const target = 1 - scene;
    transitioning = true;
    transition.disabled = true;
    try {
      await audio.crossfade(songs[target], 1.5);
      scene = target;
      showState();
    } catch (issue) {
      showError(issue);
    } finally {
      transitioning = false;
      transition.disabled = audio.state.crossfading;
    }
  };

  start.disabled = false;
  stop.disabled = false;
  effect.disabled = false;
  transition.disabled = false;
  window.addEventListener("pagehide", event => {
    if (!event.persisted) void audio.dispose();
  });
}

void setup().catch(showError);
