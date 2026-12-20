import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bundleSong, createAudioMixer, loadSong } from "chipcadence";

const file = new URL("../examples/game/rooms.yaml", import.meta.url);
const result = await loadSong(await readFile(file, "utf8"), path => readFile(new URL(path, file), "utf8"));
assert.ok(result.ok, JSON.stringify(result.diagnostics));

test("the packaged room score keeps its variations, exits and discovery motif", async () => {
  assert.deepEqual(Object.keys(result.value.scenes), ["atrium", "garden", "vault"]);
  assert.ok(result.value.patterns.cue);
  assert.deepEqual(await loadSong(bundleSong(result.value)), result);
});

test("room transitions have continuous, block-size-independent audio across the bridge and landing", () => {
  const song = result.value;
  const sampleRate = 48_000;
  function play(size) {
    const mixer = createAudioMixer({ sampleRate });
    mixer.load(song);
    mixer.setLoop(true);
    mixer.setScene("atrium");
    mixer.play();
    const pcm = new Float32Array(150_000);
    const right = new Float32Array(pcm.length);
    let frame = 0;
    function until(end) {
      while (frame < end) {
        const to = Math.min(frame + size, end);
        mixer.render(pcm.subarray(frame, to), right.subarray(frame, to));
        frame = to;
      }
    }
    until(113);
    mixer.setScene("garden");
    until(80_000);
    assert.equal(mixer.state.scene, "garden");
    mixer.setScene("vault");
    until(pcm.length);
    assert.equal(mixer.state.scene, "vault");
    assert.equal(mixer.state.stolenVoices, 0);
    return pcm;
  }
  const pcm = play(127);
  assert.deepEqual(pcm, play(8192));
  assert.ok(pcm.every(x => Number.isFinite(x) && Math.abs(x) < 1));
  for (const boundary of [48_000, 72_000, 120_000, 144_000]) {
    assert.ok(pcm.subarray(boundary, boundary + 1024).some(x => Math.abs(x) > 0.01));
    assert.ok(Math.abs(pcm[boundary] - pcm[boundary - 1]) < 0.02);
  }
});
