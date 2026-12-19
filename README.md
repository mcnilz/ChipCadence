# ChipCadence

ChipCadence is an original, browser-first software synthesizer. Author instruments and songs in YAML, then validate, inspect and render them with the CLI.

## Build, test and listen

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

Use `--sample-rate 44100` or `48000` and `--tail 0` or another duration in seconds when rendering. A render processes the sequence once and allows up to ten minutes including its tail. Validation exits with 0 for valid assets, 1 for invalid assets, and 2 for usage or I/O errors. Add `--json` to validate or inspect for structured output.

The [minimal example](examples/minimal/song.yaml) loads a separate instrument file. See the [format reference](docs/FORMAT.md) to start writing a song. The expressive [planning fixture](examples/planning) can be validated and inspected. Rendering that fixture requires the DSP features in milestone 3.

## Use the synth directly

The built entry point is `dist/index.js`. It uses native ES modules and standard JavaScript APIs.

```js
import { createSynth, encodeWav16 } from "./dist/index.js";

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
- `scheduleNote` takes an integer MIDI pitch from 0 to 127 below half the sample rate and absolute start and end frames. The end frame starts the release. Velocity defaults to 0.8 and ranges from 0 to 1.
- `render` fills two non-overlapping, equal-length `Float32Array` channels and advances the clock by their length. ADSR durations round to the nearest sample frame. Zero-frame stages advance immediately. A zero-frame release cuts the voice at its end frame.
- `encodeWav16` converts equal-length stereo channels to a little-endian PCM16 WAV as a `Uint8Array`. Values beyond ±1 saturate during PCM conversion. Samples within range retain their gain.

## Render a YAML song from code

`loadSong(source, resolver, file)` parses and validates a song, resolving referenced instruments through the supplied function. It returns `{ ok: true, value }` or `{ ok: false, diagnostics }`. Use `inspectSong(song)` for timing and track metadata, or `renderSong(song, { sampleRate, tailSeconds })` for left and right PCM, frame counts and peak/clipping statistics. Pass the PCM to `encodeWav16(sampleRate, left, right)` to export WAV. See the [implementation plan](docs/IMPLEMENTATION-PLAN.md).
