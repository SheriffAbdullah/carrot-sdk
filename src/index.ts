export { CarrotError, isCarrotError, type CarrotErrorCode } from './errors.js';
export {
  ACK_CHAR_SHORT,
  ACK_CHAR_UUID,
  CHUNK,
  COMMANDS,
  FAST_CHUNK_CAP,
  DPI,
  MAX_FEED_DOTS,
  MAX_ROWS,
  NAME_PREFIX,
  OK_REPLIES_PER_JOB,
  QUERIES,
  QUERY_ORDER,
  REPLY_CHAR_SHORT,
  REPLY_CHAR_UUID,
  SERVICE_SHORT,
  SERVICE_UUID,
  WIDTH_BYTES,
  WIDTH_DOTS,
  WRITE_CHAR_SHORT,
  WRITE_CHAR_UUID,
  buildJob,
  chunk,
  classifyReply,
  createBitmap,
  decodeStatusFlags,
  densityCommand,
  frame,
  feedCommand,
  hex,
  parseDensity,
  parsePush,
  rasterCommand,
  type Bitmap1bpp,
  type Density,
  type Details,
  type Health,
  type InfoName,
  type JobSpec,
  type PrinterEvent,
  type PrinterInfo,
  type PushKind,
  type PrinterStatus,
  type QueryName,
  type QueryResult,
  type ReplyKind,
  type StatusFlag,
} from './protocol.js';
export {
  bitmapFromRows,
  fromBitPattern,
  targetRows,
  PHOTO_PRESET,
  PORTRAIT_PRESET,
  toBitmap,
  toGray,
  type BitmapOptions,
  type DitherMode,
  type GrayImage,
  type RgbaImage,
} from './image.js';
export { FlowControl, ReplyListeners, SerialQueue, delay, type Transport } from './transport.js';
export { IdleSession, type IdleSessionOptions } from './session.js';
export { Printer, type PrintOptions, type PrinterOptions, type QueryOptions, type RawOptions } from './printer.js';
export { blankBitmap, concatBitmaps, padBitmap, splitBitmap } from './layout.js';
export { qrBitmap, qrMatrix, type QrBitmapOptions, type QrEcLevel, type QrOptions } from './qr.js';
export { code128Bitmap, ean13Bitmap, type BarcodeOptions } from './barcode.js';
export { builtinGlyphs, textBitmap, type GlyphSource, type TextOptions } from './text.js';
export { pageImage, type CropRect, type PageImageOptions } from './image.js';
export {
  alignBitmap,
  cropBitmap,
  gridBitmap,
  rotateBitmap,
  scaleBitmap,
  type AlignBitmapOptions,
  type CropBitmapOptions,
  type GridBitmapOptions,
  type HAlign,
  type ScaleBitmapOptions,
  type ScaleMode,
} from './layout.js';
export {
  code39Bitmap,
  code93Bitmap,
  codabarBitmap,
  ean8Bitmap,
  itfBitmap,
  upcaBitmap,
  upceBitmap,
} from './barcode.js';
export { dataMatrixBitmap, type DataMatrixOptions } from './datamatrix.js';
export { bannerBitmaps, lineBoldBitmap, shapeBitmap, tableBitmap, type BannerOptions, type ShapeSpec, type TableSpec } from './compose.js';
export { P1_PROFILE, profileForModel, type PrinterProfile } from './profile.js';
