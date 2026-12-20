import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Use the same npm CLI on Windows and POSIX, without invoking a shell.
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run npm run release from the project root.");
const artifacts = resolve("artifacts");
await mkdir(artifacts, { recursive: true });
const consumer = await mkdtemp(join(artifacts, ".consumer-"));
const node = (cwd, ...args) => execFileSync(process.execPath, args, { cwd, stdio: "inherit" });

try {
  // npm pack runs prepack, so the suite and consumer exercise the same build.
  node(process.cwd(), npm, "pack", "--offline", "--loglevel=error", "--pack-destination", consumer);
  node(process.cwd(), "--test");

  const { name, version } = JSON.parse(await readFile("package.json", "utf8"));
  const archive = `${name}-${version}.tgz`;
  const manifest = {
    name: "game-consumer",
    private: true,
    type: "module",
    dependencies: { chipcadence: `file:./${archive}` },
    scripts: { render: "chipcadence render wwwroot/audio/harbour.txt -o harbour.wav" },
  };
  await writeFile(join(consumer, "package.json"), JSON.stringify(manifest));
  const flags = ["--offline", "--ignore-scripts", "--no-audit", "--no-fund"];
  node(consumer, npm, "install", "--package-lock-only", ...flags);
  node(consumer, npm, "ci", ...flags);
  const lock = JSON.parse(await readFile(join(consumer, "package-lock.json"), "utf8"));
  assert.deepEqual(Object.keys(lock.packages).sort(), ["", "node_modules/chipcadence"]);

  const installed = join(consumer, "node_modules/chipcadence");
  const game = join(installed, "examples/game");
  const web = join(consumer, "wwwroot");
  await cp(game, join(consumer, "game"), { recursive: true });
  node(consumer, resolve("node_modules/typescript/bin/tsc"), "-p", "game/tsconfig.json");
  node(consumer, "game/copy-audio.mjs", "wwwroot");
  node(consumer, npm, "run", "render", "--ignore-scripts");
  const wav = await readFile(join(consumer, "harbour.wav"));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.length, 44 + 301_714 * 4);
  await copyFile(join(game, "index.html"), join(web, "index.html"));
  for (const file of ["index.js", "browser/index.js", "browser/worklet.js", "LICENSE.txt"]) {
    await access(join(web, "js/lib/chipcadence", file));
  }
  await rm(join(artifacts, "game"), { recursive: true, force: true });
  await cp(web, join(artifacts, "game"), { recursive: true });
  await copyFile(join(consumer, archive), join(artifacts, archive));
  console.log(`Verified artifacts/${archive} and built the static example in artifacts/game.`);
} finally {
  await rm(consumer, { recursive: true, force: true });
}
