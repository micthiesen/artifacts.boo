// Listen's audio encoding, done on the samples in the speech worker (no Web
// Audio: src/shared/sound.ts stays the only file that touches it).

/**
 * Where the sound in `pcm` begins and ends, in samples: the first and last 10 ms window louder
 * than `db` (the vendored timing.ts's threshold for silence). [0, 0] for silence throughout.
 */
export function speechBounds(pcm: Float32Array, rate: number, db = -45): [number, number] {
  const hop = Math.round(rate / 100);
  const floor = 10 ** (db / 20);
  const loud = (w: number) => {
    let s = 0;
    const end = Math.min(pcm.length, (w + 1) * hop);
    for (let i = w * hop; i < end; i++) s += pcm[i]! * pcm[i]!;
    return Math.sqrt(s / (end - w * hop)) > floor;
  };
  const windows = Math.ceil(pcm.length / hop);
  let first = 0;
  while (first < windows && !loud(first)) first++;
  if (first === windows) return [0, 0];
  let last = windows - 1;
  while (last > first && !loud(last)) last--;
  return [first * hop, Math.min(pcm.length, (last + 1) * hop)];
}

/** 16-bit mono WAV, peak-limited so nothing clips. */
export function toWav(pcm: Float32Array, rate: number): ArrayBuffer {
  let peak = 0;
  for (const s of pcm) peak = Math.max(peak, Math.abs(s));
  const gain = peak > 0.98 ? 0.98 / peak : 1;
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + pcm.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i]! * gain)) * 0x7fff, true);
  return buf;
}
