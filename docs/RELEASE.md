# ChipCadence releases

## GitHub release asset

The [Release ChipCadence workflow](https://github.com/mcnilz/ChipCadence/actions/workflows/release.yml) runs when a stable library tag such as `v0.3.0` is pushed. It checks the package version at that tag, installs the locked compiler on Node.js 24 and runs `npm run release`. A separate job with `contents: write` checks the tag still points to the built commit, then creates a GitHub Release with the tested tarball or attaches it to the existing release. An existing asset with that name is preserved. The workflow uses GitHub-maintained actions, the GitHub CLI and the built-in workflow token. It does not publish to the npm registry.

For a tag that was pushed before the workflow existed, open **Actions → Release ChipCadence → Run workflow** once the workflow is on the default branch. Select **main** as the workflow branch and enter the existing tag, for example `v0.2.0`. The build checks out the tag itself. Use the same procedure to retry a missing upload.

Download the versioned archive and install it locally. This also works when npm blocks direct URL dependencies.

```powershell
New-Item -ItemType Directory -Force -Path vendor | Out-Null
Invoke-WebRequest -Uri https://github.com/mcnilz/ChipCadence/releases/download/v0.3.0/chipcadence-0.3.0.tgz -OutFile .\vendor\chipcadence-0.3.0.tgz
npm.cmd install --ignore-scripts .\vendor\chipcadence-0.3.0.tgz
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

## Local 0.3.0 results

The mixer and browser player accept [an optional tail per sound effect](API.md#repeated-sound-effects). Deploy both the player and worklet from this package. The default remains two seconds and the YAML format remains 1.1.0.

All 124 tests passed on Windows. The local release check installed the archive offline, compiled the game example and rendered the 301,714-frame CLI sample. The [30-second playback check](IMPLEMENTATION-PLAN.md#9-repeated-one-shot-effects) covered both sample rates in muted Chrome and Firefox. Listening on hardware remains open.

## Local 0.2.0 results

The package supports YAML 1.1.0 and reads legacy documents, including mixed song and instrument versions. The adaptive example was tested with muted headless Chrome 159 and Firefox 142 on Windows. The browser test observed a garden bridge, arrival in the garden and vault, inserted and overlaid cues, pause and resume, a bar-scheduled score change and return, and an independent door sound after stopping music. The page fit a 360-pixel viewport. Hardware listening and phone testing remain open.

## Local 0.1.0 results

The Windows suite passed 84 tests including the filesystem link tests. The consumer lockfile contained only the consumer and ChipCadence. The packaged CLI rendered the bundled harbour song to 301,714 frames. The [game example](../examples/game/README.md) compiled with strict TypeScript and ES2022 modules. Muted headless Chrome 159 and Firefox 142 loaded it at [the local game URL](http://127.0.0.1:4173/game/) using native imports and an AudioWorklet. Playback advanced after a click. The test switched the bass and drum layers, changed rooms in both directions, observed simultaneous crossfade and SFX state, stopped the music with effects active and restarted it. These checks used a separate static client. Integration into Adventure Chat itself remains a consumer task.

Headless Chrome 159 on Windows ran the native AudioWorklet, transport commands, loops, layer mixing, crossfades and independent SFX. It imported an external-instrument file set through directory selection, showed source diagnostics for malformed YAML, and played the same song loaded as a single file generated by `bundle`. Both file workflows downloaded byte-identical stereo PCM16 WAVs at 48 kHz with 301,714 frames. The headless run used a muted sink.

## DSP measurement

Run `node --expose-gc scripts/benchmark.mjs` after building. The optional positional duration runs a shorter soak in seconds. The benchmark uses 128-frame stereo blocks at 48 kHz with a 2.67 ms audio block budget. It records render CPU timing in Node. Browser scheduling and speaker output require separate verification.

On Windows 11 build 26100, Node.js 26.15.1 and an Intel Core Ultra 7 155H, the 16-track reference with up to 32 voices, three oscillators per voice, a modulated filter and delay had a P95 of 0.77 ms per block (29% of the budget). A two-second crossfade with four concurrent eight-voice SFX reached a P95 of 1.88 ms (71%) and a 2.69 ms maximum. The reference stayed below the 50% target. The worst measured stress block was slightly above the budget.

The 10-minute repeated-loop soak produced 28,800,000 frames in about 146 seconds with no clock drift, non-finite samples or voice steals. Peak was 0.147. Heap used after garbage collection rose from 5.29 MiB to 5.33 MiB, and resident memory rose from 49.8 MiB to 57.3 MiB. These are measurements of this run and workload.

## Manual checks

- [ ] Listen to the retro lead/bass, ambient pad, electronic groove, isolated percussion and SFX on headphones or speakers at moderate volume. Check loop seams, volume ramps, crossfades and tails using the [listening checklist](ACCEPTANCE.md#h-listening-checklist).
- [ ] Verify playback on physical audio hardware, the full Firefox player workflow and mobile Chromium/Safari, following the [browser matrix](ACCEPTANCE.md#f-browser-player-and-integration).
