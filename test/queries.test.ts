import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Printer, decodeStatusFlags, frame, hex, isCarrotError } from '../src/index.js';
import { MockTransport } from '../src/testing.js';

const fromHex = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h, 'hex'));

function answering(replyHex: string): { mock: MockTransport; printer: Printer } {
  const mock = new MockTransport({ respond: () => [fromHex(replyHex)] });
  return { mock, printer: new Printer(mock, { replyTimeoutMs: 200 }) };
}

test('frame matches the bytes the P1 answered on hardware', () => {
  assert.equal(hex(frame([0x40])), 'fc ff 00 00 40 43');
  assert.equal(hex(frame([0x43])), 'fc ff 00 00 43 40');
  assert.equal(hex(frame([0xf0, 0x00])), 'fc ff 00 01 f0 00 f2');
  assert.equal(hex(frame([0x45, 0x02], [0x00])), 'fc ff 00 02 45 02 00 46');
});

test('details parses the hardware reply to 10 FF 70', async () => {
  const reply = Buffer.from('PPP1_AAAA_BLE|aa:bb:cc:dd:ee:01|V1.4.0|V1.9.9|P25000P1W00000|68').toString('hex');
  const { mock, printer } = answering(reply);
  assert.deepEqual(await printer.query('details'), {
    bleName: 'PPP1_AAAA_BLE',
    mac: 'aa:bb:cc:dd:ee:01',
    bootVersion: 'V1.4.0',
    firmware: 'V1.9.9',
    serial: 'P25000P1W00000',
    battery: 68,
  });
  assert.equal(hex(mock.written()), '10 ff 70');
});

test('density and auto-off parse their hardware replies', async () => {
  assert.equal(await answering('020000').printer.query('density'), 2);
  assert.equal(await answering('1e').printer.query('autoOff'), 30);
});

test('health parses the framed JSON status from hardware', async () => {
  const reply = 'fcff002e407b22505254223a302c224f50454e223a302c2250414e223a302c2256424154223a36382c22544d223a313130337d69';
  const { mock, printer } = answering(reply);
  assert.deepEqual(await printer.query('health'), { printing: false, coverOpen: false, paperOut: false, battery: 68, tm: 1103 });
  assert.equal(hex(mock.written()), 'fc ff 00 00 40 43');
});

test('health rejects a reply that is not JSON', async () => {
  await assert.rejects(answering('fcff0000430a').printer.query('health'), (e: unknown) => isCarrotError(e) && e.code === 'bad-reply');
});

test('status error codes decode into flags', async () => {
  assert.deepEqual(decodeStatusFlags(0x06), ['cover-open', 'paper-out']);
  assert.deepEqual(decodeStatusFlags(0x50), ['overheat']);
  assert.deepEqual(await answering('04').printer.query('status'), { kind: 'error', code: 4, flags: ['paper-out'] });
});

test('deviceInfo joins the two frames the printer sends for framed 0E', async () => {
  const text = (t: string): number[] => [...Buffer.from(t, 'utf8')];
  const f1 = frame([0x0e], text('{"SWV":"V1.9.9","BV":"V1.4.0","CID":"000000000000","TPH":"12","DS":"P1_JPHL48D","DID":"P1_JPHL48D","DM":"aa:bb:cc:dd:ee:02","HWV":"V002",}'));
  const f2 = frame([0x0e], text('{"LEM":"aa:bb:cc:dd:ee:03","LIC":"00000000000000000000000000000000","DSN":"P25000P1W00000","BTN":"PPP1_AAAA","BLEN":"PPP1_AAAA_BLE","BHVER":"V002",}'));
  const mock = new MockTransport({ respond: () => [f1, f2] });
  const info = await new Printer(mock, { replyTimeoutMs: 200 }).query('deviceInfo');
  assert.equal(info.hardwareVersion, 'V002');
  assert.equal(info.classicMac, 'aa:bb:cc:dd:ee:02');
  assert.equal(info.bleName, 'PPP1_AAAA_BLE');
  assert.equal(info.printHead, '12');
  assert.equal(hex(mock.written()), 'fc ff 00 00 0e 0d');
});

test('setAutoOff and setDensity write the verified bytes and resolve on OK', async () => {
  const mock = new MockTransport({ respond: () => [Uint8Array.of(0x4f, 0x4b)] });
  const printer = new Printer(mock, { replyTimeoutMs: 200 });
  await printer.setAutoOff(300);
  await printer.setDensity(1);
  assert.equal(hex(mock.written()), '10 ff 12 01 2c 10 ff 10 00 01');
  await assert.rejects(printer.setAutoOff(70000), (e: unknown) => isCarrotError(e) && e.code === 'invalid-argument');
  await assert.rejects(printer.setDensity(5 as never), (e: unknown) => isCarrotError(e) && e.code === 'invalid-argument');
});
