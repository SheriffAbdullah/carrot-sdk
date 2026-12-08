import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bannerBitmaps, lineBoldBitmap, shapeBitmap, tableBitmap } from '../src/compose.js';
import { isCarrotError } from '../src/errors.js';
import { fromBitPattern } from '../src/image.js';
import { rotateBitmap } from '../src/layout.js';
import type { Bitmap1bpp } from '../src/protocol.js';
import { textBitmap } from '../src/text.js';

function art(bm: Bitmap1bpp, width: number, rows = bm.rows): string[] {
  return Array.from({ length: rows }, (_, y) => {
    let s = '';
    for (let x = 0; x < width; x++) s += ((bm.data[y * 48 + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1 ? '#' : '.';
    return s;
  });
}

const hasInk = (bm: Bitmap1bpp): boolean => bm.data.some((b) => b !== 0);
const invalid = (e: unknown): boolean => isCarrotError(e, 'invalid-argument');

test('lineBoldBitmap dilates to the right by the requested dots', () => {
  const src = fromBitPattern(['#..#....', '........']);
  assert.deepEqual(art(lineBoldBitmap(src), 8), ['##.##...', '........']);
  assert.deepEqual(art(lineBoldBitmap(src, 2), 8), ['######..', '........']);
  assert.deepEqual(art(lineBoldBitmap(src, 0), 8), art(src, 8));
});

test('lineBoldBitmap clips at the right edge and validates dots', () => {
  const edge = fromBitPattern(['#'.padStart(384, '.')]);
  assert.equal(art(lineBoldBitmap(edge, 3), 384)[0]?.slice(380), '...#');
  assert.throws(() => lineBoldBitmap(edge, -1), invalid);
  assert.throws(() => lineBoldBitmap(edge, 1.5), invalid);
});

test('shapeBitmap rect outline and fill', () => {
  assert.deepEqual(art(shapeBitmap({ kind: 'rect', width: 5, height: 5 }), 6), ['#####.', '#...#.', '#...#.', '#...#.', '#####.']);
  assert.deepEqual(art(shapeBitmap({ kind: 'rect', width: 3, height: 2, fill: true }), 4), ['###.', '###.']);
  assert.deepEqual(art(shapeBitmap({ kind: 'rect', width: 6, height: 6, thickness: 2 }), 6), ['######', '######', '##..##', '##..##', '######', '######']);
});

test('shapeBitmap line runs corner to corner', () => {
  assert.deepEqual(art(shapeBitmap({ kind: 'line', width: 4, height: 4 }), 4), ['#...', '.#..', '..#.', '...#']);
  assert.deepEqual(art(shapeBitmap({ kind: 'line', width: 5, height: 1 }), 5), ['#####']);
  assert.deepEqual(art(shapeBitmap({ kind: 'line', width: 1, height: 3 }), 1), ['#', '#', '#']);
  assert.deepEqual(art(shapeBitmap({ kind: 'line', width: 4, height: 4, thickness: 2 }), 4), ['##..', '###.', '.###', '..##']);
});

test('shapeBitmap ellipse', () => {
  assert.deepEqual(art(shapeBitmap({ kind: 'ellipse', width: 5, height: 5, fill: true }), 5), ['.###.', '#####', '#####', '#####', '.###.']);
  assert.deepEqual(art(shapeBitmap({ kind: 'ellipse', width: 5, height: 5 }), 5), ['.###.', '#...#', '#...#', '#...#', '.###.']);
});

test('shapeBitmap rejects bad specs', () => {
  assert.throws(() => shapeBitmap({ kind: 'rect', width: 385, height: 5 }), invalid);
  assert.throws(() => shapeBitmap({ kind: 'rect', width: 5, height: 0 }), invalid);
  assert.throws(() => shapeBitmap({ kind: 'rect', width: 5, height: 5, thickness: 0 }), invalid);
  assert.throws(() => shapeBitmap({ kind: 'rect', width: 5, height: 5, thickness: 6 }), invalid);
  assert.throws(() => shapeBitmap({ kind: 'star' as 'rect', width: 5, height: 5 }), invalid);
});

test('tableBitmap 3x3 grid has lines at multiples of the pitch', () => {
  const bm = tableBitmap({ rows: 3, cols: 3, cellWidth: 3, cellHeight: 3 });
  assert.equal(bm.rows, 10);
  assert.deepEqual(art(bm, 11), [
    '##########.',
    '#..#..#..#.',
    '#..#..#..#.',
    '##########.',
    '#..#..#..#.',
    '#..#..#..#.',
    '##########.',
    '#..#..#..#.',
    '#..#..#..#.',
    '##########.',
  ]);
});

test('tableBitmap thick lines', () => {
  assert.deepEqual(art(tableBitmap({ rows: 1, cols: 1, cellWidth: 4, cellHeight: 4, lineThickness: 2 }), 7), [
    '######.',
    '######.',
    '##..##.',
    '##..##.',
    '######.',
    '######.',
  ]);
});

test('tableBitmap draws cell text from the cell interior and clips it', () => {
  const glyph = art(textBitmap('A', { size: 1, wrap: false }), 5, 7);
  const bm = tableBitmap({ rows: 1, cols: 2, cellWidth: 8, cellHeight: 9, cells: [['A', 'A']] });
  const rows = art(bm, 17);
  glyph.forEach((g, y) => {
    assert.equal(rows[1 + y]?.slice(1, 6), g);
    assert.equal(rows[1 + y]?.slice(9, 14), g);
  });

  const clipped = art(tableBitmap({ rows: 1, cols: 1, cellWidth: 4, cellHeight: 4, cells: [['A']] }), 5);
  assert.deepEqual(clipped, ['#####', '#' + (glyph[0] ?? '').slice(0, 3) + '#', '#' + (glyph[1] ?? '').slice(0, 3) + '#', '#' + (glyph[2] ?? '').slice(0, 3) + '#', '#####']);
});

test('tableBitmap rejects bad specs', () => {
  const ok = { rows: 2, cols: 2, cellWidth: 4, cellHeight: 4 };
  assert.throws(() => tableBitmap({ ...ok, cols: 40, cellWidth: 10 }), invalid);
  assert.throws(() => tableBitmap({ ...ok, cols: 96 }), invalid);
  assert.throws(() => tableBitmap({ ...ok, cellWidth: 1 }), invalid);
  assert.throws(() => tableBitmap({ ...ok, lineThickness: 4 }), invalid);
  assert.throws(() => tableBitmap({ ...ok, rows: 0 }), invalid);
  assert.throws(() => tableBitmap({ ...ok, cells: [['a'], ['b'], ['c']] }), invalid);
  assert.throws(() => tableBitmap({ ...ok, cells: [['a', 'b', 'c']] }), invalid);
  assert.equal(tableBitmap({ ...ok, cols: 95 }).rows, 9);
});

test('bannerBitmaps AB round trips back to ink when rotated 270', () => {
  const pages = bannerBitmaps('AB', { size: 2 });
  assert.equal(pages.length, 1);
  const page = pages[0] as Bitmap1bpp;
  assert.equal(page.rows, 22);
  const back = rotateBitmap(page, 270);
  assert.ok(hasInk(back));
  assert.deepEqual(art(back, 22).slice(370), art(textBitmap('AB', { size: 2, wrap: false }), 22, 14));
});

test('bannerBitmaps splits on characters at maxRowsPerPage', () => {
  const pages = bannerBitmaps('ABCD', { size: 1, maxRowsPerPage: 12 });
  assert.deepEqual(pages.map((p) => p.rows), [11, 11]);
  const [first, second] = pages as [Bitmap1bpp, Bitmap1bpp];
  assert.deepEqual(art(rotateBitmap(first, 270), 11).slice(377), art(textBitmap('AB', { size: 1, wrap: false }), 11, 7));
  assert.deepEqual(art(rotateBitmap(second, 270), 11).slice(377), art(textBitmap('CD', { size: 1, wrap: false }), 11, 7));
});

test('bannerBitmaps puts a character that never fits on its own page', () => {
  assert.equal(bannerBitmaps('AB', { size: 2, maxRowsPerPage: 5 }).length, 2);
  assert.ok(bannerBitmaps('x'.repeat(100), { size: 2 }).every((p) => p.rows <= 384));
});

test('bannerBitmaps rejects bad input', () => {
  assert.throws(() => bannerBitmaps(''), invalid);
  assert.throws(() => bannerBitmaps('a\nb'), invalid);
  assert.throws(() => bannerBitmaps('a', { size: 9 }), invalid);
  assert.throws(() => bannerBitmaps('a', { maxRowsPerPage: 385 }), invalid);
  assert.throws(() => bannerBitmaps('a', { maxRowsPerPage: 0 }), invalid);
});
