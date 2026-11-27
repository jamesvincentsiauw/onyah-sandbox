// Renders the placeholder app icon (the product's initial set as text) into the PNG sizes
// iOS and the web manifest need. Replace public/icon-source.svg once a real logo exists.
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';

const svg = await readFile(new URL('../public/icon-source.svg', import.meta.url));

// Maskable icons get cropped to a circle or squircle by Android, so the mark sits inside
// the 80% safe zone with extra paper around it.
const maskable = Buffer.from(
  svg.toString().replace('font-size="300"', 'font-size="220"'),
);

const jobs = [
  ['icon-192.png', 192, svg],
  ['icon-512.png', 512, svg],
  ['apple-touch-icon.png', 180, svg],
  ['icon-maskable-512.png', 512, maskable],
];

for (const [name, size, source] of jobs) {
  await sharp(source, { density: 300 }).resize(size, size).png().toFile(new URL(`../public/${name}`, import.meta.url).pathname);
  console.log('wrote', name);
}
