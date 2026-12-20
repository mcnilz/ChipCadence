# Acceptance and quality strategy

Tests are essential because audio may sound plausible while still having incorrect timing, aliasing, stuck voices or inconsistent rendering. A passing test suite is necessary but does not replace listening.

Use the built-in Node test runner and assertions, invoking compiled TypeScript without third-party packages. Prefer deterministic fixtures and numerical assertions over brittle waveform snapshots. Include a small set of deterministic PCM regression fixtures with documented tolerance or hashes scoped to a fixed runtime. Cross-engine floating-point results need tolerance where appropriate; do not promise bit-exact equality across unrelated browser engines.

## Required test scenarios

### A. Dependency and host independence

- A clean clone with supported Node and PowerShell can install, compile and run tests using documented commands.
- package.json lists TypeScript as the sole development dependency. The lockfile contains TypeScript and its official optional native compiler packages at the same exact version. There are no runtime npm dependencies.
- All core exports load in Node without DOM, AudioContext, browser globals, filesystem or network access.
- Browser player imports compiled ESM on localhost without a bundler or external CDN.
- Public API smoke script can create a synth, schedule notes, render PCM, and load/play a song without importing the reference UI.

### B. YAML, format and asset resolution

| Given | When | Then |
|---|---|---|
| An example instrument/song | Parse and validate | Resolved immutable model with expected defaults |
| LF and CRLF, BOM, quoted sharp note, inline comments | Parse | Equivalent model |
| Unsupported YAML syntax (anchors, tags, flow collections, single quotes), duplicate key or invalid indentation | Validate | Error, source location, no partial playback |
| Wrong kind/version, unknown key, invalid oscillator/filter/modulation values | Validate | Actionable diagnostic with path and code |
| Missing instrument, track, pattern, invalid loop, malformed note/chord, duplicate starting row | Validate | Actionable diagnostic, nonzero CLI exit |
| Path outside root, remote URI, symlink escape (CLI), missing referenced asset | Load | Refused safely, no implicit network call |
| Path supplied by browser file selection | Load | Resolved only from selected files |
| External instrument song | Bundle then parse | Same instrument IDs, model/audio result, no unresolved refs |
| Excessive depth, source size, event count, duration or number of voices/sessions | Load/render | Explicit bounded behavior, no crash/huge allocation |

Assert validation of examples/planning/song.yaml and both referenced instruments. Add negative examples as test fixtures, not as publicly listed playable songs.

### C. DSP correctness

All tests use explicit sample rates and known seeds.

- Silence: render with no voices; samples zero, finite, no unexpected state change.
- Tuning: sine A4 near 440 Hz, octave and cents offsets within defined tolerance; test using zero crossings or a frequency estimator over a sufficiently long window.
- Waveforms: verify phase, bounded output, reproducible noise and pulse duty cycle; check alias reduction against a naïve discontinuous oscillator at high but audible pitches. Choose and document an objective spectral/alias threshold with a small deterministic regression fixture.
- ADSR: attack, decay, sustain and release endpoints in frames; release mid-attack/decay, zero time stages, retrigger; silence after release.
- FM/phase modulation: ratio/index zero or identity cases, a modulated tone with expected additional spectral content and finite samples.
- Filters: relative attenuation of low/high frequency test tones for low/high/bandpass; stable under cutoff modulation and at extremes; no NaN/infinity.
- LFO/envelopes: intended periodic pitch, cutoff, pulse-width, amplitude and down-sweep effects. Test illegal combinations.
- Stereo: center equal-power channels, correct full pan behavior; track gain, layer gain and session gain scale output before protection.
- Delay: impulse arrives at correct sample offset and repeats with decaying feedback; independent channel/session buffers; finite feedback tails.
- Mix: polyphonic chords, overlapping repeated pitch identities, note stealing rule, voice release, predictable clipping/peak diagnostics, finite bounded output.
- Repeatability: same loaded document, seed, sample rate and render options produce identical samples when run repeatedly in the same runtime; rendering with irregular block sizes produces equivalent PCM; alternate seed changes noise.
- Shared renderer: offline and simulated worklet block rendering receive equivalent commands at the same frames and produce equivalent output.
- Sample rates: run primary DSP timing and pitch tests at 44,100 and 48,000 Hz.

### D. Sequencing and adaptive music

- Given a fixed-BPM song, assert exact absolute row-to-frame rounding at non-integer row duration and no cumulative drift after thousands of rows.
- Given repeated patterns, assert correct event order, absolute pitch/note duration, explicit note-offs and exact position.
- Given simultaneous note-offs and note-ons, dispatch offs first; tie-break by declared track/source order.
- Given a chord and overlapping notes, each note remains independently releasable.
- Given a note slide/vibrato/arpeggio, assert the modulation trajectory and no extra note triggers. Compare compact and equivalent structured events.
- Given a loop with intro/loop/outro, runtime loops without a missing or duplicated frame; transport is monotonic; disabling loop exits through outro; DSP delay/release state persists.
- Given a layer at silence, advance playback unchanged and restore at the expected musical position with bounded gain ramps; solo/mute does not change note timing.
- Given two different songs, crossfade over a known number of frames; verify old/new gain curves and independent delay/voice state. The old session is disposed once fade completes.
- Given an SFX during music, both play independently and music/SFX gains affect only intended buses; stopping music does not cut SFX.
- At 44.1 and 48 kHz play five [steps](../examples/sfx/step.yaml) 480 ms apart with `tailSeconds: 0.1`. Verify five audible attacks and a free slot after each tail. With the default tail the fifth request should report overload. Check a sustained note with zero and sub-frame tails, and a late echo with the default tail.
- Run 30 seconds in the mixer and browser with 63 steps every 480 ms, 30 ticks every second and a bell at 12 seconds. Start both recurring sounds at zero. Give only the bell the default tail. Compare all 94 sounds against individual renders, allowing for browser command latency. Expect at most three active effects, no overloads, clipping or gaps, and no active effects at the end.
- Given pause/resume and stop/restart, position semantics and state cleanup match SPEC.md; no stuck voices or unbounded queue growth.
- Given malformed runtime command, late command and voice/session saturation, remain responsive and return diagnostic without an audio-thread exception.

For adaptive scores, check exact beat, bar and pattern changes at fractional frame durations. Compare a room switch across irregular blocks, including the bridge onset and landing. Verify rapid reversals, a pause intersecting a scheduled switch, and stop with independent effects. Check that overlays preserve arrangement position, inserts return to the interrupted row, and only played markers are reported.

### E. CLI and WAV

- Run actual CLI subprocesses for valid/invalid paths and YAML; assert documented exit codes, stdout JSON vs stderr diagnostics.
- Check that `--version --json` reports the package and YAML versions separately and `inspect` identifies the loaded document. Load and rebundle songs with older instrument versions. Reject unsupported versions and adaptive fields on legacy songs.
- Render output header fields: RIFF/WAVE PCM format, sample rate, stereo, 16-bit, data size, correct interleaving and endianness.
- Frame count equals rounded musical duration plus rounded tail frames. For the planning song (32 rows, BPM 112, 4 rows/beat), 48 kHz one pass gives 205714 musical frames, plus 96000 for the default two-second tail.
- For intro/loop/outro and --loops N, assert exact expanded duration; no unbounded offline playback.
- Inspect --audio reports finite peak and RMS, overload counts. Audio is not normalized behind the user's back.
- bundle output is deterministic and standalone. Inputs are never overwritten.
- Test invalid arguments, unwritable output, same input/output path, duration cap and invalid sample rates. Use temporary directories independent of host separators.

### F. Browser player and integration

Manual initial gate (no third-party npm browser automation package required). If an existing external browser tool is available, automate these checks without adding npm packages.

1. Serve the built assets using the project-local dev server on localhost; open a current Chromium browser and Firefox. Confirm native module/worklet loading and no console exceptions.
2. Select an example, click Play, verify audio starts only after the user action; pause, resume, stop and replay.
3. Load the planning song and externally referenced instrument files through explicit file selection (and through a self-contained bundle). Try a malformed YAML file and check clear diagnostics.
4. Toggle loop; show current pattern, position and BPM. Leave running through several loops.
5. Mute/unmute one layer and change gain while playing; check alignment, no harsh clicks.
6. Crossfade between two songs; play SFX during crossfade; change music and SFX gains separately.
7. Export WAV and verify it opens in an independent audio player and has the expected duration.
8. Test a recent mobile Chromium browser and Safari where available; if not tested, disclose it and keep support unverified. Test narrow viewport, touch targets, user-gesture audio initialization and recovery after browser suspension.
9. Load the library in a minimal HTML page which does not import the reference player; test integration via only public exports.

### G. Performance and safety budgets (proposed release targets)

Record machine/browser/sample-rate details and measured results rather than pretending all hardware is equivalent.

- Reference load: 16 logical tracks, up to 32 simultaneous voices, common filters/modulation, stereo 48 kHz.
- With crossfade, keep two music sessions bounded; include independent SFX subject to total voice limit (proposed 96).
- DSP should render faster than real time with substantial headroom on a contemporary developer machine. A useful starting goal is 95th-percentile audio-block processing below 50% of its time budget under reference load. Measure locally; browser scheduling jitter and slow device measurements must be distinguished from computational cost.
- Run a 10-minute repeated-loop soak test; look for glitches, unbounded allocations, stuck voices, drift and memory growth. No per-sample objects or messages.
- Check low sample rate or high-frequency parameter extremes for finite output; no audio-rate exceptions on invalid/missing messages. Keep gain sensible and avoid excessive peaks.

### H. Listening checklist

Listen at moderate volume; test headphones and speakers where practical.

Open [Rooms of Light](../examples/game/README.md). Listen for a steady pulse in both directions between all three rooms. Request two moves before one exit, then change room during a bridge. Compare both discovery buttons and listen for a clean return. Pause and resume during a cue, trigger a door sound and stop the music, then try changing songs on a bar. Check for clicks, dropouts, unintended doubled notes or a lingering voice.

- Retro lead, bass and fast arpeggio sound distinct; pulse width changes are musical, not aliasing-dominated.
- Atmospheric pad has gradual onset and release; FM-like preset creates a clear timbre rather than excessive noise.
- Kick, snare and hi-hat can be identified as distinct synthesized percussion.
- Correct tempo, no dropouts while scrolling/resizing the player, no sudden glitches at pattern/loop boundaries.
- Crossfades and gain changes are smooth; sound effects do not unexpectedly drown out music.
- Long release/echo does not accumulate uncontrolled clipping or hang after stop.
- Listen to the repeated steps, pendulum and bell together. Check that the steps end cleanly, each tick is distinct and the bell rings out. Repeat the click in the [standalone example](../examples/integration/) during a music transition.

Document outcomes for each demo. If nobody actually listened, say so. Objective waveform tests cannot certify musical quality.

### I. AI usability acceptance

Give a coding agent only docs/FORMAT.md, a brief to make a new 8–16-bar original looping song, the example fixtures, and the CLI --help output. It should be able to author, validate, inspect and render the song without assistance from library internals, undocumented switches or a GUI. Assess malformed input feedback by asking it to fix a deliberately invalid note/ref. Record friction and simplify documentation/format where appropriate.
