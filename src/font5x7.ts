import { CarrotError } from './errors.js';
import type { GrayImage } from './image.js';

/**
 * Original 5x7 ASCII bitmap font (0x20..0x7E), authored for this SDK.
 * Each glyph is 7 rows; each row is 5 bits, bit 4 = leftmost dot.
 */
const ROWS: readonly string[] = [
  '00 00 00 00 00 00 00', '04 04 04 04 04 00 04', '0a 0a 0a 00 00 00 00', '0a 0a 1f 0a 1f 0a 0a',
  '04 0f 14 0e 05 1e 04', '18 19 02 04 08 13 03', '0c 12 14 08 15 12 0d', '04 04 08 00 00 00 00',
  '02 04 08 08 08 04 02', '08 04 02 02 02 04 08', '00 04 15 0e 15 04 00', '00 04 04 1f 04 04 00',
  '00 00 00 00 0c 04 08', '00 00 00 1f 00 00 00', '00 00 00 00 00 0c 0c', '00 01 02 04 08 10 00',
  '0e 11 13 15 19 11 0e', '04 0c 04 04 04 04 0e', '0e 11 01 02 04 08 1f', '1f 02 04 02 01 11 0e',
  '02 06 0a 12 1f 02 02', '1f 10 1e 01 01 11 0e', '06 08 10 1e 11 11 0e', '1f 01 02 04 08 08 08',
  '0e 11 11 0e 11 11 0e', '0e 11 11 0f 01 02 0c', '00 0c 0c 00 0c 0c 00', '00 0c 0c 00 0c 04 08',
  '02 04 08 10 08 04 02', '00 00 1f 00 1f 00 00', '08 04 02 01 02 04 08', '0e 11 01 02 04 00 04',
  '0e 11 17 15 17 10 0e', '0e 11 11 1f 11 11 11', '1e 11 11 1e 11 11 1e', '0e 11 10 10 10 11 0e',
  '1c 12 11 11 11 12 1c', '1f 10 10 1e 10 10 1f', '1f 10 10 1e 10 10 10', '0e 11 10 17 11 11 0f',
  '11 11 11 1f 11 11 11', '0e 04 04 04 04 04 0e', '07 02 02 02 02 12 0c', '11 12 14 18 14 12 11',
  '10 10 10 10 10 10 1f', '11 1b 15 15 11 11 11', '11 11 19 15 13 11 11', '0e 11 11 11 11 11 0e',
  '1e 11 11 1e 10 10 10', '0e 11 11 11 15 12 0d', '1e 11 11 1e 14 12 11', '0f 10 10 0e 01 01 1e',
  '1f 04 04 04 04 04 04', '11 11 11 11 11 11 0e', '11 11 11 11 11 0a 04', '11 11 11 15 15 15 0a',
  '11 11 0a 04 0a 11 11', '11 11 11 0a 04 04 04', '1f 01 02 04 08 10 1f', '0e 08 08 08 08 08 0e',
  '00 10 08 04 02 01 00', '0e 02 02 02 02 02 0e', '04 0a 11 00 00 00 00', '00 00 00 00 00 00 1f',
  '08 04 02 00 00 00 00', '00 00 0e 01 0f 11 0f', '10 10 16 19 11 11 1e', '00 00 0e 10 10 11 0e',
  '01 01 0d 13 11 11 0f', '00 00 0e 11 1f 10 0e', '06 09 08 1c 08 08 08', '00 0f 11 11 0f 01 0e',
  '10 10 16 19 11 11 11', '04 00 0c 04 04 04 0e', '02 00 06 02 02 12 0c', '10 10 12 14 18 14 12',
  '0c 04 04 04 04 04 0e', '00 00 1a 15 15 11 11', '00 00 16 19 11 11 11', '00 00 0e 11 11 11 0e',
  '00 00 1e 11 1e 10 10', '00 00 0d 13 0f 01 01', '00 00 16 19 10 10 10', '00 00 0e 10 0e 01 1e',
  '08 08 1c 08 08 09 06', '00 00 11 11 11 13 0d', '00 00 11 11 11 0a 04', '00 00 11 11 15 15 0a',
  '00 00 11 0a 04 0a 11', '00 00 11 11 0f 01 0e', '00 00 1f 02 04 08 1f', '02 04 04 08 04 04 02',
  '04 04 04 04 04 04 04', '08 04 04 02 04 04 08', '00 00 08 15 02 00 00',
];

const GLYPHS: readonly (readonly number[])[] = ROWS.map((r) => r.split(' ').map((h) => parseInt(h, 16)));

/** Drawn for any character outside 0x20..0x7E. */
const BOX: readonly number[] = [0x1f, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1f];

export const FONT_GLYPH_WIDTH = 5;
export const FONT_GLYPH_HEIGHT = 7;
/** Dots per glyph cell horizontally at scale 1 (5 ink + 1 gap). */
const ADVANCE = 6;
export const MIN_SCALE = 1;
export const MAX_SCALE = 8;

function glyphFor(ch: string): readonly number[] {
  const code = ch.codePointAt(0) ?? 0;
  return code >= 0x20 && code <= 0x7e ? (GLYPHS[code - 0x20] ?? BOX) : BOX;
}

function checkScale(scale: number): void {
  if (!Number.isInteger(scale) || scale < MIN_SCALE || scale > MAX_SCALE) {
    throw new CarrotError('invalid-argument', `built-in font size must be an integer in ${MIN_SCALE}..${MAX_SCALE}, got ${scale}`);
  }
}

/**
 * Supplies single-line glyph rasters to `textBitmap`. Plug in canvas or OS fonts by implementing this.
 *
 * Browser (OffscreenCanvas):
 * ```ts
 * const canvas = new OffscreenCanvas(1, 1);
 * const ctx = canvas.getContext('2d')!;
 * const font = (px: number, bold: boolean) => `${bold ? 'bold ' : ''}${px}px sans-serif`;
 * const glyphs: GlyphSource = {
 *   measure(text, px) { ctx.font = font(px, false); return Math.ceil(ctx.measureText(text).width); },
 *   render(text, px, bold) {
 *     ctx.font = font(px, bold);
 *     const width = Math.max(1, Math.ceil(ctx.measureText(text).width) + 1);
 *     const height = Math.ceil(px * 1.25);
 *     canvas.width = width; canvas.height = height;
 *     ctx.font = font(px, bold); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
 *     ctx.fillStyle = '#000'; ctx.textBaseline = 'top'; ctx.fillText(text, 0, 0);
 *     return toGray(ctx.getImageData(0, 0, width, height));
 *   },
 * };
 * ```
 *
 * Node (`canvas` package) is the same with `createCanvas(width, height)` in place of `OffscreenCanvas`.
 *
 * Contract: `render` returns one line (no wrapping) whose height is the line height; blank lines are
 * sized from `render(' ', ...)`. `measure` should match the width of `render` ignoring bold.
 */
export interface GlyphSource {
  measure(text: string, sizePx: number): number;
  render(text: string, sizePx: number, bold: boolean): GrayImage;
}

/**
 * Built-in 5x7 font. `sizePx` is an integer scale 1..8 (one font dot becomes scale x scale printed dots).
 * Bold smears each dot one printed dot to the right.
 */
export const builtinGlyphs: GlyphSource = {
  measure(text, scale) {
    checkScale(scale);
    const n = Array.from(text).length;
    return n === 0 ? 0 : n * ADVANCE * scale - scale;
  },
  render(text, scale, bold) {
    checkScale(scale);
    const chars = Array.from(text);
    const inkWidth = Math.max(0, chars.length * ADVANCE * scale - scale);
    const width = Math.max(1, inkWidth + (bold ? 1 : 0));
    const height = FONT_GLYPH_HEIGHT * scale;
    const data = new Uint8Array(width * height).fill(255);
    chars.forEach((ch, i) => {
      const glyph = glyphFor(ch);
      for (let gy = 0; gy < FONT_GLYPH_HEIGHT; gy++) {
        const bits = glyph[gy] ?? 0;
        for (let gx = 0; gx < FONT_GLYPH_WIDTH; gx++) {
          if (((bits >> (FONT_GLYPH_WIDTH - 1 - gx)) & 1) === 0) continue;
          const x0 = (i * ADVANCE + gx) * scale;
          for (let dy = 0; dy < scale; dy++) {
            const row = (gy * scale + dy) * width;
            for (let dx = 0; dx < scale; dx++) {
              data[row + x0 + dx] = 0;
              if (bold && x0 + dx + 1 < width) data[row + x0 + dx + 1] = 0;
            }
          }
        }
      }
    });
    return { kind: 'gray', width, height, data };
  },
};
