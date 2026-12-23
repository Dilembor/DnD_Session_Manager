const dense = {
  body: 275,
  touch: 1240,
  decay: 5.5,
  texture: 0.52,
  level: 1,
};
export const clicks = [
  dense,
  { ...dense, touch: 960, texture: 0.31, level: 0.68 },
  { ...dense, body: 215, touch: 1010, decay: 7 },
  { ...dense, body: 345, decay: 3.5, level: 0.76 },
  { ...dense, body: 325, touch: 1440 },
  { ...dense, body: 240, touch: 1080 },
];
export const sampleRate = 48000;
export function synthesize({
  body,
  touch,
  decay,
  texture,
  level,
}: (typeof clicks)[number]) {
  const data = new Float32Array(Math.ceil(sampleRate * decay * 0.009));
  let energy = 0;
  let seed = 73;
  let low = 0,
    smooth = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / sampleRate;
    const ms = t * 1000;
    // A rounded pressure pulse under a shorter, muted contact sound.
    const phase = 2 * Math.PI * body * (t + 0.0017 * (1 - Math.exp(-ms / 2.6)));
    const pulse = Math.sin(phase) + 0.27 * Math.sin(phase * 1.86);
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    low += 0.23 * (seed / 2147483648 - low);
    smooth += 0.23 * (low - smooth);
    const contact = Math.sin(2 * Math.PI * t * touch) + 2.3 * smooth;
    const attack = 1 - Math.exp(-ms / 0.65);
    data[i] =
      attack *
      attack *
      (pulse * Math.exp(-ms / decay) +
        texture * contact * Math.exp(-ms / 2.35));
    energy += data[i] ** 2;
  }
  // Match energy across the full click, including its tail.
  const gain = Math.sqrt(9 / energy) * level;
  return data.map((x) => x * gain);
}
