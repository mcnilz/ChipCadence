# Implementation plan — test-driven vertical slices

Implement in order; each milestone yields runnable, reviewable behavior. These are milestones, not a command to generate all code, abstractions or tickets upfront. Use the existing repository workflow/installed skills if available. Amend the plan only alongside deliberate specification changes.

## 1. Minimal renderer and first audible result

- [x] Initialize a native ESM build with strict type checking, TypeScript 7.1.2 and its official optional compiler packages locked to exact versions, built-in Node tests and platform-independent npm scripts.
- [x] Pure core: sample rate, sine oscillator, note scheduling, amplitude envelope, stereo render block, deterministic note lifetime.
- [x] PCM16 WAV encoding in the core and an original demo melody rendered through the temporary Node shell.
- [x] Tests for silence, tuning, note-off, ADSR, 44.1/48 kHz and WAV headers and frame counts. Repeated renders with the same settings and different block sizes produce identical PCM. The sine oscillator uses no random state.
- [x] Document the PowerShell build, test, render and playback commands in the [README](../README.md).

**Exit:** A reproducible audible original test melody and green tests. Do not spend the first slice on the YAML parser, complex DSP or UI.

Verification on Windows with Node.js 26.15.1 and TypeScript 7.1.2 passed all 14 tests and produced a WAV with 308,571 stereo frames at 48 kHz. Listening review is pending. The [README](../README.md) lists what to listen for. Browser playback has not been tested and is scheduled for milestone 4.

## 2. First complete YAML-to-WAV path

- [x] Implement the declared YAML subset with source spans, strict errors and bounded input.
- [x] Implement instrument/song validation and relative local asset resolution, default values and explicit version checks.
- [x] Implement sparse pattern notes, sequence, note duration/chords and precise absolute sample-frame timing; initially play a simple sine-only fixture conforming to FORMAT.md.
- [x] Provide real CLI validate, inspect, render commands (and JSON diagnostic mode). Verify the example WAV in CLI subprocess tests.
- [x] Test malformed data, duplicate keys, unknown refs, traversal and sequence/timing correctness.

**Exit:** Write a tiny instrument and song YAML file, run the CLI, get a valid WAV; no hand-coded note scheduling in the shell.

The [minimal example](../examples/minimal/song.yaml) renders 192,000 music frames and 96,000 tail frames at 48 kHz. Listening review is pending. The [README](../README.md) lists the manual checks.

## 3. Expressive fixed virtual sound chip

- [x] Add band-limited saw, pulse and triangle, seeded noise, oscillator tuning/mixing, resonant filters.
- [x] Add pitch/filter envelopes, LFOs, phase modulation, note effects, stereo pan, delay, bounded polyphony, voice stealing and output diagnostics.
- [x] Complete format feature coverage and range checks, verify the planning example, and add original lead, bass, pad, kick, snare and hi-hat patches.
- [x] Add tests for frequency, spectrum, stability, envelopes, delay timing, voice overload and deterministic block rendering.
- [ ] Listen to the planning song and all six patches using the [listening checklist](ACCEPTANCE.md#h-listening-checklist).

**Exit:** Produce original retro and atmospheric timbres, percussive sounds and the full planning fixture with useful diagnostics.

The spectral regression at 48 kHz requires a selected folded harmonic on a high note to stay below 45% of its naive-waveform amplitude while preserving a characteristic in-band harmonic. The shared renderer and offline path produce identical PCM for irregular block sizes in the same runtime.

## 4. Browser playback and minimal reference player

- [x] AudioWorklet wrapper for the existing renderer and native module packaging. Initialize audio through a user gesture and validate the event protocol.
- [x] Browser facade plus plain HTML/CSS/TS player. Load examples and explicitly selected YAML assets/bundles; display diagnostics, title, BPM, position, pattern, play/pause/stop, gain.
- [x] Use the shared offline renderer for WAV export; document the local Node-built-in HTTP dev server.
- [x] Compare simulated worklet audio with offline PCM; verify loopback asset serving and WAV worker export.
- [x] Run a real headless Chromium smoke for native worklet playback, pause/resume, loop, adaptive controls, WAV download, and selected YAML files.
- [ ] Run audible playback and the remaining manual [browser matrix](ACCEPTANCE.md#f-browser-player-and-integration).

**Exit:** Play the same chosen YAML song in the browser and render it to WAV through the CLI; no duplicated synth or timing code.

The loopback smoke verified native module and YAML responses. Automated worklet tests cover playback commands and PCM equivalence. Headless Chrome 159 ran a live AudioWorklet, imported a local YAML song and its selected instruments, and downloaded a 301,714-frame stereo PCM16 WAV. Its audio output was muted.

## 5. Adaptive game audio

- [x] Continuous loop-region transport with intro/outro and correct finite offline loop rendering.
- [x] Music sessions with bounded crossfade, track/layer gain ramps, mute/solo without clock movement.
- [x] Independently controlled SFX playback and safe lifecycle/disposal.
- [x] Add player controls/demo to exercise loops, mix, crossfade and SFX. Provide a tiny standalone integration example using public exports.
- [x] Tests for seams, drift, crossfade, layer phase alignment, SFX independence, saturation and state cleanup.

The shared mixer bounds playback to two music sessions of 32 voices each and four SFX sessions of eight voices each. A new crossfade waits for the current transition to finish. Loop toggles apply at the next loop boundary. Turn loop off to exit through the outro.

**Exit:** Demonstrate game music transitions and SFX without interrupting musical timing.

## 6. Asset workflow and release-quality diagnostics

- [x] Complete bundler and canonical YAML output, reparse equivalence and robust resolver limits.
- [x] Complete inspect --audio, error codes, help and CLI flags; stable JSON suitable for agents.
- [x] Verify file-set and single-file bundle import in Chromium. The downloaded WAV was byte-identical between both versions.
- [x] Build an original demo catalog covering chiptune, ambient adventure, electronic, percussion and SFX.
- [x] Run the AI usability experiment and apply its feedback to the CLI and format reference.

**Exit:** An agent can compose and verify music with files and CLI alone, and the player can load the same result.

In a black-box trial, an agent wrote a 12-bar ambient song with two instruments, chords and an eight-bar loop using the format reference, examples and CLI help. It fixed an invalid pitch from the diagnostic path and line, then validated, inspected and rendered a 62-second two-pass WAV with a peak of 0.264 and no clipped or non-finite samples. The inspector now labels both durations and the format reference explains finite loop playback at the loop definition.

## 7. Release candidate

- [x] Run full automated suite and dependency audit, fix defects, and document limitations.
- [x] Measure reference DSP load, crossfade/SFX load and a 10-minute loop soak. Record the results in [local release verification](RELEASE.md).
- [x] Verify Chromium headless and document standalone integration and Windows PowerShell usage.
- [ ] Complete the manual listening checks and remaining browser and device matrix.
- [x] Document format v1, typed public APIs, package entry points, MIT license and the release checklist. All demo assets are original.
- [x] Prepare and smoke-test the local npm tarball through its public entries and CLI shim.
- [x] Automate local packaging and offline installation with lifecycle scripts disabled in the consumer. Compile the [room audio example](../examples/game/README.md) with strict TypeScript and verify its deployed worklet, layers, crossfades and effects in muted Chrome and Firefox.

**Exit:** A documented, dependency-free library ready for integration into games. No full tracker editor was built.

## 8. Adaptive scores and separate release versions

- [x] Schedule scene changes and crossfades on the tracker clock. Support room variations, authored exits, bridge patterns, target markers, cues and marker events.
- [x] Verify the packaged [room example](../examples/game/README.md) in muted Chrome and Firefox, including a return to the main score.
- [x] Version the library and YAML format independently. Preserve older song and instrument versions and verify CLI and API reporting.
- [x] Add a tag-triggered [release workflow](RELEASE.md#github-release-asset) with manual backfill and a separate upload job.
- [x] Verify the [first hosted workflow run](https://github.com/mcnilz/ChipCadence/actions/runs/50643958848) and install the uploaded 0.2.0 package from GitHub Releases.
- [ ] Listen to the room changes and cues on audio hardware. Verify mobile browser playback.

## 9. Repeated one-shot effects

- [x] Support a [per-call SFX tail](API.md#repeated-sound-effects) in the mixer and browser. Keep the two-second default, four slots, music transport and YAML format unchanged.
- [x] Verify slot timing, very short fades, malformed commands, overload and late echoes. Run the [30-second mix](ACCEPTANCE.md#d-sequencing-and-adaptive-music) at 44.1 and 48 kHz in the mixer and muted Chrome 159 and Firefox 142.
- [ ] Complete the [listening check](ACCEPTANCE.md#h-listening-checklist) on audio hardware.

With the eight Adventure Chat step variants, tick, tock and bell, all 94 starts matched their individual renders at both rates. Peak amplitude stayed below 0.496 and at most three SFX slots were occupied. The first pair started about 31–42 ms late in Chrome and 169–190 ms late in Firefox while loading the worklet. Subsequent offsets were at most 31 ms in this run. These are local measurements of browser scheduling, excluding audio hardware latency.

## 10. Runtime audio performance

- [x] Reuse voice modulation, oscillator outputs and stereo storage. Skip unused trailing voices and avoid building worklet snapshots between updates.
- [x] Dispatch SFX directly on an already running player. Verify state timing, voice reuse, independent filters and muted browser playback. Compare PCM, allocations, collections and CPU with the [previous build](RELEASE.md#runtime-optimization-check).
- [ ] Check device latency and listen for clicks, dropouts, timing and tails under load using the [listening checklist](ACCEPTANCE.md#h-listening-checklist).
