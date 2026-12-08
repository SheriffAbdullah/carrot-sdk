import { CarrotError } from './errors.js';
import { WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

export interface BarcodeOptions {
  /** Dots per module. Default: the largest integer that fits with the quiet zone, else 1. */
  readonly moduleDots?: number;
  /** Bar height in dots. Default 80. */
  readonly heightDots?: number;
  /** Quiet zone in modules on each side. Code 128 default 10; EAN-13 uses 11 left and 7 right unless set. Shrinks to the room available. */
  readonly quietModules?: number;
  /** Text under the bars is not supported; only `false` is accepted. */
  readonly humanReadable?: false;
}

const DEFAULT_HEIGHT = 80;

/** Bar/space widths starting with a bar; entries 0..105 sum to 11 modules, entry 106 (stop) to 13. */
export const CODE128_WIDTHS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const START_C = 105;
const CODE_C = 99;
const CODE_B = 100;
const STOP = 106;

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= '0' && c <= '9';
}

function digitRun(text: string, from: number): number {
  let n = 0;
  while (isDigit(text[from + n])) n++;
  return n;
}

/** Symbol values for `text`: start, data (auto switching between subsets B and C), checksum, stop. */
export function code128Codes(text: string): number[] {
  if (typeof text !== 'string' || text.length === 0) throw new CarrotError('invalid-argument', 'Code 128 text must be a non-empty string');
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || c > 126) throw new CarrotError('invalid-argument', `Code 128 supports printable ASCII only; bad character at index ${i}`);
  }
  const codes: number[] = [];
  let subset: 'B' | 'C' = 'B';
  let i = 0;
  while (i < text.length) {
    const run = digitRun(text, i);
    const atEdge = i === 0 || i + run === text.length;
    const useC = run >= (atEdge ? 4 : 6);
    if (useC) {
      if (i === 0 && run % 2 === 0) {
        codes.push(START_C);
        subset = 'C';
      } else if (i === 0) {
        // Odd run at the start: one digit in B, then switch.
        codes.push(START_B, text.charCodeAt(0) - 32, CODE_C);
        subset = 'C';
        i++;
      } else {
        if (run % 2 === 1) {
          codes.push(text.charCodeAt(i) - 32);
          i++;
        }
        if (subset === 'B') codes.push(CODE_C);
        subset = 'C';
      }
      // Encode the remaining digits of this run in pairs.
      let n = digitRun(text, i);
      n -= n % 2;
      for (let k = 0; k < n; k += 2) codes.push(Number(text.slice(i + k, i + k + 2)));
      i += n;
      continue;
    }
    if (codes.length === 0) {
      codes.push(START_B);
      subset = 'B';
    } else if (subset === 'C') {
      codes.push(CODE_B);
      subset = 'B';
    }
    codes.push(text.charCodeAt(i) - 32);
    i++;
  }
  let sum = codes[0] as number;
  for (let k = 1; k < codes.length; k++) sum += k * (codes[k] as number);
  codes.push(sum % 103, STOP);
  return codes;
}

function checkOptions(opts: BarcodeOptions | undefined): number {
  if (opts?.humanReadable === (true as boolean)) {
    throw new CarrotError('invalid-argument', 'humanReadable text is not supported');
  }
  const height = opts?.heightDots ?? DEFAULT_HEIGHT;
  if (!Number.isInteger(height) || height < 1) {
    throw new CarrotError('invalid-argument', `heightDots must be a positive integer, got ${height}`);
  }
  return height;
}

/** Renders a module string ('1' = bar) centered on the 384-dot line. */
function render(modules: string, quietLeft: number, quietRight: number, opts: BarcodeOptions | undefined, height: number): Bitmap1bpp {
  const n = modules.length;
  if (n > WIDTH_DOTS) throw new CarrotError('invalid-argument', `barcode needs ${n} modules; ${WIDTH_DOTS} dots available at 1 dot/module`);
  let moduleDots = opts?.moduleDots;
  if (moduleDots === undefined) {
    moduleDots = Math.max(1, Math.floor(WIDTH_DOTS / (n + quietLeft + quietRight)));
  } else if (!Number.isInteger(moduleDots) || moduleDots < 1) {
    throw new CarrotError('invalid-argument', `moduleDots must be a positive integer, got ${moduleDots}`);
  }
  const width = n * moduleDots;
  if (width > WIDTH_DOTS) {
    throw new CarrotError('invalid-argument', `barcode needs ${width} dots at ${moduleDots} dots/module; max ${WIDTH_DOTS}`);
  }
  const left = Math.floor((WIDTH_DOTS - width) / 2);
  const line = new Uint8Array(WIDTH_BYTES);
  for (let m = 0; m < n; m++) {
    if (modules[m] !== '1') continue;
    for (let d = 0; d < moduleDots; d++) {
      const x = left + m * moduleDots + d;
      line[x >>> 3] = (line[x >>> 3] as number) | (0x80 >>> (x & 7));
    }
  }
  const out = new Uint8Array(height * WIDTH_BYTES);
  for (let y = 0; y < height; y++) out.set(line, y * WIDTH_BYTES);
  return createBitmap(height, out);
}

export function code128Modules(text: string): string {
  return code128Codes(text)
    .map((code) => {
      const widths = CODE128_WIDTHS[code] as string;
      return [...widths].map((w, k) => (k % 2 === 0 ? '1' : '0').repeat(Number(w))).join('');
    })
    .join('');
}

export function code128Bitmap(text: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  const quiet = opts?.quietModules ?? 10;
  return render(code128Modules(text), quiet, quiet, opts, height);
}

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_R = EAN_L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
const EAN_G = EAN_R.map((p) => [...p].reverse().join(''));
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13CheckDigit(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** Accepts 12 digits (check digit appended) or 13 digits (check digit verified). Returns all 13. */
export function normalizeEan13(digits: string): string {
  if (typeof digits !== 'string' || !/^[0-9]{12,13}$/.test(digits)) {
    throw new CarrotError('invalid-argument', 'EAN-13 needs 12 or 13 digits');
  }
  const expected = ean13CheckDigit(digits);
  if (digits.length === 12) return digits + expected;
  if (Number(digits[12]) !== expected) {
    throw new CarrotError('invalid-argument', `EAN-13 check digit should be ${expected}, got ${digits[12]}`);
  }
  return digits;
}

export function ean13Modules(digits: string): string {
  const d = normalizeEan13(digits);
  const parity = EAN_PARITY[Number(d[0])] as string;
  let out = '101';
  for (let i = 0; i < 6; i++) out += ((parity[i] === 'L' ? EAN_L : EAN_G)[Number(d[i + 1])] as string);
  out += '01010';
  for (let i = 7; i < 13; i++) out += EAN_R[Number(d[i])] as string;
  return out + '101';
}

export function ean13Bitmap(digits: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  return render(ean13Modules(digits), opts?.quietModules ?? 11, opts?.quietModules ?? 7, opts, height);
}

/** Builds modules from element strings of 'n'/'w' (bar first, alternating), narrow = 1 module, wide = 3. */
function nwModules(elements: string): string {
  let out = '';
  for (let k = 0; k < elements.length; k++) out += (k % 2 === 0 ? '1' : '0').repeat(elements[k] === 'w' ? 3 : 1);
  return out;
}

function requireText(name: string, text: unknown, re: RegExp, what: string): asserts text is string {
  if (typeof text !== 'string' || text.length === 0 || !re.test(text)) {
    throw new CarrotError('invalid-argument', `${name} accepts ${what}`);
  }
}

/** Code 39 element patterns (5 bars, 4 spaces; n = narrow, w = wide). `*` is start/stop. */
export const CODE39_PATTERNS: Readonly<Record<string, string>> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw', B: 'nnwnnwnnw', C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn',
  F: 'nnwnwwnnn', G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww', O: 'wnnnwnnwn',
  P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn', S: 'nnwnnnwwn', T: 'nnnnwnwwn',
  U: 'wwnnnnnnw', V: 'nwwnnnnnw', W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', $: 'nwnwnwnnn', '/': 'nwnwnnnwn',
  '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
};

/** Code 39: `0-9 A-Z - . space $ / + %` (lowercase is upcased). Start/stop `*` are added; `*` itself is rejected. */
export function code39Modules(text: string): string {
  requireText('Code 39', text, /^[0-9A-Za-z\-. $/+%]+$/, '0-9, A-Z, - . space $ / + %');
  const chars = `*${text.toUpperCase()}*`;
  return [...chars].map((c) => nwModules(CODE39_PATTERNS[c] as string)).join('0');
}

export function code39Bitmap(text: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  const quiet = opts?.quietModules ?? 10;
  return render(code39Modules(text), quiet, quiet, opts, height);
}

const ITF_PATTERNS = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];

/** Interleaved 2 of 5: an even number of digits (pairs share bars and spaces). Pad odd data with a leading 0 yourself. */
export function itfModules(digits: string): string {
  requireText('ITF', digits, /^[0-9]+$/, 'digits only');
  if (digits.length % 2 !== 0) throw new CarrotError('invalid-argument', 'ITF needs an even number of digits');
  let out = '1010'; // start: narrow bar, space, bar, space
  for (let i = 0; i < digits.length; i += 2) {
    const bars = ITF_PATTERNS[Number(digits[i])] as string;
    const spaces = ITF_PATTERNS[Number(digits[i + 1])] as string;
    for (let k = 0; k < 5; k++) {
      out += '1'.repeat(bars[k] === 'w' ? 3 : 1) + '0'.repeat(spaces[k] === 'w' ? 3 : 1);
    }
  }
  return out + '11101'; // stop: wide bar, narrow space, narrow bar
}

export function itfBitmap(digits: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  const quiet = opts?.quietModules ?? 10;
  return render(itfModules(digits), quiet, quiet, opts, height);
}

export const CODABAR_PATTERNS: Readonly<Record<string, string>> = {
  '0': 'nnnnnww',
  '1': 'nnnnwwn', '2': 'nnnwnnw', '3': 'wwnnnnn', '4': 'nnwnnwn', '5': 'wnnnnwn', '6': 'nwnnnnw',
  '7': 'nwnnwnn', '8': 'nwwnnnn', '9': 'wnnwnnn', '-': 'nnnwwnn', $: 'nnwwnnn', ':': 'wnnnwnw',
  '/': 'wnwnnnw', '.': 'wnwnwnn', '+': 'nnwnwnw',
  A: 'nnwwnwn', B: 'nwnwnnw', C: 'nnnwnww', D: 'nnnwwwn',
};

/**
 * Codabar. Data is `0-9 - $ : / . +`, optionally already wrapped in start/stop letters A-D;
 * unwrapped data gets A at the start and B at the end.
 */
export function codabarModules(text: string): string {
  requireText('Codabar', text, /^[0-9A-Da-d\-$:/.+]+$/, '0-9 - $ : / . + with optional A-D start/stop');
  let t = text.toUpperCase();
  const isGuard = (c: string | undefined): boolean => c !== undefined && c >= 'A' && c <= 'D';
  if (isGuard(t[0]) !== isGuard(t[t.length - 1])) {
    throw new CarrotError('invalid-argument', 'Codabar needs a start and a stop letter (A-D) together, or neither');
  }
  if (!isGuard(t[0])) t = `A${t}B`;
  if (t.length < 3 || [...t.slice(1, -1)].some((c) => isGuard(c))) {
    throw new CarrotError('invalid-argument', 'Codabar needs data between start and stop and allows A-D only at the ends');
  }
  return [...t].map((c) => nwModules(CODABAR_PATTERNS[c] as string)).join('0');
}

export function codabarBitmap(text: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  const quiet = opts?.quietModules ?? 10;
  return render(codabarModules(text), quiet, quiet, opts, height);
}

/** UPC-A / EAN-8 check digit: weights 3,1,3,... from the left over the data digits. */
function weightedCheck(data: string): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += Number(data[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

function normalizeFixed(name: string, digits: string, dataLen: number, check: (d: string) => number): string {
  if (typeof digits !== 'string' || !new RegExp(`^[0-9]{${dataLen},${dataLen + 1}}$`).test(digits)) {
    throw new CarrotError('invalid-argument', `${name} needs ${dataLen} or ${dataLen + 1} digits`);
  }
  const expected = check(digits.slice(0, dataLen));
  if (digits.length === dataLen) return digits + expected;
  if (Number(digits[dataLen]) !== expected) {
    throw new CarrotError('invalid-argument', `${name} check digit should be ${expected}, got ${digits[dataLen]}`);
  }
  return digits;
}

export function upcaCheckDigit(first11: string): number {
  return weightedCheck(first11);
}
export function ean8CheckDigit(first7: string): number {
  return weightedCheck(first7);
}

/** 11 digits (check appended) or 12 digits (check verified). */
export function upcaModules(digits: string): string {
  const d = normalizeFixed('UPC-A', digits, 11, upcaCheckDigit);
  let out = '101';
  for (let i = 0; i < 6; i++) out += EAN_L[Number(d[i])] as string;
  out += '01010';
  for (let i = 6; i < 12; i++) out += EAN_R[Number(d[i])] as string;
  return out + '101';
}

/** 7 digits (check appended) or 8 digits (check verified). */
export function ean8Modules(digits: string): string {
  const d = normalizeFixed('EAN-8', digits, 7, ean8CheckDigit);
  let out = '101';
  for (let i = 0; i < 4; i++) out += EAN_L[Number(d[i])] as string;
  out += '01010';
  for (let i = 4; i < 8; i++) out += EAN_R[Number(d[i])] as string;
  return out + '101';
}

export function upcaBitmap(digits: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  return render(upcaModules(digits), opts?.quietModules ?? 9, opts?.quietModules ?? 9, opts, height);
}

export function ean8Bitmap(digits: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  return render(ean8Modules(digits), opts?.quietModules ?? 7, opts?.quietModules ?? 7, opts, height);
}

const CODE93_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';
/** Index 0..42 match CODE93_CHARS; 43..46 are the shift characters ($) (%) (/) (+). Each is bar/space widths summing to 9. */
export const CODE93_WIDTHS: readonly string[] = [
  '131112', '111213', '111312', '111411', '121113', '121212', '121311', '111114', '131211', '141111',
  '211113', '211212', '211311', '221112', '221211', '231111', '112113', '112212', '112311', '122112',
  '132111', '111123', '111222', '111321', '121122', '131121', '212112', '212211', '211122', '211221',
  '221121', '222111', '112122', '112221', '122121', '123111', '121131', '311112', '311211', '321111',
  '112131', '113121', '211131', '121221', '312111', '311121', '122211',
];
const CODE93_START_STOP = '111141';

/** The two modulo-47 check characters (C then K) as symbol values for `text`. */
export function code93Checks(text: string): [number, number] {
  const values = [...text].map((c) => CODE93_CHARS.indexOf(c));
  const weighted = (vals: readonly number[], cycle: number): number => {
    let sum = 0;
    for (let i = 0; i < vals.length; i++) sum += (vals[vals.length - 1 - i] as number) * ((i % cycle) + 1);
    return sum % 47;
  };
  const c = weighted(values, 20);
  const k = weighted([...values, c], 15);
  return [c, k];
}

/** Code 93, basic set only: `0-9 A-Z - . space $ / + %` (lowercase upcased). Adds both check characters. */
export function code93Modules(text: string): string {
  requireText('Code 93', text, /^[0-9A-Za-z\-. $/+%]+$/, '0-9, A-Z, - . space $ / + %');
  const t = text.toUpperCase();
  const [c, k] = code93Checks(t);
  const widths = (w: string): string => [...w].map((n, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(n))).join('');
  const body = [...t].map((ch) => widths(CODE93_WIDTHS[CODE93_CHARS.indexOf(ch)] as string));
  return widths(CODE93_START_STOP) + body.join('') + widths(CODE93_WIDTHS[c] as string) + widths(CODE93_WIDTHS[k] as string) + widths(CODE93_START_STOP) + '1';
}

export function code93Bitmap(text: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  const quiet = opts?.quietModules ?? 10;
  return render(code93Modules(text), quiet, quiet, opts, height);
}

const UPCE_PARITY_NS0 = ['EEEOOO', 'EEOEOO', 'EEOOEO', 'EEOOOE', 'EOEEOO', 'EOOEEO', 'EOOOEE', 'EOEOEO', 'EOEOOE', 'EOOEOE'];

/** Expands six UPC-E digits to the 11 UPC-A data digits for number system `ns`. */
function upceExpand(ns: string, six: string): string {
  const [a, b, c, d, e, f] = [...six] as [string, string, string, string, string, string];
  switch (f) {
    case '0':
    case '1':
    case '2':
      return `${ns}${a}${b}${f}0000${c}${d}${e}`;
    case '3':
      return `${ns}${a}${b}${c}00000${d}${e}`;
    case '4':
      return `${ns}${a}${b}${c}${d}00000${e}`;
    default:
      return `${ns}${a}${b}${c}${d}${e}0000${f}`;
  }
}

/** Check digit for number system `ns` (0 or 1) and six UPC-E digits, computed on the expanded UPC-A. */
export function upceCheckDigit(ns: string, six: string): number {
  return upcaCheckDigit(upceExpand(ns, six));
}

/** 6 digits (number system 0, check appended), 7 digits (number system 0 or 1 plus 6, check appended) or 8 digits (check verified). Returns ns + 6 digits + check. */
export function normalizeUpce(digits: string): string {
  if (typeof digits !== 'string' || !/^[0-9]{6,8}$/.test(digits)) {
    throw new CarrotError('invalid-argument', 'UPC-E needs 6, 7 or 8 digits');
  }
  const full = digits.length === 6 ? `0${digits}` : digits;
  const ns = full[0] as string;
  if (ns !== '0' && ns !== '1') {
    throw new CarrotError('invalid-argument', `UPC-E number system must be 0 or 1, got ${ns}`);
  }
  const expected = upceCheckDigit(ns, full.slice(1, 7));
  if (full.length === 7) return full + expected;
  if (Number(full[7]) !== expected) {
    throw new CarrotError('invalid-argument', `UPC-E check digit should be ${expected}, got ${full[7]}`);
  }
  return full;
}

export function upceModules(digits: string): string {
  const d = normalizeUpce(digits);
  const base = UPCE_PARITY_NS0[Number(d[7])] as string;
  const parity = d[0] === '0' ? base : [...base].map((p) => (p === 'E' ? 'O' : 'E')).join('');
  let out = '101';
  for (let i = 0; i < 6; i++) out += ((parity[i] === 'O' ? EAN_L : EAN_G)[Number(d[i + 1])] as string);
  return out + '010101';
}

export function upceBitmap(digits: string, opts?: BarcodeOptions): Bitmap1bpp {
  const height = checkOptions(opts);
  return render(upceModules(digits), opts?.quietModules ?? 9, opts?.quietModules ?? 7, opts, height);
}
