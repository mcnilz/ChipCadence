import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createPlayer } from "../dist/browser/index.js";
import { createSongRenderer, loadSong } from "../dist/index.js";

class Wire {
  messages = [];
  closed = false;
  postMessage(message) { this.messages.push(structuredClone(message)); }
  receive(message) { this.onmessage?.({ data: structuredClone(message) }); }
  close() { this.closed = true; }
  lastState() { return this.messages.findLast(({ type }) => type === "state")?.state; }
}

let Processor;
const sampleRate = 48_000;
globalThis.sampleRate = sampleRate;
globalThis.AudioWorkletProcessor = class { port = new Wire(); };
globalThis.registerProcessor = (name, implementation) => {
  assert.equal(name, "chipcadence-player");
  Processor = implementation;
};
await import("../dist/browser/worklet.js");

const root = new URL("../examples/minimal/", import.meta.url);
const source = await readFile(new URL("song.yaml", root), "utf8");
const loaded = await loadSong(source, (path) => readFile(new URL(path, root), "utf8"));
assert.equal(loaded.ok, true);
const song = loaded.value;

function render(processor, length) {
  const left = new Float32Array(length).fill(NaN);
  const right = new Float32Array(length).fill(NaN);
  const active = processor.process([], [[left, right]]);
  return { left, right, active };
}

function start() {
  const processor = new Processor();
  processor.port.receive({ type: "load", revision: 1, song });
  processor.port.receive({ type: "play", revision: 1 });
  return processor;
}

test("worklet playback processes identical PCM to the shared renderer", () => {
  const processor = start();
  const shared = createSongRenderer(song, { sampleRate });
  assert.equal(processor.port.lastState().sampleRate, sampleRate);
  assert.equal(processor.port.lastState().pattern, song.sequence[0]);
  for (const size of [128, 16, 512, 127, 4096]) {
    const expectedLeft = new Float32Array(size);
    const expectedRight = new Float32Array(size);
    shared.render(expectedLeft, expectedRight);
    const { left, right } = render(processor, size);
    assert.deepEqual(left, expectedLeft);
    assert.deepEqual(right, expectedRight);
  }
  assert.equal(processor.port.lastState().frame, shared.frame);
  assert.equal(processor.port.lastState().musicalFrames, shared.musicalFrames);
});

test("pause freezes the audio clock after the fade and stop resets it", () => {
  const processor = start();
  render(processor, 250);
  processor.port.receive({ type: "pause", revision: 1 });
  const paused = render(processor, 300);
  assert.equal(processor.port.lastState().status, "paused");
  assert.equal(processor.port.lastState().frame, 490);
  assert.ok(paused.left.slice(240).every((sample) => sample === 0));
  assert.ok(render(processor, 1000).left.every((sample) => sample === 0));

  processor.port.receive({ type: "play", revision: 1 });
  assert.equal(processor.port.lastState().frame, 490);
  assert.equal(processor.port.lastState().status, "playing");
  render(processor, 300);
  processor.port.receive({ type: "stop", revision: 1 });
  render(processor, 300);
  assert.equal(processor.port.lastState().status, "stopped");
  assert.equal(processor.port.lastState().frame, 0);

  processor.port.receive({ type: "play", revision: 1 });
  const fresh = start();
  assert.deepEqual(render(processor, 512).left, render(fresh, 512).left);

  processor.port.receive({ type: "dispose" });
  assert.equal(render(processor, 128).active, false);
});

test("the worklet rejects malformed, stale and excessive commands without throwing", () => {
  const processor = start();
  const reference = start();
  processor.port.receive({ type: "gain", gain: NaN });
  processor.port.receive({ type: "play", revision: 0 });
  assert.equal(processor.port.lastState().status, "playing");
  assert.deepEqual(render(processor, 128).left, render(reference, 128).left);
  const excessive = structuredClone(song);
  excessive.patterns[song.sequence[0]].rows = Number.MAX_SAFE_INTEGER;
  assert.doesNotThrow(() => processor.port.receive({ type: "load", revision: 2, song: excessive }));
  const malformed = structuredClone(song);
  Object.values(malformed.instruments)[0].oscillators[0].phaseMod = { ratio: 1, index: Infinity };
  assert.doesNotThrow(() => processor.port.receive({ type: "load", revision: 3, song: malformed }));
  assert.equal(processor.port.lastState().status, "playing");
  assert.deepEqual(render(processor, 2048).left, render(reference, 2048).left);
  processor.port.receive({ type: "stop", revision: 1 });
  render(processor, 256);
  assert.equal(processor.port.lastState().status, "stopped");
  assert.deepEqual(processor.port.messages.filter(({ type }) => type === "diagnostic").map(({ diagnostic }) => diagnostic.code),
    ["WORKLET_COMMAND_INVALID", "WORKLET_COMMAND_STALE", "WORKLET_LOAD_FAILED", "WORKLET_LOAD_FAILED"]);
});

test("the worklet acknowledges crossfades and keeps effects playing when music stops", () => {
  const processor = start();
  processor.port.receive({ type: "crossfade", revision: 1, request: 1, song, seconds: 0.1 });
  assert.equal(processor.port.lastState().crossfading, true);
  assert.deepEqual(processor.port.messages.findLast(({ type }) => type === "crossfade"),
    { type: "crossfade", revision: 1, request: 1 });
  processor.port.receive({ type: "crossfade", revision: 1, request: 2, song, seconds: 0.1 });
  const rejected = processor.port.messages.findLast(({ type }) => type === "crossfade");
  assert.equal(rejected.request, 2);
  assert.match(rejected.error, /current crossfade/);

  processor.port.receive({ type: "playSfx", song });
  assert.equal(processor.port.lastState().activeSfx, 1);
  processor.port.receive({ type: "stop", revision: 1 });
  const stopped = render(processor, 512);
  assert.equal(processor.port.lastState().status, "stopped");
  assert.equal(processor.port.lastState().crossfading, false);
  assert.equal(processor.port.lastState().activeSfx, 1);
  assert.ok(stopped.left.slice(240).some((sample) => sample !== 0));
});

test("the facade initializes in the play call, suppresses stale work, and disposes its node", async () => {
  const calls = [];
  const nodePort = new Wire();
  let resolveModule;
  const moduleReady = new Promise((resolve) => { resolveModule = resolve; });
  globalThis.AudioWorkletNode = class {
    port = nodePort;
    constructor(_context, name, options) {
      assert.equal(name, "chipcadence-player");
      assert.deepEqual(options.outputChannelCount, [2]);
    }
    connect() { calls.push("connect"); }
    disconnect() { calls.push("disconnect"); }
  };
  const context = {
    sampleRate,
    state: "suspended",
    destination: {},
    audioWorklet: {
      addModule(url) {
        calls.push(url);
        return moduleReady;
      },
    },
    resume() {
      calls.push("resume");
      this.state = "running";
      return Promise.resolve();
    },
    async close() { calls.push("close"); },
  };
  const states = [];
  const player = createPlayer({ context, workletUrl: "/chip/worklet.js", onState: (state) => states.push(state) });
  const malformed = { ...song, instruments: { sine: "tone.yaml" } };
  assert.throws(() => player.load(malformed), TypeError);
  assert.equal(player.state.status, "idle");
  player.load({ ...song, loop: { start: 0, end: 1 } });
  assert.equal(player.state.status, "ready");
  assert.deepEqual(calls, []);
  assert.throws(() => player.setGain(Infinity), RangeError);
  player.setGain(0.5);
  player.setMusicGain(0.25);
  player.setSfxGain(0.75);
  player.setLoop(true);
  player.setTrackGain("melody", 0.25);
  player.setLayerGain("main", 0.75);
  player.setSolo("main");
  const pending = player.play();
  assert.deepEqual(calls, ["/chip/worklet.js", "resume"]);
  player.pause();
  resolveModule();
  await pending;
  assert.deepEqual(nodePort.messages.map(({ type }) => type),
    ["gain", "musicGain", "sfxGain", "load", "loop", "trackGain", "layerGain", "solo"]);
  assert.deepEqual(nodePort.messages.slice(0, 3).map(({ gain }) => gain), [0.5, 0.25, 0.75]);

  await player.play();
  assert.deepEqual(nodePort.messages.at(-1), { type: "play", revision: 1 });
  nodePort.receive({
    type: "state", revision: 0, state: { ...player.state, status: "ended", frame: 96, musicalFrames: 96, sampleRate },
  });
  assert.equal(player.state.status, "ready");
  nodePort.receive({
    type: "state", revision: 1, state: { ...player.state, status: "playing", frame: 32, musicalFrames: 96, sampleRate },
  });
  assert.equal(player.state.status, "playing");
  assert.equal(player.state.frame, 32);

  const next = {
    ...song,
    tracks: { another: song.tracks.melody },
    patterns: { phrase: { ...song.patterns.phrase, tracks: { another: song.patterns.phrase.tracks.melody } } },
  };
  const failed = player.crossfade(next, 1);
  const rejected = assert.rejects(failed, /could not start/);
  await new Promise(setImmediate);
  assert.equal(nodePort.messages.at(-1).type, "crossfade");
  nodePort.receive({ type: "crossfade", revision: 1, request: 1, error: "The target could not start." });
  await rejected;
  assert.throws(() => player.setTrackGain("another", 0.5), /Unknown track/);
  const fade = player.crossfade(next, 1);
  await new Promise(setImmediate);
  assert.equal(nodePort.messages.at(-1).type, "crossfade");
  nodePort.receive({ type: "crossfade", revision: 1, request: 2 });
  await fade;
  player.setTrackGain("another", 0.5);
  assert.equal(nodePort.messages.at(-1).id, "another");
  await player.playSfx(song);
  assert.equal(nodePort.messages.at(-1).type, "playSfx");

  await player.dispose();
  await player.dispose();
  assert.equal(states.at(-1).status, "disposed");
  assert.deepEqual(nodePort.messages.at(-1), { type: "dispose" });
  assert.equal(nodePort.closed, true);
  assert.deepEqual(calls, ["/chip/worklet.js", "resume", "connect", "disconnect"]);
});
