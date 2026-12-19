# Continuing implementation with Codex

The first slice is implemented. Use the [README](README.md) to build, test, render and listen to the demo. The [implementation plan](docs/IMPLEMENTATION-PLAN.md) tracks verification and the next milestone. Review the first slice before starting the YAML-to-WAV path.

## Original bootstrap instructions

Extract the original planning archive into a new local repository. The archive contains the initial planning documents.

Run the following PowerShell 7 commands from the directory containing the archive.

```powershell
Expand-Archive -LiteralPath .\chipcadence-planning.zip -DestinationPath .\chipcadence
Set-Location .\chipcadence
git init
git add .
git commit -m "docs: define ChipCadence project and implementation baseline"
```

Open the repository in Codex and use this single prompt:

> Read AGENTS.md, SPEC.md, docs/FORMAT.md, docs/ACCEPTANCE.md and docs/IMPLEMENTATION-PLAN.md. This is a new independent project, ChipCadence. Use the installed Matt Pocock skills where appropriate, without repeating a setup or grill-me session for decisions already specified. Verify the local Node/TypeScript toolchain and initialize a minimal native ESM TypeScript project, with the latest stable TypeScript as the only npm dependency. Then implement the first vertical slice of the plan via tests first. Keep browser/Node dependencies out of the core. Run and report the build and tests, provide the exact PowerShell commands to render and audition the result, update milestone progress, and stop after the first slice for review. Do not add a framework, editor, extra package, remote deployment or unrelated feature. Ask only if a material unresolved decision blocks the slice.

After reviewing a slice, use the same skills and ask Codex to implement the next incomplete milestone. Keep the docs and example format synchronized with any deliberate revision.
