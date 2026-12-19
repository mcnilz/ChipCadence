# ChipCadence

ChipCadence is an original, browser-first software synthesizer. The first milestone renders a sine melody with an ADSR envelope to a stereo WAV file.

## Build, test and listen

Use PowerShell 7 and Node.js 22, 24 or 26 LTS. The lockfile pins TypeScript 7.1.2 and its official native compiler packages. npm installs the compiler package for the current platform, so keep optional dependencies enabled.

Run these commands from the project directory.

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run build
npm.cmd test
node .\cli\render-demo.mjs .\first-melody.wav
Start-Process -FilePath (Join-Path $PWD.Path 'first-melody.wav')
```

The demo lasts about 6.43 seconds. Listen at moderate volume for clear pitches, smooth note attacks and releases, and clean rests between phrases. See the [acceptance checklist](docs/ACCEPTANCE.md) for later milestones.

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

The YAML documents in [examples/planning](examples/planning) specify fixtures for the upcoming YAML-to-WAV milestone. See the [implementation plan](docs/IMPLEMENTATION-PLAN.md).
