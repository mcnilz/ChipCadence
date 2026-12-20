# ChipCadence — Product and Engineering Specification

- Status: implementation baseline, 2026-12-19
- License: MIT

## 1. Purpose

ChipCadence is a dependency-free, browser-oriented music and sound synthesis library. It allows people and AI coding agents to author instruments, complete songs and sound effects as small, readable YAML documents and play them in games or a standalone reference player.

ChipCadence is an independent project designed for integration into games.

ChipCadence is an original virtual sound chip with a fixed, expressive synthesis architecture. It can produce retro chiptune sounds and also modern atmospheric and electronic sounds. It is not a SID, Yamaha, console-chip, tracker-file or other proprietary hardware/software emulator.

### Product constraints (agreed)

- TypeScript for the library; use the latest stable TypeScript release at implementation setup and pin it in the lockfile.
- TypeScript is the only allowed npm development dependency. Its official, optional platform packages for the native compiler are the only allowed transitive packages. No runtime npm dependencies, framework, bundler, YAML library, test framework, audio library or Node typings package.
- Browser-first, ESM, no server requirement for playback. CLI runs on a current supported Node.js LTS version; no Node dependency in the browser/core code.
- Fixed synthesis signal architecture, not a freely wired modular graph.
- Versioned YAML instrument and song documents, with a deliberately restricted YAML subset.
- Authoring is file-based and AI-friendly. No tracker editor, piano-roll editor or full DAW in the initial release.
- Standalone synthesizer API and tracker API; independent from the reference player.
- Adaptive game music: seamless loops, crossfades, dynamic layer mixing and concurrent sound effects.
- A player, CLI, documentation, original presets and demo compositions.
- MIT distribution; original implementation, original presets and original demo melodies. Do not copy existing game assets or claim compatibility with a historical chip.

### Success example

A coding agent reads the format reference, writes an instrument and a song in YAML, runs `chipcadence validate`, renders the song to WAV, inspects diagnostics, and then plays the same files using the browser player. The game loads that song and crossfades into another scene without gaps or restarting its musical clock. An effect such as a door opening can play while the background song continues.

## 2. Scope for 1.0

| Capability | Required |
|---|---|
| Oscillators | Sine, triangle, sawtooth, variable-width pulse, noise |
| Instrument | 1–3 oscillators, individually tuned and mixed, amplitude ADSR |
| Sound shaping | Low/high/band-pass resonant filter, pitch/filter envelopes, LFO, oscillator phase modulation (FM-like timbre) |
| Mixer | Stereo pan, track/layer/master gain control, a shared stereo echo/delay bus per session |
| Sequencing | Tempo, rows, patterns, pattern sequence, explicit note lengths, chords, rests, loop region |
| Tracker effects | At minimum pitch slides/glides, arpeggios and vibrato, with documented timing |
| Adaptive playback | Concurrent playback sessions, crossfade, layer ramps, music and SFX controls |
| Data | Reusable instrument YAML, song YAML, inline instruments, self-contained packaging |
| CLI | validate, inspect, render and bundle; deterministic results and machine-readable diagnostics |
| Browser player | Load demo or selected files, play/pause/stop, loop, gain, position, per-track/layer mix, WAV export |
| Quality | Deterministic/offline audio core, automated tests, reference fixtures, listening checklist |
| Examples | Retro, ambient adventure, electronic, percussion and original sound effects |

Later, only if demanded: free modulation graphs, multiple FM operators/algorithms, sample playback, ring modulation, reverb, MIDI, importing historical tracker formats, graphical editing, live composition APIs and MCP. No cloud service or AI provider integration is necessary for the workflow.

## 3. Architecture

```mermaid
flowchart TD
    Y[Versioned YAML] --> P[Parser + validator]
    P --> C[Validated instrument / song model]
    C --> Q[Tracker transport + event compiler]
    C --> D[Synth / DSP core]
    Q --> D
    D --> R[Sample-frame renderer + mixer]
    R --> W[Browser AudioWorklet adapter]
    R --> F[Offline WAV renderer]
    W --> B[Browser / game public player API]
    F --> N[Node CLI]
    F --> E[Browser WAV export]
```

The same synth and timing code runs in both contexts. Domain code must not import DOM, Web Audio, filesystem, network or Node APIs. Host operations (loading assets, real-time port messaging, disk I/O, download) belong to thin adapters. The player and CLI consume public library APIs. A single TypeScript compilation and plain native modules are preferred; no unnecessary packages or generic plugin architecture.

Proposed source layout, not a mandatory file count:

```text
src/
  format/     bounded YAML parser, validation, model, asset resolution contracts
  synth/      oscillators, envelopes, filter, voices, delay, mixer
  tracker/    patterns, note/effect events, transport
  render/     shared block renderer, offline PCM, WAV encoding
  browser/    AudioWorklet processor, asynchronous player facade
  index.ts    platform-independent public API
cli/          thin Node ESM shell + built-in filesystem operations
player/       plain HTML, CSS, TypeScript (reference player)
tests/        Node built-in tests; browser smoke checklist
examples/     original reusable instruments, songs and sound effects
docs/         format and contributor reference
```

Keep a flat module structure until concrete coupling warrants more subdivisions. The CLI shell may use plain `.mjs` to avoid pulling in @types/node; all domain logic remains TypeScript. Tests may be `.mjs` and import compiled ESM. Use Node's standard library and built-in test runner. If worklet-specific TS declarations are missing, add only minimal local declarations; don't install a dependency.

### Public API intent (illustrative names, not frozen signatures)

- `parseYaml(text)`, `validateInstrument(data)`, `validateSong(data)`: structured values or actionable diagnostics.
- `loadSong(source, resolver)`: resolve instrument references, validate and produce a self-contained song model; do not make implicit network requests in core.
- Synthesizer: create a renderer with sample rate and limits, add instrument, schedule note-on/off at integer sample frames, render a stereo block. This API must work without the tracker.
- Tracker: compile validated song/patterns to musical events, control transport, expose position, play/pause/stop.
- Browser facade: initialize/resume from a user gesture, load a resolved song, play/pause/stop, request loop, set track or layer gain, crossfade to another song, trigger an SFX, report state and dispose.
- Offline: render a finite song to stereo PCM, serialize PCM to WAV; no browser audio device required.

Expose supported APIs in a short typed reference; reject invalid arguments before rendering. Keep worklet deployment URL configurable by the host. A library user must be able to integrate emitted JS and the worklet module without importing the reference UI.

## 4. Sound engine

### Voice signal path

```mermaid
flowchart LR
    N[Note / velocity] --> O[1–3 oscillators]
    M[Pitch envelope + LFO] --> O
    O --> X[Oscillator mix]
    X --> F[Resonant filter]
    H[Filter envelope + LFO] --> F
    F --> A[Amp ADSR]
    A --> P[Gain + stereo pan]
    P --> L[Track + layer gain]
    L --> B[Dry session mix]
    L --> E[Shared delay send]
    E --> B
    B --> Z[Session gain]
```

Track/layer gain controls both the dry signal and its ongoing contribution to the delay send; session gain controls both dry and wet outputs. A muted layer continues advancing in musical time.

- Oscillator phase accumulates from frequency and actual sample rate. Saw/pulse (and triangle, where needed) must use an appropriate band-limited approach such as PolyBLEP or band-limited tables; no raw naïve discontinuities as the final implementation.
- Pulse width is continuously variable within safe limits.
- Noise is generated using a specified seeded PRNG; avoid Math.random in the audio path.
- Tuning uses 12-tone equal temperament, A4 = 440 Hz, C4 = MIDI note 60; ratios and cents are documented.
- Each oscillator may have a simple optional sine phase modulator with fixed ratio and modulation index (no arbitrary FM graph).
- ADSR uses seconds, normalized sustain level; release starts from the actual current envelope value. Zero-length stages have explicit, tested behavior. Add click-free parameter/gain ramps where abrupt changes are not intentional.
- Optional pitch and filter envelopes use ADSR shape to modulate pitch in cents and cutoff in Hz, respectively. Optional LFOs target pitch, cutoff, pulse width or amplitude; range and routing are explicit in the format.
- One optional resonant low/high/band-pass filter per voice. Clamp valid cutoff below Nyquist and Q to safe ranges; test finite output under modulation.
- A delay bus per playback session supports delay time, feedback and wet mix; independent session state enables crossfades. Feedback must be strictly below 1. Use a bounded ring buffer.
- Stereo mixing uses equal-power pan; gain and velocity are linear amplitude. Use reasonable headroom and report peak/overload; protect final device output from non-finite/out-of-range samples. Do not silently normalize offline renders.
- Silence and note release must not leak voices. Use bounded voice pools and a deterministic voice-stealing policy (prefer released, then oldest active; stable tie-break by creation order).
- Proposed defaults: 16 logical tracks per song supported (at least 8), 32 active voices per session, up to 64 tracks/voices per song/session only if explicitly configured and within safety limits, bounded total voices across sessions. A chord uses multiple voices, not extra logical tracks. Make limits explicit and test overload. Tune exact default limits via benchmarks before 1.0 while preserving ordinary 16-track use.
- Correctness at 44.1 kHz and 48 kHz is a release gate; calculate from actual sample rate, never hard-code device sample rate.

## 5. Tracker and playback

Timing uses integer musical row boundaries converted deterministically to absolute sample-frame boundaries. For a fixed-BPM song, frame at absolute row R = round(R * sampleRate * 60 / (bpm * rowsPerBeat)). Do not accumulate rounded per-row durations or use the UI/event-loop clock as the audio clock. Same-frame note-offs precede note-ons; stable track/source order resolves ties.

Track identity and instrument binding are stable throughout a song. Patterns define their length and per-track sparse rows. The order list references patterns; repeating patterns does not duplicate their definitions. Each note event contains explicit length in rows and velocity. Chords are supported on one track. A missing row is no new event; existing notes continue until their scheduled off. Pitch effects are deterministic and scoped to their note event (see format).

A loop is a half-open interval of sequence entries, with optional intro outside it. Real-time transport repeats the region continuously, without resetting oscillator/envelope/filter/delay state or the absolute audio clock. Repeated notes retrigger only according to the authored events. Looping must not introduce buffer gaps. Note releases and echo tails may overlap boundaries. Authored discontinuities remain possible and should be diagnosed/listened to rather than hidden by arbitrary whole-song silence.

Adaptive playback:

- Each song session has a local transport and DSP/effect state, with mix gain ramp.
- Pause freezes that session's musical/effect clock; resume continues from the same frame, with short gain ramps to avoid clicks. Stop releases/resets the session and position.
- A crossfade starts the target song from its beginning and ramps the old/new gains over the requested duration on the audio timeline. Equal-power curve by default. A zero fade uses a short de-click ramp. The source beat, bar or pattern boundary can schedule the start.
- A song can declare scenes with layer gains, equal-length pattern variations, marker exits, bridge patterns and destination markers. The tracker changes rooms on its own sample clock. A cue can play over the arrangement or interrupt it and return to the unconsumed row. The browser reports markers with their song frame for game feedback.
- A layer groups tracks. Setting layer gain to 0 attenuates the dry signal and its ongoing sends without stopping events/voices/transport. Already-generated delay tails may decay naturally. Fade in/out, mute and solo use gain ramps.
- SFX uses a separate bounded session/bus and can be scheduled independently of music. Author multi-note SFX as short one-shot song documents; a single-note effect can also use an instrument directly through the synth API. Stopping music does not stop SFX. Separate gains are exposed for music, SFX and final output.
- Browser state messages are asynchronous, not a timing source. No per-sample messages or allocations in the render block; send compact events/batches. Port protocol validates message types and reinitializes only explicitly.
- Real-time code should not throw on malformed/late external messages. Reject invalid control values at the facade; handle late commands at the next feasible frame, signal diagnostics, and keep rendering. Use explicit lifecycle/error states.

## 6. Authoring, player, CLI

### YAML workflow

YAML is the source of truth. No full general-purpose YAML parser is required. Implement only the declared grammar in [docs/FORMAT.md](docs/FORMAT.md), with strict diagnostics (file, line/column where available, model path, error code). Schema validation must not silently ignore unsupported fields. Preserve version semantics; reject versions not understood. Resolve relative local references via an injected resolver, block paths outside the allowed root, detect cycles and missing files; no eval or executable YAML.

One common model is produced by parsing/validation in both hosts. Provide a canonical bundle export in YAML containing inline instruments so a song can be loaded standalone without maintaining external file paths.

### CLI

Node ESM executable; npm package/bin entry after compilation; runnable directly using `node` during development. Document PowerShell 7 commands; no global installation required.

```powershell
chipcadence validate examples/retro/song.yaml
chipcadence inspect examples/retro/song.yaml --json
chipcadence render examples/retro/song.yaml -o retro.wav
chipcadence render examples/retro/song.yaml -o loop.wav --loops 3 --tail 2 --sample-rate 48000
chipcadence bundle examples/retro/song.yaml -o retro.bundle.yaml
```

- validate: parse, resolve, validate format/relationships/limits; success exit 0, validation failure exit 1, usage or I/O failure exit 2. Human diagnostics to stderr; structured `--json` on stdout when requested.
- inspect: report title, BPM, pattern/sequence lengths, duration, track/instrument/layer names, loop bounds, event/voice estimate; optional `--audio` computes rendered peak, RMS, overload/non-finite counts and per-track activity where practical using finite offline rendering.
- render: finite stereo PCM WAV (16-bit little-endian RIFF/WAVE by default), 48 kHz default, configurable 44.1/48 kHz and tail duration (default 2 s). Render sequence once by default, ignoring the runtime loop region. With `--loops N`, render intro once, loop region N times, then outro once. Reject `--loops` for songs without a loop. Declare exact output frame count and any clipping in diagnostics. Cap render length / allocation and give a clear actionable error; stream WAV or choose bounded chunking for longer supported renders.
- bundle: resolves external instruments and emits a valid equivalent inline YAML song; no unresolved file references. Never change original input files.

### Reference browser player

A small, responsive application built using plain HTML/CSS/TS and the public API.

- Select supplied example songs or load YAML from explicitly chosen local files (file set or directory; provide fallback instructions and bundled single-file option). Support relative paths in the selected file set without implicitly requesting network resources. Load examples from application-controlled paths.
- Show title, transport position, duration, current pattern, tempo; Play/Pause/Stop, optional loop toggle, master and separate music/SFX gains, track/layer controls, crossfade demo and SFX trigger.
- Play must initialize/resume audio in a user gesture; explain unsupported audio worklets / insecure context / missing assets. Use localhost or secure-context hosting for development.
- Show validation diagnostics with file/line/path, and provide WAV download from the same renderer. No visual music editor in 1.0.
- Optional simple peak meters or spectrum/waveform as diagnostics, not mandatory for the first vertical slice.
- The player must not own synth/tracker business logic. Running the library does not require the player.

## 7. Original examples / AI usability

Provide a compact format reference describing every property, valid ranges, defaults, timing, note notation and mistakes. Give a minimal complete song and progressively richer examples. Provide reusable original bass, lead, pad, kick, snare and hi-hat patches and example SFX (e.g. UI click, door, alert). Provide original retro, ambient adventure and electronic songs demonstrating patterns, chords and loops. No sampled commercial recordings or recognizable melodies copied from existing games.

A coding agent must be able to author new music from the reference and examples alone. Give structured validation errors and stable JSON inspection output. See [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) and [docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md).

## 8. Proposed defaults and decisions to revisit with evidence

The user agreed product direction and major scope, not every DSP algorithm or numerical limit. The signal path, note syntax, sample rates, voice limits, CLI design and first-release operational limits in this baseline are engineering proposals. Implement the smallest working versions and document justified adjustments; do not silently change agreed constraints or compatibility semantics.

- Use a single shared TypeScript PCM renderer rather than separate Web Audio oscillator and offline implementations.
- Agent-authored sparse row notation is preferred over a dense tracker cell grid.
- YAML and the library use independent semantic versions. Read the original numeric format 1 as 1.0.0. Format 1.1 adds optional adaptive fields. Preserve backward readability and explicit document versions when bundling.
- No package publication or external deployment implied by this specification.
