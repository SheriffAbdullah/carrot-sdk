import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_ROWS, builtinGlyphs, isCarrotError, textBitmap, type Bitmap1bpp, type GlyphSource } from '../src/index.js';

function rowBits(bm: Bitmap1bpp, y: number, width = 8): string {
  let s = '';
  for (let x = 0; x < width; x++) s += (bm.data[y * 48 + (x >> 3)]! >> (7 - (x & 7))) & 1;
  return s;
}
function glyphRows(bm: Bitmap1bpp, width: number, rows = 7): string[] {
  return Array.from({ length: rows }, (_, y) => rowBits(bm, y, width));
}
function inkColumns(bm: Bitmap1bpp): [number, number] {
  let lo = 384, hi = -1;
  for (let y = 0; y < bm.rows; y++) for (let x = 0; x < 384; x++) if (rowBits(bm, y, 384)[x] === '1') { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  return [lo, hi];
}

test('A at scale 1 has the exact bit pattern', () => {
  const bm = textBitmap('A', { size: 1 });
  assert.equal(bm.rows, 7);
  assert.deepEqual(glyphRows(bm, 5), ['01110', '10001', '10001', '11111', '10001', '10001', '10001']);
});

test('space is blank and ! is exact', () => {
  assert.ok(textBitmap(' ', { size: 1 }).data.every((b) => b === 0));
  assert.deepEqual(glyphRows(textBitmap('!', { size: 1 }), 5), ['00100', '00100', '00100', '00100', '00100', '00000', '00100']);
});

test('scale 2 doubles dots in both axes; advance is 6*scale', () => {
  const bm = textBitmap('!!', { size: 2 });
  assert.equal(bm.rows, 14);
  assert.equal(rowBits(bm, 0, 24), '000011000000' + '000011000000');
  assert.equal(rowBits(bm, 1, 24), rowBits(bm, 0, 24));
});

test('unsupported characters render as a box', () => {
  const box = glyphRows(textBitmap('é', { size: 1 }), 5);
  assert.deepEqual(box, ['11111', '10001', '10001', '10001', '10001', '10001', '11111']);
  assert.deepEqual(glyphRows(textBitmap('\u{1F600}', { size: 1 }), 5), box);
});

test('bold smears one dot right', () => {
  assert.equal(rowBits(textBitmap('!', { size: 1, bold: true }), 0, 6), '001100');
  assert.equal(rowBits(textBitmap('!', { size: 1 }), 0, 6), '001000');
});

test('wrap: exact row counts (size 1, spacing 1, 64 chars per line)', () => {
  const opts = { size: 1, lineSpacing: 1 };
  assert.equal(textBitmap('x'.repeat(64), opts).rows, 7);
  assert.equal(textBitmap('x'.repeat(65), opts).rows, 15);
  assert.equal(textBitmap('x'.repeat(130), opts).rows, 23);
  assert.equal(textBitmap(`${'a'.repeat(40)} ${'b'.repeat(40)}`, opts).rows, 15);
  assert.equal(textBitmap(`${'a'.repeat(30)} ${'b'.repeat(30)}`, opts).rows, 7);
  assert.equal(textBitmap('a\nb\n\nc', opts).rows, 4 * 7 + 3);
  assert.equal(textBitmap('x'.repeat(130), { ...opts, wrap: false }).rows, 7);
});

test('wrap drops the space at the break', () => {
  const bm = textBitmap(`${'a'.repeat(64)} b`, { size: 1, lineSpacing: 1 });
  assert.equal(bm.rows, 15);
  assert.equal(inkColumns(textBitmap('b', { size: 1 }))[0], 0);
  assert.equal(rowBits(bm, 8, 6).slice(0, 5), rowBits(textBitmap('b', { size: 1 }), 0, 6).slice(0, 5));
});

test('alignment offsets (size 1, "!" ink at column 2 of the cell)', () => {
  assert.deepEqual(inkColumns(textBitmap('!', { size: 1 })), [2, 2]);
  assert.deepEqual(inkColumns(textBitmap('!', { size: 1, align: 'right' })), [384 - 5 + 2, 384 - 5 + 2]);
  assert.deepEqual(inkColumns(textBitmap('!', { size: 1, align: 'center' })), [Math.floor((384 - 5) / 2) + 2, Math.floor((384 - 5) / 2) + 2]);
  assert.deepEqual(inkColumns(textBitmap('!', { size: 1, margin: 10 })), [12, 12]);
  assert.deepEqual(inkColumns(textBitmap('!', { size: 1, margin: 10, align: 'right' })), [384 - 10 - 5 + 2, 384 - 10 - 5 + 2]);
});

test('margin narrows the wrap width', () => {
  assert.equal(textBitmap('x'.repeat(60), { size: 1, margin: 20 }).rows, 15);
});

test('custom glyph source is used for measure and render', () => {
  const calls: string[] = [];
  const src: GlyphSource = {
    measure: (t, px) => t.length * px,
    render: (t, px, bold) => {
      calls.push(`${t}|${px}|${bold}`);
      return { kind: 'gray', width: Math.max(1, t.length * px), height: 4, data: new Uint8Array(Math.max(1, t.length * px) * 4) };
    },
  };
  const bm = textBitmap('ab cd', { glyphs: src, size: 100, bold: true, lineSpacing: 0 });
  assert.equal(bm.rows, 8);
  assert.ok(calls.includes('ab|100|true') && calls.includes('cd|100|true'));
  assert.equal(rowBits(bm, 0, 8), '11111111');
});

test('invalid input and row limit', () => {
  assert.throws(() => textBitmap('x', { size: 9 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => textBitmap('x', { size: 1.5 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => textBitmap('x', { margin: 200 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => textBitmap('x\n'.repeat(5000), { size: 8 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.ok(textBitmap('x\n'.repeat(1000), { size: 8 }).rows <= MAX_ROWS);
  assert.equal(textBitmap('').rows, 14);
  assert.equal(builtinGlyphs.measure('ab', 1), 11);
});
