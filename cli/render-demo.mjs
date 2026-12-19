import { writeFile } from "node:fs/promises";
import { createSynth, encodeWav16 } from "chipcadence";

const sampleRate = 48_000;
const bpm = 112;
const frameAt = beat => Math.round(beat * 60 * sampleRate / bpm);
const synth = createSynth({
  sampleRate,
  gain: 0.38,
  envelope: { attack: 0.012, decay: 0.11, sustain: 0.55, release: 0.15 },
});

// Each phrase lists beat, MIDI pitch, length in beats, and velocity.
const melody = [
  [0,    62, 0.68, 0.88],
  [0.75, 65, 0.42, 0.72],
  [1.25, 69, 0.68, 0.82],
  [2,    72, 0.44, 0.80],
  [2.5,  71, 0.38, 0.67],
  [3,    67, 0.70, 0.73],

  [4,    64, 0.42, 0.81],
  [4.5,  67, 0.42, 0.67],
  [5,    74, 0.76, 0.86],
  [6,    72, 0.44, 0.71],
  [6.5,  69, 0.44, 0.72],
  [7,    65, 0.75, 0.75],

  [8,    62, 0.67, 0.85],
  [8.75, 69, 0.43, 0.71],
  [9.25, 71, 0.62, 0.76],
  [10,   65, 0.42, 0.68],
  [10.5, 64, 0.40, 0.65],
  [11,   62, 0.61, 0.80],
];

for (const [beat, midiNote, duration, velocity] of melody) {
  synth.scheduleNote({ midiNote, startFrame: frameAt(beat), endFrame: frameAt(beat + duration), velocity });
}

const left = new Float32Array(frameAt(12));
const right = new Float32Array(left.length);
for (let offset = 0; offset < left.length; offset += 1024) {
  synth.render(left.subarray(offset, offset + 1024), right.subarray(offset, offset + 1024));
}

const output = process.argv[2] ?? "first-melody.wav";
await writeFile(output, encodeWav16(sampleRate, left, right));
console.log(`${output} · ${left.length} frames · stereo PCM16 · ${sampleRate} Hz`);
