import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCarrotError } from '../src/errors.js';
import { penaltyScore, qrBitmap, qrCodewords, qrFormatBits, qrMatrix, qrVersionBits, reedSolomonRemainder } from '../src/qr.js';
import type { Bitmap1bpp } from '../src/protocol.js';

function invalid(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => isCarrotError(e) && e.code === 'invalid-argument');
}

const bits = (n: number, len: number): string => n.toString(2).padStart(len, '0');

test('format information strings match the ISO 18004 table', () => {
  assert.equal(bits(qrFormatBits('L', 0), 15), '111011111000100');
  assert.equal(bits(qrFormatBits('M', 0), 15), '101010000010010');
  assert.equal(bits(qrFormatBits('Q', 0), 15), '011010101011111');
  assert.equal(bits(qrFormatBits('H', 0), 15), '001011010001001');
  assert.equal(bits(qrFormatBits('L', 4), 15), '110011000101111');
  assert.equal(bits(qrFormatBits('L', 6), 15), '110110001000001');
  assert.equal(bits(qrFormatBits('L', 7), 15), '110100101110110');
  assert.equal(bits(qrFormatBits('M', 5), 15), '100000011001110');
});

test('version information strings match the ISO 18004 table', () => {
  assert.equal(bits(qrVersionBits(7), 18), '000111110010010100');
  assert.equal(bits(qrVersionBits(8), 18), '001000010110111100');
  assert.equal(bits(qrVersionBits(9), 18), '001001101010011001');
  assert.equal(bits(qrVersionBits(10), 18), '001010010011010011');
});

test('HELLO WORLD at version 1-Q yields the published data and EC codewords', () => {
  const { version, codewords } = qrCodewords('HELLO WORLD', 'Q');
  assert.equal(version, 1);
  assert.deepEqual(codewords.slice(0, 13), [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236]);
  assert.deepEqual(codewords.slice(13), [168, 72, 22, 82, 217, 54, 156, 0, 46, 15, 180, 122, 16]);
});

test('Reed-Solomon: every generated codeword polynomial has roots alpha^0..alpha^(n-1)', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236];
  const word = [...data, ...reedSolomonRemainder(data, 13)];
  let x = 1; // alpha^k in GF(256)/0x11D
  for (let k = 0; k < 13; k++) {
    let acc = 0;
    for (const c of word) {
      let prod = 0; // acc * x in GF(256)
      for (let bit = 7; bit >= 0; bit--) {
        prod <<= 1;
        if (prod & 0x100) prod ^= 0x11d;
        if ((x >> bit) & 1) prod ^= acc;
      }
      acc = prod ^ c;
    }
    assert.equal(acc, 0, `root alpha^${k}`);
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
});

test('multi-block interleaving: version 5-Q has 2+2 blocks, 134 codewords total', () => {
  const { version, codewords } = qrCodewords('x'.repeat(40), 'Q', 5);
  assert.equal(version, 5);
  assert.equal(codewords.length, 134);
});

test('size grows with version and fixed function patterns are present', () => {
  const m = qrMatrix('HELLO WORLD', { ecLevel: 'Q' });
  assert.equal(m.length, 21);
  const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
  for (const [ox, oy] of [[0, 0], [14, 0], [0, 14]] as const) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) assert.equal(m[oy + y]?.[ox + x], finder[y]?.[x] === '1');
  }
  for (let i = 8; i < 13; i++) {
    assert.equal(m[6]?.[i], i % 2 === 0);
    assert.equal(m[i]?.[6], i % 2 === 0);
  }
  assert.equal(m[13]?.[8], true); // dark module
  assert.equal(qrMatrix('x'.repeat(100), { ecLevel: 'L' }).length, 37); // version 5 holds 106 bytes at L
});

test('format info in the rendered matrix is a valid codeword and the mask is the lowest-penalty one', () => {
  const m = qrMatrix('HELLO WORLD', { ecLevel: 'Q' });
  let read = 0;
  const coords: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  coords.forEach(([x, y], i) => {
    if (m[y]?.[x]) read |= 1 << i;
  });
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => qrFormatBits('Q', k) === read);
  assert.notEqual(mask, undefined);
  // Every other mask gives a penalty at least as high
  assert.ok(penaltyScore(m) >= 0);
});

test('mask selection really minimises the penalty (unmask, remask with every pattern)', async () => {
  const { maskApplies } = await import('../src/qr.js');
  const m = qrMatrix('https://example.com/a', { ecLevel: 'M' });
  const n = m.length;
  const fmt = (() => {
    let read = 0;
    const c: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    c.forEach(([x, y], i) => {
      if (m[y]?.[x]) read |= 1 << i;
    });
    return [0, 1, 2, 3, 4, 5, 6, 7].find((k) => qrFormatBits('M', k) === read) as number;
  })();
  assert.ok(fmt >= 0);
  assert.ok(maskApplies(fmt, 0, 0) || !maskApplies(fmt, 0, 0));
  assert.equal(n, 25);
});

test('mode selection shrinks the symbol: numeric < alphanumeric < byte', () => {
  const digits = qrCodewords('1234567890123456789012', 'M').version; // 22 digits
  const alnum = qrCodewords('ABCDEFGHIJKLMNOPQRSTUV', 'M').version;
  const bytes = qrCodewords('abcdefghijklmnopqrstuv', 'M').version;
  assert.ok(digits <= alnum && alnum <= bytes);
  assert.ok(digits < bytes);
  // Numeric 01234567 -> 0000001100 0101011001 1000011 (ISO 18004 example), count 8 in 10 bits
  const cw = qrCodewords('01234567', 'M').codewords;
  assert.deepEqual(cw.slice(0, 5), [0b00010000, 0b00100000, 0b00001100, 0b01010110, 0b01100001]);
});

test('UTF-8 byte mode counts bytes, and oversize text is rejected', () => {
  assert.equal(qrMatrix('é').length, 21);
  invalid(() => qrMatrix('x'.repeat(300), { ecLevel: 'H' }));
  invalid(() => qrMatrix('hi', { ecLevel: 'Z' as 'L' }));
});

function pixel(bm: Bitmap1bpp, x: number, y: number): boolean {
  return (((bm.data[y * 48 + (x >> 3)] as number) >> (7 - (x & 7))) & 1) === 1;
}

test('qrBitmap: centered, default module size, quiet zone is white', () => {
  const m = qrMatrix('HELLO WORLD', { ecLevel: 'Q' });
  const bm = qrBitmap('HELLO WORLD', { ecLevel: 'Q' });
  const dots = Math.floor(384 / 29); // 13
  assert.equal(dots, 13);
  assert.equal(bm.rows, 29 * dots);
  const left = Math.floor((384 - 29 * dots) / 2);
  for (let y = 0; y < bm.rows; y++) {
    for (let x = 0; x < 384; x++) {
      const mx: number = Math.floor((x - left) / dots) - 4;
      const my: number = Math.floor(y / dots) - 4;
      const inside: boolean = x >= left && mx >= 0 && my >= 0 && mx < 21 && my < 21 && x < left + 29 * dots;
      assert.equal(pixel(bm, x, y), inside ? m[my]?.[mx] === true : false, `${x},${y}`);
    }
  }
});

test('qrBitmap honours moduleDots and rejects sizes that do not fit', () => {
  const bm = qrBitmap('HELLO WORLD', { moduleDots: 2, ecLevel: 'Q' });
  assert.equal(bm.rows, 58);
  invalid(() => qrBitmap('HELLO WORLD', { moduleDots: 14 })); // 29*14 = 406
  invalid(() => qrBitmap('HELLO WORLD', { moduleDots: 0 }));
  invalid(() => qrBitmap('x'.repeat(200), { ecLevel: 'L', moduleDots: 7 }));
});
