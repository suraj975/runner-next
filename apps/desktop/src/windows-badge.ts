const glyphs: Record<string, number[]> = {
  0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7],
  4: [5, 5, 7, 1, 1], 5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 2, 2, 2],
  8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], '+': [0, 2, 7, 2, 0]
};

/** Electron's Windows taskbar overlay takes a 16x16 BGRA bitmap. */
export function waitingIcon(n: number): Buffer | null {
  if (!n) return null;
  const label = n > 99 ? '99+' : String(n);
  const scale = label.length === 3 ? 1 : 2;
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      if ((x - 7.5) ** 2 + (y - 7.5) ** 2 > 64) continue;
      const col = Math.floor((x - Math.floor((16 - (label.length * 4 - 1) * scale) / 2)) / scale);
      const row = Math.floor((y - Math.floor((16 - 5 * scale) / 2)) / scale);
      const bits = glyphs[label.charAt(Math.floor(col / 4))]?.[row] ?? 0;
      const ink = col % 4 < 3 && (bits & (4 >> (col % 4)));
      pixels.writeUInt32LE(ink ? 0xffffffff : 0xff235ac0, (y * 16 + x) * 4);
    }
  }
  return pixels;
}
