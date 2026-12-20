# Public API

The package exposes native ES modules. Node consumers can import `chipcadence`. Browser hosts can serve the emitted files. The browser playback entry is `chipcadence/browser` or `dist/browser/index.js`. Core APIs use no browser or Node globals. Use models produced by `validateInstrument` and `loadSong` as renderer inputs.

All three entries ship TypeScript declarations. The root entry works without DOM typings. The browser entry requires DOM types. `chipcadence/worklet` identifies the processor module for deployment tools. It runs only in an AudioWorklet scope. By default the player loads `browser/worklet.js` relative to its own module. A host that transforms or moves the player should serve the whole emitted JS tree and pass the URL of its `browser/worklet.js` in `workletUrl`. The [room audio example](../examples/game/README.md) shows a static installation with an import map.

## Authoring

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

`createAudioMixer({ sampleRate })` exposes a host-neutral renderer with `load(song)`, `play()`, `pause()`, `stop()`, `dispose()` and `render(left, right)`. `state` reports the music status, frame, pattern, loop and crossfade state, active SFX count and stolen voices. Pause ramps down for five milliseconds before freezing the music clocks. Stop resets the music transport. Both leave SFX advancing. Finite sessions mix a two-second tail, ending in a five-millisecond ramp.

- Use `setLoop(enabled)` to change whether the marked region wraps at its next seam.
- Use `setTrackGain(track, gain, seconds?)`, `setLayerGain(layer, gain, seconds?)` and `setSolo(layerOrNull)` for session mixing. Gains are linear 0–1. Session mix changes ramp over five milliseconds by default. At zero layer gain, notes and the transport continue.
- Use `crossfade(song, seconds)` for an equal-power transition. The target starts at its beginning as soon as the command takes effect. There is no beat or bar synchronization across songs. Use layers of one song for changes that must preserve musical position. Durations range from zero to 30 seconds. Zero uses a five-millisecond ramp. A crossfade in progress must finish before another starts.
- Use `playSfx(song)` to start an independent one-shot. The mixer allows four SFX sessions of eight voices each and two music sessions of 32 voices each. Use `setMusicGain`, `setSfxGain` and `setGain` for the music, SFX and final output respectively.

`createPlayer({ workletUrl?, context?, onState?, onDiagnostic? })` is the browser facade for the same controls. `play()` and `playSfx(song)` return promises and can initialize audio when called from a user gesture. `crossfade(song, seconds)` resolves when the worklet accepts the target. Port state updates are asynchronous. Pass a custom worklet URL when your host serves the worklet at a separate location, and close the player with `await player.dispose()`. A caller-owned AudioContext stays open. Use the [standalone browser integration](../examples/integration/) for working controls.
