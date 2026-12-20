import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createAudioMixer, loadSong, renderSong } from "chipcadence";

const source = await readFile(new URL("../examples/sfx/step.yaml", import.meta.url), "utf8");

async function load(text) {
  const result = await loadSong(text);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  return result.value;
}

const step = await load(source);
const held = await load(source.replace("F3 2", "F3 5").replace("sustain: 0.05", "sustain: 1"));
const tick = await load(source.replace("rows: 5", "rows: 3").replace("F3 2", "F5 1"));
const bell = await load(await readFile(new URL("../examples/sfx/alert.yaml", import.meta.url), "utf8"));

test("invalid tails are rejected without reserving a slot", () => {
  const mixer = createAudioMixer({ sampleRate: 48_000 });
  for (const tailSeconds of [-1, NaN, Infinity, -Infinity, 600.01, "0.1", null]) {
    assert.throws(() => mixer.playSfx(step, { tailSeconds }), /tailSeconds/);
    assert.throws(() => renderSong(step, { tailSeconds }), /tailSeconds/);
  }
  assert.equal(mixer.state.activeSfx, 0);
  mixer.playSfx(step, { tailSeconds: 600 });
  assert.equal(mixer.state.activeSfx, 1);
});

function render(mixer, frames) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  mixer.render(left, right);
  return { left, right };
}

test("the default still saturates on the fifth step at 1920 ms", () => {
  const mixer = createAudioMixer({ sampleRate: 48_000 });
  for (let i = 0; i < 4; i++) {
    assert.equal(mixer.state.activeSfx, i);
    mixer.playSfx(step);
    render(mixer, 23_040);
  }
  assert.throws(() => mixer.playSfx(step), /Four sound effects/);
  render(mixer, 9600);
  assert.equal(mixer.state.activeSfx, 3);
});

for (const sampleRate of [44_100, 48_000]) {
  test(`music and default SFX keep late echoes for two seconds at ${sampleRate} Hz`, async () => {
    const echo = await load(source.replace("instrument: shoe", "instrument: shoe\n    delaySend: 1") +
      "\ndelay:\n  timeSeconds: 2\n  wet: 1\n  feedback: 0\n");
    const pcm = renderSong(echo, { sampleRate });
    const mixer = createAudioMixer({ sampleRate });
    mixer.load(echo);
    mixer.play();
    mixer.playSfx(echo);
    mixer.playSfx(tick, { tailSeconds: 0 });
    render(mixer, 2 * sampleRate);
    const late = render(mixer, pcm.musicalFrames - 1);
    assert.equal(mixer.state.status, "playing");
    assert.equal(mixer.state.activeSfx, 1);
    assert.ok(late.left.some(sample => Math.abs(sample) > 0.01));
    assert.ok(late.left.every((x, i) => Math.abs(x - 2 * pcm.left[2 * sampleRate + i]) < 1e-6));
    render(mixer, 1);
    assert.equal(mixer.state.status, "ended");
    assert.equal(mixer.state.activeSfx, 0);
  });

  test(`30 seconds of overlapping steps, ticks and a bell match all 94 sounds at ${sampleRate} Hz`, () => {
    const mixer = createAudioMixer({ sampleRate });
    const short = { tailSeconds: 0.1 };
    const sounds = [step, tick, bell].map(song => {
      const options = song === bell ? undefined : short;
      const pcm = renderSong(song, { sampleRate, ...options });
      assert.ok(pcm.peak > 0.01);
      return { song, options, pcm };
    });
    const events = [[12_000, sounds[2]]];
    for (let ms = 0; ms < 30_000; ms += 480) events.push([ms, sounds[0]]);
    for (let ms = 0; ms < 30_000; ms += 1000) events.push([ms, sounds[1]]);
    const stereo = () => [new Float32Array(30 * sampleRate), new Float32Array(30 * sampleRate)];
    const expected = stereo();
    const actual = stereo();
    let frame = 0;
    let peakSlots = 0;
    for (const [ms, { song, options, pcm }] of events.sort(([a], [b]) => a - b)) {
      const start = ms * sampleRate / 1000;
      mixer.render(actual[0].subarray(frame, start), actual[1].subarray(frame, start));
      frame = start;
      mixer.playSfx(song, options);
      peakSlots = Math.max(peakSlots, mixer.state.activeSfx);
      for (let i = 0; i < pcm.frames; i++) {
        expected[0][start + i] += pcm.left[i];
        expected[1][start + i] += pcm.right[i];
      }
    }
    mixer.render(actual[0].subarray(frame), actual[1].subarray(frame));
    assert.equal(peakSlots, 3);
    assert.equal(mixer.state.activeSfx, 0);
    assert.equal(mixer.state.stolenVoices, 0);
    for (const [channel, samples] of actual.entries()) {
      assert.ok(samples.every((x, i) => Math.abs(x) < 1 && Math.abs(x - expected[channel][i]) < 1e-6));
    }
  });

  test(`even sub-frame tails fade to zero without extending the effect at ${sampleRate} Hz`, () => {
    const mixer = createAudioMixer({ sampleRate });
    for (const tailSeconds of [0, 0.1 / sampleRate, 1 / sampleRate, 0.001]) {
      const pcm = renderSong(held, { sampleRate, tailSeconds });
      mixer.playSfx(held, { tailSeconds });
      const { left, right } = render(mixer, pcm.frames);
      assert.equal(mixer.state.activeSfx, 0);
      for (const channel of [left, right]) {
        assert.ok(channel.every(Number.isFinite));
        assert.ok(channel.some(sample => Math.abs(sample) > 0.05));
        assert.ok(Math.abs(channel.at(-2)) < 0.001);
        assert.ok(channel.at(-1) === 0);
      }
    }
  });

  test(`five steps 480 ms apart free their slots between strikes at ${sampleRate} Hz`, () => {
    const mixer = createAudioMixer({ sampleRate });
    const pcm = renderSong(step, { sampleRate, tailSeconds: 0.1 });
    assert.equal(pcm.musicalFrames, sampleRate === 48_000 ? 5714 : 5250);
    for (let i = 0; i < 5; i++) {
      assert.equal(mixer.state.activeSfx, 0);
      mixer.playSfx(step, { tailSeconds: 0.1 });
      const { left } = render(mixer, pcm.frames - 1);
      assert.ok(left.some(sample => Math.abs(sample) > 0.01));
      assert.equal(mixer.state.activeSfx, 1);
      render(mixer, 1);
      assert.equal(mixer.state.activeSfx, 0);
      render(mixer, sampleRate * 0.48 - pcm.frames);
    }
  });
}
