import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LOGO, logoBitmap } from '../src/logo.js';
import { trayClickOpens } from '../src/links.js';

/** The pixel at a point given in the mark's own 512 units, as [red, green, blue, alpha]. */
function at(pixels: Buffer, size: number, u: number, v: number): number[] {
  const i = (Math.floor(v * size / 512) * size + Math.floor(u * size / 512)) * 4;
  return [pixels[i + 2]!, pixels[i + 1]!, pixels[i]!, pixels[i + 3]!];
}
const BLUE = [0x3e, 0x7b, 0xd6, 255];

describe('the logo, drawn by the app (plan 60)', () => {
  it('is a blue tile with round corners', () => {
    const p = logoBitmap(256);
    expect(p.length).toBe(256 * 256 * 4);
    expect(at(p, 256, 60, 256)).toEqual(BLUE);
    expect(at(p, 256, 256, 480)).toEqual(BLUE);
    expect(at(p, 256, 6, 6)).toEqual([0, 0, 0, 0]);
    expect(at(p, 256, 506, 506)).toEqual([0, 0, 0, 0]);
  });

  it('has a white arrow and a lighter second one, both pointing right', () => {
    const p = logoBitmap(256);
    expect(at(p, 256, 200, 206)).toEqual([255, 255, 255, 255]);
    expect(at(p, 256, 250, 256)).toEqual([255, 255, 255, 255]);
    const second = at(p, 256, 362, 256);
    expect(second[3]).toBe(255);
    for (const [i, c] of [0x3e, 0x7b, 0xd6].entries()) expect(Math.abs(second[i]! - (255 * 0.6 + c * 0.4))).toBeLessThan(2);
    expect(at(p, 256, 150, 256)).toEqual(BLUE);
  });

  it('with a margin, the margin is empty and the tile sits inside it', () => {
    const p = logoBitmap(200, { inset: 0.1 });
    expect(at(p, 200, 256, 20)).toEqual([0, 0, 0, 0]);
    expect(at(p, 200, 256, 80)).toEqual(BLUE);
    expect(at(p, 200, 256, 256)[3]).toBe(255);
  });

  it('the one-colour mark is the two arrows alone, the second fainter', () => {
    const p = logoBitmap(64, { tile: false, mark: 1.7 });
    expect(at(p, 64, 20, 256)).toEqual([0, 0, 0, 0]);
    expect(at(p, 64, 256 + (250 - 256) * 1.7, 256)).toEqual([0, 0, 0, 255]);
    const faint = at(p, 64, 256 + (362 - 256) * 1.7, 256);
    expect(faint.slice(0, 3)).toEqual([0, 0, 0]);
    expect(Math.abs(faint[3]! - 255 * 0.6)).toBeLessThan(3);
  });

  it('is the mark the browser tab shows: same blue, same arrows', () => {
    const svg = readFileSync(fileURLToPath(new URL('../../web/public/icon.svg', import.meta.url)), 'utf8');
    expect(svg).toContain(`fill="${LOGO.blue}"`);
    expect(svg).toContain(`rx="${LOGO.radius}"`);
    expect(svg).toContain(`stroke-width="${LOGO.stroke}"`);
    for (const arrow of LOGO.arrows) expect(svg).toContain(`d="M${arrow.points.map(p => p.join(' ')).join(' L')}"`);
    expect(svg).toContain(`stroke-opacity="${LOGO.arrows[1]!.opacity}"`);
  });
});

describe('the tray icon (plan 60)', () => {
  it('opens the window on a click on Windows and Linux; on macOS a click opens its menu', () => {
    expect(trayClickOpens('win32')).toBe(true);
    expect(trayClickOpens('linux')).toBe(true);
    expect(trayClickOpens('darwin')).toBe(false);
  });
});
