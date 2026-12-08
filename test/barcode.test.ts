import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CODE128_WIDTHS,
  code128Bitmap,
  code128Codes,
  code128Modules,
  ean13Bitmap,
  ean13CheckDigit,
  ean13Modules,
  normalizeUpce,
  upceBitmap,
  upceCheckDigit,
  upceModules,
} from '../src/barcode.js';
import { isCarrotError } from '../src/errors.js';
import type { Bitmap1bpp } from '../src/protocol.js';

function row(bm: Bitmap1bpp, y: number): string {
  let s = '';
  for (let x = 0; x < 384; x++) s += ((bm.data[y * 48 + (x >> 3)] as number) >> (7 - (x & 7))) & 1;
  return s;
}

function invalid(fn: () => unknown): void {
  assert.throws(fn, (e: unknown) => isCarrotError(e) && e.code === 'invalid-argument');
}

test('Code 128 table: 107 distinct patterns, 11 modules each (stop 13), 3 bars + 3 spaces', () => {
  assert.equal(CODE128_WIDTHS.length, 107);
  assert.equal(new Set(CODE128_WIDTHS).size, 107);
  CODE128_WIDTHS.forEach((w, i) => {
    const sum = [...w].reduce((a, c) => a + Number(c), 0);
    assert.equal(sum, i === 106 ? 13 : 11, `pattern ${i}`);
    assert.equal(w.length, i === 106 ? 7 : 6);
  });
  assert.equal(CODE128_WIDTHS[104], '211214'); // Start B, from the spec
  assert.equal(CODE128_WIDTHS[105], '211232'); // Start C
  assert.equal(CODE128_WIDTHS[106], '2331112'); // Stop
});

test('Code 128 checksums match hand-computed values', () => {
  // "Hello": 104 + 1*40 + 2*69 + 3*76 + 4*76 + 5*79 = 1209; 1209 mod 103 = 76
  assert.deepEqual(code128Codes('Hello'), [104, 40, 69, 76, 76, 79, 76, 106]);
  // "12345678" in subset C: 105 + 12 + 2*34 + 3*56 + 4*78 = 665; 665 mod 103 = 47
  assert.deepEqual(code128Codes('12345678'), [105, 12, 34, 56, 78, 47, 106]);
  // "A1234": B 'A', switch to C for the trailing four digits: 507 mod 103 = 95
  assert.deepEqual(code128Codes('A1234'), [104, 33, 99, 12, 34, 95, 106]);
});

test('Code 128 subset selection', () => {
  assert.equal(code128Codes('123')[0], 104); // too short for C
  assert.deepEqual(code128Codes('12345').slice(0, 5), [104, 17, 99, 23, 45]); // odd run: B digit, then C
  // Short digit runs in the middle stay in B
  assert.deepEqual(code128Codes('a1234b').slice(0, 6), [104, 65, 17, 18, 19, 20]);
  // Long run in the middle switches to C and back
  assert.deepEqual(code128Codes('a123456b').slice(0, 8), [104, 65, 99, 12, 34, 56, 100, 66]);
});

test('Code 128 module string: start B + stop have the expected shape', () => {
  const modules = code128Modules('Hello');
  assert.equal(modules.length, 11 * 7 + 13);
  assert.ok(modules.startsWith('11010010000')); // Start B
  assert.ok(modules.endsWith('1100011101011')); // Stop
});

test('code128Bitmap is centered, fits 384 dots and has the requested height', () => {
  const bm = code128Bitmap('Hello', { moduleDots: 2, heightDots: 30, humanReadable: false });
  assert.equal(bm.rows, 30);
  const modules = code128Modules('Hello');
  const width = modules.length * 2;
  const left = (384 - width) / 2;
  const expected = '0'.repeat(left) + [...modules].map((m) => m.repeat(2)).join('') + '0'.repeat(384 - width - left);
  for (let y = 0; y < 30; y++) assert.equal(row(bm, y), expected);
});

test('code128Bitmap default module size uses the quiet zone', () => {
  const bm = code128Bitmap('Hello');
  const width = (11 * 7 + 13) * Math.floor(384 / (11 * 7 + 13 + 20));
  assert.equal(row(bm, 0).indexOf('1'), (384 - width) / 2);
  assert.equal(bm.rows, 80);
});

test('Code 128 rejects bad input', () => {
  invalid(() => code128Bitmap(''));
  invalid(() => code128Bitmap('café'));
  invalid(() => code128Bitmap('a\tb'));
  invalid(() => code128Bitmap('x'.repeat(40))); // 11*43+13 modules > 384
  invalid(() => code128Bitmap('abc', { moduleDots: 0 }));
  invalid(() => code128Bitmap('abcdefghij', { moduleDots: 6 }));
  invalid(() => code128Bitmap('abc', { heightDots: 0 }));
  invalid(() => code128Bitmap('abc', { humanReadable: true as unknown as false }));
});

test('Code 128 longest text that fits at 1 dot/module is accepted', () => {
  // 11*(n+3)+2 <= 384 -> n <= 31
  const bm = code128Bitmap('x'.repeat(31), { heightDots: 1 });
  assert.equal(bm.rows, 1);
});

test('EAN-13 check digit: 4006381333931', () => {
  assert.equal(ean13CheckDigit('400638133393'), 1);
  assert.equal(ean13CheckDigit('978020137962'), 4); // ISBN 0-201-37962-?
  assert.equal(ean13CheckDigit('590123412345'), 7);
});

test('EAN-13 module pattern for 4006381333931', () => {
  // First digit 4 -> parity LGLLGG. Digits: 0 0 6 3 8 1 | 3 3 3 9 3 1
  const expected =
    '101' +
    '0100111'.slice(0, 0) +
    '0001101' + // 0 L
    '0100111' + // 0 G
    '0101111' + // 6 L
    '0111101' + // 3 L
    '0001001' + // 8 G
    '0110011' + // 1 G
    '01010' +
    '1000010' + // 3 R
    '1000010' + // 3 R
    '1000010' + // 3 R
    '1110100' + // 9 R
    '1000010' + // 3 R
    '1100110' + // 1 R
    '101';
  assert.equal(ean13Modules('4006381333931'), expected);
  assert.equal(expected.length, 95);
});

test('EAN-13 accepts 12 digits and appends the check digit', () => {
  assert.equal(ean13Modules('400638133393'), ean13Modules('4006381333931'));
});

test('ean13Bitmap is centered at 3 dots/module with 95 modules', () => {
  const bm = ean13Bitmap('4006381333931', { heightDots: 10 });
  assert.equal(bm.rows, 10);
  const r = row(bm, 0);
  const width = 95 * 3;
  const left = Math.floor((384 - width) / 2);
  assert.equal(r.indexOf('1'), left);
  assert.equal(r.lastIndexOf('1'), left + width - 1);
  assert.equal(r.slice(left, left + width), [...ean13Modules('4006381333931')].map((m) => m.repeat(3)).join(''));
});

test('EAN-13 rejects bad check digit and malformed input', () => {
  invalid(() => ean13Bitmap('4006381333930'));
  invalid(() => ean13Bitmap('40063813339'));
  invalid(() => ean13Bitmap('40063813339311'));
  invalid(() => ean13Bitmap('40063813339a1'));
  invalid(() => ean13Bitmap('4006381333931', { moduleDots: 5 })); // 475 dots
});

import {
  CODABAR_PATTERNS,
  CODE39_PATTERNS,
  CODE93_WIDTHS,
  code39Bitmap,
  code39Modules,
  code93Bitmap,
  code93Checks,
  code93Modules,
  codabarBitmap,
  codabarModules,
  ean8Bitmap,
  ean8CheckDigit,
  ean8Modules,
  itfBitmap,
  itfModules,
  upcaBitmap,
  upcaCheckDigit,
  upcaModules,
} from '../src/barcode.js';

// Module strings below were also decoded back with zxing-cpp (Code 39, ITF, Codabar, Code 93, UPC-A, EAN-8).

test('Code 39: golden modules for A1 and structural invariants of the table', () => {
  assert.equal(code39Modules('A1'), '100010111011101011101010001011101110100010101110100010111011101');
  assert.equal(code39Modules('a1'), code39Modules('A1'));
  assert.equal(Object.keys(CODE39_PATTERNS).length, 44);
  assert.equal(new Set(Object.values(CODE39_PATTERNS)).size, 44);
  for (const p of Object.values(CODE39_PATTERNS)) {
    assert.equal(p.length, 9);
    assert.equal([...p].filter((c) => c === 'w').length, 3); // 3 of 9 elements wide
  }
});

test('Code 39 length: every character is 15 modules (3 wide) with 1-module gaps', () => {
  // '*' = nwnnwnwnn -> 1+3+1+1+3+1+3+1+1 = 15 modules; 'A' = wnnnnwnnw -> 3+1+1+1+1+3+1+1+3 = 15
  assert.equal(code39Modules('A').length, 15 * 3 + 2);
});

test('Code 39 rejects bad input', () => {
  invalid(() => code39Bitmap(''));
  invalid(() => code39Bitmap('A*B'));
  invalid(() => code39Bitmap('é'));
  invalid(() => code39Bitmap('A'.repeat(30))); // > 384 modules
  invalid(() => code39Bitmap('A', { moduleDots: 0 }));
  assert.equal(code39Bitmap('A', { heightDots: 7 }).rows, 7);
});

test('ITF: golden modules for 1234 and odd/non-digit rejection', () => {
  assert.equal(itfModules('1234'), '101011101000101011100011101110100010100011101');
  assert.ok(itfModules('1234').startsWith('1010'));
  assert.ok(itfModules('1234').endsWith('11101'));
  invalid(() => itfBitmap('123'));
  invalid(() => itfBitmap('12a4'));
  invalid(() => itfBitmap(''));
  assert.equal(itfBitmap('1234', { heightDots: 5 }).rows, 5);
});

test('Codabar: golden modules, default A/B guards, validation', () => {
  assert.equal(codabarModules('A12B'), '101110001000101010111000101010001011101000100010111');
  assert.equal(codabarModules('12'), codabarModules('A12B'));
  assert.equal(codabarModules('a12b'), codabarModules('A12B'));
  assert.equal(Object.keys(CODABAR_PATTERNS).length, 20);
  assert.equal(new Set(Object.values(CODABAR_PATTERNS)).size, 20);
  invalid(() => codabarBitmap('A12'));
  invalid(() => codabarBitmap('AB'));
  invalid(() => codabarBitmap('1A2'));
  invalid(() => codabarBitmap('12x'));
  assert.equal(codabarBitmap('A12B', { heightDots: 3 }).rows, 3);
});

test('UPC-A: check digit, 95 modules, equals EAN-13 with a leading 0', () => {
  assert.equal(upcaCheckDigit('03600029145'), 2); // 036000291452 is a real UPC-A
  assert.equal(upcaModules('03600029145'), upcaModules('036000291452'));
  assert.equal(upcaModules('036000291452'), ean13Modules('0036000291452'));
  assert.equal(
    upcaModules('036000291452'),
    '10100011010111101010111100011010001101000110101010110110011101001100110101110010011101101100101',
  );
  assert.equal(upcaModules('036000291452').length, 95);
  invalid(() => upcaBitmap('036000291451'));
  invalid(() => upcaBitmap('0360002914'));
  invalid(() => upcaBitmap('03600029145a'));
  assert.equal(upcaBitmap('03600029145', { heightDots: 4 }).rows, 4);
});

test('EAN-8: Wikipedia example 96385074, 67 modules', () => {
  assert.equal(ean8CheckDigit('9638507'), 4);
  assert.equal(ean8CheckDigit('1234567'), 0);
  assert.equal(ean8Modules('96385074'), ean8Modules('9638507'));
  assert.equal(ean8Modules('9638507'), '1010001011010111101111010110111010101001110111001010001001011100101');
  assert.equal(ean8Modules('9638507').length, 67);
  invalid(() => ean8Bitmap('96385073'));
  invalid(() => ean8Bitmap('963850'));
  invalid(() => ean8Bitmap('9638507x'));
  assert.equal(ean8Bitmap('9638507', { heightDots: 2 }).rows, 2);
});

test('Code 93: table shape, check characters and golden modules', () => {
  assert.equal(CODE93_WIDTHS.length, 47);
  assert.equal(new Set(CODE93_WIDTHS).size, 47);
  for (const w of CODE93_WIDTHS) assert.equal([...w].reduce((s, c) => s + Number(c), 0), 9);
  // "CODE 93" values 12,24,13,14,38,9,3. C = (3*1+9*2+38*3+14*4+13*5+24*6+12*7) mod 47 = 484 mod 47 = 14
  const c = (3 * 1 + 9 * 2 + 38 * 3 + 14 * 4 + 13 * 5 + 24 * 6 + 12 * 7) % 47;
  assert.equal(c, 14); // 'E'
  // K over the 8 values incl. C, weights 1..8 from the right: (14*1+3*2+9*3+38*4+14*5+13*6+24*7+12*8) mod 47 = 0
  assert.deepEqual(code93Checks('CODE 93'), [14, 0]);
  assert.equal(
    code93Modules('CODE 93'),
    '1010111101101000101001011001100101001100100101110100101000010101010000101100100101000101001010111101',
  );
  assert.equal(code93Modules('CODE 93').length, 9 * (1 + 7 + 2 + 1) + 1);
  invalid(() => code93Bitmap(''));
  invalid(() => code93Bitmap('a~'));
  assert.equal(code93Bitmap('A', { heightDots: 6 }).rows, 6);
});

test('UPC-E: golden modules decoded independently by zxing, 51 modules', () => {
  assert.equal(upceModules('012345'), '101010011100110010011011011110100111010110001010101');
  assert.equal(upceModules('1234565'), '101001001101000010011101011100101011110110001010101');
  assert.equal(upceModules('012345').length, 51);
  assert.ok(upceModules('012345').startsWith('101') && upceModules('012345').endsWith('010101'));
});

test('UPC-E: 6, 7 and 8 digit forms agree; check digit is computed on the expanded UPC-A', () => {
  assert.equal(upceModules('012345'), upceModules('0012345'));
  assert.equal(upceModules('0012345'), upceModules('00123457'));
  assert.equal(normalizeUpce('012345'), '00123457');
  assert.equal(upceCheckDigit('0', '012345'), 7); // 001234000057
  assert.equal(upceCheckDigit('0', '042100'), 1); // 004000002101
  assert.equal(upceCheckDigit('1', '234565'), 6);
  assert.equal(upceCheckDigit('0', '111113'), 1);
  assert.equal(upceCheckDigit('0', '111114'), 9);
  assert.notEqual(upceModules('0012345'), upceModules('1012345'));
  assert.equal(upceBitmap('012345', { heightDots: 5 }).rows, 5);
});

test('UPC-E: invalid input is rejected', () => {
  invalid(() => upceBitmap('01234'));
  invalid(() => upceBitmap('123456789'));
  invalid(() => upceBitmap('01234a'));
  invalid(() => upceBitmap('2123456'));
  invalid(() => upceBitmap('00123450'));
  invalid(() => upceBitmap('012345', { heightDots: 0 }));
});
