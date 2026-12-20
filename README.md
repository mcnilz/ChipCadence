# ChipCadence

ChipCadence is a browser-first synthesizer and tracker for adaptive game music and sound effects. Write instruments and songs in YAML, play them through an AudioWorklet or render them offline. The MIT package contains native ES modules, TypeScript declarations, a CLI and original examples. It has no runtime dependencies.

## Install in another project

Download the versioned `.tgz` asset from [GitHub Releases](https://github.com/mcnilz/ChipCadence/releases) or build it locally. The GitHub-generated source archives do not include the compiled modules. See [release automation](docs/RELEASE.md#github-release-asset) for publishing and installation commands.

Copy the release archive into the consuming project. Keeping it alongside the lockfile under `vendor/` makes the install portable. From the project root run

```powershell
npm.cmd install --ignore-scripts .\vendor\chipcadence-0.3.0.tgz
.\node_modules\.bin\chipcadence.cmd --version --json
.\node_modules\.bin\chipcadence.cmd validate .\node_modules\chipcadence\examples\planning\song.yaml
```

Use the [game integration guide](examples/game/README.md) to serve the modules and music locally. It includes a TypeScript example for a static browser client such as Adventure Chat.

```js
import { loadSong } from "chipcadence";
import { createPlayer } from "chipcadence/browser";

// Preload a self-contained YAML bundle before enabling the sound button.
const response = await fetch("./audio/harbour.txt");
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const song = await loadSong(await response.text());
if (!song.ok) throw new Error(song.diagnostics.map(d => d.message).join(" "));
const player = createPlayer({ onDiagnostic: console.error });
player.load(song.value);
player.setLoop(true);
document.querySelector("#play").onclick = () => player.play().catch(console.error);
```

Serve from HTTPS or localhost. Native browser imports require the example's import map. Keep the emitted module tree together so the default worklet URL and its relative imports resolve. Call `await player.dispose()` at teardown. See the [API reference](docs/API.md) for mixer controls and offline use.

## Music that follows the player

[Rooms of Light](examples/game/rooms.yaml) has a common pulse, three arrangements, and two marked exits. The game selects the destination. The tracker chooses the next authored exit and plays the matching bridge. A new request before the exit replaces the old one.

```js
// After loading the room score, enable looping and start from a user gesture.
player.setLoop(true);
player.setScene("atrium");
await player.play();
// On separate game events
player.setScene("garden");
player.playCue("cue", "beat", "insert");
```

Use `"overlay"` for a motif over the ongoing music. To switch to a different song on the next bar, use `await player.crossfade(nextSong, 1, "bar")`. See [adaptive playback](docs/API.md#adaptive-playback).

**Library 0.3.0** and **YAML format 1.1.0** have independent release numbers. Read `LIBRARY_VERSION` and `FORMAT_VERSION` from `chipcadence`. Existing `version: 1` files retain format 1.0.0 semantics. Set `version: "1.1.0"` on a song to use scenes, markers and a custom meter.

## Create a local release from source

From a checkout with Node.js 22, 24 or 26 and npm, run

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run release
npm.cmd run serve
```

This builds and tests the package, checks a clean offline consumer install and writes `artifacts/chipcadence-0.3.0.tgz` and a standalone static site in `artifacts/game/`. Open the [room audio example](http://127.0.0.1:4173/game/) to try layer changes, crossfades and door sounds. The release command only creates local files.

## Build, test and listen in the source checkout

Use PowerShell 7 and Node.js 22, 24 or 26 LTS. The lockfile pins TypeScript 7.1.2 and its official native compiler packages. npm installs the compiler package for the current platform, so keep optional dependencies enabled.

Run these commands from the project directory.

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run build
npm.cmd test
node .\cli\chipcadence.mjs validate .\examples\minimal\song.yaml
node .\cli\chipcadence.mjs inspect .\examples\minimal\song.yaml --json
node .\cli\chipcadence.mjs render .\examples\minimal\song.yaml -o .\porch-lantern.wav
Start-Process -FilePath (Join-Path $PWD.Path 'porch-lantern.wav')
```

`Porch Lantern` has four seconds of music and a two-second render tail. Listen at moderate volume for the opening two-note chord, clear pitches, smooth attacks and releases, and the short rest before the fourth event of each phrase. See the [acceptance checklist](docs/ACCEPTANCE.md).

Use `--sample-rate 44100` or `48000` and `--tail 0` or another duration in seconds when rendering. Rendering defaults to one pass through the sequence and allows up to ten minutes including the tail. For scripts, add `--json`. Exit codes are 0 for success, 1 for invalid source assets and 2 for usage, rendering limit or I/O errors.

```powershell
node .\cli\chipcadence.mjs inspect .\examples\planning\song.yaml --audio --loops 3 --json
node .\cli\chipcadence.mjs render .\examples\planning\song.yaml -o .\harbour.wav --loops 3
node .\cli\chipcadence.mjs bundle .\examples\planning\song.yaml -o .\harbour.bundle.yaml
```

In `inspect --audio --json`, `durationSeconds` is the arrangement length and `audio.durationSeconds` is the rendered length including loop repetitions and tail. A bundle stores the song and all its instruments in one YAML file. Select that file directly in the reference player.

| Example | What it demonstrates |
|---|---|
| [Rooms of Light](examples/game/rooms.yaml) | Room-specific variations, marker jumps, bridges and discovery cues |
| [Porch Lantern](examples/minimal/song.yaml) | A two-note chord and an external sine instrument |
| [Lantern Harbour](examples/planning/song.yaml) | Retro pulse lead, bass and delay |
| [Lanterns Below the Causeway](examples/timbres/song.yaml) | Ambient lead, bass, pad and synthesized percussion |
| [Relay at Dusk](examples/electronic/song.yaml) | An electronic groove with intro, loop and outro |
| [Three Solenoids](examples/percussion/song.yaml) | Individual kick, snare and hi-hat followed by a combined groove |
| [Glass Switch](examples/sfx/click.yaml), [Bakery Latch](examples/sfx/door.yaml), [Weather Signal](examples/sfx/alert.yaml) | One-shot click, door and alert effects |
| [Short step](examples/sfx/step.yaml) | [Repeated effects](docs/API.md#repeated-sound-effects) with a 100 ms tail per call |

See the [format reference](docs/FORMAT.md) to write a song.

## Play in a browser

After building, run `npm.cmd run serve` and open [the reference player](http://localhost:4173). Pick an example or explicitly select a directory containing a song and its instruments. You can also select a self-contained song, or a song and instrument files from the same directory. Click Play to initialize audio. The player displays position and pattern, and exports a WAV through the same offline renderer as the CLI.

An application can import `createPlayer` from `chipcadence/browser` or from the emitted `dist/browser/index.js`. Pass `{ workletUrl }` if your host serves the worklet at a separate location. Serve these native modules from localhost or HTTPS. Call `player.load(song)` with a resolved song, call `player.play()` from a button handler, and call `player.dispose()` when removing the player.

The player can loop a marked region, mute or solo layers, crossfade to an example and trigger a sound effect over the music. Music and SFX have independent gain controls. The [standalone integration example](http://localhost:4173/examples/integration/index.html) uses the same public API as a game. For a finite loop render from code, pass `{ loops: 3 }` to `renderSong`. It plays the intro once, repeats the region three times and plays the outro once.

## Use the synth directly

The installed entry point is `chipcadence`. In the source checkout the built file is `dist/index.js`.

```js
import { createSynth, encodeWav16 } from "chipcadence";

const sampleRate = 48_000;
const synth = createSynth({
  sampleRate,
  envelope: { attack: 0.01, decay: 0.08, sustain: 0.6, release: 0.12 },
});

synth.scheduleNote({ midiNote: 69, startFrame: 0, endFrame: 12_000 });
const left = new Float32Array(24_000);
const right = new Float32Array(left.length);
synth.render(left, right);
const wavBytes = encodeWav16(sampleRate, left, right);
```

- `createSynth` takes an integer sample rate from 1 to 192,000 Hz, an ADSR envelope with attack, decay and release in seconds (0–10), and a sustain level from 0 to 1. Gain defaults to 0.25 and ranges from 0 to 1. Pan defaults to center and ranges from −1 to +1 using equal-power gains.
- Pass a validated `instrument` in place of `envelope` to play an authored patch. `seed` defaults to 1. `maxVoices` defaults to 32 and accepts 1–64. A full pool reuses the oldest released voice first and then the oldest held voice. Check `stolenVoices` to detect the limit.
- `scheduleNote` takes an integer MIDI pitch from 0 to 127 below half the sample rate and absolute start and end frames. The end frame starts the release. Velocity defaults to 0.8 and ranges from 0 to 1.
- `render` fills two non-overlapping, equal-length `Float32Array` channels and advances the clock by their length. ADSR durations round to the nearest sample frame. Zero-frame stages advance immediately. A zero-frame release cuts the voice at its end frame.
- `encodeWav16` converts equal-length stereo channels to a little-endian PCM16 WAV as a `Uint8Array`. Values beyond ±1 saturate during PCM conversion. Samples within range retain their gain.

## Render a YAML song from code

`loadSong(source, resolver, file)` parses and validates a song, resolving referenced instruments through the supplied function. It returns `{ ok: true, value }` or `{ ok: false, diagnostics }`. Use `inspectSong(song)` for timing and track metadata, `createSongRenderer(song, { sampleRate })` for sequential stereo blocks, or `renderSong(song, { sampleRate, tailSeconds })` for complete PCM, frame counts, peak and overload statistics. Pass the PCM to `encodeWav16(sampleRate, left, right)` to export WAV. See the [typed API reference](docs/API.md) and [local release checks](docs/RELEASE.md).
