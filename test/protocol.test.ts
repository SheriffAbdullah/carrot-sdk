import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHUNK,
  QUERIES,
  buildJob,
  chunk,
  classifyReply,
  createBitmap,
  isCarrotError,
  parseDensity,
  type Density,
} from '../src/index.js';

const bytes = (...xs: number[]): Uint8Array => Uint8Array.from(xs);

test('buildJob emits density, enable, wake, raster, feed, eject, stop byte for byte', () => {
  const row = new Uint8Array(48);
  row[0] = 0x80;
  row[47] = 0x01;
  const job = buildJob({ bitmap: createBitmap(1, row), density: 1, feedDots: 0x40 });

  const golden = bytes(
    0x10, 0xff, 0x10, 0x00, 0x01,
    0x10, 0xff, 0xf1, 0x03,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x01, 0x00,
    0x80, ...new Array<number>(46).fill(0), 0x01,
    0x1b, 0x4a, 0x40,
    0x1d, 0x0c,
    0x10, 0xff, 0xf1, 0x45,
  );
  assert.deepEqual(job, golden);
});

test('buildJob encodes row count little-endian', () => {
  const job = buildJob({ bitmap: createBitmap(0x0102, new Uint8Array(0x0102 * 48)), density: 2, feedDots: 0 });
  assert.deepEqual(job.subarray(21, 29), bytes(0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x02, 0x01));
  assert.equal(job[4], 2);
  assert.equal(job.length, 21 + 8 + 0x0102 * 48 + 3 + 2 + 4);
});

test('buildJob rejects bad density and feed at runtime', () => {
  const bitmap = createBitmap(1, new Uint8Array(48));
  assert.throws(() => buildJob({ bitmap, density: 3 as Density, feedDots: 0 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => buildJob({ bitmap, density: 0, feedDots: 256 }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => parseDensity('2'), (e) => isCarrotError(e, 'invalid-argument'));
  assert.equal(parseDensity(0), 0);
});

test('createBitmap rejects wrong sizes and too many rows', () => {
  assert.throws(() => createBitmap(1, new Uint8Array(47)), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => createBitmap(0, new Uint8Array(0)), (e) => isCarrotError(e, 'invalid-argument'));
  assert.throws(() => createBitmap(65536, new Uint8Array(65536 * 48)), (e) => isCarrotError(e, 'invalid-argument'));
});

test('chunk splits into 20-byte pieces whose concatenation is the input', () => {
  const input = Uint8Array.from({ length: 107 }, (_, i) => (i * 37) & 0xff);
  const pieces = chunk(input, CHUNK);
  assert.equal(pieces.length, 6);
  assert.ok(pieces.every((p) => p.length <= 20));
  assert.deepEqual(pieces.slice(0, 5).map((p) => p.length), [20, 20, 20, 20, 20]);
  assert.equal(pieces[5]?.length, 7);
  assert.deepEqual(Uint8Array.from(pieces.flatMap((p) => [...p])), input);
  assert.deepEqual(chunk(new Uint8Array(0)), []);
});

test('classifyReply recognises OK and 0xAA only', () => {
  assert.equal(classifyReply(bytes(0x4f, 0x4b)), 'ok');
  assert.equal(classifyReply(bytes(0xaa)), 'ok');
  assert.equal(classifyReply(bytes(0x01, 0x01)), 'other');
  assert.equal(classifyReply(bytes(0x4f)), 'other');
  assert.equal(classifyReply(bytes(0x00)), 'other');
});

test('query table holds the verified command bytes and parsers', () => {
  assert.deepEqual(QUERIES.model.bytes, bytes(0x10, 0xff, 0x20, 0xf0));
  assert.deepEqual(QUERIES.firmware.bytes, bytes(0x10, 0xff, 0x20, 0xf1));
  assert.deepEqual(QUERIES.serial.bytes, bytes(0x10, 0xff, 0x20, 0xf2));
  assert.deepEqual(QUERIES.battery.bytes, bytes(0x10, 0xff, 0x50, 0xf1));
  assert.deepEqual(QUERIES.status.bytes, bytes(0x10, 0xff, 0x40));
  assert.equal(QUERIES.battery.parse(bytes(0x00, 0x64)), 100);
  assert.deepEqual(QUERIES.status.parse(bytes(0x00)), { kind: 'ok' });
  assert.deepEqual(QUERIES.status.parse(bytes(0x03)), { kind: 'error', code: 3, flags: ['printing', 'cover-open'] });
  assert.throws(() => QUERIES.battery.parse(bytes(0x00, 0xc8)), (e) => isCarrotError(e, 'bad-reply'));
  assert.throws(() => QUERIES.status.parse(bytes()), (e) => isCarrotError(e, 'bad-reply'));
});
