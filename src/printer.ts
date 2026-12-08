import { CarrotError } from './errors.js';
import { toBitmap, type BitmapOptions, type GrayImage, type RgbaImage } from './image.js';
import {
  CHUNK,
  FAST_CHUNK_CAP,
  OK_REPLIES_PER_JOB,
  QUERIES,
  buildJob,
  autoOffCommand,
  classifyReply,
  concat,
  densityCommand,
  hex,
  parsePush,
  type Bitmap1bpp,
  type Density,
  type PrinterEvent,
  type PrinterInfo,
  type StatusFlag,
  type QueryName,
  type QueryResult,
} from './protocol.js';
import { delay, type Transport } from './transport.js';

export interface PrinterOptions {
  /** Per-query reply timeout for `info()` and `query()`. Default 3000 ms. */
  readonly replyTimeoutMs?: number;
  /** Default job timeout for prints, measured from when the job starts sending. Default 120000 ms. */
  readonly jobTimeoutMs?: number;
  /**
   * Opt-in: write up to the printer's advertised max payload (capped at 200 bytes) per write, honoring FF03
   * credits. Falls back to 20-byte writes when the transport has no FF03 information. Default false.
   */
  readonly fastWrite?: boolean;
  /** How long fast-write waits for a write credit. Default 30000 ms. */
  readonly creditTimeoutMs?: number;
}

export interface PrintOptions {
  readonly density?: Density;
  readonly feedDots?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Number of independent jobs, each waiting for its own OKs. Default 1. */
  readonly copies?: number;
  /** Pause between copies. The vendor app waits 500 ms; a 500 ms gap made the P1 ignore the second job on hardware, 1500 ms worked. Default 1500. */
  readonly copyGapMs?: number;
  /** Send `1B BB BB` before stop on the last copy, as the vendor does. Default false (unverified on hardware). */
  readonly markLast?: boolean;
  /** Query `10 FF 40` first and throw `printer-error` on paper-out, cover-open, overheat or low-battery. Default true. */
  readonly checkStatus?: boolean;
}

export interface RawOptions {
  /** Number of notifications to collect before resolving. Default 0 (resolve after writing). */
  readonly expectReplies?: number;
  /** Default `replyTimeoutMs`. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface QueryOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

interface Operation<T> {
  /** What the caller awaits. */
  readonly result: Promise<T>;
  /** When the transport is idle again; the next operation waits for this. */
  readonly drained: Promise<unknown>;
}

type ReplyConsumer = (data: Uint8Array) => void;

/**
 * Talks to one printer over a Transport. Operations (queries and prints) run one at a time in call order;
 * a call made while another is running is queued, never interleaved. Replies that arrive while nothing
 * is waiting are dropped.
 */
export class Printer {
  readonly transport: Transport;
  private readonly replyTimeoutMs: number;
  private readonly jobTimeoutMs: number;
  private readonly chunkSize: number;
  private readonly unsubscribe: () => void;
  private consumer: ReplyConsumer | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly fastWrite: boolean;
  private readonly creditTimeoutMs: number;
  private readonly eventListeners = new Set<(event: PrinterEvent) => void>();
  private pushHandler: ((event: PrinterEvent) => void) | null = null;
  private rawReplies = false;

  constructor(transport: Transport, options: PrinterOptions = {}) {
    this.transport = transport;
    this.replyTimeoutMs = positive(options.replyTimeoutMs ?? 3000, 'replyTimeoutMs');
    this.jobTimeoutMs = positive(options.jobTimeoutMs ?? 120_000, 'jobTimeoutMs');
    this.chunkSize = Math.min(CHUNK, transport.maxChunk ?? CHUNK);
    this.fastWrite = options.fastWrite ?? false;
    this.creditTimeoutMs = positive(options.creditTimeoutMs ?? 30_000, 'creditTimeoutMs');
    if (this.fastWrite) transport.enableLargeWrites?.(true);
    this.unsubscribe = transport.onReply((data) => this.dispatch(data));
  }

  /** Subscribes to unsolicited printer errors (paper, cover, overheat, low battery, discarding). Returns an unsubscribe function. */
  onEvent(cb: (event: PrinterEvent) => void): () => void {
    this.eventListeners.add(cb);
    return () => {
      this.eventListeners.delete(cb);
    };
  }

  /**
   * Writes arbitrary bytes (chunked like a job) and optionally collects replies. For experimenters: nothing is
   * validated, and push-looking notifications are returned instead of being treated as errors.
   */
  sendRaw(bytes: Uint8Array, options: RawOptions = {}): Promise<Uint8Array[]> {
    const expect = options.expectReplies ?? 0;
    if (!Number.isInteger(expect) || expect < 0) {
      return Promise.reject(new CarrotError('invalid-argument', `expectReplies must be a non-negative integer, got ${expect}`));
    }
    const data = bytes.slice();
    return this.enqueue(() => {
      const ac = new AbortController();
      let writer: Promise<void> = Promise.resolve();
      const result = this.exchange<Uint8Array[]>(options.timeoutMs ?? this.replyTimeoutMs, options.signal, 'raw send', (finish, isSettled) => {
        const replies: Uint8Array[] = [];
        let written = false;
        this.rawReplies = true;
        this.consumer = (reply) => {
          replies.push(reply);
          if (written && replies.length >= expect) finish({ ok: true, value: replies });
        };
        writer = this.writeBytes(data, isSettled, ac.signal)
          .then(() => {
            written = true;
            if (replies.length >= expect) finish({ ok: true, value: replies });
          })
          .catch((err: unknown) => finish({ ok: false, error: asCarrot(err, 'transport', 'raw write failed') }));
      });
      const stop = (): void => {
        this.rawReplies = false;
        ac.abort();
      };
      result.then(stop, stop);
      return { result, drained: Promise.allSettled([result, writer]) };
    });
  }

  private dispatch(data: Uint8Array): void {
    const event = parsePush(data);
    if (event) {
      for (const cb of [...this.eventListeners]) cb(event);
      this.pushHandler?.(event);
      if (!this.rawReplies) return;
    }
    this.consumer?.(data);
  }

  /** Writes `bytes` in chunks: 20 bytes by default, or credit-paced larger chunks in fast-write mode. */
  private async writeBytes(bytes: Uint8Array, isSettled: () => boolean, signal: AbortSignal): Promise<void> {
    const flow = this.fastWrite ? this.transport.flow : undefined;
    let offset = 0;
    while (offset < bytes.length) {
      if (isSettled()) return;
      let size = this.chunkSize;
      if (flow?.known) {
        await flow.take(this.creditTimeoutMs, signal);
        if (isSettled()) return;
        const max = flow.maxPayload;
        if (max !== undefined && max >= CHUNK) size = Math.min(max, FAST_CHUNK_CAP);
      }
      await this.transport.write(bytes.subarray(offset, offset + size));
      offset += size;
    }
  }

  /** Sends one read-only query and parses its reply. */
  query<K extends QueryName>(name: K, options: QueryOptions = {}): Promise<QueryResult<K>> {
    return this.enqueue(() => this.runQuery(name, options));
  }

  /** Runs model, firmware, serial, battery and status queries back to back as one queued operation. */
  info(options: QueryOptions = {}): Promise<PrinterInfo> {
    return this.enqueue(() => {
      const result = (async (): Promise<PrinterInfo> => ({
        model: await this.runQuery('model', options).result,
        firmware: await this.runQuery('firmware', options).result,
        serial: await this.runQuery('serial', options).result,
        battery: await this.runQuery('battery', options).result,
        status: await this.runQuery('status', options).result,
      }))();
      return { result, drained: result };
    });
  }

  /** Saves the default density in the printer (persists across power cycles). Resolves on the printer's OK. */
  setDensity(density: Density, options: QueryOptions = {}): Promise<void> {
    return this.runCommandOnce(() => densityCommand(density), 'set density', options);
  }

  /** Saves the auto power-off delay in minutes (0 to 65535). Persists. Verify with `query('autoOff')`. */
  setAutoOff(minutes: number, options: QueryOptions = {}): Promise<void> {
    return this.runCommandOnce(() => autoOffCommand(minutes), 'set auto-off', options);
  }

  /** Reads the saved auto power-off delay in minutes. 0 means never. */
  getAutoOff(options: QueryOptions = {}): Promise<number> {
    return this.query('autoOff', options);
  }

  private runCommandOnce(build: () => Uint8Array, what: string, options: QueryOptions): Promise<void> {
    let bytes: Uint8Array;
    try {
      bytes = build();
    } catch (err) {
      return Promise.reject(err);
    }
    return this.enqueue(() => {
      const result = this.exchange<void>(options.timeoutMs ?? this.replyTimeoutMs, options.signal, what, (finish) => {
        this.consumer = (data) => {
          if (classifyReply(data) === 'ok') finish({ ok: true, value: undefined });
        };
        this.transport.write(bytes).catch((err: unknown) => {
          finish({ ok: false, error: asCarrot(err, 'transport', `${what} failed`) });
        });
      });
      return { result, drained: result };
    });
  }

  /** Resolves after the printer acknowledges the density command and the end of the job. */
  printBitmap(bitmap: Bitmap1bpp, options: PrintOptions = {}): Promise<void> {
    const copies = options.copies ?? 1;
    let jobs: { first: Uint8Array; last: Uint8Array };
    try {
      if (!Number.isInteger(copies) || copies < 1) {
        throw new CarrotError('invalid-argument', `copies must be a positive integer, got ${copies}`);
      }
      const spec = { bitmap, density: options.density ?? 2, feedDots: options.feedDots ?? 64 };
      const first = buildJob(spec);
      jobs = { first, last: options.markLast ? buildJob({ ...spec, markLast: true }) : first };
    } catch (err) {
      return Promise.reject(err);
    }
    return this.enqueue(() => {
      const drains: Promise<unknown>[] = [];
      const result = (async (): Promise<void> => {
        if (options.checkStatus ?? true) await this.preflight(options);
        for (let i = 1; i <= copies; i++) {
          if (options.signal?.aborted) throw new CarrotError('aborted', 'print job aborted', { cause: options.signal.reason });
          if (i > 1) await delay(options.copyGapMs ?? 1500);
          const op = this.runJob(i === copies ? jobs.last : jobs.first, options);
          drains.push(op.drained);
          await op.result;
        }
      })();
      const drained = result.then(() => undefined, () => undefined).then(() => Promise.allSettled(drains));
      return { result, drained };
    });
  }

  /** `10 FF 40`, then throws `printer-error` for blocking flags. `printing` and `charging` do not block. */
  private async preflight(options: PrintOptions): Promise<void> {
    const status = await this.runQuery('status', options.signal ? { signal: options.signal } : {}).result;
    if (status.kind === 'ok') return;
    const flags = status.flags.filter((f) => f !== 'printing' && f !== 'charging');
    if (flags.length > 0) throw printerError(flags, `status ${hex(Uint8Array.of(status.code))}`);
  }

  printImage(image: RgbaImage | GrayImage, options: PrintOptions & BitmapOptions = {}): Promise<void> {
    let bitmap: Bitmap1bpp;
    try {
      bitmap = toBitmap(image, options);
    } catch (err) {
      return Promise.reject(err);
    }
    return this.printBitmap(bitmap, options);
  }

  /** Waits for queued operations, then closes the transport. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.tail;
    this.unsubscribe();
    await this.transport.close();
  }

  private enqueue<T>(start: () => Operation<T>): Promise<T> {
    if (this.closed) return Promise.reject(new CarrotError('transport', 'printer is closed'));
    const turn = this.tail.then(start);
    this.tail = turn.then((op) => op.drained, () => undefined).catch(() => undefined);
    return turn.then((op) => op.result);
  }

  private runQuery<K extends QueryName>(name: K, options: QueryOptions): Operation<QueryResult<K>> {
    const spec = QUERIES[name];
    const result = this.exchange<QueryResult<K>>(options.timeoutMs ?? this.replyTimeoutMs, options.signal, `${name} query`, (finish) => {
      const need = (spec as { replies?: number }).replies ?? 1;
      let collected: Uint8Array = new Uint8Array(0);
      let got = 0;
      this.consumer = (data) => {
        collected = concat([collected, data]);
        if (++got < need) return;
        try {
          finish({ ok: true, value: spec.parse(collected) as QueryResult<K> });
        } catch (err) {
          finish({ ok: false, error: asCarrot(err, 'bad-reply', `bad ${name} reply ${hex(collected)}`) });
        }
      };
      this.transport.write(spec.bytes).catch((err: unknown) => {
        finish({ ok: false, error: asCarrot(err, 'transport', `writing ${name} query failed`) });
      });
    });
    return { result, drained: result };
  }

  private runJob(job: Uint8Array, options: PrintOptions): Operation<void> {
    let writer: Promise<void> = Promise.resolve();
    const ac = new AbortController();
    const result = this.exchange<void>(options.timeoutMs ?? this.jobTimeoutMs, options.signal, 'print job', (finish, isSettled) => {
      let oks = 0;
      let sent = false;
      this.pushHandler = (event) => {
        if (!event.active) return;
        finish({ ok: false, error: printerError([event.kind], hex(event.raw)) });
      };
      this.consumer = (data) => {
        if (classifyReply(data) !== 'ok') return;
        oks++;
        if (sent && oks >= OK_REPLIES_PER_JOB) finish({ ok: true, value: undefined });
      };
      writer = (async () => {
        await this.writeBytes(job, isSettled, ac.signal);
        if (isSettled()) return;
        sent = true;
        if (oks >= OK_REPLIES_PER_JOB) finish({ ok: true, value: undefined });
      })().catch((err: unknown) => {
        finish({ ok: false, error: asCarrot(err, 'transport', 'writing print job failed') });
      });
    });
    const stop = (): void => ac.abort();
    result.then(stop, stop);
    return { result, drained: Promise.allSettled([result, writer]) };
  }

  /** Arms timeout and abort handling around `begin`, and clears the reply consumer when settled. */
  private exchange<T>(
    timeoutMs: number,
    signal: AbortSignal | undefined,
    what: string,
    begin: (finish: (outcome: Outcome<T>) => void, isSettled: () => boolean) => void,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (outcome: Outcome<T>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.consumer = null;
        this.pushHandler = null;
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.error);
      };
      const onAbort = (): void => {
        finish({ ok: false, error: new CarrotError('aborted', `${what} aborted`, { cause: signal?.reason }) });
      };
      const timer = setTimeout(() => {
        finish({ ok: false, error: new CarrotError('timeout', `${what} timed out after ${timeoutMs} ms`) });
      }, timeoutMs);
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      begin(finish, () => settled);
    });
  }
}

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CarrotError };

function printerError(flags: readonly (StatusFlag | PrinterEvent['kind'])[], detail: string): CarrotError {
  const hint = flags.includes('paper-out') ? '; the P1 also reports paper-out when the cover is open' : '';
  return new CarrotError('printer-error', `printer error: ${flags.join(', ')} (${detail}${hint})`, { cause: { flags, detail } });
}

function asCarrot(err: unknown, code: 'transport' | 'bad-reply', message: string): CarrotError {
  return err instanceof CarrotError ? err : new CarrotError(code, message, { cause: err });
}

function positive(value: number, name: string): number {
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new CarrotError('invalid-argument', `${name} must be a positive number, got ${value}`);
  }
  return value;
}
