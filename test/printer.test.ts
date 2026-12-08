import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMANDS, FlowControl, Printer, bitmapFromRows, buildJob, hex, isCarrotError } from '../src/index.js';
import { MockTransport } from '../src/testing.js';

const OK = [0x4f, 0x4b];
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

function endsWith(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (haystack.length < needle.length) return false;
  return hex(haystack.subarray(haystack.length - needle.length)) === hex(needle);
}

/** Behaves like the real printer: OK after the density command and OK after the stop command. */
function fakePrinter(status = 0): MockTransport {
  let stream = new Uint8Array(0);
  return new MockTransport({
    respond: (chunk) => {
      if (stream.length === 0 && hex(chunk) === '10 ff 40') return [Uint8Array.of(status)];
      const next = new Uint8Array(stream.length + chunk.length);
      next.set(stream);
      next.set(chunk, stream.length);
      stream = next;
      const replies: Uint8Array[] = [];
      if (stream.length >= 5 && stream.length - chunk.length < 5 && stream[0] === 0x10 && stream[2] === 0x10) {
        replies.push(Uint8Array.from(OK));
      }
      if (endsWith(stream, COMMANDS.stop)) {
        replies.push(Uint8Array.from(OK));
        stream = new Uint8Array(0);
      }
      return replies;
    },
  });
}

test('info sends the five queries in order and matches replies FIFO', async () => {
  const replies = [text('P1_JPHL48D'), text('V1.9.9'), text('P25000P1W00000'), Uint8Array.of(0x00, 0x64), Uint8Array.of(0x00)];
  const mock = new MockTransport({ respond: () => [replies.shift() ?? new Uint8Array(0)] });
  const printer = new Printer(mock);

  const info = await printer.info();

  assert.deepEqual(info, {
    model: 'P1_JPHL48D',
    firmware: 'V1.9.9',
    serial: 'P25000P1W00000',
    battery: 100,
    status: { kind: 'ok' },
  });
  assert.deepEqual(mock.writes.map(hex), ['10 ff 20 f0', '10 ff 20 f1', '10 ff 20 f2', '10 ff 50 f1', '10 ff 40']);
});

test('info reports a printer error status', async () => {
  const replies = [text('P1_JPHL48D'), text('V1.9.9'), text('S'), Uint8Array.of(0x00, 0x20), Uint8Array.of(0x02)];
  const printer = new Printer(new MockTransport({ respond: () => [replies.shift() ?? new Uint8Array(0)] }));
  const info = await printer.info();
  assert.deepEqual(info.status, { kind: 'error', code: 2, flags: ['cover-open'] });
  assert.equal(info.battery, 32);
});

test('info rejects with timeout when a reply never comes', async () => {
  const printer = new Printer(new MockTransport(), { replyTimeoutMs: 20 });
  await assert.rejects(printer.info(), (e) => isCarrotError(e, 'timeout'));
});

test('printBitmap writes the exact job in chunks of at most 20 bytes', async () => {
  const mock = fakePrinter();
  const bitmap = bitmapFromRows([[0xff, 0x00, 0xaa]]);
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bitmap, { density: 1, feedDots: 10, checkStatus: false });

  assert.ok(mock.writes.every((w) => w.length <= 20));
  assert.deepEqual(mock.written(), buildJob({ bitmap, density: 1, feedDots: 10 }));
  assert.deepEqual(mock.written().subarray(0, 5), Uint8Array.of(0x10, 0xff, 0x10, 0x00, 0x01));
  assert.ok(endsWith(mock.written(), COMMANDS.stop));
});

test('printBitmap resolves only after the second OK', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  let done = false;
  const job = printer.printBitmap(bitmapFromRows([[0x01]]), { checkStatus: false }).then(() => {
    done = true;
  });
  await tick();
  mock.reply(OK);
  await tick();
  assert.equal(done, false, 'one OK is only the density ack');
  mock.reply([0x01, 0x01]);
  await tick();
  assert.equal(done, false, 'non-OK replies do not count');
  mock.reply(OK);
  await job;
  assert.equal(done, true);
});

test('printBitmap rejects with timeout when OKs never arrive', async () => {
  const printer = new Printer(new MockTransport());
  await assert.rejects(printer.printBitmap(bitmapFromRows([[0]]), { timeoutMs: 30, checkStatus: false }), (e) => isCarrotError(e, 'timeout'));
});

test('printBitmap rejects with aborted on AbortSignal, before or during the job', async () => {
  const printer = new Printer(new MockTransport());
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(printer.printBitmap(bitmapFromRows([[0]]), { signal: pre.signal, checkStatus: false }), (e) => isCarrotError(e, 'aborted'));

  const mid = new AbortController();
  const job = printer.printBitmap(bitmapFromRows([[0]]), { signal: mid.signal, checkStatus: false });
  setTimeout(() => mid.abort(), 10);
  await assert.rejects(job, (e) => isCarrotError(e, 'aborted'));
});

test('concurrent prints are queued and their bytes never interleave', async () => {
  const mock = fakePrinter();
  const printer = new Printer(mock, { jobTimeoutMs: 2000 });
  const a = bitmapFromRows(Array.from({ length: 4 }, () => new Array<number>(48).fill(0x11)));
  const b = bitmapFromRows(Array.from({ length: 4 }, () => new Array<number>(48).fill(0x22)));

  const order: string[] = [];
  await Promise.all([
    printer.printBitmap(a, { checkStatus: false }).then(() => order.push('a')),
    printer.printBitmap(b, { checkStatus: false }).then(() => order.push('b')),
  ]);

  const jobA = buildJob({ bitmap: a, density: 2, feedDots: 64 });
  const jobB = buildJob({ bitmap: b, density: 2, feedDots: 64 });
  const expected = new Uint8Array(jobA.length + jobB.length);
  expected.set(jobA);
  expected.set(jobB, jobA.length);
  assert.deepEqual(mock.written(), expected);
  assert.deepEqual(order, ['a', 'b']);
});

test('a queued job still runs after the previous one times out', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  const first = printer.printBitmap(bitmapFromRows([[0]]), { timeoutMs: 20, checkStatus: false });
  const second = printer.info({ timeoutMs: 20 });
  await assert.rejects(first, (e) => isCarrotError(e, 'timeout'));
  await assert.rejects(second, (e) => isCarrotError(e, 'timeout'));
  assert.equal(hex(mock.writes[mock.writes.length - 1] ?? new Uint8Array(0)), '10 ff 20 f0');
});

test('printImage rejects invalid input without writing', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  await assert.rejects(printer.printImage({ width: 0, height: 1, data: new Uint8Array(0) }), (e) => isCarrotError(e, 'invalid-argument'));
  assert.equal(mock.writes.length, 0);
});

test('close waits for queued work and closes the transport', async () => {
  const mock = fakePrinter();
  const printer = new Printer(mock, { jobTimeoutMs: 2000 });
  const job = printer.printBitmap(bitmapFromRows([[0]]));
  await printer.close();
  await job;
  assert.equal(mock.closed, true);
  await assert.rejects(printer.info(), (e) => isCarrotError(e, 'transport'));
});

const bmp = (): ReturnType<typeof bitmapFromRows> => bitmapFromRows([[0xff, 0x00, 0xaa]]);

test('printBitmap queries status first by default, then sends the unchanged job', async () => {
  const mock = fakePrinter();
  const bitmap = bmp();
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bitmap, { density: 1, feedDots: 10 });
  assert.equal(hex(mock.writes[0] ?? new Uint8Array(0)), '10 ff 40');
  assert.deepEqual(mock.written(), concatBytes(Uint8Array.of(0x10, 0xff, 0x40), buildJob({ bitmap, density: 1, feedDots: 10 })));
});

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

test('pre-print check blocks on paper-out/cover/overheat/low-battery and writes nothing else', async () => {
  for (const [code, flag] of [[0x04, 'paper-out'], [0x02, 'cover-open'], [0x10, 'overheat'], [0x40, 'overheat'], [0x08, 'low-battery']] as const) {
    const mock = fakePrinter(code);
    await assert.rejects(new Printer(mock).printBitmap(bmp()), (e) => {
      assert.ok(isCarrotError(e, 'printer-error'));
      assert.match((e as Error).message, new RegExp(flag));
      return true;
    });
    assert.deepEqual(mock.writes.map(hex), ['10 ff 40']);
  }
});

test('pre-print check lets printing and charging flags through', async () => {
  const mock = fakePrinter(0x21);
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bmp());
  assert.ok(endsWith(mock.written(), COMMANDS.stop));
});

test('copies sends N independent jobs, each waiting for its own OKs', async () => {
  const mock = fakePrinter();
  const bitmap = bmp();
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bitmap, { copies: 3, checkStatus: false });
  const job = buildJob({ bitmap, density: 2, feedDots: 64 });
  assert.deepEqual(mock.written(), concatBytes(job, job, job));
});

test('copies does not start copy 2 until copy 1 got both OKs, and a timeout stops cleanly', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  const done = printer.printBitmap(bmp(), { copies: 2, checkStatus: false, timeoutMs: 120, copyGapMs: 5 });
  await tick(20);
  const afterFirst = mock.writes.length;
  mock.reply(OK);
  mock.reply(OK);
  await tick(20);
  assert.ok(mock.writes.length > afterFirst, 'second copy started after both OKs');
  await assert.rejects(done, (e) => isCarrotError(e, 'timeout'));
  const total = mock.writes.length;
  await tick(30);
  assert.equal(mock.writes.length, total, 'nothing written after failure');
  assert.equal(mock.written().length, buildJob({ bitmap: bmp(), density: 2, feedDots: 64 }).length * 2);
});

test('copies abort between copies stops without a further job', async () => {
  const mock = fakePrinter();
  const ac = new AbortController();
  const printer = new Printer(mock, { jobTimeoutMs: 2000 });
  const p = printer.printBitmap(bmp(), { copies: 5, checkStatus: false, signal: ac.signal });
  setTimeout(() => ac.abort(), 1);
  await assert.rejects(p, (e) => isCarrotError(e, 'aborted'));
  const n = mock.writes.length;
  await tick(30);
  assert.equal(mock.writes.length, n);
  assert.ok(n < 5 * 5);
});

test('copies must be a positive integer', async () => {
  await assert.rejects(new Printer(new MockTransport()).printBitmap(bmp(), { copies: 0 }), (e) => isCarrotError(e, 'invalid-argument'));
});

test('markLast inserts 1B BB BB before stop on the last copy only; default is unchanged', async () => {
  const mock = fakePrinter();
  const bitmap = bmp();
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bitmap, { copies: 2, markLast: true, checkStatus: false });
  const plain = buildJob({ bitmap, density: 2, feedDots: 64 });
  const marked = buildJob({ bitmap, density: 2, feedDots: 64, markLast: true });
  assert.equal(marked.length, plain.length + 3);
  assert.deepEqual(mock.written(), concatBytes(plain, marked));
  assert.ok(endsWith(marked, concatBytes(Uint8Array.of(0x1b, 0xbb, 0xbb), COMMANDS.stop)));
});

test('async error pushes reject a running job with printer-error', async () => {
  for (const [push, flag] of [[[0xff, 0x01], 'paper-out'], [[0xff, 0x02], 'cover-open'], [[0xff, 0x03], 'overheat'], [[0xff, 0x13], 'overheat'], [[0xff, 0x04], 'low-battery'], [[0xff, 0x10, 0, 0, 0, 1], 'discarding']] as const) {
    const mock = new MockTransport();
    const printer = new Printer(mock);
    const job = printer.printBitmap(bmp(), { checkStatus: false });
    await tick();
    mock.reply(push);
    await assert.rejects(job, (e) => isCarrotError(e, 'printer-error') && new RegExp(flag).test((e as Error).message));
  }
});

test('a cleared discarding push does not reject, and pushes outside jobs reach onEvent', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  const events: string[] = [];
  const off = printer.onEvent((e) => events.push(`${e.kind}:${e.active}`));
  mock.reply([0xff, 0x01]);
  mock.reply([0xff, 0x10, 0, 0, 0, 0]);
  const job = printer.printBitmap(bmp(), { checkStatus: false });
  await tick();
  mock.reply([0xff, 0x10, 0, 0, 0, 0]);
  mock.reply(OK);
  mock.reply(OK);
  await job;
  off();
  mock.reply([0xff, 0x04]);
  assert.deepEqual(events, ['paper-out:true', 'discarding:false', 'discarding:false']);
});

test('a push does not satisfy a query', async () => {
  const mock = new MockTransport({ respond: () => [Uint8Array.of(0xff, 0x01), Uint8Array.of(0x00)] });
  assert.deepEqual(await new Printer(mock).query('status'), { kind: 'ok' });
});

test('sendRaw writes exact bytes in chunks and returns the expected replies, including push-looking ones', async () => {
  const mock = new MockTransport({ respond: (c) => (c.length === 3 ? [Uint8Array.of(0xff, 0x01), Uint8Array.of(0x01, 0x02, 0x03)] : []) });
  const printer = new Printer(mock);
  const replies = await printer.sendRaw(Uint8Array.of(0x10, 0xff, 0x40), { expectReplies: 2, timeoutMs: 200 });
  assert.deepEqual(replies.map(hex), ['ff 01', '01 02 03']);
  assert.deepEqual(mock.writes.map(hex), ['10 ff 40']);

  const big = new Uint8Array(45).fill(7);
  assert.deepEqual(await printer.sendRaw(big), []);
  assert.deepEqual(mock.writes.slice(1).map((w) => w.length), [20, 20, 5]);

  await assert.rejects(printer.sendRaw(Uint8Array.of(1), { expectReplies: 1, timeoutMs: 20 }), (e) => isCarrotError(e, 'timeout'));
});

test('fastWrite: honors credits and the advertised max payload (capped at 200), 20 bytes without FF03 info', async () => {
  const bitmap = bitmapFromRows(Array.from({ length: 10 }, () => new Array<number>(48).fill(0x55)));
  const job = buildJob({ bitmap, density: 2, feedDots: 64 });

  const noInfo = new FlowMockTransport();
  await new Printer(noInfo, { fastWrite: true, jobTimeoutMs: 2000 }).printBitmap(bitmap, { checkStatus: false });
  assert.ok(noInfo.writes.every((w) => w.length <= 20));
  assert.deepEqual(noInfo.written(), job);
  assert.equal(noInfo.largeWrites, true);

  const mock = new FlowMockTransport();
  mock.flowState.feed(Uint8Array.of(0x01, 0x05));
  mock.flowState.feed(Uint8Array.of(0x02, 0xc8, 0x00));
  await new Printer(mock, { fastWrite: true, jobTimeoutMs: 2000 }).printBitmap(bitmap, { checkStatus: false });
  assert.deepEqual(mock.written(), job);
  assert.equal(mock.writes[0]?.length, 200);
  assert.ok(mock.writes.every((w) => w.length <= 200));
  assert.ok(mock.writes.length < job.length / 100);

  const capped = new FlowMockTransport();
  capped.flowState.feed(Uint8Array.of(0x01, 0x09, 0x02, 0x00, 0x02));
  await new Printer(capped, { fastWrite: true, jobTimeoutMs: 2000 }).printBitmap(bitmap, { checkStatus: false });
  assert.equal(capped.writes[0]?.length, 200);
});

test('fastWrite waits for credits and fails with timeout if none arrive', async () => {
  const mock = new FlowMockTransport(false);
  mock.flowState.feed(Uint8Array.of(0x02, 0xc8, 0x00, 0x01, 0x02));
  const p = new Printer(mock, { fastWrite: true, creditTimeoutMs: 40, jobTimeoutMs: 2000 }).printBitmap(bitmapFromRows(Array.from({ length: 10 }, () => new Array<number>(48).fill(1))), { checkStatus: false });
  await assert.rejects(p, (e) => isCarrotError(e, 'timeout'));
  assert.equal(mock.writes.length, 2, 'two credits, two writes');
});

test('default mode ignores FF03 credits and stays at 20 bytes', async () => {
  const mock = new FlowMockTransport();
  mock.flowState.feed(Uint8Array.of(0x02, 0xc8, 0x00));
  await new Printer(mock, { jobTimeoutMs: 2000 }).printBitmap(bmp(), { checkStatus: false });
  assert.ok(mock.writes.every((w) => w.length <= 20));
});

/** Transport with FF03 flow state; replenishes one credit per write unless `replenish` is false, and answers OK like a printer. */
class FlowMockTransport extends MockTransport {
  readonly flowState = new FlowControl();
  largeWrites = false;
  private seen: Uint8Array = new Uint8Array(0);
  constructor(private readonly replenish = true) {
    super({
      respond: (chunk, self) => {
        const m = self as FlowMockTransport;
        if (m.replenish) m.flowState.feed(Uint8Array.of(0x01, 0x01));
        m.seen = concatBytes(m.seen, chunk);
        const replies: Uint8Array[] = [];
        if (m.seen.length >= 5 && m.seen.length - chunk.length < 5) replies.push(Uint8Array.from(OK));
        if (endsWith(m.seen, COMMANDS.stop)) replies.push(Uint8Array.from(OK));
        return replies;
      },
    });
  }
  get flow(): FlowControl {
    return this.flowState;
  }
  enableLargeWrites(on: boolean): void {
    this.largeWrites = on;
  }
}

test('copies waits copyGapMs between copies', async () => {
  const mock = new MockTransport();
  const printer = new Printer(mock);
  void printer.printBitmap(bmp(), { copies: 2, checkStatus: false, timeoutMs: 400, copyGapMs: 150 }).catch(() => undefined);
  await tick(20);
  const afterFirst = mock.writes.length;
  mock.reply(OK);
  mock.reply(OK);
  await tick(60);
  assert.equal(mock.writes.length, afterFirst, 'still inside the gap');
  await tick(150);
  assert.ok(mock.writes.length > afterFirst, 'second copy started after the gap');
});
