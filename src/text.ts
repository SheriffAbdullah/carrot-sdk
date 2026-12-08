import { CarrotError } from './errors.js';
import { builtinGlyphs, type GlyphSource } from './font5x7.js';
import { MAX_ROWS, WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

export { builtinGlyphs, type GlyphSource } from './font5x7.js';

export interface TextOptions {
  /** Built-in font: integer scale 1..8 (default 2). Custom `glyphs`: pixel size passed to the source (default 24). */
  readonly size?: number;
  readonly bold?: boolean;
  /** Default 'left'. */
  readonly align?: 'left' | 'center' | 'right';
  /** Extra white dots between lines. Default: `size` for the built-in font, size/4 (rounded) for custom glyphs. */
  readonly lineSpacing?: number;
  /** White dots kept free on the left and right edges. Default 0. */
  readonly margin?: number;
  /** Word-wrap at the printable width (default true). When false, long lines are clipped. */
  readonly wrap?: boolean;
  /** Glyph provider. Default: the built-in 5x7 ASCII font (other characters print as a box). */
  readonly glyphs?: GlyphSource;
}

function checkCount(name: string, n: number): void {
  if (!Number.isInteger(n) || n < 0) throw new CarrotError('invalid-argument', `${name} must be a non-negative integer, got ${n}`);
}

/** Split `text` into lines that fit `avail` dots: greedy by word, hard-breaking words that are too long. */
function wrapParagraph(text: string, avail: number, size: number, src: GlyphSource): string[] {
  const lines: string[] = [];
  let current = '';
  const breakWord = (word: string): void => {
    let piece = '';
    for (const ch of word) {
      if (piece !== '' && src.measure(piece + ch, size) > avail) {
        lines.push(piece);
        piece = '';
      }
      piece += ch;
    }
    current = piece;
  };
  for (const token of text.split(/( +)/)) {
    if (token === '') continue;
    if (token.startsWith(' ')) {
      if (current !== '' || lines.length === 0) current += token;
      continue;
    }
    if (src.measure(current + token, size) <= avail) {
      current += token;
      continue;
    }
    if (current.trim() !== '') lines.push(current.trimEnd());
    current = '';
    if (src.measure(token, size) <= avail) current = token;
    else breakWord(token);
  }
  lines.push(current.trimEnd());
  return lines;
}

/**
 * Render text to a printable bitmap, 384 dots wide. Supports `\n`, word wrapping, bold, alignment,
 * size, line spacing and margins. Rows are limited to 65535 (throws otherwise).
 */
export function textBitmap(text: string, options: TextOptions = {}): Bitmap1bpp {
  const src = options.glyphs ?? builtinGlyphs;
  const custom = options.glyphs !== undefined;
  const size = options.size ?? (custom ? 24 : 2);
  const bold = options.bold ?? false;
  const align = options.align ?? 'left';
  const margin = options.margin ?? 0;
  const spacing = options.lineSpacing ?? (custom ? Math.round(size / 4) : size);
  const wrap = options.wrap ?? true;
  checkCount('lineSpacing', spacing);
  checkCount('margin', margin);
  if (!(size > 0)) throw new CarrotError('invalid-argument', `size must be positive, got ${size}`);
  const avail = WIDTH_DOTS - 2 * margin;
  if (avail < 1) throw new CarrotError('invalid-argument', `margin ${margin} leaves no printable width`);

  const lines: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (wrap) lines.push(...wrapParagraph(para, avail, size, src));
    else lines.push(para);
  }

  const blankHeight = src.render(' ', size, bold).height;
  const rasters = lines.map((line) => (line.trim() === '' ? null : src.render(line, size, bold)));
  const heights = rasters.map((r) => r?.height ?? blankHeight);
  const total = heights.reduce((a, b) => a + b, 0) + spacing * (lines.length - 1);
  if (total > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `text would be ${total} rows; the printer accepts at most ${MAX_ROWS}`);
  }

  const out = new Uint8Array(Math.max(1, total) * WIDTH_BYTES);
  let y0 = 0;
  rasters.forEach((img, i) => {
    if (img) {
      const free = avail - img.width;
      const offset = margin + (align === 'left' ? 0 : Math.max(0, Math.floor(align === 'center' ? free / 2 : free)));
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const dx = offset + x;
          if (dx < margin || dx >= WIDTH_DOTS - margin || (img.data[y * img.width + x] ?? 255) >= 128) continue;
          const idx = (y0 + y) * WIDTH_BYTES + (dx >> 3);
          out[idx] = (out[idx] ?? 0) | (0x80 >> (dx & 7));
        }
      }
    }
    y0 += (heights[i] ?? 0) + spacing;
  });
  return createBitmap(Math.max(1, total), out);
}
