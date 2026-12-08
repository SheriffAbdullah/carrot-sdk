import { CarrotError } from './errors.js';
import { MAX_ROWS, WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

/** An all-white bitmap of `rows` rows (1..65535). */
export function blankBitmap(rows: number): Bitmap1bpp {
  return createBitmap(rows, new Uint8Array(rows * WIDTH_BYTES));
}

function checkCount(name: string, n: number): void {
  if (!Number.isInteger(n) || n < 0) {
    throw new CarrotError('invalid-argument', `${name} must be a non-negative integer, got ${n}`);
  }
}

/** Stack bitmaps top to bottom with `gapRows` white rows between neighbours. Throws if the result exceeds 65535 rows. */
export function concatBitmaps(parts: readonly Bitmap1bpp[], gapRows = 0): Bitmap1bpp {
  if (parts.length === 0) throw new CarrotError('invalid-argument', 'concatBitmaps needs at least one bitmap');
  checkCount('gapRows', gapRows);
  const total = parts.reduce((sum, p) => sum + p.rows, 0) + gapRows * (parts.length - 1);
  if (total > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `concatenated bitmap would be ${total} rows; the printer accepts at most ${MAX_ROWS}`);
  }
  const out = new Uint8Array(total * WIDTH_BYTES);
  let offset = 0;
  parts.forEach((p, i) => {
    if (i > 0) offset += gapRows * WIDTH_BYTES;
    out.set(p.data, offset);
    offset += p.data.length;
  });
  return createBitmap(total, out);
}

/** Add white rows above and/or below. */
export function padBitmap(bitmap: Bitmap1bpp, pad: { readonly top?: number; readonly bottom?: number }): Bitmap1bpp {
  const top = pad.top ?? 0;
  const bottom = pad.bottom ?? 0;
  checkCount('top', top);
  checkCount('bottom', bottom);
  const total = top + bitmap.rows + bottom;
  if (total > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `padded bitmap would be ${total} rows; the printer accepts at most ${MAX_ROWS}`);
  }
  const out = new Uint8Array(total * WIDTH_BYTES);
  out.set(bitmap.data, top * WIDTH_BYTES);
  return createBitmap(total, out);
}

/** Cut into consecutive pieces of at most `maxRows` rows; only the last may be shorter. Pieces are copies. */
export function splitBitmap(bitmap: Bitmap1bpp, maxRows: number): Bitmap1bpp[] {
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `maxRows must be an integer in 1..${MAX_ROWS}, got ${maxRows}`);
  }
  const pieces: Bitmap1bpp[] = [];
  for (let start = 0; start < bitmap.rows; start += maxRows) {
    const n = Math.min(maxRows, bitmap.rows - start);
    pieces.push(createBitmap(n, bitmap.data.slice(start * WIDTH_BYTES, (start + n) * WIDTH_BYTES)));
  }
  return pieces;
}

/** Unpacked 1-dot-per-byte copy of a dot region (1 = black). */
interface Dots {
  readonly width: number;
  readonly height: number;
  readonly bits: Uint8Array;
}

function readDots(bm: Bitmap1bpp, left: number, top: number, width: number, height: number): Dots {
  const bits = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = left + x;
      bits[y * width + x] = ((bm.data[(top + y) * WIDTH_BYTES + (sx >> 3)] ?? 0) >> (7 - (sx & 7))) & 1;
    }
  }
  return { width, height, bits };
}

/** Draw `dots` onto `out` (rows x 384, packed) at (left, top); black wins. */
function blit(out: Uint8Array, rows: number, dots: Dots, left: number, top: number): void {
  for (let y = 0; y < dots.height; y++) {
    const dy = top + y;
    if (dy < 0 || dy >= rows) continue;
    for (let x = 0; x < dots.width; x++) {
      const dx = left + x;
      if (dx < 0 || dx >= WIDTH_DOTS || dots.bits[y * dots.width + x] !== 1) continue;
      const o = dy * WIDTH_BYTES + (dx >> 3);
      out[o] = (out[o] ?? 0) | (0x80 >> (dx & 7));
    }
  }
}

function checkInt(name: string, n: number, min: number): void {
  if (!Number.isInteger(n) || n < min) throw new CarrotError('invalid-argument', `${name} must be an integer >= ${min}, got ${n}`);
}

export type HAlign = 'left' | 'center' | 'right';

function alignedLeft(align: HAlign, width: number): number {
  const spare = WIDTH_DOTS - width;
  return align === 'left' ? 0 : align === 'right' ? spare : Math.floor(spare / 2);
}

function checkAlign(align: string): asserts align is HAlign {
  if (align !== 'left' && align !== 'center' && align !== 'right') {
    throw new CarrotError('invalid-argument', `align must be 'left', 'center' or 'right', got ${align}`);
  }
}

export interface CropBitmapOptions {
  /** First row kept. Default 0. */
  readonly top?: number;
  /** First dot column kept (any bit offset). Default 0. */
  readonly left?: number;
  /** Dots kept. Default: to the right edge. */
  readonly width?: number;
  /** Rows kept. Default: to the bottom. */
  readonly height?: number;
  /** Where the cropped strip sits on the 384-dot line. Default 'center'. */
  readonly align?: HAlign;
}

/** Keep a rectangle of dots; the result is padded with white to 384 dots wide and placed with `align`. */
export function cropBitmap(bm: Bitmap1bpp, opts: CropBitmapOptions = {}): Bitmap1bpp {
  const left = opts.left ?? 0;
  const top = opts.top ?? 0;
  checkInt('left', left, 0);
  checkInt('top', top, 0);
  const width = opts.width ?? WIDTH_DOTS - left;
  const height = opts.height ?? bm.rows - top;
  checkInt('width', width, 1);
  checkInt('height', height, 1);
  if (left + width > WIDTH_DOTS || top + height > bm.rows) {
    throw new CarrotError('invalid-argument', `crop ${left},${top} ${width}x${height} is outside the ${WIDTH_DOTS}x${bm.rows} bitmap`);
  }
  const align = opts.align ?? 'center';
  checkAlign(align);
  const out = new Uint8Array(height * WIDTH_BYTES);
  blit(out, height, readDots(bm, left, top, width, height), alignedLeft(align, width), 0);
  return createBitmap(height, out);
}

export interface AlignBitmapOptions {
  readonly align: HAlign;
  /** Extra dots of white margin from the aligned edge (pushes right inward for 'right'; added to the centre for 'center'). Default 0. */
  readonly offsetLeft?: number;
  /** White rows added above. Default 0. */
  readonly offsetTop?: number;
  /** Treat the left `contentWidth` dots as the content instead of detecting the inked column span. */
  readonly contentWidth?: number;
}

/**
 * Re-place the content of a narrower bitmap on the line. The content is the span of columns that
 * contain ink (or the first `contentWidth` dots); a blank bitmap is returned unchanged apart from offsetTop.
 */
export function alignBitmap(bm: Bitmap1bpp, opts: AlignBitmapOptions): Bitmap1bpp {
  checkAlign(opts.align);
  const offsetLeft = opts.offsetLeft ?? 0;
  const offsetTop = opts.offsetTop ?? 0;
  checkInt('offsetLeft', offsetLeft, 0);
  checkInt('offsetTop', offsetTop, 0);
  let first = 0;
  let last = WIDTH_DOTS - 1;
  if (opts.contentWidth !== undefined) {
    checkInt('contentWidth', opts.contentWidth, 1);
    if (opts.contentWidth > WIDTH_DOTS) throw new CarrotError('invalid-argument', `contentWidth must be at most ${WIDTH_DOTS}`);
    last = opts.contentWidth - 1;
  } else {
    first = WIDTH_DOTS;
    last = -1;
    for (let y = 0; y < bm.rows; y++) {
      for (let b = 0; b < WIDTH_BYTES; b++) {
        const v = bm.data[y * WIDTH_BYTES + b] ?? 0;
        if (v === 0) continue;
        first = Math.min(first, b * 8 + Math.clz32(v) - 24);
        last = Math.max(last, b * 8 + 7 - (31 - Math.clz32(v & -v)));
      }
    }
  }
  const total = offsetTop + bm.rows;
  if (total > MAX_ROWS) throw new CarrotError('invalid-argument', `aligned bitmap would be ${total} rows; the printer accepts at most ${MAX_ROWS}`);
  if (last < first) return padBitmap(bm, { top: offsetTop });
  const width = last - first + 1;
  const spare = WIDTH_DOTS - width;
  const target = opts.align === 'left' ? offsetLeft : opts.align === 'right' ? spare - offsetLeft : Math.floor(spare / 2) + offsetLeft;
  const out = new Uint8Array(total * WIDTH_BYTES);
  blit(out, total, readDots(bm, first, 0, width, bm.rows), target, offsetTop);
  return createBitmap(total, out);
}

export type ScaleMode = 'nearest' | 'box';

function scaleDots(src: Dots, width: number, height: number, mode: ScaleMode): Dots {
  const bits = new Uint8Array(width * height);
  const sx = src.width / width;
  const sy = src.height / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mode === 'nearest') {
        const ix = Math.min(src.width - 1, Math.floor((x + 0.5) * sx));
        const iy = Math.min(src.height - 1, Math.floor((y + 0.5) * sy));
        bits[y * width + x] = src.bits[iy * src.width + ix] ?? 0;
      } else {
        // Area-weighted coverage of the source footprint; black when at least half is inked.
        const x0 = x * sx;
        const x1 = x0 + sx;
        const y0 = y * sy;
        const y1 = y0 + sy;
        let ink = 0;
        for (let j = Math.floor(y0); j < Math.ceil(y1) && j < src.height; j++) {
          const wy = Math.min(y1, j + 1) - Math.max(y0, j);
          for (let i = Math.floor(x0); i < Math.ceil(x1) && i < src.width; i++) {
            if (src.bits[j * src.width + i] === 1) ink += wy * (Math.min(x1, i + 1) - Math.max(x0, i));
          }
        }
        bits[y * width + x] = ink * 2 >= sx * sy ? 1 : 0;
      }
    }
  }
  return { width, height, bits };
}

export interface ScaleBitmapOptions {
  /** Output content width in dots, 1..384; height follows the aspect ratio. */
  readonly width: number;
  /** Default 'box'. */
  readonly mode?: ScaleMode;
  /** Default 'center'. */
  readonly align?: HAlign;
}

/** Scale the whole 384-dot line to `width` dots (aspect kept) and pad back to 384 with `align`. */
export function scaleBitmap(bm: Bitmap1bpp, opts: ScaleBitmapOptions): Bitmap1bpp {
  checkInt('width', opts.width, 1);
  if (opts.width > WIDTH_DOTS) throw new CarrotError('invalid-argument', `width must be at most ${WIDTH_DOTS}, got ${opts.width}`);
  const mode = opts.mode ?? 'box';
  if (mode !== 'nearest' && mode !== 'box') throw new CarrotError('invalid-argument', `mode must be 'nearest' or 'box', got ${String(mode)}`);
  const align = opts.align ?? 'center';
  checkAlign(align);
  const rows = Math.max(1, Math.round((bm.rows * opts.width) / WIDTH_DOTS));
  const scaled = scaleDots(readDots(bm, 0, 0, WIDTH_DOTS, bm.rows), opts.width, rows, mode);
  const out = new Uint8Array(rows * WIDTH_BYTES);
  blit(out, rows, scaled, alignedLeft(align, opts.width), 0);
  return createBitmap(rows, out);
}

export interface GridBitmapOptions {
  /** Default 'box'. */
  readonly mode?: ScaleMode;
}

/**
 * Jigsaw / N-up: lay `images` out left to right, top to bottom in `columns` equal cells. Each image is
 * scaled (never enlarged) so its full line fits the cell width, then centred in its cell; a row of cells
 * is as tall as its tallest cell.
 */
export function gridBitmap(images: readonly Bitmap1bpp[], columns: number, gap = 0, opts: GridBitmapOptions = {}): Bitmap1bpp {
  if (images.length === 0) throw new CarrotError('invalid-argument', 'gridBitmap needs at least one bitmap');
  checkInt('columns', columns, 1);
  checkInt('gap', gap, 0);
  const mode = opts.mode ?? 'box';
  const cell = Math.floor((WIDTH_DOTS - gap * (columns - 1)) / columns);
  if (cell < 1) throw new CarrotError('invalid-argument', `${columns} columns with gap ${gap} leave no room for cells`);
  const scaled = images.map((im) => (cell === WIDTH_DOTS ? readDots(im, 0, 0, WIDTH_DOTS, im.rows) : scaleDots(readDots(im, 0, 0, WIDTH_DOTS, im.rows), cell, Math.max(1, Math.round((im.rows * cell) / WIDTH_DOTS)), mode)));
  const bands: { top: number; height: number }[] = [];
  let total = 0;
  for (let i = 0; i < scaled.length; i += columns) {
    const height = Math.max(...scaled.slice(i, i + columns).map((d) => d.height));
    if (i > 0) total += gap;
    bands.push({ top: total, height });
    total += height;
  }
  if (total > MAX_ROWS) throw new CarrotError('invalid-argument', `grid would be ${total} rows; the printer accepts at most ${MAX_ROWS}`);
  const usedWidth = cell * columns + gap * (columns - 1);
  const margin = Math.floor((WIDTH_DOTS - usedWidth) / 2);
  const out = new Uint8Array(total * WIDTH_BYTES);
  scaled.forEach((d, i) => {
    const band = bands[Math.floor(i / columns)] as { top: number; height: number };
    blit(out, total, d, margin + (i % columns) * (cell + gap), band.top);
  });
  return createBitmap(total, out);
}

/**
 * Rotate by a quarter-turn multiple. 180 keeps the full line. 90 and 270 turn the bitmap on its side,
 * so the result is `rows` dots wide; it must fit the line (at most 384 rows) and is placed on the left
 * of the line (use `alignBitmap` to centre it).
 */
export function rotateBitmap(bm: Bitmap1bpp, degrees: 90 | 180 | 270): Bitmap1bpp {
  if (degrees !== 90 && degrees !== 180 && degrees !== 270) {
    throw new CarrotError('invalid-argument', `degrees must be 90, 180 or 270, got ${degrees}`);
  }
  const src = readDots(bm, 0, 0, WIDTH_DOTS, bm.rows);
  if (degrees === 180) {
    const bits = new Uint8Array(src.bits.length);
    for (let y = 0; y < bm.rows; y++) {
      for (let x = 0; x < WIDTH_DOTS; x++) {
        bits[(bm.rows - 1 - y) * WIDTH_DOTS + (WIDTH_DOTS - 1 - x)] = src.bits[y * WIDTH_DOTS + x] ?? 0;
      }
    }
    const out = new Uint8Array(bm.rows * WIDTH_BYTES);
    blit(out, bm.rows, { width: WIDTH_DOTS, height: bm.rows, bits }, 0, 0);
    return createBitmap(bm.rows, out);
  }
  if (bm.rows > WIDTH_DOTS) {
    throw new CarrotError('invalid-argument', `a ${bm.rows}-row bitmap is too tall to turn on its side; the line is ${WIDTH_DOTS} dots`);
  }
  const height = WIDTH_DOTS;
  const bits = new Uint8Array(bm.rows * height);
  for (let y = 0; y < bm.rows; y++) {
    for (let x = 0; x < WIDTH_DOTS; x++) {
      const v = src.bits[y * WIDTH_DOTS + x] ?? 0;
      if (degrees === 90) bits[x * bm.rows + (bm.rows - 1 - y)] = v;
      else bits[(WIDTH_DOTS - 1 - x) * bm.rows + y] = v;
    }
  }
  const out = new Uint8Array(height * WIDTH_BYTES);
  blit(out, height, { width: bm.rows, height, bits }, 0, 0);
  return createBitmap(height, out);
}
