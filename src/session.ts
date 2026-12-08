import { CarrotError } from './errors.js';
import { Printer, type PrinterOptions } from './printer.js';
import type { Transport } from './transport.js';

export interface IdleSessionOptions {
  /** Opens a fresh transport. Called again after each idle disconnect. */
  open: () => Promise<Transport>;
  /** Closes the link after this many milliseconds without work. Default 60000. */
  idleMs?: number;
  printer?: PrinterOptions;
}

/**
 * Keeps the BLE link only while work is happening. `run()` opens the link if needed, runs your function,
 * and starts the idle timer. When the timer ends, the link closes. The next `run()` opens it again.
 * Use it for a printer that stays powered but is used rarely.
 */
export class IdleSession {
  private readonly open: () => Promise<Transport>;
  private readonly idleMs: number;
  private readonly printerOptions: PrinterOptions;
  private printer: Printer | null = null;
  private opening: Promise<Printer> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = 0;
  private closed = false;

  constructor(options: IdleSessionOptions) {
    const idleMs = options.idleMs ?? 60_000;
    if (!Number.isFinite(idleMs) || idleMs < 0) {
      throw new CarrotError('invalid-argument', `idleMs must be 0 or more, got ${idleMs}`);
    }
    this.open = options.open;
    this.idleMs = idleMs;
    this.printerOptions = options.printer ?? {};
  }

  /** True while a link is open. */
  get connected(): boolean {
    return this.printer !== null;
  }

  async run<T>(work: (printer: Printer) => Promise<T>): Promise<T> {
    if (this.closed) throw new CarrotError('transport', 'session is closed');
    this.cancelTimer();
    this.active++;
    try {
      return await work(await this.ensure());
    } finally {
      this.active--;
      if (this.active === 0) this.startTimer();
    }
  }

  /** Closes the link now and rejects later `run()` calls. */
  async close(): Promise<void> {
    this.closed = true;
    this.cancelTimer();
    await this.drop();
  }

  private async ensure(): Promise<Printer> {
    if (this.printer) return this.printer;
    this.opening ??= this.open().then(
      (transport) => {
        this.printer = new Printer(transport, this.printerOptions);
        this.opening = null;
        return this.printer;
      },
      (err: unknown) => {
        this.opening = null;
        throw err;
      },
    );
    return this.opening;
  }

  private async drop(): Promise<void> {
    const printer = this.printer;
    this.printer = null;
    if (printer) await printer.close();
  }

  private startTimer(): void {
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.active === 0) void this.drop().catch(() => undefined);
    }, this.idleMs);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
