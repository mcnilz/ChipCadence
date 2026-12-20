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

export async function prepareGameAudio(options: PlayerOptions = {}) {
  const [rooms, harbour, cave, door] = await Promise.all([
    readSong("rooms"), readSong("harbour"), readSong("cave"), readSong("door"),
  ]);
  const player = createPlayer(options);
  player.setMusicGain(0.55);
  player.setSfxGain(0.8);
  player.load(rooms);
  player.setLoop(true);
  player.setScene("atrium");
  const songs = { rooms, harbour, cave };
  return {
    player,
    openDoor: () => player.playSfx(door),
    switchSong: (song: keyof typeof songs) => player.crossfade(songs[song], 1, "bar"),
  };
}
