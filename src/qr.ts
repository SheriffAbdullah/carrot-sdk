import { CarrotError } from './errors.js';
import { WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

export type QrEcLevel = 'L' | 'M' | 'Q' | 'H';

export interface QrOptions {
  /** Default 'M'. */
  readonly ecLevel?: QrEcLevel;
}

export interface QrBitmapOptions extends QrOptions {
  /** Dots per module. Default: the largest integer that fits the quiet zone and symbol in 384 dots. */
  readonly moduleDots?: number;
  /** Quiet zone width in modules on every side. Default 4. */
  readonly quietModules?: number;
}

const MIN_VERSION = 1;
const MAX_VERSION = 10;

const ECL_INDEX = { L: 0, M: 1, Q: 2, H: 3 } as const;
const ECL_FORMAT_BITS = { L: 1, M: 0, Q: 3, H: 2 } as const;

/** Indexed [ecl][version]; index 0 unused. */
const EC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
  [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
  [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
];
const BLOCK_COUNT: readonly (readonly number[])[] = [
  [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
  [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
  [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
];

const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

type Mode = 'numeric' | 'alphanumeric' | 'byte';
const MODE_BITS: Record<Mode, number> = { numeric: 0b0001, alphanumeric: 0b0010, byte: 0b0100 };

function countBits(mode: Mode, version: number): number {
  const small = { numeric: 10, alphanumeric: 9, byte: 8 } as const;
  const large = { numeric: 12, alphanumeric: 11, byte: 16 } as const;
  return (version < 10 ? small : large)[mode];
}

function resolveEcl(opts: QrOptions | undefined): QrEcLevel {
  const ecl = opts?.ecLevel ?? 'M';
  if (!(ecl in ECL_INDEX)) throw new CarrotError('invalid-argument', `ecLevel must be L, M, Q or H, got ${String(ecl)}`);
  return ecl;
}

function pickMode(text: string): Mode {
  if (/^[0-9]*$/.test(text)) return 'numeric';
  if ([...text].every((c) => ALPHANUMERIC.includes(c))) return 'alphanumeric';
  return 'byte';
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function rawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    result -= (25 * align - 10) * align - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewordCount(version: number, ecl: QrEcLevel): number {
  const e = ECL_INDEX[ecl];
  return Math.floor(rawDataModules(version) / 8) - (EC_CODEWORDS_PER_BLOCK[e]?.[version] ?? 0) * (BLOCK_COUNT[e]?.[version] ?? 0);
}

class BitBuffer {
  readonly bits: number[] = [];
  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
}

function encodeData(text: string, mode: Mode, version: number): BitBuffer {
  const buf = new BitBuffer();
  buf.append(MODE_BITS[mode], 4);
  if (mode === 'numeric') {
    buf.append(text.length, countBits(mode, version));
    for (let i = 0; i < text.length; i += 3) {
      const chunk = text.slice(i, i + 3);
      buf.append(Number(chunk), chunk.length * 3 + 1);
    }
  } else if (mode === 'alphanumeric') {
    buf.append(text.length, countBits(mode, version));
    for (let i = 0; i < text.length; i += 2) {
      const a = ALPHANUMERIC.indexOf(text[i] as string);
      if (i + 1 < text.length) buf.append(a * 45 + ALPHANUMERIC.indexOf(text[i + 1] as string), 11);
      else buf.append(a, 6);
    }
  } else {
    const bytes = utf8(text);
    buf.append(bytes.length, countBits(mode, version));
    for (const b of bytes) buf.append(b, 8);
  }
  return buf;
}

function dataBitLength(text: string, mode: Mode, version: number): number {
  return encodeData(text, mode, version).bits.length;
}

/** Pads to whole data codewords with terminator, byte alignment and 0xEC/0x11. */
function padToCodewords(buf: BitBuffer, capacityCodewords: number): number[] {
  const capacityBits = capacityCodewords * 8;
  buf.append(0, Math.min(4, capacityBits - buf.bits.length));
  buf.append(0, (8 - (buf.bits.length % 8)) % 8);
  const out: number[] = [];
  for (let i = 0; i < buf.bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | (buf.bits[i + j] as number);
    out.push(b);
  }
  for (let pad = 0xec; out.length < capacityCodewords; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

// GF(256) with primitive polynomial 0x11D.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] as number;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : (EXP[(LOG[a] as number) + (LOG[b] as number)] as number);
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    poly.forEach((c, j) => {
      next[j] = (next[j] as number) ^ c;
      next[j + 1] = (next[j + 1] as number) ^ gfMul(c, EXP[i] as number);
    });
    poly = next;
  }
  return poly; // highest degree first, leading coefficient 1
}

export function reedSolomonRemainder(data: readonly number[], degree: number): number[] {
  const gen = rsGenerator(degree);
  const rem = new Array<number>(degree).fill(0);
  for (const d of data) {
    const factor = d ^ (rem.shift() as number);
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] = (rem[i] as number) ^ gfMul(gen[i + 1] as number, factor);
  }
  return rem;
}

function interleave(data: readonly number[], version: number, ecl: QrEcLevel): number[] {
  const e = ECL_INDEX[ecl];
  const blocks = BLOCK_COUNT[e]?.[version] as number;
  const ecLen = EC_CODEWORDS_PER_BLOCK[e]?.[version] as number;
  const rawCodewords = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blocks - (rawCodewords % blocks);
  const shortLen = Math.floor(rawCodewords / blocks) - ecLen;
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const len = shortLen + (i < shortBlocks ? 0 : 1);
    const block = data.slice(k, k + len);
    k += len;
    dataBlocks.push([...block]);
    ecBlocks.push(reedSolomonRemainder(block, ecLen));
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLen; i++) {
    for (const b of dataBlocks) if (i < b.length) out.push(b[i] as number);
  }
  for (let i = 0; i < ecLen; i++) for (const b of ecBlocks) out.push(b[i] as number);
  return out;
}

function chooseVersion(text: string, mode: Mode, ecl: QrEcLevel): number {
  for (let v = MIN_VERSION; v <= MAX_VERSION; v++) {
    if (dataBitLength(text, mode, v) <= dataCodewordCount(v, ecl) * 8) return v;
  }
  throw new CarrotError('invalid-argument', `text does not fit a QR code of version ${MAX_VERSION} at EC level ${ecl}`);
}

/** Final codeword sequence (data and EC, interleaved) the symbol carries, plus the chosen version. */
export function qrCodewords(text: string, ecl: QrEcLevel = 'M', forceVersion?: number): { version: number; codewords: number[] } {
  if (typeof text !== 'string') throw new CarrotError('invalid-argument', 'QR text must be a string');
  const mode = pickMode(text);
  const version = forceVersion ?? chooseVersion(text, mode, ecl);
  if (!Number.isInteger(version) || version < MIN_VERSION || version > MAX_VERSION) {
    throw new CarrotError('invalid-argument', `QR version must be ${MIN_VERSION}..${MAX_VERSION}, got ${version}`);
  }
  if (dataBitLength(text, mode, version) > dataCodewordCount(version, ecl) * 8) {
    throw new CarrotError('invalid-argument', `text does not fit QR version ${version} at EC level ${ecl}`);
  }
  const data = padToCodewords(encodeData(text, mode, version), dataCodewordCount(version, ecl));
  return { version, codewords: interleave(data, version, ecl) };
}

/** 15-bit format information (BCH(15,5), masked with 0x5412). */
export function qrFormatBits(ecl: QrEcLevel, mask: number): number {
  const data = (ECL_FORMAT_BITS[ecl] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 18-bit version information (BCH(18,6)), versions 7 and up. */
export function qrVersionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

class Grid {
  readonly size: number;
  readonly dark: boolean[][];
  readonly isFunction: boolean[][];
  constructor(readonly version: number) {
    this.size = version * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFunction = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  setFunction(x: number, y: number, dark: boolean): void {
    (this.dark[y] as boolean[])[x] = dark;
    (this.isFunction[y] as boolean[])[x] = true;
  }
}

function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

function drawFormat(g: Grid, ecl: QrEcLevel, mask: number): void {
  const bits = qrFormatBits(ecl, mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i++) g.setFunction(8, i, bit(i));
  g.setFunction(8, 7, bit(6));
  g.setFunction(8, 8, bit(7));
  g.setFunction(7, 8, bit(8));
  for (let i = 9; i < 15; i++) g.setFunction(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) g.setFunction(g.size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) g.setFunction(8, g.size - 15 + i, bit(i));
  g.setFunction(8, g.size - 8, true);
}

function drawFunctionPatterns(g: Grid, ecl: QrEcLevel): void {
  const { size } = g;
  for (let i = 0; i < size; i++) {
    g.setFunction(6, i, i % 2 === 0);
    g.setFunction(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        g.setFunction(x, y, dist !== 2 && dist !== 4);
      }
    }
  }
  const pos = alignmentPositions(g.version);
  pos.forEach((cx, i) => {
    pos.forEach((cy, j) => {
      const atFinder = (i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0);
      if (atFinder) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) g.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    });
  });
  drawFormat(g, ecl, 0);
  if (g.version >= 7) {
    const bits = qrVersionBits(g.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      g.setFunction(a, b, dark);
      g.setFunction(b, a, dark);
    }
  }
}

function placeCodewords(g: Grid, codewords: readonly number[]): void {
  const { size } = g;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if ((g.isFunction[y] as boolean[])[x]) continue;
        const bit = i < codewords.length * 8 ? (((codewords[i >>> 3] as number) >>> (7 - (i & 7))) & 1) !== 0 : false;
        (g.dark[y] as boolean[])[x] = bit;
        i++;
      }
    }
  }
}

export function maskApplies(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function applyMask(g: Grid, mask: number): void {
  for (let y = 0; y < g.size; y++) {
    for (let x = 0; x < g.size; x++) {
      if (!(g.isFunction[y] as boolean[])[x] && maskApplies(mask, x, y)) (g.dark[y] as boolean[])[x] = !(g.dark[y] as boolean[])[x];
    }
  }
}

function runPenalty(line: readonly boolean[]): number {
  let penalty = 0;
  let run = 1;
  for (let i = 1; i <= line.length; i++) {
    if (i < line.length && line[i] === line[i - 1]) {
      run++;
    } else {
      if (run >= 5) penalty += 3 + (run - 5);
      run = 1;
    }
  }
  // Finder-like 1:1:3:1:1 with four light modules on either side (outside the symbol counts as light).
  const at = (i: number): boolean => i >= 0 && i < line.length && (line[i] as boolean);
  const core = [true, false, true, true, true, false, true];
  for (let s = -4; s + 7 <= line.length + 4; s++) {
    if (!core.every((c, k) => at(s + k) === c)) continue;
    const before = [0, 1, 2, 3].every((k) => !at(s - 1 - k));
    const after = [0, 1, 2, 3].every((k) => !at(s + 7 + k));
    if (before || after) penalty += 40;
  }
  return penalty;
}

export function penaltyScore(dark: readonly (readonly boolean[])[]): number {
  const n = dark.length;
  let penalty = 0;
  let darkCount = 0;
  for (let y = 0; y < n; y++) {
    const row = dark[y] as readonly boolean[];
    penalty += runPenalty(row);
    penalty += runPenalty(dark.map((r) => r[y] as boolean));
    for (let x = 0; x < n; x++) {
      if (row[x]) darkCount++;
      if (x + 1 < n && y + 1 < n) {
        const v = row[x];
        if (v === row[x + 1] && v === (dark[y + 1] as readonly boolean[])[x] && v === (dark[y + 1] as readonly boolean[])[x + 1]) penalty += 3;
      }
    }
  }
  const total = n * n;
  penalty += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
  return penalty;
}

/**
 * Encodes `text` (numeric, alphanumeric or UTF-8 byte mode, auto-selected) as a QR Code, versions 1..10.
 * Returns the modules without quiet zone, `true` = dark.
 */
export function qrMatrix(text: string, opts?: QrOptions): boolean[][] {
  const ecl = resolveEcl(opts);
  const { version, codewords } = qrCodewords(text, ecl);
  const g = new Grid(version);
  drawFunctionPatterns(g, ecl);
  placeCodewords(g, codewords);
  let best = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(g, mask);
    drawFormat(g, ecl, mask);
    const score = penaltyScore(g.dark);
    if (score < bestScore) {
      best = mask;
      bestScore = score;
    }
    applyMask(g, mask); // XOR again to undo
  }
  applyMask(g, best);
  drawFormat(g, ecl, best);
  return g.dark.map((row) => [...row]);
}

/** A QR code centered on the 384-dot line with a quiet zone on all four sides. */
export function qrBitmap(text: string, opts?: QrBitmapOptions): Bitmap1bpp {
  const matrix = qrMatrix(text, opts);
  const quiet = opts?.quietModules ?? 4;
  if (!Number.isInteger(quiet) || quiet < 0) throw new CarrotError('invalid-argument', `quietModules must be a non-negative integer, got ${quiet}`);
  const modules = matrix.length + 2 * quiet;
  const fit = Math.floor(WIDTH_DOTS / modules);
  const moduleDots = opts?.moduleDots ?? fit;
  if (!Number.isInteger(moduleDots) || moduleDots < 1) {
    throw new CarrotError('invalid-argument', `QR code of ${modules} modules (with quiet zone) does not fit ${WIDTH_DOTS} dots`);
  }
  const total = modules * moduleDots;
  if (total > WIDTH_DOTS) {
    throw new CarrotError('invalid-argument', `QR code needs ${total} dots at ${moduleDots} dots/module; max ${WIDTH_DOTS}`);
  }
  const left = Math.floor((WIDTH_DOTS - total) / 2);
  const out = new Uint8Array(total * WIDTH_BYTES);
  for (let my = 0; my < matrix.length; my++) {
    for (let mx = 0; mx < matrix.length; mx++) {
      if (!(matrix[my] as boolean[])[mx]) continue;
      for (let dy = 0; dy < moduleDots; dy++) {
        const y = (my + quiet) * moduleDots + dy;
        for (let dx = 0; dx < moduleDots; dx++) {
          const x = left + (mx + quiet) * moduleDots + dx;
          const i = y * WIDTH_BYTES + (x >>> 3);
          out[i] = (out[i] as number) | (0x80 >>> (x & 7));
        }
      }
    }
  }
  return createBitmap(total, out);
}
