import assert from "node:assert/strict";
import { test } from "node:test";
import { compileSong, createAudioMixer, createSongRenderer, validateInstrument } from "chipcadence";

const tone = validateInstrument({
  version: 1, kind: "instrument", name: "Bell", oscillators: [{ wave: "sine" }],
  ampEnvelope: { attack: 0, decay: 0, sustain: 1, release: 0.01 },
}).value;
function phrase(rows, pitch) {
  return { rows, tracks: { voice: Array.from({ length: rows }, (_, row) =>
    ({ row, length: 1, notes: [pitch + row], velocity: 0.5 })) } };
}
const score = {
  version: "1.1.0", kind: "song", title: "Rooms", bpm: 137, rowsPerBeat: 2, beatsPerBar: 3, seed: 1, gain: 1,
  instruments: { tone }, tracks: { voice: { instrument: "tone", layer: "band", gain: 1, pan: 0, delaySend: 0 } },
  patterns: { main: phrase(8, 60), hall: phrase(8, 72), fill: phrase(2, 46), exit: phrase(4, 50) },
  sequence: ["main"], loop: { start: 0, end: 1 },
  markers: { east: { entry: 0, row: 2 }, west: { entry: 0, row: 6 }, landing: { entry: 0, row: 4 } },
  scenes: {
    inside: { variations: { main: "hall" } },
    quiet: { at: "beat", layers: { band: 0 }, fadeSeconds: 0.01 },
    street: { at: "pattern" },
    port: { exits: { east: { bridge: "fill", target: "landing" }, west: { bridge: "exit" } } },
  },
};
function block(mixer, frames) {
  const left = new Float32Array(frames);
  mixer.render(left, new Float32Array(frames));
  return left;
}
function start(sampleRate, song = score) {
  const mixer = createAudioMixer({ sampleRate });
  mixer.load(song);
  mixer.setLoop(true);
  mixer.play();
  return mixer;
}

for (const rate of [44100, 48000]) {
  const frame = row => Math.round(row * rate * 60 / 274);
  test(`bar changes preserve row phase and absolute clock across loops at ${rate} Hz`, () => {
    const mixer = start(rate);
    block(mixer, 93);
    mixer.setScene("quiet");
    mixer.setScene("inside");
    assert.equal(mixer.state.pendingScene, "inside");
    block(mixer, frame(6) - 93);
    assert.equal(mixer.state.scene, undefined);
    block(mixer, 1);
    assert.equal(mixer.state.scene, "inside");
    assert.equal(mixer.state.pattern, "hall");
    assert.equal(mixer.state.row, 6);
    block(mixer, frame(25) - frame(6) - 1);
    assert.equal(mixer.state.row, 1);
    mixer.setScene("quiet");
    block(mixer, frame(26) - frame(25));
    assert.equal(mixer.state.scene, "inside");
    const ramp = block(mixer, 1000);
    assert.ok(ramp.slice(1, 200).some(x => x !== 0));
    assert.ok(ramp.slice(500).every(x => x === 0));
    mixer.setScene("street");
    block(mixer, frame(32) - frame(26) - 1000);
    assert.equal(mixer.state.scene, "quiet");
    assert.ok(block(mixer, 3200).slice(2500).some(x => x !== 0));
    assert.equal(mixer.state.scene, "street");
    assert.equal(mixer.state.frame, frame(32) + 3200);
  });
}

const rate = 48000;
const at = row => Math.round(row * rate * 60 / 274);
test("each exit selects its own bridge, followed by a marker jump or the original row", () => {
  for (const [request, exit, bridge, arrival, row] of [[1, 2, "fill", 4, 4], [3, 6, "exit", 10, 6]]) {
    const mixer = start(rate);
    block(mixer, at(request));
    mixer.setScene("port");
    block(mixer, at(exit) - at(request) + 1);
    assert.equal(mixer.state.bridge, bridge);
    assert.equal(mixer.state.pattern, bridge);
    assert.equal(mixer.state.pendingScene, "port");
    const bridgeAudio = block(mixer, at(arrival) - at(exit) - 1);
    assert.ok(bridgeAudio.some(sample => Math.abs(sample) > 0.1));
    block(mixer, 1);
    assert.equal(mixer.state.scene, "port");
    assert.equal(mixer.state.row, row);
    assert.equal(mixer.state.bridge, undefined);
    assert.equal(mixer.state.frame, at(arrival) + 1);
  }
});

test("a request during a bridge is kept, repeated scene commands do not restart it", () => {
  const mixer = start(rate);
  block(mixer, 1);
  mixer.setScene("port");
  block(mixer, at(2) + 19);
  mixer.setScene("port");
  mixer.setScene("inside");
  block(mixer, at(6) - at(2) - 19);
  assert.equal(mixer.state.scene, "inside");
  assert.equal(mixer.state.row, 6);
  assert.equal(mixer.state.pendingScene, undefined);
  assert.throws(() => mixer.setScene("constructor"), /scene/i);
});

test("inserts return to the interrupted row, overlays leave the arrangement clock running", () => {
  for (const mode of ["insert", "overlay"]) {
    const mixer = start(rate);
    block(mixer, 43);
    mixer.playCue("exit");
    mixer.playCue("fill", "beat", mode);
    assert.equal(mixer.state.pendingCue, "fill");
    block(mixer, at(2) - 43 + 1);
    assert.equal(mixer.state.cue, "fill");
    assert.equal(mixer.state.pattern, mode === "insert" ? "fill" : "main");
    block(mixer, at(4) - at(2));
    assert.equal(mixer.state.row, mode === "insert" ? 2 : 4);
    assert.equal(mixer.state.cue, undefined);
    assert.equal(mixer.state.pendingCue, undefined);
  }
  const cursor = compileSong(score, rate).createCursor();
  cursor.playCue("fill", "beat", "overlay");
  assert.equal(cursor.takeNote(0).midiNote, 60);
  assert.equal(cursor.takeNote(0).midiNote, 46);
  assert.equal(cursor.takeNote(0), undefined);
});

test("inserts extend finite playback and reject invalid controls before changing state", () => {
  const renderer = createSongRenderer(score, { sampleRate: rate });
  renderer.playCue("fill");
  assert.throws(() => renderer.playCue("missing"), /pattern/i);
  assert.throws(() => renderer.playCue("fill", "row"), /grid/i);
  assert.throws(() => renderer.playCue("fill", "beat", "bad"), /mode/i);
  const audio = block(renderer, at(10));
  assert.ok(audio.slice(at(9)).some(value => Math.abs(value) > 0.1));
  assert.equal(renderer.position, undefined);
  assert.equal(renderer.elapsedMusicalFrames, at(10));
});

test("scheduled crossfades launch inside a block at beat, bar or pattern even after many loops", () => {
  for (const [grid, row] of [["beat", 82], ["bar", 84], ["pattern", 88]]) {
    const mixer = start(rate);
    block(mixer, at(81) + 1);
    mixer.crossfade({ ...score, sequence: ["hall"] }, 0.02, grid);
    assert.equal(mixer.state.pendingCrossfade, true);
    assert.throws(() => mixer.crossfade(score, 1), /crossfade/i);
    block(mixer, at(row) - at(81) - 7);
    assert.equal(mixer.state.crossfading, false);
    block(mixer, 128);
    assert.equal(mixer.state.pendingCrossfade, false);
    assert.equal(mixer.state.pattern, "hall");
    assert.equal(mixer.state.frame, 122);
    assert.equal(mixer.state.crossfading, true);
  }
});
test("pause freezes scheduled changes and stop discards them", () => {
  const mixer = start(rate);
  block(mixer, 42);
  assert.throws(() => mixer.crossfade(score, 0, "row"), /grid/);
  mixer.setScene("quiet");
  mixer.crossfade(score, 0.01, "bar");
  mixer.pause();
  block(mixer, at(8));
  assert.equal(mixer.state.pendingCrossfade, true);
  mixer.play();
  mixer.stop();
  block(mixer, 500);
  assert.equal(mixer.state.pendingScene, undefined);
  assert.equal(mixer.state.pendingCrossfade, false);
  mixer.play();
  block(mixer, at(7));
  assert.equal(mixer.state.frame, at(7));
});

test("markers identify actually played rows, including a bridge landing, once per crossing", () => {
  const events = [];
  const mixer = createAudioMixer({ sampleRate: rate, onMarker: event => events.push(event) });
  mixer.load(score);
  mixer.setLoop(true);
  mixer.play();
  block(mixer, 1);
  mixer.setScene("port");
  block(mixer, at(11) - 1);
  assert.deepEqual(events, [
    { id: "landing", entry: 0, row: 4, frame: at(4) },
    { id: "west", entry: 0, row: 6, frame: at(6) },
    { id: "east", entry: 0, row: 2, frame: at(10) },
  ]);
});

test("the starting room needs no bridge, and returning before an exit cancels a speculative move", () => {
  const mixer = createAudioMixer({ sampleRate: rate });
  mixer.load(score);
  mixer.setLoop(true);
  mixer.setScene("port");
  mixer.play();
  block(mixer, 1);
  assert.equal(mixer.state.scene, "port");
  mixer.setScene("quiet");
  mixer.setScene("port");
  block(mixer, at(3));
  assert.equal(mixer.state.bridge, undefined);
  assert.equal(mixer.state.pendingScene, undefined);
  assert.equal(mixer.state.row, 3);
});

test("an unreachable outro marker cannot trap a loop in a permanently pending scene", () => {
  const outro = {
    ...score, sequence: ["main", "main"], markers: { tail: { entry: 1, row: 0 } },
    scenes: { exit: { exits: { tail: { bridge: "fill" } } } },
  };
  const mixer = start(rate, outro);
  block(mixer, 1);
  assert.throws(() => mixer.setScene("exit"), /reachable/);
  mixer.setLoop(false);
  mixer.setScene("exit");
  assert.equal(mixer.state.pendingScene, "exit");
  mixer.setLoop(true);
  assert.equal(mixer.state.pendingScene, undefined);
});

test("a beat reached during the pause ramp still starts the new clock on that sample", () => {
  const mixer = start(rate);
  block(mixer, at(2) - 100);
  mixer.crossfade({ ...score, sequence: ["hall"] }, 0.1, "beat");
  mixer.pause();
  block(mixer, 400);
  assert.equal(mixer.state.status, "paused");
  assert.equal(mixer.state.pattern, "hall");
  assert.equal(mixer.state.frame, 140);
  mixer.play();
  block(mixer, 100);
  assert.equal(mixer.state.frame, 240);
});

test("after the last musical row, adaptive commands cannot stay pending through the tail", () => {
  const mixer = start(rate);
  mixer.setLoop(false);
  block(mixer, at(8) + 10);
  assert.throws(() => mixer.playCue("fill"), /ended/);
  assert.throws(() => mixer.setScene("quiet"), /ended/);
  assert.equal(mixer.state.pendingCue, undefined);
});
