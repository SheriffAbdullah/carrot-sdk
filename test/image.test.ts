import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bitmapFromRows, fromBitPattern, isCarrotError, toBitmap, type GrayImage, type RgbaImage } from '../src/index.js';

function solid(width: number, height: number, rgba: readonly [number, number, number, number]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(rgba, i * 4);
  return { width, height, data };
}

function withBlackPixels(xs: readonly number[]): RgbaImage {
  const img = solid(384, 1, [255, 255, 255, 255]);
  for (const x of xs) img.data.set([0, 0, 0, 255], x * 4);
  return img;
}

test('all-white image packs to all zero bits', () => {
  const bm = toBitmap(solid(384, 3, [255, 255, 255, 255]));
  assert.equal(bm.rows, 3);
  assert.equal(bm.data.length, 3 * 48);
  assert.ok(bm.data.every((b) => b === 0));
});

test('all-black image packs to all one bits, in both modes', () => {
  for (const dither of ['floyd-steinberg', 'threshold'] as const) {
    const bm = toBitmap(solid(384, 2, [0, 0, 0, 255]), { dither });
    assert.ok(bm.data.every((b) => b === 0xff), dither);
  }
});

test('fully transparent pixels composite to white', () => {
  const bm = toBitmap(solid(384, 2, [0, 0, 0, 0]));
  assert.ok(bm.data.every((b) => b === 0));
});

test('scales width to 384 dots and keeps aspect, up and down', () => {
  const down = toBitmap(solid(768, 10, [0, 0, 0, 255]));
  assert.equal(down.widthBytes, 48);
  assert.equal(down.rows, 5);
  assert.ok(down.data.every((b) => b === 0xff));

  const up = toBitmap(solid(100, 50, [0, 0, 0, 255]));
  assert.equal(up.rows, 192);
  assert.equal(up.data.length, 192 * 48);
  assert.ok(up.data.every((b) => b === 0xff));
});

test('a black left half stays on the left after scaling', () => {
  const img = solid(96, 4, [255, 255, 255, 255]);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 48; x++) img.data.set([0, 0, 0, 255], (y * 96 + x) * 4);
  const bm = toBitmap(img, { dither: 'threshold' });
  assert.equal(bm.rows, 16);
  for (let y = 0; y < bm.rows; y++) {
    const row = bm.data.subarray(y * 48, y * 48 + 48);
    assert.ok(row.subarray(0, 23).every((b) => b === 0xff), `row ${y} left`);
    assert.ok(row.subarray(25).every((b) => b === 0), `row ${y} right`);
  }
});

test('bits are MSB first with black = 1', () => {
  assert.deepEqual([...toBitmap(withBlackPixels([0])).data.subarray(0, 2)], [0x80, 0x00]);
  assert.deepEqual([...toBitmap(withBlackPixels([7])).data.subarray(0, 2)], [0x01, 0x00]);
  assert.deepEqual([...toBitmap(withBlackPixels([8])).data.subarray(0, 2)], [0x00, 0x80]);
  const last = toBitmap(withBlackPixels([383])).data;
  assert.equal(last[47], 0x01);
  assert.equal(last.reduce((a, b) => a + b, 0), 1);
});

test('mid gray dithers to roughly half the dots', () => {
  const bm = toBitmap(solid(384, 64, [128, 128, 128, 255]));
  let ones = 0;
  for (const b of bm.data) for (let i = 0; i < 8; i++) ones += (b >> i) & 1;
  const ratio = ones / (384 * 64);
  assert.ok(ratio > 0.45 && ratio < 0.55, `ratio ${ratio}`);
  const thresholded = toBitmap(solid(384, 4, [128, 128, 128, 255]), { dither: 'threshold' });
  assert.ok(thresholded.data.every((b) => b === 0));
});

test('rejects images that scale past 65535 rows and malformed data', () => {
  assert.throws(() => toBitmap(solid(1, 200, [0, 0, 0, 255])), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => toBitmap({ width: 2, height: 2, data: new Uint8Array(15) }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('bitmapFromRows pads rows and fromBitPattern sets bits', () => {
  const a = bitmapFromRows([[0xf0], [0x01, 0x02]]);
  assert.equal(a.rows, 2);
  assert.equal(a.data[0], 0xf0);
  assert.equal(a.data[48], 0x01);
  assert.equal(a.data[49], 0x02);
  const b = fromBitPattern(['#.......#', '.1']);
  assert.deepEqual([...b.data.subarray(0, 2)], [0x80, 0x80]);
  assert.equal(b.data[48], 0x40);
  assert.throws(() => bitmapFromRows([new Array<number>(49).fill(0)]), (e) => isCarrotError(e, 'invalid-argument'));
});

function gray(width: number, height: number, values: readonly number[]): GrayImage {
  return { kind: 'gray', width, height, data: Uint8ClampedArray.from(values) };
}

function countOnes(data: Uint8Array): number {
  let ones = 0;
  for (const b of data) for (let i = 0; i < 8; i++) ones += (b >> i) & 1;
  return ones;
}

function constGray(value: number, rows = 8): GrayImage {
  return gray(384, rows, new Array<number>(384 * rows).fill(value));
}

/** First byte of the first and last row, for a bitmap built from a 2-pixel-wide source. */
function leftRight(bm: { data: Uint8Array; rows: number }, y: number): [number, number] {
  return [bm.data[y * 48] ?? -1, bm.data[y * 48 + 47] ?? -1];
}

test('bayer matrices give the exact on-fraction of the gray level', () => {
  // 2x2 matrix thresholds are 32, 96, 159, 223 (of 255).
  assert.equal(countOnes(toBitmap(constGray(64), { dither: 'bayer', bayerSize: 2 }).data) / (384 * 8), 0.75);
  assert.equal(countOnes(toBitmap(constGray(128), { dither: 'bayer', bayerSize: 2 }).data) / (384 * 8), 0.5);
  assert.equal(countOnes(toBitmap(constGray(192), { dither: 'bayer', bayerSize: 2 }).data) / (384 * 8), 0.25);
  // 4x4 at 128: thresholds (k+0.5)*255/16 exceed 128 for k >= 8, so exactly half.
  assert.equal(countOnes(toBitmap(constGray(128), { dither: 'bayer' }).data) / (384 * 8), 0.5);
  assert.equal(countOnes(toBitmap(constGray(128), { dither: 'bayer', bayerSize: 8 }).data) / (384 * 8), 0.5);
});

test('bayer 2x2 pattern layout is [0 2; 3 1]', () => {
  // gray 64: black unless threshold <= 64, i.e. only the cell with k=0 (top-left) stays white.
  const bm = toBitmap(constGray(64, 2), { dither: 'bayer', bayerSize: 2 });
  assert.equal(bm.data[0], 0b01010101); // row 0 thresholds 32,96: even dots white, odd black
  assert.equal(bm.data[48], 0xff); // row 1 thresholds 159,223: all black
});

test('atkinson diffuses only part of the error and keeps flat extremes flat', () => {
  assert.ok(toBitmap(constGray(255), { dither: 'atkinson' }).data.every((b) => b === 0));
  assert.ok(toBitmap(constGray(0), { dither: 'atkinson' }).data.every((b) => b === 0xff));
  const ratio = countOnes(toBitmap(constGray(128, 64), { dither: 'atkinson' }).data) / (384 * 64);
  assert.ok(ratio > 0.4 && ratio < 0.6, `ratio ${ratio}`);
  const fs = toBitmap(constGray(128, 64));
  const at = toBitmap(constGray(128, 64), { dither: 'atkinson' });
  assert.notDeepEqual([...fs.data], [...at.data]);
});

test('adaptive threshold ignores flat areas and keeps local dark features', () => {
  assert.ok(toBitmap(constGray(100), { dither: 'adaptive' }).data.every((b) => b === 0));
  assert.ok(toBitmap(constGray(0), { dither: 'adaptive' }).data.every((b) => b === 0));
  // Dark 5-pixel dash (150) on a 200 page.
  const values = new Array<number>(384 * 8).fill(200);
  for (let y = 0; y < 8; y++) for (let x = 100; x < 105; x++) values[y * 384 + x] = 150;
  const bm = toBitmap(gray(384, 8, values), { dither: 'adaptive' });
  const row = bm.data.subarray(0, 48);
  // Dash pixels sit ~28+ below their window mean (> C=9): black; page pixels are within 9 of it: white.
  assert.equal(row[12], 0b00001111); // x=100..103 black
  assert.equal(row[13], 0b10000000); // x=104 black, 105..111 white
  assert.equal(row[0], 0);
  assert.equal(row[47], 0);
});

test('invert swaps black and white', () => {
  assert.ok(toBitmap(constGray(255), { invert: true }).data.every((b) => b === 0xff));
  assert.ok(toBitmap(constGray(0), { invert: true, dither: 'threshold' }).data.every((b) => b === 0));
  const img = withBlackPixels([0]);
  const bm = toBitmap(img, { invert: true, dither: 'threshold' });
  assert.equal(bm.data[0], 0x7f);
  assert.equal(bm.data[1], 0xff);
});

test('mirror flips left-right', () => {
  const bm = toBitmap(withBlackPixels([0]), { mirror: true, dither: 'threshold' });
  assert.equal(bm.data[47], 0x01);
  assert.equal(countOnes(bm.data), 1);
});

test('rotate turns a 2x1 [black, white] image clockwise and rescales', () => {
  const src = gray(2, 1, [0, 255]);
  const none = toBitmap(src, { dither: 'threshold' });
  assert.equal(none.rows, 192);
  assert.deepEqual(leftRight(none, 0), [0xff, 0x00]);

  const r90 = toBitmap(src, { dither: 'threshold', rotate: 90 });
  assert.equal(r90.rows, 768); // 1x2 scaled to 384 wide
  assert.deepEqual(leftRight(r90, 0), [0xff, 0xff]); // black on top
  assert.deepEqual(leftRight(r90, 767), [0x00, 0x00]);
  assert.deepEqual(leftRight(r90, 300), [0xff, 0xff]);
  assert.deepEqual(leftRight(r90, 500), [0x00, 0x00]);

  const r180 = toBitmap(src, { dither: 'threshold', rotate: 180 });
  assert.equal(r180.rows, 192);
  assert.deepEqual(leftRight(r180, 0), [0x00, 0xff]);

  const r270 = toBitmap(src, { dither: 'threshold', rotate: 270 });
  assert.equal(r270.rows, 768);
  assert.deepEqual(leftRight(r270, 0), [0x00, 0x00]); // black at the bottom
  assert.deepEqual(leftRight(r270, 767), [0xff, 0xff]);
});

test('rotate then mirror applies mirror to the rotated image', () => {
  // 1x2 column [black; white] rotated 90 cw becomes a 2x1 row [white, black]; mirror gives [black, white].
  const src = gray(1, 2, [0, 255]);
  const bm = toBitmap(src, { dither: 'threshold', rotate: 90, mirror: true });
  assert.deepEqual(leftRight(bm, 0), [0xff, 0x00]);
  const plain = toBitmap(src, { dither: 'threshold', rotate: 90 });
  assert.deepEqual(leftRight(plain, 0), [0x00, 0xff]);
});

test('brightness, contrast and gamma move gray across the threshold', () => {
  const t = { dither: 'threshold' } as const;
  assert.ok(toBitmap(constGray(100), t).data.every((b) => b === 0xff));
  assert.ok(toBitmap(constGray(100), { ...t, brightness: 0.2 }).data.every((b) => b === 0)); // 100 + 51 = 151
  assert.ok(toBitmap(constGray(150), { ...t, brightness: -0.2 }).data.every((b) => b === 0xff)); // 99
  assert.ok(toBitmap(constGray(100), { ...t, contrast: 0.5 }).data.every((b) => b === 0xff)); // darker side gets darker
  assert.ok(toBitmap(constGray(150), { ...t, contrast: 0.5 }).data.every((b) => b === 0)); // lighter gets lighter
  assert.ok(toBitmap(constGray(200), { ...t, contrast: -1 }).data.every((b) => b === 0xff)); // flattened to 127.5 < 128
  assert.ok(toBitmap(constGray(100), { ...t, gamma: 2 }).data.every((b) => b === 0)); // 255*sqrt(.392)=160
  assert.ok(toBitmap(constGray(150), { ...t, gamma: 0.5 }).data.every((b) => b === 0xff)); // 255*.588^2=88
});

test('autoGamma maps a dark image mean toward mid gray', () => {
  const t = { dither: 'threshold' } as const;
  // Flat 60 is below threshold; autoGamma lifts its mean to 127.5, which is still < 128 so it stays black...
  assert.ok(toBitmap(constGray(60), { ...t, autoGamma: true }).data.every((b) => b === 0xff));
  // ...whereas flat 200 is pulled down to 127.5 as well.
  assert.ok(toBitmap(constGray(200), { ...t, autoGamma: true }).data.every((b) => b === 0xff));
  // Mixed image: half 20, half 60. Mean 40; gamma lifts both, keeping order, 60 ends brighter than 128.
  const values: number[] = [];
  for (let y = 0; y < 2; y++) for (let x = 0; x < 384; x++) values.push(x < 192 ? 20 : 60);
  const plain = toBitmap(gray(384, 2, values), t);
  const auto = toBitmap(gray(384, 2, values), { ...t, autoGamma: true });
  assert.equal(countOnes(plain.data), 384 * 2);
  assert.equal(countOnes(auto.data), 192 * 2); // only the darker half stays black
});

test('invalid option values are rejected', () => {
  const bad = (opts: Record<string, unknown>) =>
    assert.throws(() => toBitmap(constGray(0, 1), opts as never), (e) => isCarrotError(e, 'invalid-argument'));
  bad({ rotate: 45 });
  bad({ bayerSize: 3 });
  bad({ gamma: 0 });
  bad({ brightness: 2 });
  bad({ contrast: -2 });
  bad({ dither: 'nope' });
});

import { pageImage } from '../src/image.js';

function gradientGray(width: number, height: number, f: (x: number, y: number) => number): GrayImage {
  const data = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = f(x, y);
  return { kind: 'gray', width, height, data };
}
function rowDots(bm: { data: Uint8Array }, y: number): string {
  let s = '';
  for (let x = 0; x < 384; x++) s += (((bm.data[y * 48 + (x >> 3)] as number) >> (7 - (x & 7))) & 1) === 1 ? '#' : '.';
  return s;
}

test('crop is applied in source pixels before scaling', () => {
  // 8x2 image: left half black, right half white. Crop the right half -> all white; crop left -> all black.
  const img = gradientGray(8, 2, (x) => (x < 4 ? 0 : 255));
  const white = toBitmap(img, { crop: { left: 4, width: 4 }, dither: 'threshold' });
  const black = toBitmap(img, { crop: { width: 4 }, dither: 'threshold' });
  assert.equal(white.rows, 192); // 4x2 scaled to 384 wide -> 192 rows
  assert.ok(white.data.every((b) => b === 0));
  assert.ok(black.data.every((b) => b === 0xff));
  const bad = (fn: () => unknown): void => assert.throws(fn, (e) => isCarrotError(e, 'invalid-argument'));
  bad(() => toBitmap(img, { crop: { left: 5, width: 4 } }));
  bad(() => toBitmap(img, { crop: { height: 3 } }));
  bad(() => toBitmap(img, { crop: { width: 0 } }));
});

test('fit contain draws a narrow image at scale and aligns it; default fit is unchanged', () => {
  const img = gradientGray(100, 2, () => 0);
  const centre = toBitmap(img, { fit: 'contain', scale: 2, dither: 'threshold' }); // 200 dots wide, 4 rows
  assert.equal(centre.rows, 4);
  assert.equal(rowDots(centre, 0), '.'.repeat(92) + '#'.repeat(200) + '.'.repeat(92));
  const left = toBitmap(img, { fit: 'contain', dither: 'threshold', align: 'left' }); // 100 dots, 2 rows
  assert.equal(left.rows, 2);
  assert.equal(rowDots(left, 1), '#'.repeat(100) + '.'.repeat(284));
  const right = toBitmap(img, { fit: 'contain', dither: 'threshold', align: 'right' });
  assert.equal(rowDots(right, 0), '.'.repeat(284) + '#'.repeat(100));
  // wider than the line: shrunk to 384
  const wide = toBitmap(gradientGray(768, 2, () => 0), { fit: 'contain', dither: 'threshold' });
  assert.equal(wide.rows, 1);
  assert.equal(rowDots(wide, 0), '#'.repeat(384));
  // default (fit width) fills the line
  assert.equal(rowDots(toBitmap(img, { dither: 'threshold' }), 0), '#'.repeat(384));
  assert.throws(() => toBitmap(img, { fit: 'contain', scale: 0 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => toBitmap(img, { fit: 'x' as 'width' }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => toBitmap(img, { align: 'top' as 'left' }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('sharpen steepens an edge and is off by default', () => {
  // soft edge: ramp across 384 columns around 128 threshold
  const img = gradientGray(384, 1, (x) => (x < 190 ? 140 : x < 194 ? 128 : 116));
  const plain = toBitmap(img, { dither: 'threshold' });
  const sharp = toBitmap(img, { dither: 'threshold', sharpen: 2 });
  assert.deepEqual(toBitmap(img, { dither: 'threshold', sharpen: 0 }), plain);
  // flat areas unchanged; the transition region at 190..193 (value exactly 128 = white) becomes black on the dark side
  assert.equal(rowDots(plain, 0).slice(0, 190), '.'.repeat(190));
  assert.equal(rowDots(sharp, 0).slice(0, 188), '.'.repeat(188));
  assert.equal(rowDots(sharp, 0).slice(196), '#'.repeat(188));
  assert.notEqual(rowDots(sharp, 0), rowDots(plain, 0));
  assert.throws(() => toBitmap(img, { sharpen: -1 }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('pageImage splits a very long image without overlap and matches toBitmap per piece', () => {
  const img = gradientGray(384, 100, (x, y) => ((x + y) % 7 < 3 ? 0 : 255));
  const whole = toBitmap(img);
  const parts = pageImage(img, { maxRows: 30 });
  assert.deepEqual(parts.map((p) => p.rows), [30, 30, 30, 10]);
  const joined = new Uint8Array(100 * 48);
  let off = 0;
  for (const p of parts) { joined.set(p.data, off); off += p.data.length; }
  assert.deepEqual(joined, whole.data); // error diffusion is continuous across seams
  assert.deepEqual(pageImage(img, { maxRows: 30, balance: true }).map((p) => p.rows), [25, 25, 25, 25]);
  // taller than the printer allows in one piece
  const tall = pageImage(gradientGray(384, 70000, () => 255));
  assert.equal(tall.length, 2);
  assert.deepEqual(tall.map((p) => p.rows), [65535, 4465]);
  assert.throws(() => toBitmap(gradientGray(384, 70000, () => 255)), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => pageImage(img, { maxRows: 0 }), (e) => isCarrotError(e, 'invalid-argument'));
});

import { vendorGamma } from '../src/image.js';

/** Small image drawn at 1 dot per pixel, left aligned, so a 5..8 wide source maps to one byte per row. */
function smallRows(bm: { data: Uint8Array; rows: number }, width: number): string[] {
  const out: string[] = [];
  for (let y = 0; y < bm.rows; y++) out.push(rowDots(bm, y).slice(0, width));
  return out;
}
const small = { dither: 'vendor', fit: 'contain', align: 'left' } as const;

// Expected strings below come from a separate brute-force script that follows docs/re/java-image-pipeline.md
// literally ('#' = black dot), not from the SDK implementation.
test('vendor dither matches hand-derived Sierra output on small images', () => {
  const flat = (w: number, h: number, v: number): GrayImage => gray(w, h, new Array<number>(w * h).fill(v));
  assert.deepEqual(smallRows(toBitmap(flat(5, 3, 100), small), 5), ['###.#', '.#.##', '#.#.#']);
  assert.deepEqual(smallRows(toBitmap(flat(7, 5, 128), small), 7), [
    '.#.#.#.', '#.#.#.#', '.#.#.#.', '#.#.#.#', '.#.#.#.',
  ]);
  // Last two rows are forced white where the source was >= 200 (row 2 here), regardless of diffusion.
  assert.deepEqual(smallRows(toBitmap(gray(6, 3, [60, 200, 60, 200, 60, 200, 200, 60, 200, 60, 200, 60, 90, 90, 220, 220, 90, 90]), small), 6), [
    '#.#.#.', '.#.#.#', '##..##',
  ]);
});

test('vendor dither of constant gray gives the exact on-fraction', () => {
  const dots = (v: number): number => countOnes(toBitmap(constGray(v, 64), { dither: 'vendor' }).data);
  assert.equal(dots(128), 12288); // exactly half of 384*64
  assert.equal(dots(100), 15236);
  assert.equal(dots(200), 4394);
  assert.equal(dots(255), 0);
  assert.equal(dots(0), 384 * 64);
});

test('vendor dither rejects planes narrower than 5 dots', () => {
  const four = gray(4, 2, new Array<number>(8).fill(0));
  assert.throws(() => toBitmap(four, small), (e) => isCarrotError(e, 'invalid-argument'));
  assert.doesNotThrow(() => toBitmap(gray(5, 2, new Array<number>(10).fill(0)), small));
});

test("autoGamma 'vendor' follows the mean-brightness table", () => {
  const cases: [number, number][] = [
    [255, 0.2], [250, 0.2], [249.9, 0.3], [240, 0.3], [230, 0.4], [220, 0.5], [210, 0.6], [200, 0.7], [190, 0.8],
    [180, 0.9], [175, 1.0], [170, 1.0], [165, 1.2], [155, 1.3], [145, 1.4], [135, 1.5], [125, 1.7], [120, 1.7],
    [119.9, 1.8], [0, 1.8],
  ];
  for (const [mean, g] of cases) assert.equal(vendorGamma(mean), g, `mean ${mean}`);
  const t = { dither: 'threshold' } as const;
  // Flat 100: mean < 120 -> gamma 1.8 -> 255*(100/255)^(1/1.8) = 151.6, above the cut, so white (plain stays black).
  assert.ok(toBitmap(constGray(100), t).data.every((b) => b === 0xff));
  assert.ok(toBitmap(constGray(100), { ...t, autoGamma: 'vendor' }).data.every((b) => b === 0));
  // Flat 175: gamma 1.0 leaves it alone.
  assert.ok(toBitmap(constGray(175), { ...t, autoGamma: 'vendor' }).data.every((b) => b === 0));
  // Flat 150: gamma 1.3 brightens it to 255*(150/255)^(1/1.3) = 169, above the cut, so white.
  assert.ok(toBitmap(constGray(150), { ...t, autoGamma: 'vendor' }).data.every((b) => b === 0));
  assert.ok(toBitmap(constGray(110), { ...t, autoGamma: 'vendor' }).data.every((b) => b === 0)); // 1.8 -> 143
  assert.throws(() => toBitmap(constGray(0, 1), { autoGamma: 'x' as 'vendor' }), (e) => isCarrotError(e, 'invalid-argument'));
});

test("textThreshold 'mean-std' uses mean - std + 15, capped at 200", () => {
  const t = { dither: 'threshold' } as const;
  // 96 dots at 150, 288 at 230: mean 210, std sqrt(1200) = 34.64, cut 190.36. Default cut 128 leaves 150 white.
  const img = gradientGray(384, 1, (x) => (x < 96 ? 150 : 230));
  assert.equal(rowDots(toBitmap(img, t), 0), '.'.repeat(384));
  assert.equal(rowDots(toBitmap(img, { ...t, textThreshold: 'mean-std' }), 0), '#'.repeat(96) + '.'.repeat(288));
  // 250 / 255: mean 252.5, std 2.5 -> 265 capped at 200 -> everything white.
  const bright = gradientGray(384, 1, (x) => (x < 192 ? 250 : 255));
  assert.ok(toBitmap(bright, { ...t, textThreshold: 'mean-std' }).data.every((b) => b === 0));
  // 135 / 140: mean 137.5, std 2.5 -> cut 150: both black, though both are white at 128.
  const mid = gradientGray(384, 1, (x) => (x < 192 ? 135 : 140));
  assert.ok(toBitmap(mid, t).data.every((b) => b === 0));
  assert.ok(toBitmap(mid, { ...t, textThreshold: 'mean-std' }).data.every((b) => b === 0xff));
  assert.throws(() => toBitmap(img, { textThreshold: 'x' as 'mean-std' }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('PORTRAIT_PRESET prints a mid-gray image with more ink than PHOTO_PRESET', async () => {
  const { PHOTO_PRESET, PORTRAIT_PRESET } = await import('../src/index.js');
  const img = { kind: 'gray' as const, width: 64, height: 64, data: new Uint8ClampedArray(64 * 64).fill(140) };
  const ink = (preset: object): number => {
    const bm = toBitmap(img, { ...preset, fit: 'contain' });
    let n = 0;
    for (const b of bm.data) for (let v = b; v; v >>= 1) n += v & 1;
    return n;
  };
  assert.ok(ink(PORTRAIT_PRESET) > ink(PHOTO_PRESET) * 1.2);
});
