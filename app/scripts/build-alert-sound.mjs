// The iPhone's get-off alert sound, ios/App/App/ride-alert.wav: 4 s (the system's own notification sound is over in 1). Three times the same
// rising three-note chime, each a little louder. The notes lie where a phone's small speaker is loudest and carry overtones, so that they
// are heard through a pocket and over an engine. Synthesized here, so there is no recording to license.
//   node scripts/build-alert-sound.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const RATE = 22_050;
const SECONDS = 4;
/** When each chime starts (s), and how loud it is. */
const CHIMES = [
  [0, 0.75],
  [1.3, 0.9],
  [2.6, 1],
];
/** Its notes: start within the chime (s), pitch (Hz: E6, G#6, B6) and how long it rings (s). */
const NOTES = [
  [0, 1318.5, 0.3],
  [0.18, 1661.2, 0.3],
  [0.36, 1975.5, 0.9],
];
/** Each overtone as [multiple of the pitch, share]. */
const OVERTONES = [
  [1, 1],
  [2, 0.45],
  [3, 0.2],
];
const PEAK = 0.95;

const samples = new Float64Array(RATE * SECONDS);
for (const [chime, loud] of CHIMES)
  for (const [start, pitch, ring] of NOTES) {
    const from = Math.round((chime + start) * RATE);
    for (let i = 0; i < ring * RATE && from + i < samples.length; i++) {
      const t = i / RATE;
      // A 4 ms attack, then ringing out to nothing at `ring`.
      const envelope = Math.min(1, t / 0.004) * (1 - t / ring) ** 1.5;
      let v = 0;
      for (const [multiple, share] of OVERTONES) v += share * Math.sin(2 * Math.PI * pitch * multiple * t);
      samples[from + i] += loud * envelope * v;
    }
  }
const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);

const wav = Buffer.alloc(44 + samples.length * 2);
wav.write('RIFF', 0, 'ascii');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8, 'ascii');
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); // PCM
wav.writeUInt16LE(1, 22); // mono
wav.writeUInt32LE(RATE, 24);
wav.writeUInt32LE(RATE * 2, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36, 'ascii');
wav.writeUInt32LE(samples.length * 2, 40);
samples.forEach((v, i) => wav.writeInt16LE(Math.round((v / peak) * PEAK * 32_767), 44 + i * 2));
writeFileSync(fileURLToPath(new URL('../ios/App/App/ride-alert.wav', import.meta.url)), wav);
