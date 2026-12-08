import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dataMatrixAscii,
  dataMatrixBitmap,
  dataMatrixCodewords,
  dataMatrixEc,
  dataMatrixMatrix,
} from '../src/datamatrix.js';
import { isCarrotError } from '../src/errors.js';

// All symbols here were also decoded back with zxing-cpp (see summary); codeword vectors match ISO/IEC 16022 examples.

function show(m: boolean[][]): string[] {
  return m.map((r) => r.map((x) => (x ? '#' : '.')).join(''));
}

test('ASCII encodation: digit pairs, single digits, characters', () => {
  assert.deepEqual(dataMatrixAscii('123456'), [142, 164, 186]);
  assert.deepEqual(dataMatrixAscii('A'), [66]);
  assert.deepEqual(dataMatrixAscii('1A23'), [50, 66, 153]);
  assert.deepEqual(dataMatrixAscii('007'), [130, 56]); // pair 00, then lone 7
});

test('Reed-Solomon over GF(256)/301: 123456 -> 114 25 5 88 102', () => {
  assert.deepEqual(dataMatrixEc([142, 164, 186], 5), [114, 25, 5, 88, 102]);
});

test('padding follows the 253-state randomisation: "A" -> 66 129 70', () => {
  assert.deepEqual(dataMatrixCodewords('A'), { size: 10, codewords: [66, 129, 70, 138, 234, 82, 82, 95] });
});

test('symbol size grows with data: 3, 5, 8, 12, ..., 44 codewords', () => {
  const sizeOf = (n: number): number => dataMatrixCodewords('x'.repeat(n)).size;
  assert.deepEqual([3, 4, 5, 6, 8, 9, 12, 13, 18, 19, 22, 23, 30, 31, 36, 37, 44].map(sizeOf), [10, 12, 12, 14, 14, 16, 16, 18, 18, 20, 20, 22, 22, 24, 24, 26, 26]);
  assert.equal(dataMatrixCodewords('1234567890123456789012345678901234567890123456789012345678901234567890').size, 24); // 35 codewords
});

test('10x10 matrix for 123456 is exact', () => {
  assert.deepEqual(show(dataMatrixMatrix('123456')), [
    '#.#.#.#.#.',
    '##..#.##.#',
    '##.....#..',
    '##...###.#',
    '##....#...',
    '#.....####',
    '###.##....',
    '####.##..#',
    '#..###.#..',
    '##########',
  ]);
});

test('finder and timing patterns on every size', () => {
  for (const n of [1, 5, 8, 12, 18, 22, 30, 36, 44]) {
    const m = dataMatrixMatrix('x'.repeat(n));
    const s = m.length;
    for (let i = 0; i < s; i++) {
      assert.equal(m[i]![0], true);
      assert.equal(m[s - 1]![i], true);
      assert.equal(m[0]![i], i % 2 === 0);
      assert.equal(m[i]![s - 1], i % 2 === 1);
    }
  }
});

test('bitmap: 2-module quiet zone, centred, square, scaled by moduleDots', () => {
  const bm = dataMatrixBitmap('123456', { moduleDots: 4 });
  assert.equal(bm.rows, (10 + 4) * 4);
  const m = dataMatrixMatrix('123456');
  const left = (384 - 14 * 4) / 2;
  const bit = (x: number, y: number): boolean => (((bm.data[y * 48 + (x >> 3)] as number) >> (7 - (x & 7))) & 1) === 1;
  for (let y = 0; y < bm.rows; y++) {
    for (let x = 0; x < 384; x++) {
      const mx = Math.floor((x - left) / 4) - 2;
      const my = Math.floor(y / 4) - 2;
      const expected = x >= left && mx >= 0 && mx < 10 && my >= 0 && my < 10 && m[my]![mx]!;
      assert.equal(bit(x, y), expected, `${x},${y}`);
    }
  }
  assert.equal(dataMatrixBitmap('123456').rows, 14 * 27); // 384/14 = 27 dots per module
});

test('rejects bad input', () => {
  const bad = (fn: () => unknown): void => assert.throws(fn, (e: unknown) => isCarrotError(e, 'invalid-argument'));
  bad(() => dataMatrixBitmap(''));
  bad(() => dataMatrixBitmap('é'));
  bad(() => dataMatrixBitmap('x'.repeat(45)));
  bad(() => dataMatrixBitmap('x', { moduleDots: 0 }));
  bad(() => dataMatrixBitmap('x', { moduleDots: 40 }));
  bad(() => dataMatrixBitmap('x', { quietModules: -1 }));
});
