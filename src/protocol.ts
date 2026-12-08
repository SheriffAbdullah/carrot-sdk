import { CarrotError } from './errors.js';

export const SERVICE_UUID = '0000ff00-0000-1000-8000-00805f9b34fb';
export const REPLY_CHAR_UUID = '0000ff01-0000-1000-8000-00805f9b34fb';
export const WRITE_CHAR_UUID = '0000ff02-0000-1000-8000-00805f9b34fb';
export const ACK_CHAR_UUID = '0000ff03-0000-1000-8000-00805f9b34fb';
export const SERVICE_SHORT = 0xff00;
export const REPLY_CHAR_SHORT = 0xff01;
export const WRITE_CHAR_SHORT = 0xff02;
export const ACK_CHAR_SHORT = 0xff03;

export const NAME_PREFIX = 'PPP1_';
export const WIDTH_BYTES = 48;
export const WIDTH_DOTS = WIDTH_BYTES * 8;
export const DPI = 203;
export const CHUNK = 20;
export const MAX_ROWS = 0xffff;
export const MAX_FEED_DOTS = 0xff;

declare const bitmapBrand: unique symbol;

/** 1 bit per dot, MSB first, black = 1, rows of exactly WIDTH_BYTES. Build with `createBitmap`. */
export interface Bitmap1bpp {
  readonly widthBytes: typeof WIDTH_BYTES;
  readonly rows: number;
  readonly data: Uint8Array;
  readonly [bitmapBrand]: true;
}

export function createBitmap(rows: number, data: Uint8Array): Bitmap1bpp {
  if (!Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
    throw new CarrotError('invalid-argument', `bitmap rows must be an integer in 1..${MAX_ROWS}, got ${rows}`);
  }
  if (data.length !== rows * WIDTH_BYTES) {
    throw new CarrotError('invalid-argument', `bitmap data must be ${rows * WIDTH_BYTES} bytes, got ${data.length}`);
  }
  return { widthBytes: WIDTH_BYTES, rows, data } as Bitmap1bpp;
}

export type Density = 0 | 1 | 2;

export function parseDensity(value: unknown): Density {
  if (value === 0 || value === 1 || value === 2) return value;
  throw new CarrotError('invalid-argument', `density must be 0, 1 or 2, got ${String(value)}`);
}

export const COMMANDS = {
  enable: Uint8Array.of(0x10, 0xff, 0xf1, 0x03),
  wake: new Uint8Array(12),
  eject: Uint8Array.of(0x1d, 0x0c),
  stop: Uint8Array.of(0x10, 0xff, 0xf1, 0x45),
  /** `1B BB BB`: vendor "mark print last", sent before stop on the last copy. Not hardware-tested here. */
  markLast: Uint8Array.of(0x1b, 0xbb, 0xbb),
} as const;

/** Largest write the fast-write mode ever sends (the printer advertises 200 on FF03). */
export const FAST_CHUNK_CAP = 200;

/** `10 FF 12 hi lo`: auto power-off in minutes, big-endian. Verified on hardware (30 -> 31 -> 30 read back via `10 FF 13`). Persists in the printer. */
export function autoOffCommand(minutes: number): Uint8Array {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 0xffff) {
    throw new CarrotError('invalid-argument', `minutes must be an integer in 0..65535, got ${minutes}`);
  }
  return Uint8Array.of(0x10, 0xff, 0x12, minutes >> 8, minutes & 0xff);
}

export function densityCommand(density: Density): Uint8Array {
  return Uint8Array.of(0x10, 0xff, 0x10, 0x00, parseDensity(density));
}

export function feedCommand(dots: number): Uint8Array {
  if (!Number.isInteger(dots) || dots < 0 || dots > MAX_FEED_DOTS) {
    throw new CarrotError('invalid-argument', `feedDots must be an integer in 0..${MAX_FEED_DOTS}, got ${dots}`);
  }
  return Uint8Array.of(0x1b, 0x4a, dots);
}

export function rasterCommand(bitmap: Bitmap1bpp): Uint8Array {
  const { widthBytes, rows, data } = bitmap;
  const header = Uint8Array.of(
    0x1d, 0x76, 0x30, 0x00,
    widthBytes & 0xff, widthBytes >> 8,
    rows & 0xff, rows >> 8,
  );
  return concat([header, data]);
}

export interface JobSpec {
  readonly bitmap: Bitmap1bpp;
  readonly density: Density;
  readonly feedDots: number;
  /** Insert `1B BB BB` before stop, as the vendor does on the last copy. Default false. */
  readonly markLast?: boolean;
}

/** The vendor's printOnce sequence, preceded by the density setting. The printer answers "OK" twice: once for density, once after stop. */
export function buildJob({ bitmap, density, feedDots, markLast = false }: JobSpec): Uint8Array {
  return concat([
    densityCommand(density),
    COMMANDS.enable,
    COMMANDS.wake,
    rasterCommand(bitmap),
    feedCommand(feedDots),
    COMMANDS.eject,
    ...(markLast ? [COMMANDS.markLast] : []),
    COMMANDS.stop,
  ]);
}

/** Replies that count toward job completion. */
export const OK_REPLIES_PER_JOB = 2;

export function chunk(bytes: Uint8Array, size: number = CHUNK): Uint8Array[] {
  if (!Number.isInteger(size) || size < 1) {
    throw new CarrotError('invalid-argument', `chunk size must be a positive integer, got ${size}`);
  }
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) out.push(bytes.subarray(i, i + size));
  return out;
}

export type ReplyKind = 'ok' | 'other';

export function classifyReply(bytes: Uint8Array): ReplyKind {
  if (bytes.length === 2 && bytes[0] === 0x4f && bytes[1] === 0x4b) return 'ok';
  if (bytes.length === 1 && bytes[0] === 0xaa) return 'ok';
  return 'other';
}

export type PushKind = 'paper-out' | 'cover-open' | 'overheat' | 'low-battery' | 'discarding';

/** An unsolicited error notification on FF01. */
export interface PrinterEvent {
  readonly kind: PushKind;
  /** False only for `FF 10 00 00 00 00`, which clears the discarding state. Always true otherwise. */
  readonly active: boolean;
  readonly raw: Uint8Array;
}

/** Recognises the vendor's async pushes: `FF 01` paper, `FF 02` cover, `FF 03`/`FF 13` overheat, `FF 04` low battery, `FF 10 a b c d` discarding. */
export function parsePush(bytes: Uint8Array): PrinterEvent | null {
  if (bytes[0] !== 0xff) return null;
  const raw = bytes.slice();
  if (bytes.length === 2) {
    const kind: PushKind | undefined = { 0x01: 'paper-out', 0x02: 'cover-open', 0x03: 'overheat', 0x13: 'overheat', 0x04: 'low-battery' }[
      bytes[1] as number
    ] as PushKind | undefined;
    return kind ? { kind, active: true, raw } : null;
  }
  if (bytes.length === 6 && bytes[1] === 0x10) {
    return { kind: 'discarding', active: bytes.subarray(2).some((b) => b !== 0), raw };
  }
  return null;
}

export type StatusFlag = 'printing' | 'cover-open' | 'paper-out' | 'low-battery' | 'overheat' | 'charging';
export type PrinterStatus =
  | { readonly kind: 'ok' }
  | { readonly kind: 'error'; readonly code: number; readonly flags: readonly StatusFlag[] };

/** Bit meanings from the vendor app's status decoder. Only 0 (ok) has been seen on hardware. */
const STATUS_BITS: ReadonlyArray<readonly [number, StatusFlag]> = [
  [0x01, 'printing'],
  [0x02, 'cover-open'],
  [0x04, 'paper-out'],
  [0x08, 'low-battery'],
  [0x10, 'overheat'],
  [0x40, 'overheat'],
  [0x20, 'charging'],
];

export function decodeStatusFlags(code: number): StatusFlag[] {
  const flags: StatusFlag[] = [];
  for (const [bit, flag] of STATUS_BITS) if ((code & bit) !== 0 && !flags.includes(flag)) flags.push(flag);
  return flags;
}

const textDecoder = new TextDecoder();

function parseText(reply: Uint8Array): string {
  const text = textDecoder.decode(reply).replace(/\0+$/u, '').trim();
  if (text.length === 0) throw new CarrotError('bad-reply', 'empty text reply');
  return text;
}

function parseBattery(reply: Uint8Array): number {
  const percent = reply[reply.length - 1];
  if (percent === undefined || percent > 100) {
    throw new CarrotError('bad-reply', `unexpected battery reply ${hex(reply)}`);
  }
  return percent;
}

function parseStatus(reply: Uint8Array): PrinterStatus {
  const code = reply[0];
  if (reply.length !== 1 || code === undefined) {
    throw new CarrotError('bad-reply', `unexpected status reply ${hex(reply)}`);
  }
  return code === 0 ? { kind: 'ok' } : { kind: 'error', code, flags: decodeStatusFlags(code) };
}

export interface Details {
  readonly bleName: string;
  readonly mac: string;
  readonly bootVersion: string;
  readonly firmware: string;
  readonly serial: string;
  readonly battery: number;
}

/** `10 FF 70` reply, verified on hardware: `name|mac|boot|firmware|serial|battery`. */
function parseDetails(reply: Uint8Array): Details {
  const parts = parseText(reply).split('|');
  const [bleName, mac, bootVersion, firmware, serial, battery] = parts;
  const percent = Number(battery);
  if (parts.length < 6 || !bleName || !mac || !bootVersion || !firmware || !serial || !Number.isInteger(percent)) {
    throw new CarrotError('bad-reply', `unexpected details reply ${hex(reply)}`);
  }
  return { bleName, mac, bootVersion, firmware, serial, battery: percent };
}

/** `10 FF 11` reply, `02 00 00` on hardware while density was 2. Byte 0 is the density level. */
function parseDensityLevel(reply: Uint8Array): Density {
  const level = reply[0];
  if (level === undefined) throw new CarrotError('bad-reply', 'empty density reply');
  return parseDensity(level);
}

/** `10 FF 13` reply, `1e` (30) on hardware. The vendor app's unit is minutes. */
function parseAutoOff(reply: Uint8Array): number {
  const v = reply[0];
  if (reply.length !== 1 || v === undefined) throw new CarrotError('bad-reply', `unexpected auto-off reply ${hex(reply)}`);
  return v;
}

export interface Health {
  /** 1 while a job is printing. */
  readonly printing: boolean;
  readonly coverOpen: boolean;
  readonly paperOut: boolean;
  readonly battery: number;
  /** Raw `TM` value; meaning unconfirmed (probably head temperature). */
  readonly tm: number;
}

/** Framed status (`FC FF 00 00 40 xor`). Reply is `FC FF len 40 <json> xor`, json like {"PRT":0,"OPEN":0,"PAN":0,"VBAT":68,"TM":1103}. */
function parseHealth(reply: Uint8Array): Health {
  const text = textDecoder.decode(reply);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch (err) {
    throw new CarrotError('bad-reply', `unexpected health reply ${hex(reply)}`, { cause: err });
  }
  const o = json as Record<string, unknown>;
  if (typeof o['VBAT'] !== 'number') throw new CarrotError('bad-reply', `unexpected health reply ${hex(reply)}`);
  return {
    printing: o['PRT'] === 1,
    coverOpen: o['OPEN'] === 1,
    paperOut: o['PAN'] === 1,
    battery: o['VBAT'],
    tm: typeof o['TM'] === 'number' ? o['TM'] : 0,
  };
}

/** Builds an LJ framed command: `FC FF | len(2, BE) | cmd | payload | XOR of everything before`. len = payload bytes + cmd bytes - 1. */
export function frame(cmd: readonly number[], payload: readonly number[] = []): Uint8Array {
  const len = payload.length + cmd.length - 1;
  const body = [0xfc, 0xff, len >> 8, len & 0xff, ...cmd, ...payload];
  let x = 0;
  for (const b of body) x ^= b;
  return Uint8Array.of(...body, x);
}

export interface DeviceInfo {
  readonly firmware: string;
  readonly bootVersion: string;
  readonly hardwareVersion: string;
  /** Model string, e.g. P1_JPHL48D. */
  readonly model: string;
  readonly serial: string;
  /** Classic Bluetooth address. */
  readonly classicMac: string;
  readonly classicName: string;
  readonly bleName: string;
  /** Thermal print head id (`TPH`). */
  readonly printHead: string;
  /** Every key the printer reported, for fields not modelled above. */
  readonly raw: Readonly<Record<string, string>>;
}

/** Splits concatenated `FC FF len cmd payload xor` frames and returns each payload (after cmd). */
export function splitFrames(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let i = 0;
  while (i + 5 <= bytes.length && bytes[i] === 0xfc && bytes[i + 1] === 0xff) {
    const len = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    const end = i + 4 + len + 2;
    if (end > bytes.length) break;
    out.push(bytes.subarray(i + 5, end - 1));
    i = end;
  }
  return out;
}

/** The two replies to framed `0E` are JSON-ish objects with a trailing comma, so they are parsed leniently. */
function parseLooseObject(payload: Uint8Array): Record<string, string> {
  const text = textDecoder.decode(payload);
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/"([A-Z0-9]+)":"([^"]*)"/gu)) out[m[1] as string] = m[2] as string;
  return out;
}

function parseDeviceInfo(reply: Uint8Array): DeviceInfo {
  const raw: Record<string, string> = {};
  for (const payload of splitFrames(reply)) Object.assign(raw, parseLooseObject(payload));
  const get = (k: string): string => {
    const v = raw[k];
    if (v === undefined) throw new CarrotError('bad-reply', `device info missing ${k}: ${hex(reply)}`);
    return v;
  };
  return {
    firmware: get('SWV'),
    bootVersion: get('BV'),
    hardwareVersion: get('HWV'),
    model: get('DS'),
    serial: get('DSN'),
    classicMac: get('DM'),
    classicName: get('BTN'),
    bleName: get('BLEN'),
    printHead: get('TPH'),
    raw,
  };
}

interface QuerySpec<T> {
  /** Notifications to collect (concatenated) before parsing. Default 1. */
  readonly replies?: number;
  readonly bytes: Uint8Array;
  readonly parse: (reply: Uint8Array) => T;
}

/** Read-only queries. Each is answered by exactly one notification on FF01. */
export const QUERIES = {
  model: { bytes: Uint8Array.of(0x10, 0xff, 0x20, 0xf0), parse: parseText },
  firmware: { bytes: Uint8Array.of(0x10, 0xff, 0x20, 0xf1), parse: parseText },
  serial: { bytes: Uint8Array.of(0x10, 0xff, 0x20, 0xf2), parse: parseText },
  battery: { bytes: Uint8Array.of(0x10, 0xff, 0x50, 0xf1), parse: parseBattery },
  status: { bytes: Uint8Array.of(0x10, 0xff, 0x40), parse: parseStatus },
  details: { bytes: Uint8Array.of(0x10, 0xff, 0x70), parse: parseDetails },
  density: { bytes: Uint8Array.of(0x10, 0xff, 0x11), parse: parseDensityLevel },
  autoOff: { bytes: Uint8Array.of(0x10, 0xff, 0x13), parse: parseAutoOff },
  /** Framed `0E`, answered by two frames in two notifications. Includes hardware version and classic MAC. */
  deviceInfo: { bytes: frame([0x0e]), parse: parseDeviceInfo, replies: 2 },
  health: { bytes: frame([0x40]), parse: parseHealth },
} as const satisfies Record<string, QuerySpec<unknown>>;

export type QueryName = keyof typeof QUERIES;
export type QueryResult<K extends QueryName> = ReturnType<(typeof QUERIES)[K]['parse']>;
export type InfoName = 'model' | 'firmware' | 'serial' | 'battery' | 'status';
export type PrinterInfo = { readonly [K in InfoName]: QueryResult<K> };

export const QUERY_ORDER: readonly InfoName[] = ['model', 'firmware', 'serial', 'battery', 'status'];

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
}
