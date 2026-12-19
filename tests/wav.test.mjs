import assert from "node:assert/strict";
import { test } from "node:test";
import * as chipcadence from "chipcadence";

test("WAV contains a little-endian stereo PCM16 header and interleaved frames", () => {
  const left = Float32Array.of(0, -1, 0.5);
  const right = Float32Array.of(1, -0.5, 0);

  const wav = Buffer.from(chipcadence.encodeWav16(44_100, left, right));

  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 48);
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt32LE(16), 16);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 44_100);
  assert.equal(wav.readUInt32LE(28), 176_400);
  assert.equal(wav.readUInt16LE(32), 4);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), 12);
  assert.equal(wav.length, 56);
  assert.deepEqual(
    Array.from({ length: 6 }, (_, index) => wav.readInt16LE(44 + index * 2)),
    [0, 32767, -32768, -16384, 16384, 0],
  );
});

test("WAV clips out-of-range samples without normalizing other samples", () => {
  const wav = Buffer.from(chipcadence.encodeWav16(48_000, Float32Array.of(-2, 0.25), Float32Array.of(2, 0)));

  assert.equal(wav.readInt16LE(44), -32768);
  assert.equal(wav.readInt16LE(46), 32767);
  assert.equal(wav.readInt16LE(48), 8192);
});

test("WAV rejects invalid sample rates, unequal channels and non-finite samples", () => {
  const sample = Float32Array.of(0);
  assert.throws(() => chipcadence.encodeWav16(0, sample, sample), /sample rate/i);
  assert.throws(() => chipcadence.encodeWav16(48_000, sample, new Float32Array(0)), /equal lengths/);
  assert.throws(() => chipcadence.encodeWav16(48_000, sample, Float32Array.of(NaN)), /finite/);
});
