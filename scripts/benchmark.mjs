import { cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import { createAudioMixer, loadSong } from "chipcadence";

const sampleRate = 48_000;
const blockSize = 128;
const blockBudgetMs = 1000 * blockSize / sampleRate;
const soakSeconds = Number(process.argv[2] ?? 600);
if (process.argv.length > 3 || !Number.isInteger(soakSeconds) || soakSeconds < 1 || soakSeconds > 600) {
  throw new RangeError("Run node scripts/benchmark.mjs with an optional integer soak duration from 1 to 600 seconds.");
}

function referenceSource(title, tracks, transposition = 0) {
  const chords = ["C3,E3", "D3,F3", "E3,G3", "F3,A3", "G3,B3", "A3,C4", "B3,D4", "C4,E4"];
  return [
    "version: 1", "kind: song", `title: "${title}"`, "bpm: 120", "rowsPerBeat: 4", "gain: 0.6",
    "instruments:", "  voice:", "    version: 1", "    kind: instrument", "    name: Benchmark",
    "    oscillators:", "      - wave: sawtooth", "        gain: 0.45",
    "      - wave: pulse", "        pulseWidth: 0.35", "        gain: 0.2",
    "      - wave: sine", "        gain: 0.3",
    "    ampEnvelope:", "      attack: 0.01", "      decay: 0.1", "      sustain: 0.55", "      release: 0.08",
    "    filter:", "      type: lowpass", "      cutoffHz: 2400", "      q: 1.2",
    "    lfos:", "      - target: cutoffHz", "        rateHz: 1.1", "        depth: 450",
    "tracks:",
    ...Array.from({ length: tracks }, (_, index) => [
      `  track${index}:`, "    instrument: voice", "    gain: 0.12", "    delaySend: 0.2",
      `    pan: ${index % 2 ? 0.35 : -0.35}`,
    ]).flat(),
    "patterns:", "  pattern:", "    rows: 16", "    tracks:",
    ...Array.from({ length: tracks }, (_, index) => [
      `      track${index}:`, `        - "0 ${chords[(index + transposition) % chords.length]} 15 0.6"`,
    ]).flat(),
    "sequence:", "  - pattern", "loop:", "  start: 0", "  end: 1",
    "delay:", "  timeSeconds: 0.18", "  feedback: 0.3", "  wet: 0.2",
  ].join("\n");
}

async function score(title, tracks, transpose) {
  const result = await loadSong(referenceSource(title, tracks, transpose));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.value;
}

const first = await score("Reference mix", 16, 0);
const second = await score("Transition mix", 16, 2);
const effect = await score("Eight-voice effect", 4, 5);
const mixer = createAudioMixer({ sampleRate });
const left = new Float32Array(blockSize);
const right = new Float32Array(blockSize);

function start() {
  mixer.load(first);
  mixer.setLoop(true);
  mixer.play();
}

function measure(seconds) {
  const count = Math.ceil(seconds * sampleRate / blockSize);
  const times = new Float64Array(count);
  const probes = [];
  let peak = 0;
  const allocated = getHeapStatistics().total_allocated_bytes;
  const cpu = process.cpuUsage();
  for (let index = 0; index < count; index++) {
    const before = performance.now();
    mixer.render(left, right);
    times[index] = performance.now() - before;
    for (let frame = 0; frame < blockSize; frame++) {
      if (!Number.isFinite(left[frame]) || !Number.isFinite(right[frame])) {
        throw new Error(`Non-finite PCM at frame ${index * blockSize + frame}.`);
      }
      peak = Math.max(peak, Math.abs(left[frame]), Math.abs(right[frame]));
    }
    if (index === 0 || index === count - 1 || index % (60 * sampleRate / blockSize) === 0) {
      globalThis.gc?.();
      const { heapUsed, rss } = process.memoryUsage();
      probes.push({ seconds: index * blockSize / sampleRate, heapUsed, rss });
    }
  }
  const { user, system } = process.cpuUsage(cpu);
  const allocatedBytes = getHeapStatistics().total_allocated_bytes - allocated;
  let renderMs = 0;
  for (const ms of times) renderMs += ms;
  times.sort();
  return {
    renderedFrames: count * blockSize,
    processCpuMs: (user + system) / 1000,
    // Older Node versions may not expose V8's cumulative allocation counter.
    allocatedBytesPerFrame: Number.isFinite(allocatedBytes) ? allocatedBytes / (count * blockSize) : undefined,
    renderMs,
    p95Ms: times[Math.ceil(0.95 * count) - 1],
    maximumMs: times[count - 1],
    peak,
    steals: mixer.state.stolenVoices,
    clockFrame: mixer.state.frame,
    probes,
  };
}

start();
measure(1);
start();
const reference = measure(4);
start();
for (let index = 0; index < 4; index++) mixer.playSfx(effect);
mixer.crossfade(second, 2);
const crossfade = measure(2);
if (mixer.state.crossfading) throw new Error("The old session outlived its crossfade.");

// Use a fresh mixer so the soak clock and memory samples exclude previous sessions.
const soakMixer = createAudioMixer({ sampleRate });
mixer.dispose();
soakMixer.load(first);
soakMixer.setLoop(true);
soakMixer.play();
const runSoak = (renderer) => {
  const blocks = Math.ceil(soakSeconds * sampleRate / blockSize);
  const samples = [];
  let peak = 0;
  const startTime = performance.now();
  for (let index = 0; index < blocks; index++) {
    renderer.render(left, right);
    if (index === 0 || index === blocks - 1 || index % (60 * sampleRate / blockSize) === 0) {
      globalThis.gc?.();
      const { heapUsed, rss } = process.memoryUsage();
      samples.push({ frame: renderer.state.frame, heapUsed, rss });
    }
    for (let frame = 0; frame < blockSize; frame++) {
      if (!Number.isFinite(left[frame]) || !Number.isFinite(right[frame])) throw new Error("Non-finite soak PCM.");
      peak = Math.max(peak, Math.abs(left[frame]), Math.abs(right[frame]));
    }
  }
  const { frame, stolenVoices } = renderer.state;
  if (frame !== blocks * blockSize) throw new Error("The loop clock drifted during the soak.");
  return { frame, elapsedMs: performance.now() - startTime, peak, stolenVoices, samples };
};

console.log(JSON.stringify({
  node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, sampleRate, blockSize, blockBudgetMs,
  reference, crossfade, soak: runSoak(soakMixer),
}, null, 2));
