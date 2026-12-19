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
- [ ] Run the manual [browser smoke checks](ACCEPTANCE.md#f-browser-player-and-integration) in a browser with an audio device.

**Exit:** Play the same chosen YAML song in the browser and render it to WAV through the CLI; no duplicated synth or timing code.

The loopback smoke verified native module and YAML responses. Automated worklet tests cover playback commands and PCM equivalence, and the WAV worker produced a valid stereo PCM16 result. The browser surface was unavailable during verification.

## 5. Adaptive game audio

- [x] Continuous loop-region transport with intro/outro and correct finite offline loop rendering.
- [x] Music sessions with bounded crossfade, track/layer gain ramps, mute/solo without clock movement.
- [x] Independently controlled SFX playback and safe lifecycle/disposal.
- [x] Add player controls/demo to exercise loops, mix, crossfade and SFX. Provide a tiny standalone integration example using public exports.
- [x] Tests for seams, drift, crossfade, layer phase alignment, SFX independence, saturation and state cleanup.

The shared mixer bounds playback to two music sessions of 32 voices each and four SFX sessions of eight voices each. A new crossfade waits for the current transition to finish. Loop toggles apply at the next loop boundary. Turn loop off to exit through the outro.

**Exit:** Demonstrate game music transitions and SFX without interrupting musical timing.

## 6. Asset workflow and release-quality diagnostics

- [ ] Complete bundler and canonical YAML output, reparse equivalence and robust resolver limits.
- [ ] Complete inspect --audio, error codes, help and CLI flags; stable JSON suitable for agents.
- [ ] Verify file set import and single-file bundle in browser; all supported features documented and every example validates.
- [ ] Build a useful original demo catalog: chiptune, ambient adventure, electronic, percussion and SFX.
- [ ] Run the AI usability experiment; improve format reference/examples and diagnostics based on evidence.

**Exit:** An agent can compose and verify music with files and CLI alone, and the player can load the same result.

## 7. Release candidate

- [ ] Run full automated suite and dependency audit; fix defects and document limitations.
- [ ] Measure reference DSP load, crossfade/SFX load and loop soak; tune safe defaults against evidence.
- [ ] Perform browser matrix/manual listening checks, explicitly note unverified browsers/devices, document integration and build/test/use instructions for Windows PowerShell.
- [ ] Finalize format v1, public API documentation, stable package entry points, repository README, MIT license and release checklist. Include no third-party assets without explicit provenance.
- [ ] Prepare local release artifacts; publication/deployment is a separate user decision.

**Exit:** A documented, dependency-free library ready for integration into games. No full tracker editor was built.

## Open engineering decisions (not product blockers)

- Choose the band-limited oscillator/filter algorithms from measured quality and simplicity. Keep tests focused on audible/correct interfaces rather than freezing internal math unnecessarily.
- Confirm supported Node/current TypeScript versions at setup using official documentation and lockfile; no extra type definitions package.
- Pick exact worklet module path and browser facade signatures based on the first integration smoke. No bundler.
- Confirm voice/default mix/headroom and performance limits through reference measurements before 1.0; do not weaken safety bounds silently.
- Decide whether optional view-only visualization is useful after the player works. A graphical authoring editor remains out of scope.
