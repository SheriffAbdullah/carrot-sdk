import { CarrotError } from './errors.js';
import { MAX_ROWS, WIDTH_BYTES, WIDTH_DOTS, createBitmap, type Bitmap1bpp } from './protocol.js';

/** Row-major RGBA, 4 bytes per pixel. Structurally compatible with canvas `ImageData`. */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
}

/** Row-major luma, 1 byte per pixel, 0 = black, 255 = white. */
export interface GrayImage {
  readonly kind: 'gray';
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
}

/**
 * 'vendor' is the stock app's exact Sierra-style kernel (`onFloydSteinbergNew`). It ignores `threshold`
 * (the vendor cuts at 127/128 fixed) and needs a plane at least 5 dots wide: the vendor throws for
 * width <= 4, so this throws 'invalid-argument' instead of guessing. Full-line prints are always 384 wide;
 * only `fit: 'contain'` with a tiny image can hit the limit.
 */
export type DitherMode = 'floyd-steinberg' | 'threshold' | 'atkinson' | 'bayer' | 'adaptive' | 'vendor';

const DITHER_MODES: readonly string[] = ['floyd-steinberg', 'threshold', 'atkinson', 'bayer', 'adaptive', 'vendor'];

/** Options that reproduce the vendor app's photo mode. Judged better than Floyd-Steinberg on a printed portrait (less banding, clearer lapels and glasses). Spread it into `toBitmap` or `printImage`: `{ ...PHOTO_PRESET, density: 2 }`. */
export const PHOTO_PRESET = { dither: 'vendor', autoGamma: 'vendor' } as const;

/**
 * Darker than `PHOTO_PRESET`, for people on a white (cut-out) background. The vendor auto-gamma judges the
 * mean brightness of the whole frame, so a white background makes it lift the subject and the print comes out
 * washed out. This turns auto-gamma off and darkens the mid-tones (`gamma` below 1 darkens). Hardware-printed
 * portraits at the vendor setting looked too light; this setting measured about 50% more ink in simulation.
 */
export const PORTRAIT_PRESET = { dither: 'vendor', autoGamma: false, gamma: 0.71 } as const;

export interface BitmapOptions {
  /** Default 'floyd-steinberg'. */
  readonly dither?: DitherMode;
  /** Luma below this prints black. 1..255, default 128. */
  readonly threshold?: number;
  /** Added to every pixel after scaling, as a fraction of full scale. -1..1, default 0. */
  readonly brightness?: number;
  /** Contrast about mid gray. -1..1, default 0 (-1 flattens to gray). */
  readonly contrast?: number;
  /** Output = input^(1/gamma): above 1 brightens, below 1 darkens. Default 1. Ignored when autoGamma is set. */
  readonly gamma?: number;
  /**
   * true: pick the gamma that maps the image's mean brightness to mid gray (clamped to 0.33..3).
   * 'vendor': the stock app's mean-brightness gamma table (see `vendorGamma`; mean is taken on the scaled image).
   */
  readonly autoGamma?: boolean | 'vendor';
  /**
   * 'mean-std': replace `threshold` with the stock app's Text-mode cut, computed on the final (adjusted) image:
   * mean m and population std s; t = m - s + 15 when m > s (else m), capped at 200; dots at or below t print black.
   * Applies to every mode that uses `threshold`; ignored by 'adaptive' and 'vendor'.
   */
  readonly textThreshold?: 'mean-std';
  /** Swap black and white after the other adjustments. */
  readonly invert?: boolean;
  /** Clockwise rotation applied before scaling, so 90/270 swap the aspect ratio. Default 0. */
  readonly rotate?: 0 | 90 | 180 | 270;
  /** Flip left-right, after rotation. */
  readonly mirror?: boolean;
  /** Matrix size for 'bayer'. Default 4. */
  readonly bayerSize?: 2 | 4 | 8;
  /** Source-pixel rectangle kept before rotation and scaling. Omitted fields span to the edge (left/top default 0). */
  readonly crop?: CropRect;
  /** Unsharp-mask strength applied after scaling, before tone adjustments. 0..5, default 0 (off). */
  readonly sharpen?: number;
  /**
   * 'width' (default) scales to the full 384-dot line. 'contain' draws the image at `scale` times its
   * (post-crop, post-rotation) pixel size, shrunk only if wider than the line, and places it with `align`.
   */
  readonly fit?: 'width' | 'contain';
  /** Only for fit 'contain': dots per source pixel. Default 1. */
  readonly scale?: number;
  /** Only for fit 'contain': horizontal placement on the line. Default 'center'. */
  readonly align?: 'left' | 'center' | 'right';
}

export interface CropRect {
  readonly left?: number;
  readonly top?: number;
  readonly width?: number;
  readonly height?: number;
}

/** Block size and constant of the vendor app's adaptive (local mean) threshold. */
const ADAPTIVE_BLOCK = 19;
const ADAPTIVE_C = 9;

/** Vendor auto-gamma by mean gray (0..255): brighter images get a smaller gamma, i.e. are darkened. */
export function vendorGamma(mean: number): number {
  const table: readonly (readonly [number, number])[] = [
    [250, 0.2], [240, 0.3], [230, 0.4], [220, 0.5], [210, 0.6], [200, 0.7], [190, 0.8], [180, 0.9],
    [170, 1.0], [160, 1.2], [150, 1.3], [140, 1.4], [130, 1.5], [120, 1.7],
  ];
  for (const [min, gamma] of table) if (mean >= min) return gamma;
  return 1.8;
}

/** Vendor Text-mode cut (`threshold2`). The epsilon turns the vendor's "gray > t is white" into `< cut` for black. */
function meanStdThreshold(plane: Plane): number {
  const f = plane.data;
  let sum = 0;
  for (let i = 0; i < f.length; i++) sum += f[i] ?? 0;
  const mean = sum / f.length;
  let sq = 0;
  for (let i = 0; i < f.length; i++) sq += ((f[i] ?? 0) - mean) ** 2;
  const std = Math.sqrt(sq / f.length);
  const t = Math.min(mean > std ? mean - std + 15 : mean, 200);
  return t + 1e-9;
}

/** Exact port of the vendor's `onFloydSteinbergNew` (damp 0). Returns 1 = white, 0 = black. Needs width >= 5. */
function sierraVendor(plane: Plane): Uint8Array {
  const { width: W, height: H } = plane;
  const a = new Int32Array(W * H);
  for (let i = 0; i < a.length; i++) a[i] = Math.min(255, Math.max(0, Math.round(plane.data[i] ?? 255)));
  const orig = Int32Array.from(a);
  const white = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let e = a[i] ?? 0;
      if (e > 127) { e -= 255; white[i] = 1; }
      const w5 = Math.trunc((e * 5) / 32);
      const w3 = Math.trunc((e * 3) / 32);
      const w2 = Math.trunc((e * 2) / 32);
      const w4 = Math.trunc((e * 4) / 32);
      const add = (dy: number, dx: number, w: number): void => {
        const yy = y + dy;
        const xx = x + dx;
        if (yy < H && xx >= 0 && xx < W) a[yy * W + xx] = (a[yy * W + xx] ?? 0) + w;
      };
      add(0, 1, w5); add(0, 2, w3);
      // Decompiled quirk kept bit-exact: the interior below-pixel weight is 3/32, not 5/32.
      add(1, 0, y < H - 2 && x >= 2 && x <= W - 3 ? w3 : w5);
      add(1, 1, w4); add(1, 2, w2); add(1, -1, w4); add(1, -2, w2);
      add(2, 0, w3); add(2, 1, w2); add(2, -1, w2);
    }
  }
  for (let i = Math.max(0, H - 2) * W; i < W * H; i++) if ((orig[i] ?? 0) >= 200) white[i] = 1;
  return white;
}

interface Plane {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

function checkDimensions(width: number, height: number, length: number, channels: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new CarrotError('invalid-argument', `image dimensions must be positive integers, got ${width}x${height}`);
  }
  if (length !== width * height * channels) {
    throw new CarrotError(
      'invalid-argument',
      `image data must be ${width * height * channels} bytes for ${width}x${height}x${channels}, got ${length}`,
    );
  }
}

export function toGray(img: RgbaImage): GrayImage {
  checkDimensions(img.width, img.height, img.data.length, 4);
  const n = img.width * img.height;
  const out = new Uint8ClampedArray(n);
  const src = img.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = (src[o + 3] ?? 255) / 255;
    const luma = 0.299 * (src[o] ?? 0) + 0.587 * (src[o + 1] ?? 0) + 0.114 * (src[o + 2] ?? 0);
    out[i] = luma * a + 255 * (1 - a);
  }
  return { kind: 'gray', width: img.width, height: img.height, data: out };
}

/** Box filter when shrinking, bilinear when growing, along one axis. */
function resampleAxis(src: Float32Array, srcLen: number, dstLen: number, stride: number, lines: number, lineStep: number): Float32Array {
  const out = new Float32Array(dstLen * lines);
  const outStride = stride === 1 ? 1 : lines;
  const outLineStep = stride === 1 ? dstLen : 1;
  const scale = srcLen / dstLen;
  for (let line = 0; line < lines; line++) {
    const base = line * lineStep;
    const outBase = line * outLineStep;
    for (let i = 0; i < dstLen; i++) {
      let value: number;
      if (scale >= 1) {
        const start = i * scale;
        const end = start + scale;
        let sum = 0;
        for (let j = Math.floor(start); j < Math.ceil(end) && j < srcLen; j++) {
          const weight = Math.min(end, j + 1) - Math.max(start, j);
          sum += (src[base + j * stride] ?? 0) * weight;
        }
        value = sum / scale;
      } else {
        const x = Math.min(Math.max((i + 0.5) * scale - 0.5, 0), srcLen - 1);
        const x0 = Math.floor(x);
        const x1 = Math.min(x0 + 1, srcLen - 1);
        const t = x - x0;
        value = (src[base + x0 * stride] ?? 0) * (1 - t) + (src[base + x1 * stride] ?? 0) * t;
      }
      out[outBase + i * outStride] = value;
    }
  }
  return out;
}

export function targetRows(width: number, height: number): number {
  return Math.max(1, Math.round((height * WIDTH_DOTS) / width));
}

function resizeToPrintWidth(gray: GrayImage, targetWidth = WIDTH_DOTS, allowLong = false): Plane {
  const { width, height } = gray;
  if (targetWidth !== WIDTH_DOTS) {
    const rows = Math.max(1, Math.round((height * targetWidth) / width));
    if (rows > MAX_ROWS && !allowLong) {
      throw new CarrotError('invalid-argument', `image scales to ${rows} rows; the printer accepts at most ${MAX_ROWS}`);
    }
    const src = Float32Array.from(gray.data);
    const horizontal = resampleAxis(src, width, targetWidth, 1, height, width);
    const vertical = resampleAxis(horizontal, height, rows, targetWidth, targetWidth, 1);
    return { width: targetWidth, height: rows, data: vertical };
  }
  const rows = targetRows(width, height);
  if (rows > MAX_ROWS && !allowLong) {
    throw new CarrotError('invalid-argument', `image scales to ${rows} rows; the printer accepts at most ${MAX_ROWS}`);
  }
  const src = Float32Array.from(gray.data);
  if (width === WIDTH_DOTS && height === rows) return { width, height, data: src };
  // Horizontal pass writes row-major [height][WIDTH_DOTS]; vertical pass reads columns from it.
  const horizontal = resampleAxis(src, width, WIDTH_DOTS, 1, height, width);
  const vertical = resampleAxis(horizontal, height, rows, WIDTH_DOTS, WIDTH_DOTS, 1);
  return { width: WIDTH_DOTS, height: rows, data: vertical };
}

function bayerMatrix(size: number): number[] {
  if (size === 1) return [0];
  const half = bayerMatrix(size / 2);
  const n = size / 2;
  const out = new Array<number>(size * size).fill(0);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = 4 * (half[y * n + x] ?? 0);
      out[y * size + x] = v;
      out[y * size + x + n] = v + 2;
      out[(y + n) * size + x] = v + 3;
      out[(y + n) * size + x + n] = v + 1;
    }
  }
  return out;
}

function binarizeBayer(plane: Plane, threshold: number, size: number): Uint8Array {
  const { width: w, height: h, data: f } = plane;
  const matrix = bayerMatrix(size);
  const cells = size * size;
  const black = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (((matrix[(y % size) * size + (x % size)] ?? 0) + 0.5) / cells) * 255 + (threshold - 128);
      black[y * w + x] = (f[y * w + x] ?? 255) < t ? 1 : 0;
    }
  }
  return black;
}

function binarizeAdaptive(plane: Plane): Uint8Array {
  const { width: w, height: h, data: f } = plane;
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += f[y * w + x] ?? 0;
      integral[(y + 1) * stride + x + 1] = (integral[y * stride + x + 1] ?? 0) + rowSum;
    }
  }
  const r = (ADAPTIVE_BLOCK - 1) / 2;
  const black = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum =
        (integral[y1 * stride + x1] ?? 0) - (integral[y0 * stride + x1] ?? 0) -
        (integral[y1 * stride + x0] ?? 0) + (integral[y0 * stride + x0] ?? 0);
      const mean = sum / ((x1 - x0) * (y1 - y0));
      black[y * w + x] = (f[y * w + x] ?? 255) < mean - ADAPTIVE_C ? 1 : 0;
    }
  }
  return black;
}

function binarize(plane: Plane, mode: DitherMode, threshold: number, bayerSize: number): Uint8Array {
  if (mode === 'vendor') {
    if (plane.width < 5) {
      throw new CarrotError('invalid-argument', `dither 'vendor' needs an image at least 5 dots wide, got ${plane.width}`);
    }
    return sierraVendor(plane).map((w) => 1 - w);
  }
  if (mode === 'bayer') return binarizeBayer(plane, threshold, bayerSize);
  if (mode === 'adaptive') return binarizeAdaptive(plane);
  const { width: w, height: h } = plane;
  const f = plane.data;
  const black = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const old = f[i] ?? 255;
      const isBlack = old < threshold;
      black[i] = isBlack ? 1 : 0;
      if (mode === 'threshold') continue;
      const err = old - (isBlack ? 0 : 255);
      if (mode === 'atkinson') {
        // Diffuses only 6/8 of the error: crisper blacks and whites, loses detail in extremes.
        const share = err / 8;
        const add = (dx: number, dy: number): void => {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= w || ny >= h) return;
          f[ny * w + nx] = (f[ny * w + nx] ?? 0) + share;
        };
        add(1, 0); add(2, 0); add(-1, 1); add(0, 1); add(1, 1); add(0, 2);
        continue;
      }
      if (x + 1 < w) f[i + 1] = (f[i + 1] ?? 0) + (err * 7) / 16;
      if (y + 1 < h) {
        if (x > 0) f[i + w - 1] = (f[i + w - 1] ?? 0) + (err * 3) / 16;
        f[i + w] = (f[i + w] ?? 0) + (err * 5) / 16;
        if (x + 1 < w) f[i + w + 1] = (f[i + w + 1] ?? 0) + err / 16;
      }
    }
  }
  return black;
}

/** Pack rows [from, from+rows) of a `srcWidth`-dot-wide plane, placed `left` dots in on a 384-dot line. */
function pack(black: Uint8Array, rows: number, srcWidth = WIDTH_DOTS, left = 0, from = 0): Bitmap1bpp {
  const out = new Uint8Array(rows * WIDTH_BYTES);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < srcWidth; x++) {
      if (black[(from + y) * srcWidth + x] === 1) {
        const dx = x + left;
        const o = y * WIDTH_BYTES + (dx >> 3);
        out[o] = (out[o] ?? 0) | (0x80 >> (dx & 7));
      }
    }
  }
  return createBitmap(rows, out);
}

function cropGray(gray: GrayImage, crop: CropRect | undefined): GrayImage {
  if (crop === undefined) return gray;
  const left = crop.left ?? 0;
  const top = crop.top ?? 0;
  const width = crop.width ?? gray.width - left;
  const height = crop.height ?? gray.height - top;
  for (const [k, v] of Object.entries({ left, top, width, height })) {
    if (!Number.isInteger(v)) throw new CarrotError('invalid-argument', `crop.${k} must be an integer, got ${v}`);
  }
  if (left < 0 || top < 0 || width < 1 || height < 1 || left + width > gray.width || top + height > gray.height) {
    throw new CarrotError(
      'invalid-argument',
      `crop ${left},${top} ${width}x${height} is outside the ${gray.width}x${gray.height} image`,
    );
  }
  if (left === 0 && top === 0 && width === gray.width && height === gray.height) return gray;
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = gray.data[(top + y) * gray.width + left + x] ?? 255;
  }
  return { kind: 'gray', width, height, data: out };
}

/** Unsharp mask with a separable [1 2 1]/4 blur. */
function sharpenPlane(plane: Plane, amount: number): void {
  if (amount === 0) return;
  const { width: w, height: h, data: f } = plane;
  const tmp = new Float32Array(f.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = f[y * w + x] ?? 0;
      const l = f[y * w + Math.max(0, x - 1)] ?? c;
      const r = f[y * w + Math.min(w - 1, x + 1)] ?? c;
      tmp[y * w + x] = (l + 2 * c + r) / 4;
    }
  }
  const out = new Float32Array(f.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const blur = ((tmp[Math.max(0, y - 1) * w + x] ?? 0) + 2 * (tmp[y * w + x] ?? 0) + (tmp[Math.min(h - 1, y + 1) * w + x] ?? 0)) / 4;
      const c = f[y * w + x] ?? 0;
      out[y * w + x] = Math.min(255, Math.max(0, c + amount * (c - blur)));
    }
  }
  f.set(out);
}

function transformGray(gray: GrayImage, rotate: number, mirror: boolean): GrayImage {
  if (rotate === 0 && !mirror) return gray;
  const { width: w, height: h } = gray;
  const swap = rotate === 90 || rotate === 270;
  const ow = swap ? h : w;
  const oh = swap ? w : h;
  const out = new Uint8ClampedArray(ow * oh);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      // Source coordinates for output (x, y), after undoing mirror then rotation.
      const mx = mirror ? ow - 1 - x : x;
      let sx: number;
      let sy: number;
      if (rotate === 90) { sx = y; sy = h - 1 - mx; }
      else if (rotate === 180) { sx = w - 1 - mx; sy = h - 1 - y; }
      else if (rotate === 270) { sx = w - 1 - y; sy = mx; }
      else { sx = mx; sy = y; }
      out[y * ow + x] = gray.data[sy * w + sx] ?? 255;
    }
  }
  return { kind: 'gray', width: ow, height: oh, data: out };
}

function adjustPlane(plane: Plane, opts: BitmapOptions): void {
  const f = plane.data;
  const brightness = opts.brightness ?? 0;
  const contrast = opts.contrast ?? 0;
  let gamma = opts.gamma ?? 1;
  if (!(brightness >= -1 && brightness <= 1)) throw new CarrotError('invalid-argument', `brightness must be in -1..1, got ${brightness}`);
  if (!(contrast >= -1 && contrast <= 1)) throw new CarrotError('invalid-argument', `contrast must be in -1..1, got ${contrast}`);
  if (!(gamma > 0)) throw new CarrotError('invalid-argument', `gamma must be positive, got ${gamma}`);
  if (opts.autoGamma !== undefined && opts.autoGamma !== true && opts.autoGamma !== false && opts.autoGamma !== 'vendor') {
    throw new CarrotError('invalid-argument', `autoGamma must be a boolean or 'vendor', got ${String(opts.autoGamma)}`);
  }
  if (opts.autoGamma === 'vendor') {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] ?? 0;
    gamma = vendorGamma(sum / f.length);
  } else if (opts.autoGamma) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] ?? 0;
    const mean = sum / f.length / 255;
    // Want mean^(1/gamma) = 0.5.
    gamma = mean <= 0 || mean >= 1 ? 1 : Math.min(3, Math.max(1 / 3, Math.log(mean) / Math.log(0.5)));
  }
  const factor = (1 + contrast) / (1 - contrast * 0.999);
  const doAll = brightness !== 0 || contrast !== 0 || gamma !== 1;
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i / 255;
    if (gamma !== 1) v = Math.pow(v, 1 / gamma);
    v = (v - 0.5) * factor + 0.5 + brightness;
    lut[i] = Math.min(1, Math.max(0, v)) * 255;
  }
  for (let i = 0; i < f.length; i++) {
    const v = Math.min(255, Math.max(0, f[i] ?? 255));
    if (doAll) {
      // Interpolate the table so scaled (fractional) values stay smooth.
      const lo = Math.floor(v);
      const hi = Math.min(255, lo + 1);
      const t = v - lo;
      f[i] = (lut[lo] ?? 0) * (1 - t) + (lut[hi] ?? 0) * t;
    }
    if (opts.invert) f[i] = 255 - (f[i] ?? 0);
  }
}

interface Prepared {
  readonly plane: Plane;
  readonly black: Uint8Array;
  readonly left: number;
}

function prepare(img: RgbaImage | GrayImage, opts: BitmapOptions, allowLong: boolean): Prepared {
  const mode = opts.dither ?? 'floyd-steinberg';
  if (!DITHER_MODES.includes(mode)) {
    throw new CarrotError('invalid-argument', `unknown dither mode ${String(mode)}`);
  }
  const threshold = opts.threshold ?? 128;
  if (!(threshold >= 1 && threshold <= 255)) {
    throw new CarrotError('invalid-argument', `threshold must be in 1..255, got ${threshold}`);
  }
  let gray: GrayImage;
  if ('kind' in img && img.kind === 'gray') {
    checkDimensions(img.width, img.height, img.data.length, 1);
    gray = img;
  } else {
    gray = toGray(img);
  }
  const rotate = opts.rotate ?? 0;
  if (rotate !== 0 && rotate !== 90 && rotate !== 180 && rotate !== 270) {
    throw new CarrotError('invalid-argument', `rotate must be 0, 90, 180 or 270, got ${String(rotate)}`);
  }
  const bayerSize = opts.bayerSize ?? 4;
  if (bayerSize !== 2 && bayerSize !== 4 && bayerSize !== 8) {
    throw new CarrotError('invalid-argument', `bayerSize must be 2, 4 or 8, got ${String(bayerSize)}`);
  }
  const sharpen = opts.sharpen ?? 0;
  if (!(sharpen >= 0 && sharpen <= 5)) throw new CarrotError('invalid-argument', `sharpen must be in 0..5, got ${sharpen}`);
  const fit = opts.fit ?? 'width';
  if (fit !== 'width' && fit !== 'contain') throw new CarrotError('invalid-argument', `fit must be 'width' or 'contain', got ${String(fit)}`);
  const align = opts.align ?? 'center';
  if (align !== 'left' && align !== 'center' && align !== 'right') {
    throw new CarrotError('invalid-argument', `align must be 'left', 'center' or 'right', got ${String(align)}`);
  }
  const scale = opts.scale ?? 1;
  if (!(scale > 0) || !Number.isFinite(scale)) throw new CarrotError('invalid-argument', `scale must be positive, got ${scale}`);

  const oriented = transformGray(cropGray(gray, opts.crop), rotate, opts.mirror === true);
  const targetWidth = fit === 'contain' ? Math.max(1, Math.min(WIDTH_DOTS, Math.round(oriented.width * scale))) : WIDTH_DOTS;
  const plane = resizeToPrintWidth(oriented, targetWidth, allowLong);
  sharpenPlane(plane, sharpen);
  adjustPlane(plane, opts);
  const spare = WIDTH_DOTS - plane.width;
  const left = align === 'left' ? 0 : align === 'right' ? spare : Math.floor(spare / 2);
  let cut = threshold;
  if (opts.textThreshold !== undefined) {
    if (opts.textThreshold !== 'mean-std') {
      throw new CarrotError('invalid-argument', `textThreshold must be 'mean-std', got ${String(opts.textThreshold)}`);
    }
    cut = meanStdThreshold(plane);
  }
  return { plane, black: binarize(plane, mode, cut, bayerSize), left };
}

/** Composite onto white, convert to luma, scale to 384 dots wide (aspect kept), dither, pack. */
export function toBitmap(img: RgbaImage | GrayImage, opts: BitmapOptions = {}): Bitmap1bpp {
  const { plane, black, left } = prepare(img, opts, false);
  return pack(black, plane.height, plane.width, left);
}

export interface PageImageOptions extends BitmapOptions {
  /** Most rows per piece, 1..65535. Default 65535. */
  readonly maxRows?: number;
  /** Make pieces near-equal in height instead of full pieces plus a short remainder. */
  readonly balance?: boolean;
}

/**
 * Like `toBitmap`, but for images that scale to more than 65535 rows: dithers the whole image once
 * (so error diffusion is continuous across seams) and returns consecutive, non-overlapping pieces.
 */
export function pageImage(img: RgbaImage | GrayImage, opts: PageImageOptions = {}): Bitmap1bpp[] {
  const maxRows = opts.maxRows ?? MAX_ROWS;
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `maxRows must be an integer in 1..${MAX_ROWS}, got ${maxRows}`);
  }
  const { plane, black, left } = prepare(img, opts, true);
  const rows = plane.height;
  const pieces = Math.ceil(rows / maxRows);
  const each = opts.balance === true ? Math.ceil(rows / pieces) : maxRows;
  const out: Bitmap1bpp[] = [];
  for (let start = 0; start < rows; start += each) {
    out.push(pack(black, Math.min(each, rows - start), plane.width, left, start));
  }
  return out;
}

/** Each row is up to WIDTH_BYTES packed bytes; shorter rows are padded with white. */
export function bitmapFromRows(rows: readonly (ArrayLike<number>)[]): Bitmap1bpp {
  const out = new Uint8Array(rows.length * WIDTH_BYTES);
  rows.forEach((row, y) => {
    if (row.length > WIDTH_BYTES) {
      throw new CarrotError('invalid-argument', `row ${y} has ${row.length} bytes; max ${WIDTH_BYTES}`);
    }
    for (let i = 0; i < row.length; i++) {
      const byte = row[i] ?? 0;
      if (!Number.isInteger(byte) || byte < 0 || byte > 0xff) {
        throw new CarrotError('invalid-argument', `row ${y} byte ${i} is not a byte: ${byte}`);
      }
      out[y * WIDTH_BYTES + i] = byte;
    }
  });
  return createBitmap(rows.length, out);
}

/** One string per row: '#' or '1' is black, anything else white. Rows shorter than 384 dots are padded with white. */
export function fromBitPattern(lines: readonly string[]): Bitmap1bpp {
  const black = new Uint8Array(lines.length * WIDTH_DOTS);
  lines.forEach((line, y) => {
    if (line.length > WIDTH_DOTS) {
      throw new CarrotError('invalid-argument', `pattern row ${y} has ${line.length} dots; max ${WIDTH_DOTS}`);
    }
    for (let x = 0; x < line.length; x++) {
      const c = line[x];
      if (c === '#' || c === '1') black[y * WIDTH_DOTS + x] = 1;
    }
  });
  return pack(black, lines.length);
}
