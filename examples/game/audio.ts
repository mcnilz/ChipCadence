import { loadSong, type ResolvedSong } from "chipcadence";
import { createPlayer, type PlayerOptions } from "chipcadence/browser";

async function readSong(name: string): Promise<ResolvedSong> {
  const url = new URL(`../audio/${name}.txt`, import.meta.url);
  const response = await fetch(url, { mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`${url.pathname} returned HTTP ${response.status}`);
  const song = await loadSong(await response.text(), undefined, url.pathname);
  if (!song.ok) throw new Error(song.diagnostics.map(d => d.message).join(" "));
  return song.value;
}

// Preload before enabling the sound button. Its click must call player.play() directly.
export async function prepareGameAudio(options: PlayerOptions = {}) {
  const [harbour, cave, door] = await Promise.all([
    readSong("harbour"), readSong("cave"), readSong("door"),
  ]);
  const player = createPlayer(options);
  player.setMusicGain(0.55);
  player.setSfxGain(0.8);
  player.load(harbour);
  player.setLoop(true);
  return {
    player,
    openDoor: () => player.playSfx(door),
    enterRoom: (room: "harbour" | "cave") => player.crossfade(room === "harbour" ? harbour : cave, 1),
  };
}
