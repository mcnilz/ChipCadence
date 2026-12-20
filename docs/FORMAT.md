# ChipCadence YAML format 1.1.0

The [minimal song](../examples/minimal/song.yaml) exercises the YAML-to-WAV path. The [retro song](../examples/planning/song.yaml) and [instrument showcase](../examples/timbres/song.yaml) demonstrate expressive patches and tracker effects. Browser and CLI use the same format validator.

## 1. Restricted YAML profile

Support a deterministic subset of YAML 1.2, not arbitrary YAML. No dependencies.

| Supported | Not supported |
|---|---|
| UTF-8, optional BOM, LF/CRLF, final newline optional | Multi-document streams, directives, document markers |
| Block mappings with unique keys; block sequences | Flow mappings/sequences, empty collection shorthand |
| Two spaces per indentation level, blank lines | Tabs in indentation; ambiguous indentation |
| Whole-line comments and inline comments after whitespace, outside quoted strings | Anchors, aliases, merges, tags, references, executable values |
| Double-quoted JSON-compatible strings on one line | Single quotes, folded/literal blocks, multiline strings |
| Plain scalar tokens matching `[A-Za-z0-9_./-]+` (numbers and booleans take precedence) | YAML implicit date, hex, octal, scientific, null, special floats |
| Boolean literals `true`, `false`; decimal integers and finite decimal fractions (optional leading minus) | Yes/no implicit booleans, coercing invalid types |

Map keys match `[A-Za-z][A-Za-z0-9_-]*`. Reject duplicates and reserved prototype-mutating keys (including `__proto__`, `prototype`, `constructor`). Parse into safe records rather than invoking property setters. A mapping entry is `key: value` or `key:` followed by an indented collection. A list item is `- value`, `-` followed by an indented collection, or `- key: value` with further mapping entries two spaces deeper than the dash. Reject tabs, dangling entries, malformed quotes and unsupported syntax. Strings with punctuation, whitespace, sharps or commas must be quoted. The parser must not round/coerce invalid values; schema validation checks types and ranges.

Use context-aware tokenization for comments and quotes; `"C#4"` is a note, not a comment. Decimal numbers must round-trip through the JavaScript number representation, and integers must be safe integers. Return diagnostics with 1-based line and column when available. Model-path diagnostics (for example `patterns.intro.tracks.lead[0]`) accompany semantic failures. Reject unknown keys at every schema level. Require explicit version on each standalone document.

The format accepts up to 256 KiB per source and 4 MiB of loaded source, nesting of 16 levels, 64 tracks, 128 instruments, 256 patterns, 1,024 sequence entries and 100,000 authored events. Offline output is limited to ten minutes including its tail and 1,000,000 expanded pitches. These limits are checked before allocating render buffers. Asset loading uses the resolver supplied by the host.

## 2. Shared conventions

- `version` is required on every song and instrument. Use the Semantic Version `1.1.0` for new files. The YAML format version is independent of the library package version.
- The reader accepts stable `1.0.x` and `1.1.x` versions. The patch is a nonnegative safe integer without leading zeros. The legacy integer `1` has the semantics of `1.0.0`. Unknown major or minor versions, prerelease suffixes and build metadata are rejected.
- Use `kind: instrument` for instruments and `kind: song` for songs.
- IDs match map keys and are case-sensitive.
- All numeric bounds below are inclusive unless noted. Values must be finite.
- Time in synthesis uses seconds; song durations use musical rows; frequency uses Hz; pitch offsets use cents (100 cents = a semitone); gains/velocity are linear amplitude; pan -1 = left, +1 = right.
- Pitches use uppercase note letters A–G, optional # or b accidental, octave number 0–8. Convert to MIDI note number and reject outside 0–127. C4 = MIDI 60, A4 = MIDI 69 = 440 Hz. Reject misspellings rather than guessing.
- Omitted optional fields receive exactly the documented defaults; no silent type coercion. No unspecified audio parameters from previous notes/patterns.

## 3. Instrument document

```yaml
version: 1.1.0
kind: instrument
name: "Soft pulse lead"
oscillators:
  - wave: pulse
    gain: 0.55
    pulseWidth: 0.32
  - wave: triangle
    gain: 0.25
    detuneCents: 7
ampEnvelope:
  attack: 0.015
  decay: 0.09
  sustain: 0.65
  release: 0.12
filter:
  type: lowpass
  cutoffHz: 2800
  q: 0.8
lfos:
  - target: pitchCents
    rateHz: 5
    depth: 12
```

### Top-level instrument fields

| Key | Type/range | Default |
|---|---|---|
| version | supported YAML format version | required |
| kind | instrument | required |
| name | string, 1–128 chars | required |
| oscillators | list of 1–3 oscillator mappings | required |
| ampEnvelope | ADSR mapping below | required |
| gain | 0–1 | 0.7 |
| filter | filter mapping below | bypass |
| pitchEnvelope | modulation envelope mapping | disabled |
| filterEnvelope | modulation envelope mapping (requires filter) | disabled |
| lfos | list of 1–2 LFO mappings | disabled |

### Oscillator

| Key | Type/range | Default |
|---|---|---|
| wave | sine, triangle, sawtooth, pulse, noise | required |
| gain | 0–1 | 1 |
| transpose | integer semitones, -48–48 | 0 |
| detuneCents | -100–100 | 0 |
| pulseWidth | 0.05–0.95; only for pulse | 0.5 |
| phaseMod | mapping below; not for noise | disabled |

Each oscillator receives note pitch plus transpose/detune and voice pitch modulation. Noise does not track oscillator pitch. For noise, reject explicit transpose, detuneCents, pulseWidth and phaseMod properties; voice-wide pitch modulation affects only pitched oscillators. Oscillator phases begin at zero on each note. Noise uses xorshift32 (shifts 13, 17 and 5) with per-oscillator state derived from the song seed and note creation order. Pulse and saw use PolyBLEP, and triangle uses PolyBLAMP. Pitch steps and filter cutoff are capped at 45% of the actual sample rate. Mix oscillator gains linearly with headroom; do not normalize individual notes based on oscillator count.

`phaseMod` contains required `ratio` (0.25–16, multiplier of oscillator frequency), required `index` (0–8 radians). Use a sine modulator. This is a fixed phase-modulation primitive providing FM-like timbre, not a model of a named chip.

### ADSR mapping

Required fields `attack`, `decay`, `release`: seconds, 0–10; `sustain`: 0–1. Attack starts from 0 at note-on, reaches 1; decay approaches sustain; sustain holds until note-off; release approaches 0 from its current value. Use consistent linear stages in v1, with exact sample-frame boundaries and short de-click handling when needed. Zero durations advance immediately to next stage.

Modulation envelopes use these same four fields plus required `amount`: pitch envelope -4800–4800 cents; filter envelope -12000–12000 Hz. Multiply normalized envelope output by amount and add to base parameter; negative amount sweeps downward. Amp envelope still determines voice lifetime.

### Filter

Required `type`: lowpass, highpass, bandpass. Required `cutoffHz`: 20–20000. Optional `q` 0.1–12, default 0.707. Clamp dynamic cutoff below Nyquist at actual sample rate, regardless of authored frequency.

### LFO

Required `target`, `rateHz` (0.1–30), `depth` (see below); optional `wave`: sine (default), triangle. The signal is bipolar [-1, 1] starting at phase zero on note-on. LFO values are summed by target and clamped safely.

| target | depth | application |
|---|---|---|
| pitchCents | 0–1200 | add cents to pitched oscillators |
| cutoffHz | 0–12000 | add Hz; requires filter |
| pulseWidth | 0–0.45 | add to width of all pulse oscillators; requires pulse |
| amplitude | 0–1 | multiply voice amplitude by max(0, 1 + LFO sum) |

## 4. Song document

A song contains instruments (references or inline), logical tracks, reusable patterns and order list. Use compact sparse notation for ordinary notes. Use the structured form when effects are required.

```yaml
version: 1.1.0
kind: song
title: "Example"
bpm: 120
rowsPerBeat: 4
seed: 42
instruments:
  lead: instruments/lead.yaml
tracks:
  melody:
    instrument: lead
    gain: 0.55
    pan: -0.15
    layer: base
patterns:
  phrase:
    rows: 16
    tracks:
      melody:
        - "0 C4 4 0.8"
        - "4 E4 4 0.7"
        - "8 G4 4"
        - "12 E4 4"
sequence:
  - phrase
  - phrase
loop:
  start: 0
  end: 2
```

### Top-level keys

| Key | Type/range | Default |
|---|---|---|
| version | supported YAML format version | required |
| kind | song | required |
| title | string, 1–128 chars | required |
| bpm | 30–300 | required |
| rowsPerBeat | integer 1–16 | 4 |
| beatsPerBar | integer 1–16 | 4 |
| seed | integer 0–4294967295 | 1 |
| gain | 0–1, session initial gain | 0.7 |
| instruments | map of IDs to relative ref or inline instrument | required, nonempty |
| tracks | map of track IDs to track definitions | required, 1–64 |
| patterns | map of pattern IDs to pattern definitions | required, nonempty |
| sequence | list of pattern IDs in playback order | required, nonempty |
| loop | mapping below | no runtime loop region |
| delay | mapping below | disabled |
| markers | map of 1–256 IDs to sequence positions | omitted |
| scenes | map of 1–64 IDs to adaptive scenes | omitted |

An external instrument is a relative path to an instrument document. No remote URLs, absolute paths, traversal above authorized root or arbitrary include statements. Inline instrument mappings contain the same full fields as standalone instruments including version and kind. Each instrument declares its own supported version, independent of the song and other instruments. References are relative to the owning song. A bundled document inlines every instrument and preserves IDs, order, and declared versions. A song must not reference another song as an instrument.

### Track

Required `instrument` (declared instrument ID). Optional `gain`: 0–1, default 1; `pan`: -1–1, default 0; `layer`: ID, default main; `delaySend`: 0–1, default 0. A nonzero delay send requires a song delay bus. Track order as declared is stable for diagnostics and same-frame ordering. Layer names are inferred from tracks.

### Pattern

Required `rows`: integer 1–256. Optional `tracks`: mapping of existing track IDs to a nonempty list of event entries; omit for a silent pattern. Omitted song tracks have no new events in that pattern. Notes must fit within pattern bounds; amp release and echoes may extend past the boundary. All patterns in the sequence must exist.

A silent pattern can be represented by `rows` and omitting `tracks`; this is the only empty pattern form. (No empty map syntax.)

### Note event (compact)

```text
row notes length [velocity]
```

Quoted YAML string. Split on ASCII spaces; 3 or 4 fields. Row is a zero-based integer in 0..rows-1, notes is one pitch or comma-separated pitches with no whitespace, length is an integer 1..remaining rows, and velocity is 0..1, default 0.8. Notes on the same row of one track must be combined into a chord; reject duplicate pitches or duplicate start rows. Different start rows may overlap, including repeated pitches; each scheduled voice has its own identity/off command. Silence uses gaps, not sentinel notes. Explicit duration governs sustain.

Example: `"4 C4,E4,G4 8 0.65"`. This triggers a chord at row 4, holds it for 8 rows and schedules three corresponding note-offs at row 12.

### Note event (structured, equivalent but with optional effects)

```yaml
- row: 4
  notes: "C4,E4,G4"
  length: 8
  velocity: 0.65
  effects:
    slide:
      cents: 100
      rows: 4
    vibrato:
      rateHz: 5
      depthCents: 20
    arpeggio:
      stepRows: 0.5
      offsets:
        - 0
        - 4
        - 7
```

Required `row`, `notes` (one string), `length`; optional `velocity`, same semantics as compact form. `effects` optional. Effects may be combined; begin at note-on, operate only while held, and freeze their current pitch modulation during release (amp/pitch/filter envelopes and instrument LFOs continue as usual). There is no global tracker effect memory.

- slide: required `cents` -2400–2400; required `rows` > 0 and <= note length (may be fractional). Add a linear pitch offset from 0 to target, then hold target for remaining note length.
- vibrato: required `rateHz` 0.1–30; required `depthCents` 0–1200. Sine modulation starts at phase zero.
- arpeggio: required `stepRows` 0.125–16; required `offsets`: list of 1–16 integers -24–24 semitones. Cycle offsets in declared order without retriggering envelopes. For a chord, apply the same offset to each pitch.
- The combined note effects add to oscillator pitch. Convert row fractions to elapsed sample frames using musical timing; test sample boundaries and combinations.

### Delay bus

Required `timeSeconds` 0.01–2; optional `feedback` 0–0.95 default 0.25; optional `wet` 0–1 default 0.25. Stereo delay processes the sum of track sends independently per side. Delay state lasts across patterns and loop boundaries. Crossfading sessions have independent delay buffers. Dry signals are not reduced by sending.

### Loop region

`start`: zero-based sequence index, inclusive. `end`: exclusive index > start and <= sequence length. At playback, after the last row of sequence entry end-1, perform the first row of start without inserting a sample. If loop is disabled, play all entries once, including any outro. If loop enabled, play intro and repeat region indefinitely until stopped or loop disabled; disabling continues through the end of the current region and then outro. Rendered loops are finite as specified in SPEC.md. No resetting effect state at the loop seam.

The CLI can render multiple passes of just the region with `render song.yaml -o cue.wav --loops 3`. It plays entries before `start` once, entries from `start` through `end - 1` three times, then entries starting at `end` once. `inspect song.yaml --audio --loops 3 --json` reports both the one-pass arrangement duration and the rendered duration including the tail.

### Markers and adaptive scenes

The `beatsPerBar`, `markers`, and `scenes` fields require a song version of `1.1.0` or a compatible `1.1.x` patch version.

A marker names a position in the arrangement. It requires a zero-based sequence index `entry` and a zero-based `row` within the pattern at that index. Each position may have one marker. If a pattern appears in several sequence entries, each entry has its own positions.

A scene describes changes that a game can request during playback. Each scene must contain at least one of the following fields.

| Key | Type/range | Playback behavior when omitted |
|---|---|---|
| at | `beat`, `bar`, or `pattern` | `bar` for a scene without `exits` |
| layers | map of 1–64 declared layer IDs to gains from 0 to 1 | unity scene gain for every layer |
| variations | map of 1–256 sequence pattern IDs to alternate pattern IDs | use the original patterns |
| fadeSeconds | seconds, 0–30 | 0.05 |
| bridge | declared pattern ID | continue without a bridge |
| target | declared marker ID | continue in the arrangement without jumping to a marker |
| exits | map of 1–256 source marker IDs to routes | use the transition grid |

Beat and bar grids use `rowsPerBeat` and `beatsPerBar`. Use `at: pattern` for pattern boundaries. A scene can specify either `at` or `exits`. Each exit waits for its source marker and specifies a `bridge`, a `target`, or both. An exit field takes precedence over the same field on the scene. The scene supplies any omitted route field. A bridge plays once before playback continues at the target, if specified.

Each variation key must appear in `sequence`. The alternate may be outside the sequence and must have the same number of rows as the original. A layer gain change keeps that layer on the musical clock. A scene with only `at` restores original patterns and unity scene gains at the selected grid.

```yaml
beatsPerBar: 4
markers:
  landing:
    entry: 0
    row: 0
  turn:
    entry: 1
    row: 12
scenes:
  calm:
    at: bar
  alert:
    at: beat
    layers:
      drums: 0.75
    variations:
      phrase: alertPhrase
  break:
    bridge: fill
    exits:
      turn:
        target: landing
```

In this excerpt, declare `drums` on at least one track, include `phrase` in the sequence, give `alertPhrase` the same row count as `phrase`, and declare `fill` as a bridge pattern.

## 5. Packaging and diagnostics

`bundle` emits UTF-8, two-space block YAML using double-quoted strings where needed, stable identifiers and fully inline instrument definitions. A bundle must validate and produce equivalent audio at the same seed, sample rate and render options as the unbundled song. Parsing the emitted bytes again is part of the test.

Validation must find wrong versions, unsupported syntax, malformed scalars, unknown keys, missing fields/assets, out-of-range values, conflicting events, invalid references, loop errors and limits. Diagnostic shape (stable for v1 CLI JSON):

```json
{
  "diagnostics": [
    {
      "severity": "error",
      "code": "INVALID_NOTE",
      "file": "song.yaml",
      "line": 23,
      "column": 11,
      "path": "patterns.phrase.tracks.melody[0]",
      "message": "Expected a pitch such as C4 or F#3."
    }
  ]
}
```

Codes are machine-readable, messages human-readable; line/column may be omitted only when no source location exists. Include diagnostics from referenced files and identify their paths. Do not silently substitute invalid data.

## 6. Authoring guidance for AI agents

1. Read this reference and the closest example; do not invent unsupported keys or syntax.
2. Choose instruments by role, establish tempo and pattern lengths, and write reusable motifs.
3. Give every note an explicit duration; leave headroom across overlapping voices, sends and layers.
4. Create an intentional loop seam; check that a muted layer stays rhythmically aligned when restored.
5. Run validate, inspect and render. Fix errors; inspect peak/clipping and listen before calling a composition finished.
6. Keep melodies, presets and names original; no existing commercial game music or sampled recordings in examples.
