import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankBitmap, concatBitmaps, fromBitPattern, isCarrotError, padBitmap, splitBitmap, type Bitmap1bpp } from '../src/index.js';

const a = fromBitPattern(['#', '.#']); // first bytes 0x80, 0x40
const b = fromBitPattern(['#######']); // first byte 0xfe

/** First byte of every row. */
function firstBytes(bm: Bitmap1bpp): number[] {
  return Array.from({ length: bm.rows }, (_, y) => bm.data[y * 48] ?? -1);
}

test('blankBitmap is all white with the requested rows', () => {
  const bm = blankBitmap(3);
  assert.equal(bm.rows, 3);
  assert.equal(bm.data.length, 144);
  assert.ok(bm.data.every((x) => x === 0));
  assert.throws(() => blankBitmap(0), (e) => isCarrotError(e, 'invalid-argument'));
});

test('concatBitmaps adds heights and gaps and keeps row order', () => {
  const c = concatBitmaps([a, b, a], 2);
  assert.equal(c.rows, 9); // 2 + 1 + 2 rows plus 2 gaps of 2
  assert.deepEqual(firstBytes(c), [0x80, 0x40, 0, 0, 0xfe, 0, 0, 0x80, 0x40]);
  assert.equal(concatBitmaps([a]).rows, 2);
  assert.throws(() => concatBitmaps([]), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => concatBitmaps([blankBitmap(60000), blankBitmap(6000)]), (e) => isCarrotError(e, 'invalid-argument'));
});

test('padBitmap adds white rows on the requested sides', () => {
  const p = padBitmap(a, { top: 1, bottom: 2 });
  assert.equal(p.rows, 5);
  assert.deepEqual(firstBytes(p), [0, 0x80, 0x40, 0, 0]);
  assert.deepEqual(firstBytes(padBitmap(a, {})), [0x80, 0x40]);
  assert.throws(() => padBitmap(a, { top: -1 }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('splitBitmap yields full pieces then the remainder, and rejoins losslessly', () => {
  const tall = concatBitmaps([a, b, a]); // 5 rows: 80 40 fe 80 40
  const pieces = splitBitmap(tall, 2);
  assert.deepEqual(pieces.map((p) => p.rows), [2, 2, 1]);
  assert.deepEqual(pieces.map(firstBytes), [[0x80, 0x40], [0xfe, 0x80], [0x40]]);
  assert.deepEqual([...concatBitmaps(pieces).data], [...tall.data]);
  assert.equal(splitBitmap(tall, 5).length, 1);
  assert.equal(splitBitmap(tall, 100).length, 1);
  assert.throws(() => splitBitmap(tall, 0), (e) => isCarrotError(e, 'invalid-argument'));
});

import { alignBitmap, cropBitmap, gridBitmap, rotateBitmap, scaleBitmap } from '../src/layout.js';

function dots(bm: Bitmap1bpp, y: number): string {
  let s = '';
  for (let x = 0; x < 384; x++) s += (((bm.data[y * 48 + (x >> 3)] as number) >> (7 - (x & 7))) & 1) === 1 ? '#' : '.';
  return s;
}
const blackAt = (s: string): number[] => [...s].flatMap((c, i) => (c === '#' ? [i] : []));

test('cropBitmap keeps a rectangle at an arbitrary bit offset and centres it', () => {
  const src = fromBitPattern(['#.#...#', '.#.#...', '##.....']);
  const c = cropBitmap(src, { left: 1, width: 5, top: 1, height: 2 });
  assert.equal(c.rows, 2);
  // kept dots: row1 "#.#.." row2 "#....."[0..5] = "#...."; centred: (384-5)/2 = 189
  assert.deepEqual(blackAt(dots(c, 0)), [189, 191]);
  assert.deepEqual(blackAt(dots(c, 1)), [189]);
  const l = cropBitmap(src, { left: 1, width: 5, top: 1, height: 2, align: 'left' });
  assert.deepEqual(blackAt(dots(l, 0)), [0, 2]);
  const r = cropBitmap(src, { left: 1, width: 5, top: 1, height: 2, align: 'right' });
  assert.deepEqual(blackAt(dots(r, 0)), [379, 381]);
  assert.equal(cropBitmap(src).rows, 3);
  const bad = (fn: () => unknown): void => assert.throws(fn, (e) => isCarrotError(e, 'invalid-argument'));
  bad(() => cropBitmap(src, { top: 3 }));
  bad(() => cropBitmap(src, { height: 4 }));
  bad(() => cropBitmap(src, { left: 380, width: 10 }));
  bad(() => cropBitmap(src, { width: 0 }));
  bad(() => cropBitmap(src, { left: 1.5 }));
});

test('alignBitmap moves the inked span and adds top rows', () => {
  const src = fromBitPattern(['..###', '.#...']); // ink columns 1..4
  const left = alignBitmap(src, { align: 'left', offsetLeft: 2, offsetTop: 1 });
  assert.equal(left.rows, 3);
  assert.deepEqual(blackAt(dots(left, 0)), []);
  assert.deepEqual(blackAt(dots(left, 1)), [3, 4, 5]); // span starts at 2
  assert.deepEqual(blackAt(dots(left, 2)), [2]);
  const right = alignBitmap(src, { align: 'right' });
  assert.deepEqual(blackAt(dots(right, 0)), [381, 382, 383]);
  assert.deepEqual(blackAt(dots(right, 1)), [380]);
  const centre = alignBitmap(src, { align: 'center' });
  assert.deepEqual(blackAt(dots(centre, 1)), [190]);
  assert.deepEqual(blackAt(dots(alignBitmap(blankBitmap(2), { align: 'right', offsetTop: 3 }), 4)), []);
  assert.equal(alignBitmap(blankBitmap(2), { align: 'right', offsetTop: 3 }).rows, 5);
});

test('scaleBitmap box vs nearest on a checker', () => {
  const full = fromBitPattern(['#'.repeat(192) + '.'.repeat(192), '#'.repeat(192) + '.'.repeat(192)]);
  const half = scaleBitmap(full, { width: 192, align: 'left' });
  assert.equal(half.rows, 1);
  assert.equal(dots(half, 0), '#'.repeat(96) + '.'.repeat(288));
  const fine = fromBitPattern(['#.'.repeat(192)]);
  // 2:1 box over alternating dots is exactly half ink -> black; nearest samples the centre of each 2-dot cell -> second dot (white)
  assert.equal(dots(scaleBitmap(fine, { width: 192, align: 'left', mode: 'box' }), 0).slice(0, 4), '####');
  assert.equal(dots(scaleBitmap(fine, { width: 192, align: 'left', mode: 'nearest' }), 0).slice(0, 4), '....');
  assert.throws(() => scaleBitmap(full, { width: 385 }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('gridBitmap places scaled cells with gaps', () => {
  const black = fromBitPattern(['#'.repeat(384), '#'.repeat(384)]);
  const g = gridBitmap([black, black, black], 2, 4);
  // cell = (384-4)/2 = 190 dots wide, 1 row high; two bands separated by a 4-row gap
  assert.equal(g.rows, 1 + 4 + 1);
  assert.equal(dots(g, 0), '#'.repeat(190) + '.'.repeat(4) + '#'.repeat(190));
  assert.equal(dots(g, 1), '.'.repeat(384));
  assert.equal(dots(g, 5), '#'.repeat(190) + '.'.repeat(194));
  assert.throws(() => gridBitmap([], 2), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => gridBitmap([black], 0), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => gridBitmap([black], 400, 1), (e) => isCarrotError(e, 'invalid-argument'));
});

function dot(bm: { data: Uint8Array }, x: number, y: number): number {
  return ((bm.data[y * 48 + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
}

test('rotateBitmap 180 mirrors both axes and twice is the identity', () => {
  const src = blankBitmap(3);
  src.data[0] = 0x80;
  const once = rotateBitmap(src, 180);
  assert.equal(dot(once, 383, 2), 1);
  assert.equal(dot(once, 0, 0), 0);
  assert.deepEqual(rotateBitmap(once, 180).data, src.data);
});

test('rotateBitmap 90 sends the top-left dot to the top-right', () => {
  const src = blankBitmap(5);
  src.data[0] = 0x80;
  const r = rotateBitmap(src, 90);
  assert.equal(r.rows, 384);
  assert.equal(dot(r, 4, 0), 1);
  assert.equal(dot(r, 0, 0), 0);
});

test('rotateBitmap 90 then 270 on a full square restores every dot', () => {
  const src = blankBitmap(384);
  for (const [x, y] of [[0, 0], [383, 0], [0, 383], [10, 200], [300, 7]] as const) {
    src.data[y * 48 + (x >> 3)] = (src.data[y * 48 + (x >> 3)] ?? 0) | (0x80 >> (x & 7));
  }
  assert.deepEqual(rotateBitmap(rotateBitmap(src, 90), 270).data, src.data);
});

test('rotateBitmap rejects a bitmap too tall to turn on its side', () => {
  assert.throws(() => rotateBitmap(blankBitmap(385), 90), (e) => isCarrotError(e, 'invalid-argument'));
});
