import { CarrotError } from './errors.js';
import { rotateBitmap } from './layout.js';
import { MAX_ROWS, WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';
import { builtinGlyphs, textBitmap } from './text.js';

function checkInt(name: string, n: number, min: number, max: number): void {
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new CarrotError('invalid-argument', `${name} must be an integer in ${min}..${max}, got ${n}`);
  }
}

function unpack(bm: Bitmap1bpp): Uint8Array {
  const bits = new Uint8Array(bm.rows * WIDTH_DOTS);
  for (let y = 0; y < bm.rows; y++) {
    for (let x = 0; x < WIDTH_DOTS; x++) {
      bits[y * WIDTH_DOTS + x] = ((bm.data[y * WIDTH_BYTES + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
    }
  }
  return bits;
}

/** `bits` is rows x 384, one byte per dot. */
function pack(bits: Uint8Array, rows: number): Bitmap1bpp {
  const out = new Uint8Array(rows * WIDTH_BYTES);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < WIDTH_DOTS; x++) {
      if (bits[y * WIDTH_DOTS + x] === 1) out[y * WIDTH_BYTES + (x >> 3)] = (out[y * WIDTH_BYTES + (x >> 3)] ?? 0) | (0x80 >> (x & 7));
    }
  }
  return createBitmap(rows, out);
}

export interface BannerOptions {
  /** Built-in font scale 1..8. Default 4. */
  readonly size?: number;
  readonly bold?: boolean;
  /** Longest a page may be along the feed, 1..384. Default 384. */
  readonly maxRowsPerPage?: number;
}

/**
 * Text turned on its side so it reads along the paper feed. The text is cut into pages on character
 * boundaries (no word wrapping): each page takes as many characters as fit in `maxRowsPerPage` dots
 * of line length, at least one. A page is as tall as its text is long and as wide as the glyphs are
 * high, placed on the left of the line. Newlines are not supported.
 */
export function bannerBitmaps(text: string, opts: BannerOptions = {}): Bitmap1bpp[] {
  const size = opts.size ?? 4;
  const bold = opts.bold ?? false;
  const maxRows = opts.maxRowsPerPage ?? WIDTH_DOTS;
  checkInt('size', size, 1, 8);
  checkInt('maxRowsPerPage', maxRows, 1, WIDTH_DOTS);
  if (text === '') throw new CarrotError('invalid-argument', 'banner text must not be empty');
  if (/[\r\n]/.test(text)) throw new CarrotError('invalid-argument', 'banner text must be a single line');

  const fits = (s: string): boolean => builtinGlyphs.measure(s, size) + (bold ? 1 : 0) <= maxRows;
  const chunks: string[] = [];
  let current = '';
  for (const ch of text) {
    if (current !== '' && !fits(current + ch)) {
      chunks.push(current);
      current = '';
    }
    current += ch;
  }
  chunks.push(current);

  return chunks.map((chunk) => {
    const length = Math.min(maxRows, builtinGlyphs.measure(chunk, size) + (bold ? 1 : 0));
    const turned = rotateBitmap(textBitmap(chunk, { size, bold, wrap: false }), 90);
    const rows = Math.max(1, length);
    return createBitmap(rows, turned.data.slice(0, rows * WIDTH_BYTES));
  });
}

/** Thicken black dots to the right by `dots` columns (a 1-dot dilate is the vendor's 2x1 `boldLineDilate`). Ink at the right edge is clipped. */
export function lineBoldBitmap(bm: Bitmap1bpp, dots = 1): Bitmap1bpp {
  checkInt('dots', dots, 0, WIDTH_DOTS - 1);
  const src = unpack(bm);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < bm.rows; y++) {
    let run = 0;
    for (let x = 0; x < WIDTH_DOTS; x++) {
      const on = src[y * WIDTH_DOTS + x] === 1;
      if (on) run = dots;
      else if (run > 0) run -= 1;
      else continue;
      out[y * WIDTH_DOTS + x] = 1;
    }
  }
  return pack(out, bm.rows);
}

interface ShapeBase {
  readonly width: number;
  readonly height: number;
  /** Stroke width in dots. Default 1. */
  readonly thickness?: number;
  /** Fill rect and ellipse (ignored for lines). Default false. */
  readonly fill?: boolean;
}
export type ShapeSpec =
  | ({ readonly kind: 'line' } & ShapeBase)
  | ({ readonly kind: 'rect' } & ShapeBase)
  | ({ readonly kind: 'ellipse' } & ShapeBase);

function drawLine(bits: Uint8Array, rows: number, x1: number, y1: number, t: number): void {
  const dx = x1;
  const dy = -y1;
  let err = dx + dy;
  let x = 0;
  let y = 0;
  for (;;) {
    for (let j = 0; j < t; j++) for (let i = 0; i < t; i++) if (y + j < rows && x + i < WIDTH_DOTS) bits[(y + j) * WIDTH_DOTS + x + i] = 1;
    if (x === x1 && y === y1) return;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += 1;
    }
    if (e2 <= dx) {
      err += dx;
      y += 1;
    }
  }
}

/**
 * Draw a shape into a bitmap of exactly `height` rows, left aligned (use `alignBitmap` to move it).
 * Line: corner to corner, `thickness` x `thickness` square pen, kept inside the box. Rect: outline of
 * `thickness` or filled. Ellipse: inscribed in the box; a dot is on when its centre is inside the
 * ellipse (and outside the inner ellipse inset by `thickness` unless filled).
 */
export function shapeBitmap(spec: ShapeSpec): Bitmap1bpp {
  const kind: string = spec.kind;
  if (kind !== 'line' && kind !== 'rect' && kind !== 'ellipse') {
    throw new CarrotError('invalid-argument', `shape kind must be 'line', 'rect' or 'ellipse', got ${kind}`);
  }
  const { width: w, height: h } = spec;
  const t = spec.thickness ?? 1;
  checkInt('width', w, 1, WIDTH_DOTS);
  checkInt('height', h, 1, MAX_ROWS);
  checkInt('thickness', t, 1, Math.min(w, h));
  const bits = new Uint8Array(h * WIDTH_DOTS);
  if (spec.kind === 'line') {
    drawLine(bits, h, w - t, h - t, t);
  } else if (spec.kind === 'rect') {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const edge = x < t || y < t || x >= w - t || y >= h - t;
        if (spec.fill === true || edge) bits[y * WIDTH_DOTS + x] = 1;
      }
    }
  } else {
    const a = w / 2;
    const b = h / 2;
    const inside = (x: number, y: number, ra: number, rb: number): boolean => ra > 0 && rb > 0 && ((x + 0.5 - a) / ra) ** 2 + ((y + 0.5 - b) / rb) ** 2 <= 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (inside(x, y, a, b) && (spec.fill === true || !inside(x, y, a - t, b - t))) bits[y * WIDTH_DOTS + x] = 1;
      }
    }
  }
  return pack(bits, h);
}

export interface TableSpec {
  readonly rows: number;
  readonly cols: number;
  /** Pitch from one vertical line to the next, lines included; must exceed `lineThickness`. */
  readonly cellWidth: number;
  /** Pitch from one horizontal line to the next, lines included; must exceed `lineThickness`. */
  readonly cellHeight: number;
  /** Default 1. */
  readonly lineThickness?: number;
  /** `cells[row][col]`; missing entries are empty. */
  readonly cells?: readonly (readonly string[])[];
  /** Built-in font scale 1..8. Default 1. */
  readonly textSize?: number;
}

/**
 * Grid with lines at multiples of the cell pitch, so the table is `cols * cellWidth + lineThickness`
 * dots wide and `rows * cellHeight + lineThickness` rows tall, left aligned. Cell text is one line in
 * the built-in 5x7 font from the top-left of the cell interior and is clipped to it.
 */
export function tableBitmap(spec: TableSpec): Bitmap1bpp {
  const { rows, cols, cellWidth: cw, cellHeight: ch } = spec;
  const t = spec.lineThickness ?? 1;
  const textSize = spec.textSize ?? 1;
  checkInt('rows', rows, 1, MAX_ROWS);
  checkInt('cols', cols, 1, WIDTH_DOTS);
  checkInt('lineThickness', t, 1, WIDTH_DOTS);
  checkInt('textSize', textSize, 1, 8);
  checkInt('cellWidth', cw, t + 1, WIDTH_DOTS);
  checkInt('cellHeight', ch, t + 1, MAX_ROWS);
  const width = cols * cw + t;
  const height = rows * ch + t;
  if (width > WIDTH_DOTS) throw new CarrotError('invalid-argument', `table is ${width} dots wide; the line is ${WIDTH_DOTS}`);
  if (height > MAX_ROWS) throw new CarrotError('invalid-argument', `table is ${height} rows; the printer accepts at most ${MAX_ROWS}`);
  const cells = spec.cells ?? [];
  if (cells.length > rows || cells.some((r) => r.length > cols)) {
    throw new CarrotError('invalid-argument', `cells must fit ${rows} rows x ${cols} columns`);
  }

  const bits = new Uint8Array(height * WIDTH_DOTS);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x % cw < t || y % ch < t || x >= cols * cw || y >= rows * ch) bits[y * WIDTH_DOTS + x] = 1;
    }
  }

  const innerW = cw - t;
  const innerH = ch - t;
  cells.forEach((row, r) => {
    row.forEach((text, c) => {
      if (text.trim() === '') return;
      const glyphs = unpack(textBitmap(text, { size: textSize, wrap: false }));
      const textRows = glyphs.length / WIDTH_DOTS;
      for (let y = 0; y < Math.min(innerH, textRows); y++) {
        for (let x = 0; x < Math.min(innerW, WIDTH_DOTS); x++) {
          if (glyphs[y * WIDTH_DOTS + x] === 1) bits[(r * ch + t + y) * WIDTH_DOTS + c * cw + t + x] = 1;
        }
      }
    });
  });
  return pack(bits, height);
}
