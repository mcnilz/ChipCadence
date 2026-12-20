# ChipCadence releases

## GitHub release asset

The [Release ChipCadence workflow](https://github.com/mcnilz/ChipCadence/actions/workflows/release.yml) runs when a stable library tag such as `v0.3.1` is pushed. It checks the package version at that tag, installs the locked compiler on Node.js 24 and runs `npm run release`. A separate job with `contents: write` checks the tag still points to the built commit, then creates a GitHub Release with the tested tarball or attaches it to the existing release. An existing asset with that name is preserved. The workflow uses GitHub-maintained actions, the GitHub CLI and the built-in workflow token. It does not publish to the npm registry.

For a tag that was pushed before the workflow existed, open **Actions → Release ChipCadence → Run workflow** once the workflow is on the default branch. Select **main** as the workflow branch and enter the existing tag, for example `v0.2.0`. The build checks out the tag itself. Use the same procedure to retry a missing upload.

Download the versioned archive and install it locally. This also works when npm blocks direct URL dependencies.

```powershell
New-Item -ItemType Directory -Force -Path vendor | Out-Null
Invoke-WebRequest -Uri https://github.com/mcnilz/ChipCadence/releases/download/v0.3.1/chipcadence-0.3.1.tgz -OutFile .\vendor\chipcadence-0.3.1.tgz
npm.cmd install --ignore-scripts .\vendor\chipcadence-0.3.1.tgz
```

For a private repository, download the asset while signed in and follow the local archive instructions in the [README](../README.md).

## Local release verification

Use PowerShell 7 and Node.js 22, 24 or 26 in a source checkout. Keep npm lifecycle scripts enabled for packaging. Consumer installs can disable them.

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run release
npm.cmd run serve
```

`npm run release` runs `npm pack` with a clean build of `dist/`, runs the test suite, creates a temporary consumer with its own lockfile and runs `npm ci --offline --ignore-scripts`. It compiles the packaged TypeScript game adapter, stages its browser assets, and runs the installed CLI. After verification it writes the archive under `artifacts/` and replaces the generated `artifacts/game/` example. The reference player and development server stay in the source checkout. No registry publication, Git tag or upload occurs.

## Independent versioning

- Library SemVer tracks the public API, package, player and CLI. Keep `package.json`, the lockfile and `LIBRARY_VERSION` in sync. Refresh archive names in the README and game guide. During 0.x, flag incompatible changes in a new minor release. Use a fresh package version for each changed distribution.
- YAML SemVer tracks the [authoring contract](FORMAT.md). Patch versions preserve file semantics, minor versions introduce optional features and incompatible syntax or semantics require a new major. Change `FORMAT_VERSION`, supported ranges, fixtures and documentation together when this contract changes. Library fixes can ship with the same format version.
- Check both values using `node cli/chipcadence.mjs --version --json`. See the [acceptance checklist](ACCEPTANCE.md) and [implementation plan](IMPLEMENTATION-PLAN.md) before publishing.

## Local 0.3.1 results

This patch reduces allocations in the synth and mixer, skips redundant filter calculations and sends effects directly to an already running worklet. The public API and YAML format 1.1.0 are unchanged. See the [runtime comparison](#runtime-optimization-check) for measured CPU and heap usage, stress limits and remaining listening checks.

## Local 0.3.0 results

The mixer and browser player accept [an optional tail per sound effect](API.md#repeated-sound-effects). Deploy both the player and worklet from this package. The default remains two seconds and the YAML format remains 1.1.0.

All 124 tests passed on Windows. The local release check installed the archive offline, compiled the game example and rendered the 301,714-frame CLI sample. The [30-second playback check](IMPLEMENTATION-PLAN.md#9-repeated-one-shot-effects) covered both sample rates in muted Chrome and Firefox. Listening on hardware remains open.

## Local 0.2.0 results

The package supports YAML 1.1.0 and reads legacy documents, including mixed song and instrument versions. The adaptive example was tested with muted headless Chrome 159 and Firefox 142 on Windows. The browser test observed a garden bridge, arrival in the garden and vault, inserted and overlaid cues, pause and resume, a bar-scheduled score change and return, and an independent door sound after stopping music. The page fit a 360-pixel viewport. Hardware listening and phone testing remain open.

## Local 0.1.0 results

The Windows suite passed 84 tests including the filesystem link tests. The consumer lockfile contained only the consumer and ChipCadence. The packaged CLI rendered the bundled harbour song to 301,714 frames. The [game example](../examples/game/README.md) compiled with strict TypeScript and ES2022 modules. Muted headless Chrome 159 and Firefox 142 loaded it at [the local game URL](http://127.0.0.1:4173/game/) using native imports and an AudioWorklet. Playback advanced after a click. The test switched the bass and drum layers, changed rooms in both directions, observed simultaneous crossfade and SFX state, stopped the music with effects active and restarted it. These checks used a separate static client. Integration into Adventure Chat itself remains a consumer task.

Headless Chrome 159 on Windows ran the native AudioWorklet, transport commands, loops, layer mixing, crossfades and independent SFX. It imported an external-instrument file set through directory selection, showed source diagnostics for malformed YAML, and played the same song loaded as a single file generated by `bundle`. Both file workflows downloaded byte-identical stereo PCM16 WAVs at 48 kHz with 301,714 frames. The headless run used a muted sink.

## DSP measurement

Run `node --expose-gc scripts/benchmark.mjs` after building. The optional positional duration runs a shorter soak in seconds. The benchmark uses 128-frame stereo blocks at 48 kHz with a 2.67 ms audio block budget. Browser scheduling and speaker output require separate verification.

### Runtime optimization check

Build both revisions and use the same updated benchmark script in each checkout. Run `node scripts/benchmark.mjs 1` in fresh processes, alternating which revision goes first in each pair. The table gives medians of six runs per build against `5314f86` on Windows 11 build 26100, Intel Core Ultra 7 155H, Node.js 26.15.1. The reference plays 16 tracks with 32 voices for four seconds. The two-second crossfade adds a second score and four eight-voice effects.

| Workload | V8 bytes allocated per stereo frame | Process CPU ms | Block p95 ms |
| --- | ---: | ---: | ---: |
| Reference | 2,632 → 105 | 1,532 → 1,344 | 1.57 → 1.39 |
| Crossfade and effects | 7,961 → 233 | 2,195 → 1,914 | 4.64 → 3.89 |

`allocatedBytesPerFrame` uses the change in V8's cumulative allocation counter when available. It measures heap traffic, including benchmark overhead. Retained heap is sampled separately during the soak. A separate `node --trace-gc scripts/benchmark.mjs 1` run logged 812 Scavenge events before and 30 after across the entire process. Collection counts depend on V8 and heap sizing.

`processCpuMs` includes all process threads, checks of rendered samples and any GC during the measurement. `renderMs` and `p95Ms` time just the render calls with a wall clock. Timings varied considerably. The new reference median p95 was slightly above the 1.33 ms target and the stress case exceeded the block budget. These scores exercise synchronized chords with identical moving filter cutoffs. Other arrangements can benefit less from reusing the last filter calculation.

The two builds produced identical Float32 channels across ten example songs and effects plus a mixed transition at 44.1 and 48 kHz (6,490,314 stereo frames). A muted in-app browser at 48 kHz ran the AudioWorklet through playback, pause, resume, a beat-aligned crossfade, overlapping SFX, stop and disposal. Hardware latency and listening remain open.

The ten-minute loop rendered 28,800,000 frames in 172.9 seconds with no clock drift, non-finite samples or voice steals. Heap after forced GC moved from 5.47 to 5.54 MiB and stayed within 1 KiB of the final reading over the last five minutes.

### Original release measurements

On Windows 11 build 26100, Node.js 26.15.1 and an Intel Core Ultra 7 155H, the 16-track reference with up to 32 voices, three oscillators per voice, a modulated filter and delay had a P95 of 0.77 ms per block (29% of the budget). A two-second crossfade with four concurrent eight-voice SFX reached a P95 of 1.88 ms (71%) and a 2.69 ms maximum. The reference stayed below the 50% target. The worst measured stress block was slightly above the budget.

The 10-minute repeated-loop soak produced 28,800,000 frames in about 146 seconds with no clock drift, non-finite samples or voice steals. Peak was 0.147. Heap used after garbage collection rose from 5.29 MiB to 5.33 MiB, and resident memory rose from 49.8 MiB to 57.3 MiB. These are measurements of this run and workload.

## Manual checks

- [ ] Listen to the retro lead/bass, ambient pad, electronic groove, isolated percussion and SFX on headphones or speakers at moderate volume. Check loop seams, volume ramps, crossfades and tails using the [listening checklist](ACCEPTANCE.md#h-listening-checklist).
- [ ] Verify playback on physical audio hardware, the full Firefox player workflow and mobile Chromium/Safari, following the [browser matrix](ACCEPTANCE.md#f-browser-player-and-integration).
