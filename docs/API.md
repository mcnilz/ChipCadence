# Public API

The package exposes native ES modules. Node consumers can import `chipcadence`. Browser hosts can serve the emitted files. The browser playback entry is `chipcadence/browser` or `dist/browser/index.js`. Core APIs use no browser or Node globals. Use models produced by `validateInstrument` and `loadSong` as renderer inputs.

All three entries ship TypeScript declarations. The root entry works without DOM typings. The browser entry requires DOM types. `chipcadence/worklet` identifies the processor module for deployment tools. It runs only in an AudioWorklet scope. By default the player loads `browser/worklet.js` relative to its own module. A host that transforms or moves the player should serve the whole emitted JS tree and pass the URL of its `browser/worklet.js` in `workletUrl`. The [room audio example](../examples/game/README.md) shows a static installation with an import map.

## Authoring

`LIBRARY_VERSION` is the package SemVer. `FORMAT_VERSION` is the current YAML SemVer. Run `chipcadence --version --json` for both. `inspectSong(song).formatVersion` reports the individual document's format, interpreting legacy integer 1 as `1.0.0`. Inspection also lists scene and marker IDs, beats per bar, and the base arrangement's duration and note counts.

| API | Result |
|---|---|
| `parseYaml(source, file?)` | `{ ok: true, value, locations }` or `{ ok: false, diagnostics }`. Source locations use one-based lines and columns. |
| `validateInstrument(value, file?, locations?)` | Validates and returns an immutable instrument with defaults applied. |
| `validateSong(value, file?, locations?)` | Validates and returns an immutable song, which may still contain instrument references. |
| `await loadSong(source, resolver?, file?)` | Parses and validates a complete song. The resolver receives canonical slash-separated paths relative to the owning song, and returns text or a promise for text. |
| `bundleSong(song)` | Emits a deterministic standalone YAML document with inline instruments. A bundle must fit the 256 KiB single-document limit. |

Validation diagnostics expose a severity, code, message and available file, line, column and model path. Report file-not-found errors by throwing from an injected resolver. Assets selected by a user should resolve exclusively from their selected file set.

## Synthesis and tracking

- `createSynth({ sampleRate, instrument, gain?, pan?, maxVoices?, seed? })` creates a standalone synth. For a single sine, pass `envelope` in place of `instrument`. Use `scheduleNote({ midiNote, startFrame, endFrame, velocity? })` to hold each voice independently and `render(left, right)` to advance the clock.
- `compileSong(song, sampleRate, loops?)` provides row/frame counts, sequenced notes and position lookup. Each note has a MIDI pitch, start frame, end frame, velocity and optional effects. `inspectSong(song, sampleRate?)` provides serializable metadata.
- `createSongRenderer(song, { sampleRate, maxVoices? })` renders consecutive stereo blocks. Read `frame`, `position`, `activeVoices` and `stolenVoices`. It can loop at runtime through `setLoop(enabled)`.
- `renderSong(song, { sampleRate?, tailSeconds?, loops?, maxVoices? })` returns the complete stereo PCM, frame count and audio statistics. It defaults to 48 kHz, one pass through the sequence and a two-second tail. Explicit loops repeat only the loop region. It accepts 44,100 or 48,000 Hz and caps output at ten minutes and 1,000,000 expanded notes.
- `encodeWav16(sampleRate, left, right)` returns a `Uint8Array` containing stereo little-endian PCM16 RIFF/WAVE. It saturates samples outside ±1. The raw offline render retains authored gain and reports peak, RMS, clipped/non-finite samples and stolen voices.

Block outputs are equal-length, non-overlapping `Float32Array` channels. Frame 0 is the first sample. Times in synth envelopes and fades are seconds. Voices default to a 32-voice pool and accept a limit from 1 to 64.

## Adaptive playback

`createAudioMixer({ sampleRate })` exposes a host-neutral renderer with `load(song)`, `play()`, `pause()`, `stop()`, `dispose()` and `render(left, right)`. `state` reports the music status, frame, pattern, loop and crossfade state, active SFX count and stolen voices. Pause ramps down for five milliseconds before freezing the music clocks. Stop resets the music transport. Both leave SFX advancing. Finite music sessions mix a two-second tail, ending in a five-millisecond ramp.

- Use `setLoop(enabled)` to change whether the marked region wraps at its next seam.
- Use `setTrackGain(track, gain, seconds?)`, `setLayerGain(layer, gain, seconds?)` and `setSolo(layerOrNull)` for session mixing. Gains are linear 0–1. Session mix changes ramp over five milliseconds by default. At zero layer gain, notes and the transport continue.
- Use `crossfade(song, seconds, at?)` for an equal-power transition. Omit `at` for immediate playback. During playback, `"beat"`, `"bar"` or `"pattern"` schedules frame zero of the target on a source boundary. Each song keeps its own tempo. Durations range from zero to 30 seconds. Zero uses a five-millisecond ramp. Wait for the current scheduled or active crossfade to finish before starting another.
- Use `playSfx(song, options?)` to start an independent one-shot. The mixer allows four SFX sessions of eight voices each and two music sessions of 32 voices each. Use `setMusicGain`, `setSfxGain` and `setGain` for the music, SFX and final output respectively.

`createPlayer({ workletUrl?, context?, onState?, onDiagnostic?, onMarker? })` is the browser facade for the same controls. `play()` and `playSfx(song)` return promises and can initialize audio when called from a user gesture. `crossfade(song, seconds, at?)` resolves when the worklet starts the target. Stopping before that boundary rejects the promise. State updates are asynchronous. Close the player with `await player.dispose()`. A caller-owned AudioContext stays open.

### Repeated sound effects

Keep the player alive between effects. With a running AudioContext and connected worklet, `playSfx` posts the validated command before yielding to the caller. The first call may still load the worklet or resume audio. The returned promise does not indicate when the device plays the sound.

For the [short step](../examples/sfx/step.yaml), use `mixer.playSfx(step, { tailSeconds: 0.1 })` or `await player.playSfx(step, { tailSeconds: 0.1 })`. At 48 kHz the slot is free after 5,714 musical frames plus 4,800 tail frames, well before the next step at 480 ms. A subsequent `playSfx(bell)` still gets two seconds for its release and echoes.

`SfxOptions.tailSeconds` accepts finite numbers from 0 to 600 and defaults to 2. Playback rounds the tail to the nearest frame at the actual sample rate. Reserve enough time for release and delay. The slot stays occupied through the tail, even during silence. The final five milliseconds fade to zero within the allotted time. For shorter tails, including zero, the fade starts before the musical end.

An invalid duration raises a `RangeError` in the mixer and rejects the player promise before audio initialization. A fifth simultaneous effect raises a `RangeError` in the mixer. In the browser the promise covers sending the command. Listen for `onDiagnostic` (`WORKLET_COMMAND_FAILED`) for a full mixer. Treat `state.activeSfx` as asynchronous feedback. Deploy the player and worklet from the same build.

### Room changes and cues

The [room score](../examples/game/rooms.yaml) demonstrates [scene and marker definitions](FORMAT.md#markers-and-adaptive-scenes). The renderer, mixer and player expose these controls.

- `setScene(id)` selects the starting arrangement before the first rendered frame. During playback the scene waits for its grid or next eligible marker. Until then, a newer request replaces the old one. Requesting the current scene cancels a pending departure. A bridge already playing finishes, then the latest request can take the next eligible exit. A loop must contain a reachable exit for repeated transitions.
- A variation follows the original row, preserving tempo, voice releases and delay. A jump or inserted pattern releases currently held notes. Notes before the destination row are never retriggered. Write a new attack at the landing if needed. Scene layer ramps multiply manual layer, track and solo controls. A scene's omitted layers return to unity.
- `playCue(pattern, at = "beat", mode = "insert")` uses an existing pattern. An insert plays once, then resumes at the row that was about to play. An overlay keeps the arrangement moving, with underlying notes dispatched first. Both use music voices, layers and the music bus. For an independent one-shot use `playSfx`. In the browser request cues after `await player.play()`.
- The tracker keeps one pending scene and one pending cue. Cues wait while a bridge or another cue plays. A simultaneous scene request is evaluated first. Playback stops accepting future changes when the arrangement ends. Beat and bar grids count absolute rows from frame zero, including repeated and inserted rows. A request can use the current boundary until its first sample has been rendered.

Read `state.entry`, `row`, `pattern`, `scene`, `pendingScene`, `bridge`, `cue`, `pendingCue`, `pendingCrossfade` and `crossfading` for UI feedback. During an insert or bridge the pattern and row describe the insert and the entry identifies the return destination. `musicalFrames` describes the nominal arrangement. Runtime inserts and loops can extend playback.

Both mixer and player accept `onMarker({ id, frame, entry, row })`. It fires when the primary arrangement actually plays a marked row, including loop repeats and target landings. An exit replaced by a bridge does not fire. The mixer callback runs during rendering, so keep it short and defer control changes. Browser callbacks arrive after the audio block. Use them for game feedback and use the audio grid for timing. The [game example](../examples/game/) shows both.
