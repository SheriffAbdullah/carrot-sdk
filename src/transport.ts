import { CarrotError } from './errors.js';

/**
 * The byte pipe between `Printer` and a radio. Implementations own BLE specifics:
 * picking characteristics, subscribing to FF01 for replies, and pacing inside `write()`.
 */
export interface Transport {
  /** Sends one chunk of at most `maxChunk` bytes (default 20). Resolves when the next chunk may be sent. */
  write(chunk: Uint8Array): Promise<void>;
  /** Subscribes to printer replies (FF01 notifications only). Returns an unsubscribe function. */
  onReply(cb: (data: Uint8Array) => void): () => void;
  close(): Promise<void>;
  readonly maxChunk?: number;
  /** Optional: raw FF03 notifications (credits `01 n`, max payload `02 lo hi`). */
  onFlow?(cb: (data: Uint8Array) => void): () => void;
  /** Optional: FF03 state tracked since connect, so nothing sent before a `Printer` existed is lost. */
  readonly flow?: FlowControl;
  /** Optional: allow `write()` to accept up to `FAST_CHUNK_CAP` bytes instead of 20. */
  enableLargeWrites?(enabled: boolean): void;
}

/** Tracks the printer's FF03 flow-control notifications. */
export class FlowControl {
  credits = 0;
  /** Advertised max payload, if a `02 lo hi` notification arrived. */
  maxPayload: number | undefined;
  /** True once any credit or payload notification arrived. */
  known = false;
  private waiters: Array<() => void> = [];

  feed(data: Uint8Array): void {
    let i = 0;
    while (i < data.length) {
      if (data[i] === 0x01 && i + 1 < data.length) {
        this.credits += data[i + 1] as number;
        this.known = true;
        i += 2;
      } else if (data[i] === 0x02 && i + 2 < data.length) {
        this.maxPayload = (data[i + 1] as number) | ((data[i + 2] as number) << 8);
        this.known = true;
        i += 3;
      } else {
        i++;
      }
    }
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w();
  }

  /** Waits for one write credit and consumes it. Rejects on timeout or abort. */
  async take(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (this.credits > 0) {
        this.credits--;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const done = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = (): void => {
          clearTimeout(timer);
          this.waiters = this.waiters.filter((w) => w !== done);
          reject(new CarrotError('aborted', 'waiting for write credit aborted'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          this.waiters = this.waiters.filter((w) => w !== done);
          reject(new CarrotError('timeout', `no write credit from printer within ${timeoutMs} ms`));
        }, timeoutMs);
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        this.waiters.push(done);
      });
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs async tasks one at a time in call order. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export class ReplyListeners {
  private readonly listeners = new Set<(data: Uint8Array) => void>();

  add(cb: (data: Uint8Array) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  emit(data: Uint8Array): void {
    for (const cb of [...this.listeners]) cb(data);
  }

  clear(): void {
    this.listeners.clear();
  }
}
