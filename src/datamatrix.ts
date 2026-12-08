import { CarrotError } from './errors.js';
import { WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

/** Square ECC 200 symbols up to 26x26, all one data region and one Reed-Solomon block. */
const SIZES: readonly { readonly size: number; readonly data: number; readonly ec: number }[] = [
  { size: 10, data: 3, ec: 5 },
  { size: 12, data: 5, ec: 7 },
  { size: 14, data: 8, ec: 10 },
  { size: 16, data: 12, ec: 12 },
  { size: 18, data: 18, ec: 14 },
  { size: 20, data: 22, ec: 18 },
  { size: 22, data: 30, ec: 20 },
  { size: 24, data: 36, ec: 24 },
  { size: 26, data: 44, ec: 28 },
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x12d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] as number;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : (EXP[(LOG[a] as number) + (LOG[b] as number)] as number);
}

/** Remainder of data(x)*x^n divided by prod(x - 2^i), i = 1..n, over GF(256) with polynomial 301. */
export function dataMatrixEc(data: readonly number[], n: number): number[] {
  let gen = [1];
  for (let i = 1; i <= n; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] = (next[j] as number) ^ g;
      next[j + 1] = (next[j + 1] as number) ^ gfMul(g, EXP[i] as number);
    });
    gen = next;
  }
  const rem = new Array<number>(n).fill(0);
  for (const d of data) {
    const factor = d ^ (rem[0] as number);
    rem.shift();
    rem.push(0);
    for (let j = 0; j < n; j++) rem[j] = (rem[j] as number) ^ gfMul(gen[j + 1] as number, factor);
  }
  return rem;
}

/** ASCII-mode data codewords: digit pairs as 130+pair, other characters as code+1. */
export function dataMatrixAscii(text: string): number[] {
  if (typeof text !== 'string' || text.length === 0) throw new CarrotError('invalid-argument', 'Data Matrix text must be a non-empty string');
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 127) throw new CarrotError('invalid-argument', `Data Matrix supports ASCII 0-127 only; bad character at index ${i}`);
    const d = text.charCodeAt(i + 1);
    if (c >= 48 && c <= 57 && d >= 48 && d <= 57) {
      out.push(130 + (c - 48) * 10 + (d - 48));
      i++;
    } else {
      out.push(c + 1);
    }
  }
  return out;
}

/** Data plus padding (129, then the 253-state randomised pad) to the symbol's data capacity, then EC codewords. */
export function dataMatrixCodewords(text: string): { size: number; codewords: number[] } {
  const data = dataMatrixAscii(text);
  const spec = SIZES.find((s) => s.data >= data.length);
  if (spec === undefined) {
    throw new CarrotError('invalid-argument', `text needs ${data.length} codewords; the largest supported symbol (26x26) holds ${SIZES[SIZES.length - 1]?.data}`);
  }
  if (data.length < spec.data) data.push(129);
  while (data.length < spec.data) {
    const pos = data.length + 1;
    let pad = 129 + ((149 * pos) % 253) + 1;
    if (pad > 254) pad -= 254;
    data.push(pad);
  }
  return { size: spec.size, codewords: [...data, ...dataMatrixEc(data, spec.ec)] };
}

/** ISO/IEC 16022 Annex F module placement. Returns bit values (1 = dark) for an nrow x ncol region. */
function place(nrow: number, ncol: number, codewords: readonly number[]): number[][] {
  const mark = new Int32Array(nrow * ncol); // 0 = unset, else (codeword index + 1) * 8 + bit
  const bits = Array.from({ length: nrow }, () => new Array<number>(ncol).fill(0));
  const module = (row: number, col: number, chr: number, bit: number): void => {
    if (row < 0) {
      row += nrow;
      col += 4 - ((nrow + 4) % 8);
    }
    if (col < 0) {
      col += ncol;
      row += 4 - ((ncol + 4) % 8);
    }
    mark[row * ncol + col] = chr * 8 + bit;
    bits[row]![col] = ((codewords[chr - 1] as number) >> (8 - bit)) & 1;
  };
  const utah = (row: number, col: number, chr: number): void => {
    module(row - 2, col - 2, chr, 1);
    module(row - 2, col - 1, chr, 2);
    module(row - 1, col - 2, chr, 3);
    module(row - 1, col - 1, chr, 4);
    module(row - 1, col, chr, 5);
    module(row, col - 2, chr, 6);
    module(row, col - 1, chr, 7);
    module(row, col, chr, 8);
  };
  const corner = (chr: number, cells: readonly (readonly [number, number])[]): void => {
    cells.forEach(([r, c], i) => module(r, c, chr, i + 1));
  };
  let chr = 1;
  let row = 4;
  let col = 0;
  do {
    if (row === nrow && col === 0) {
      corner(chr++, [[nrow - 1, 0], [nrow - 1, 1], [nrow - 1, 2], [0, ncol - 2], [0, ncol - 1], [1, ncol - 1], [2, ncol - 1], [3, ncol - 1]]);
    }
    if (row === nrow - 2 && col === 0 && ncol % 4 !== 0) {
      corner(chr++, [[nrow - 3, 0], [nrow - 2, 0], [nrow - 1, 0], [0, ncol - 4], [0, ncol - 3], [0, ncol - 2], [0, ncol - 1], [1, ncol - 1]]);
    }
    if (row === nrow - 2 && col === 0 && ncol % 8 === 4) {
      corner(chr++, [[nrow - 3, 0], [nrow - 2, 0], [nrow - 1, 0], [0, ncol - 2], [0, ncol - 1], [1, ncol - 1], [2, ncol - 1], [3, ncol - 1]]);
    }
    if (row === nrow + 4 && col === 2 && ncol % 8 === 0) {
      corner(chr++, [[nrow - 1, 0], [nrow - 1, ncol - 1], [0, ncol - 3], [0, ncol - 2], [0, ncol - 1], [1, ncol - 3], [1, ncol - 2], [1, ncol - 1]]);
    }
    do {
      if (row < nrow && col >= 0 && mark[row * ncol + col] === 0) utah(row, col, chr++);
      row -= 2;
      col += 2;
    } while (row >= 0 && col < ncol);
    row += 1;
    col += 3;
    do {
      if (row >= 0 && col < ncol && mark[row * ncol + col] === 0) utah(row, col, chr++);
      row += 2;
      col -= 2;
    } while (row < nrow && col >= 0);
    row += 3;
    col += 1;
  } while (row < nrow || col < ncol);
  if (mark[nrow * ncol - 1] === 0) {
    bits[nrow - 1]![ncol - 1] = 1;
    bits[nrow - 2]![ncol - 2] = 1;
  }
  return bits;
}

/** The symbol without quiet zone, `true` = dark. */
export function dataMatrixMatrix(text: string): boolean[][] {
  const { size, codewords } = dataMatrixCodewords(text);
  const inner = place(size - 2, size - 2, codewords);
  const out: boolean[][] = [];
  for (let y = 0; y < size; y++) {
    const line: boolean[] = [];
    for (let x = 0; x < size; x++) {
      if (x === 0 || y === size - 1) line.push(true); // solid L finder
      else if (y === 0) line.push(x % 2 === 0); // top timing
      else if (x === size - 1) line.push(y % 2 === 1); // right timing
      else line.push(inner[y - 1]![x - 1] === 1);
    }
    out.push(line);
  }
  return out;
}

export interface DataMatrixOptions {
  /** Dots per module. Default: the largest integer that fits the symbol and quiet zone in 384 dots. */
  readonly moduleDots?: number;
  /** Quiet zone in modules on every side. Default 2 (the spec minimum is 1). */
  readonly quietModules?: number;
}

/** A Data Matrix ECC 200 symbol centered on the 384-dot line. */
export function dataMatrixBitmap(text: string, opts?: DataMatrixOptions): Bitmap1bpp {
  const matrix = dataMatrixMatrix(text);
  const quiet = opts?.quietModules ?? 2;
  if (!Number.isInteger(quiet) || quiet < 0) throw new CarrotError('invalid-argument', `quietModules must be a non-negative integer, got ${quiet}`);
  const modules = matrix.length + 2 * quiet;
  const moduleDots = opts?.moduleDots ?? Math.floor(WIDTH_DOTS / modules);
  if (!Number.isInteger(moduleDots) || moduleDots < 1) {
    throw new CarrotError('invalid-argument', `moduleDots must be a positive integer, got ${moduleDots}`);
  }
  const total = modules * moduleDots;
  if (total > WIDTH_DOTS) throw new CarrotError('invalid-argument', `Data Matrix needs ${total} dots at ${moduleDots} dots/module; max ${WIDTH_DOTS}`);
  const left = Math.floor((WIDTH_DOTS - total) / 2);
  const out = new Uint8Array(total * WIDTH_BYTES);
  matrix.forEach((line, my) => {
    line.forEach((dark, mx) => {
      if (!dark) return;
      for (let dy = 0; dy < moduleDots; dy++) {
        const y = (my + quiet) * moduleDots + dy;
        for (let dx = 0; dx < moduleDots; dx++) {
          const x = left + (mx + quiet) * moduleDots + dx;
          out[y * WIDTH_BYTES + (x >>> 3)] = (out[y * WIDTH_BYTES + (x >>> 3)] as number) | (0x80 >>> (x & 7));
        }
      }
    });
  });
  return createBitmap(total, out);
}
