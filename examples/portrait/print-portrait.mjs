// Print a person's photo with the background removed (macOS 14+, Python with opencv + numpy).
//   swiftc -O cutout.swift -o cutout
//   node print-portrait.mjs photo.jpg
// Needs @abandonware/noble installed next to your project, as in ../node-noble.mjs.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Printer, PORTRAIT_PRESET, blankBitmap, concatBitmaps, toBitmap } from '../../dist/src/index.js';
import { NobleTransport } from '../../dist/src/transports/noble.js';

const here = dirname(fileURLToPath(import.meta.url));
const [photo] = process.argv.slice(2);
if (!photo) throw new Error('usage: node print-portrait.mjs photo.jpg');
const dir = mkdtempSync(join(tmpdir(), 'portrait-'));
const cut = join(dir, 'cut.png');
execFileSync(join(here, 'cutout'), [photo, cut]);

const py = `
import cv2, numpy as np, sys
im = cv2.imread(sys.argv[1]); ys, xs = np.where(im.min(2) < 245)
im = im[ys.min():ys.max()+1, xs.min():xs.max()+1]
g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
h = round(g.shape[0] * 260 / g.shape[1]); w = 260
if h > 330: h = 330; w = round(g.shape[1] * h / g.shape[0])
cv2.resize(g, (w, h), interpolation=cv2.INTER_AREA).tofile(sys.argv[2]); print(w, h)
`;
const gray = join(dir, 'gray');
const [w, h] = execFileSync('python3', ['-c', py, cut, gray]).toString().trim().split(' ').map(Number);
const image = { kind: 'gray', width: w, height: h, data: new Uint8ClampedArray(readFileSync(gray)) };
const bitmap = concatBitmaps([toBitmap(image, { ...PORTRAIT_PRESET, fit: 'contain', align: 'center' }), blankBitmap(40)]);

const printer = new Printer(await NobleTransport.scan({ timeoutMs: 20000 }), { jobTimeoutMs: 40000 });
try {
  await printer.printBitmap(bitmap, { density: 2, feedDots: 96 });
} finally {
  await printer.close();
  process.exit();
}
