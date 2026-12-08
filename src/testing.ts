import { concat } from './protocol.js';
import { ReplyListeners, type Transport } from './transport.js';

export interface MockTransportOptions {
  readonly maxChunk?: number;
  /** Called after each recorded write. Return replies to deliver asynchronously, in order. */
  readonly respond?: (chunk: Uint8Array, mock: MockTransport) => readonly Uint8Array[] | void;
}

/** In-memory transport: records every write and lets a test script replies. */
export class MockTransport implements Transport {
  readonly writes: Uint8Array[] = [];
  readonly maxChunk: number;
  closed = false;
  private readonly listeners = new ReplyListeners();
  private readonly respond: MockTransportOptions['respond'];

  constructor(options: MockTransportOptions = {}) {
    this.maxChunk = options.maxChunk ?? 20;
    this.respond = options.respond;
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('MockTransport is closed');
    this.writes.push(chunk.slice());
    const replies = this.respond?.(chunk, this) ?? [];
    for (const reply of replies) setTimeout(() => this.reply(reply), 0);
  }

  onReply(cb: (data: Uint8Array) => void): () => void {
    return this.listeners.add(cb);
  }

  reply(data: Uint8Array | readonly number[]): void {
    this.listeners.emit(Uint8Array.from(data));
  }

  /** Every byte written so far, in order. */
  written(): Uint8Array {
    return concat(this.writes);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
  }
}
