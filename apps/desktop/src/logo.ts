/**
 * The Runner Next mark (plan 60): two arrows pointing right on a blue tile, in a 512-unit square. Drawn here at any
 * size so the app ships no image file; `apps/web/public/icon.svg` is the same mark, and a test holds the two together.
 */
export const LOGO = {
  blue: '#3e7bd6',
  radius: 112,
  stroke: 52,
  arrows: [
    { points: [[150, 156], [250, 256], [150, 356]], opacity: 1 },
    { points: [[262, 156], [362, 256], [262, 356]], opacity: 0.6 },
  ],
} as const;

const UNIT = 512;
const CENTRE = UNIT / 2;

function segmentDistance(x: number, y: number, a: readonly [number, number], b: readonly [number, number]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

/** How far a point is outside the tile; negative inside. */
function tileDistance(x: number, y: number): number {
  const qx = Math.abs(x - CENTRE) - (CENTRE - LOGO.radius);
  const qy = Math.abs(y - CENTRE) - (CENTRE - LOGO.radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - LOGO.radius;
}

export interface LogoOptions {
  /** False: the arrows alone in black, for a menu bar that tints its icons. */
  tile?: boolean;
  /** Empty margin on each side, as a share of the size; the macOS Dock expects one. */
  inset?: number;
  /** The arrows' size against the tile's; above 1 only without the tile. */
  mark?: number;
}

/** The mark as `nativeImage.createFromBitmap` takes it: blue, green, red, alpha, with colour already multiplied by alpha. */
export function logoBitmap(size: number, o: LogoOptions = {}): Buffer {
  const { tile = true, inset = 0, mark = 1 } = o;
  const scale = size * (1 - 2 * inset) / UNIT;
  const cover = (distance: number) => Math.max(0, Math.min(1, 0.5 - distance * scale));
  const [red, green, blue] = [1, 3, 5].map(i => parseInt(LOGO.blue.slice(i, i + 2), 16)) as [number, number, number];
  const ink = tile ? 255 : 0;
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const u = (px + 0.5 - size * inset) / scale;
      const v = (py + 0.5 - size * inset) / scale;
      const inTile = tile ? cover(tileDistance(u, v)) : 0;
      let [r, g, b, a] = [red * inTile, green * inTile, blue * inTile, inTile];
      const mu = CENTRE + (u - CENTRE) / mark;
      const mv = CENTRE + (v - CENTRE) / mark;
      for (const arrow of LOGO.arrows) {
        const [p0, p1, p2] = arrow.points;
        const distance = Math.min(segmentDistance(mu, mv, p0, p1), segmentDistance(mu, mv, p1, p2)) - LOGO.stroke / 2;
        const on = Math.max(0, Math.min(1, 0.5 - distance * scale * mark)) * arrow.opacity * (tile ? inTile : 1);
        [r, g, b, a] = [ink * on + r * (1 - on), ink * on + g * (1 - on), ink * on + b * (1 - on), on + a * (1 - on)];
      }
      pixels.set([Math.round(b), Math.round(g), Math.round(r), Math.round(a * 255)], (py * size + px) * 4);
    }
  }
  return pixels;
}
