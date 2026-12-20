import { copyFile, cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleSong, loadSong } from "chipcadence";

// Run at build time. Keep the worklet's relative module imports intact.
const web = resolve(process.argv[2] ?? "wwwroot");
const dist = dirname(fileURLToPath(import.meta.resolve("chipcadence")));
const target = join(web, "js/lib/chipcadence");
await cp(dist, target, {
  recursive: true,
  filter: async path => path.endsWith(".js") || (await stat(path)).isDirectory(),
});
await copyFile(join(dist, "../LICENSE"), join(target, "LICENSE.txt"));

// These are trusted, local example files. Each runtime request loads one complete song.
const assets = join(web, "audio");
await mkdir(assets, { recursive: true });
for (const [name, source] of Object.entries({
  rooms: "game/rooms.yaml",
  harbour: "planning/song.yaml",
  cave: "timbres/song.yaml",
  door: "sfx/door.yaml",
})) {
  const file = join(dist, "../examples", source);
  const song = await loadSong(await readFile(file, "utf8"),
    path => readFile(join(dirname(file), path), "utf8"), source);
  if (!song.ok) throw new Error(JSON.stringify(song.diagnostics));
  // Use text/plain on static hosts that don't serve .yaml by default.
  await writeFile(join(assets, name + ".txt"), bundleSong(song.value));
}
