# ChipCadence — Agent Instructions

Read SPEC.md first, then docs/FORMAT.md, docs/ACCEPTANCE.md and docs/IMPLEMENTATION-PLAN.md. These contain the implementation baseline and proposed decisions. Keep changes consistent with them; update docs and fixtures together when a proposed decision is refined.

## Non-negotiable constraints

- Browser-first, native ESM, TypeScript, MIT. TypeScript is the only npm development dependency. Its official, optional platform packages for the native compiler are the only allowed transitive packages. Use the latest stable release when bootstrapping and commit the exact lockfile. No React/Vite, no YAML package, no @types/node, no DSP library, no external test framework.
- Core synth, tracker, validation and offline renderer must be usable without browser globals or Node globals. Browser and Node adapters may use host APIs only at their boundaries.
- YAML instrument/song authoring is the primary workflow. Do not replace it with JSON source or add a full YAML implementation beyond the documented grammar.
- Original synth, instruments, songs and SFX. Do not emulate a named chip or recreate proprietary music, graphics or interfaces.
- No graphical authoring editor or DAW for the initial release. The reference player and CLI must use public library APIs, not alternate implementations.
- No hidden network requests, telemetry, runtime npm packages or server requirement. Do not publish, deploy, push or create remote repositories unless explicitly asked.

## Engineering approach

- Work in small, tested vertical slices. Start with a playable note and deterministic rendering; don't construct a large abstract architecture before evidence.
- Keep one owner for musical timing, note allocation, format semantics and gain state. Choose direct functions and cohesive modules; a generic framework or plugin system is not needed.
- Prefer discriminated unions, readonly validated models, explicit units and finite bounded parameters. Never execute data from YAML. Collect meaningful diagnostics with source location/path.
- Keep audio processing predictable, allocation-conscious and free of asynchronous work per sample. Use actual sample rate and a fixed seeded PRNG.
- Automated tests are a requirement, including malformed input, audible-quality proxies, timing, note-off behavior, loop transitions, crossfade, layer gain changes, voice saturation and dependency hygiene.
- Use the installed Matt Pocock skills when applicable. Read the actual installed skill instructions; do not assume particular commands or skill names. No redundant setup/grilling cycle if the supplied specification answers the question. Ask only when a consequential product decision is genuinely missing.
- Run a build and tests before reporting a slice complete. State explicitly if browser playback/listening has not been tested; passing numerical tests is not proof of good sound.
- Development commands should work on Windows with PowerShell 7. Use Node built-ins in scripts so they do not depend on Unix tools (rm, grep, cp, bash) or require WSL.
- Maintain implementation progress in the repository's existing issue/workflow system; if none exists, use a small checked milestone list in docs/IMPLEMENTATION-PLAN.md. Don't create parallel trackers.

## Definition of done

A behavior is complete when its public contract, implementation, automated regression coverage, relevant example and concise docs agree. User-visible commands and API examples must actually work. For audio features, also carry out or explicitly request the manual listening checks from docs/ACCEPTANCE.md.
