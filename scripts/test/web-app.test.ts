import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const web = (p: string) => fileURLToPath(new URL(`../../apps/web/${p}`, import.meta.url));
const pub = (p: string) => web(`public${p}`);

function pngSize(path: string): string {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
}

describe('the board installs as an app', () => {
  const manifest = JSON.parse(readFileSync(pub('/manifest.webmanifest'), 'utf8'));

  it('has a manifest Chrome will install from', () => {
    expect(manifest).toMatchObject({ name: 'Runner Next', short_name: 'Runner', display: 'standalone', start_url: '/', scope: '/' });
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('has 192, 512 and maskable icons, each a PNG of the size it claims', () => {
    const icons: { src: string; sizes: string; type: string; purpose?: string }[] = manifest.icons;
    expect(icons.map(i => `${i.sizes} ${i.purpose ?? 'any'}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      expect(pngSize(pub(icon.src))).toBe(icon.sizes);
    }
    expect(pngSize(pub('/apple-touch-icon.png'))).toBe('180x180');
    expect(existsSync(pub('/icon.svg'))).toBe(true);
  });

  it('index.html links the manifest, the icons and the theme colour', () => {
    const html = readFileSync(web('index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="icon" href="/icon.svg" type="image/svg+xml" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
  });
});
