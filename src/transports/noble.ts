import { CarrotError } from '../errors.js';
import { CHUNK, FAST_CHUNK_CAP, NAME_PREFIX } from '../protocol.js';
import { FlowControl, ReplyListeners, SerialQueue, delay, type Transport } from '../transport.js';

// The subset of @abandonware/noble used here. The package is an optional peer dependency, loaded at runtime.

export interface NobleCharacteristicLike {
  readonly uuid: string;
  subscribeAsync(): Promise<void>;
  writeAsync(data: Uint8Array, withoutResponse: boolean): Promise<void>;
  on(event: 'data', listener: (data: Uint8Array, isNotification: boolean) => void): unknown;
  removeListener(event: 'data', listener: (data: Uint8Array, isNotification: boolean) => void): unknown;
}

export interface NoblePeripheralLike {
  readonly advertisement: { readonly localName?: string | undefined };
  connectAsync(): Promise<void>;
  disconnectAsync(): Promise<void>;
  discoverSomeServicesAndCharacteristicsAsync(
    serviceUuids: string[],
    characteristicUuids: string[],
  ): Promise<{ characteristics: NobleCharacteristicLike[] }>;
}

export interface NobleLike {
  readonly state: string;
  on(event: 'stateChange', listener: (state: string) => void): unknown;
  on(event: 'discover', listener: (peripheral: NoblePeripheralLike) => void): unknown;
  removeListener(event: 'stateChange' | 'discover', listener: (arg: never) => void): unknown;
  startScanningAsync(serviceUuids: string[], allowDuplicates: boolean): Promise<void>;
  stopScanningAsync(): Promise<void>;
}

export interface NobleOptions {
  /** Pause after each write. Default 12 ms. */
  readonly interWriteMs?: number;
}

export interface ScanOptions extends NobleOptions {
  /** Default 15000 ms. */
  readonly timeoutMs?: number;
  readonly namePrefix?: string;
  /** Inject a noble instance instead of importing `@abandonware/noble`. */
  readonly noble?: NobleLike;
}

const NOBLE_MODULE = '@abandonware/noble';

/** Matches noble's short ("ff01") and long ("0000ff0100001000800000805f9b34fb") UUID forms. */
function isShortUuid(uuid: string, short: string): boolean {
  const u = uuid.toLowerCase().replace(/-/g, '');
  return u === short || u === `0000${short}00001000800000805f9b34fb`;
}

export class NobleTransport implements Transport {
  readonly maxChunk = CHUNK;
  readonly peripheral: NoblePeripheralLike;
  private readonly writeChar: NobleCharacteristicLike;
  private readonly replyChar: NobleCharacteristicLike;
  private readonly onData: (data: Uint8Array) => void;
  private readonly onAck: ((data: Uint8Array) => void) | undefined;
  private readonly ackChar: NobleCharacteristicLike | undefined;
  readonly flow = new FlowControl();
  private readonly flowListeners = new ReplyListeners();
  private writeLimit = CHUNK;
  private readonly listeners = new ReplyListeners();
  private readonly queue = new SerialQueue();
  private readonly interWriteMs: number;

  private constructor(
    peripheral: NoblePeripheralLike,
    writeChar: NobleCharacteristicLike,
    replyChar: NobleCharacteristicLike,
    interWriteMs: number,
    ackChar?: NobleCharacteristicLike,
  ) {
    this.peripheral = peripheral;
    this.writeChar = writeChar;
    this.replyChar = replyChar;
    this.interWriteMs = interWriteMs;
    this.onData = (data) => this.listeners.emit(Uint8Array.from(data));
    replyChar.on('data', this.onData);
    this.ackChar = ackChar;
    if (ackChar) {
      this.onAck = (data) => {
        const bytes = Uint8Array.from(data);
        this.flow.feed(bytes);
        this.flowListeners.emit(bytes);
      };
      ackChar.on('data', this.onAck);
    }
  }

  /** Scans for the first peripheral whose local name starts with `PPP1_` and connects to it. */
  static async scan(options: ScanOptions = {}): Promise<NobleTransport> {
    const noble = options.noble ?? (await loadNoble());
    const prefix = options.namePrefix ?? NAME_PREFIX;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const peripheral = await new Promise<NoblePeripheralLike>((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer);
        noble.removeListener('stateChange', onState);
        noble.removeListener('discover', onDiscover);
        noble.stopScanningAsync().catch(() => undefined);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new CarrotError('not-found', `no ${prefix}* printer found within ${timeoutMs} ms`));
      }, timeoutMs);
      const onDiscover = (p: NoblePeripheralLike): void => {
        if (!(p.advertisement.localName ?? '').startsWith(prefix)) return;
        cleanup();
        resolve(p);
      };
      const start = (): void => {
        noble.startScanningAsync([], false).catch((err: unknown) => {
          cleanup();
          reject(new CarrotError('transport', 'BLE scan failed', { cause: err }));
        });
      };
      const onState = (state: string): void => {
        if (state === 'poweredOn') start();
      };
      noble.on('discover', onDiscover);
      noble.on('stateChange', onState);
      if (noble.state === 'poweredOn') start();
    });
    return NobleTransport.fromPeripheral(peripheral, options);
  }

  static async fromPeripheral(peripheral: NoblePeripheralLike, options: NobleOptions = {}): Promise<NobleTransport> {
    try {
      await peripheral.connectAsync();
      const { characteristics } = await peripheral.discoverSomeServicesAndCharacteristicsAsync(['ff00'], ['ff01', 'ff02', 'ff03']);
      const find = (short: string): NobleCharacteristicLike | undefined => characteristics.find((c) => isShortUuid(c.uuid, short));
      const replyChar = find('ff01');
      const writeChar = find('ff02');
      if (!replyChar || !writeChar) throw new CarrotError('transport', 'printer is missing characteristic ff01 or ff02');
      const ackChar = find('ff03');
      const transport = new NobleTransport(peripheral, writeChar, replyChar, options.interWriteMs ?? 12, ackChar);
      await replyChar.subscribeAsync();
      // FF03 carries write credits (`01 n`) and the max payload (`02 lo hi`); the listener is attached before subscribing.
      await ackChar?.subscribeAsync().catch(() => undefined);
      return transport;
    } catch (err) {
      await peripheral.disconnectAsync().catch(() => undefined);
      throw err instanceof CarrotError ? err : new CarrotError('transport', 'BLE connect failed', { cause: err });
    }
  }

  write(chunk: Uint8Array): Promise<void> {
    if (chunk.length > this.writeLimit) {
      return Promise.reject(new CarrotError('invalid-argument', `chunk of ${chunk.length} bytes exceeds ${this.writeLimit}`));
    }
    return this.queue.run(async () => {
      try {
        // noble calls Buffer methods on the payload.
        await this.writeChar.writeAsync(Buffer.from(chunk), true);
      } catch (err) {
        throw new CarrotError('transport', 'BLE write failed', { cause: err });
      }
      await delay(this.interWriteMs);
    });
  }

  onReply(cb: (data: Uint8Array) => void): () => void {
    return this.listeners.add(cb);
  }

  onFlow(cb: (data: Uint8Array) => void): () => void {
    return this.flowListeners.add(cb);
  }

  enableLargeWrites(enabled: boolean): void {
    this.writeLimit = enabled ? FAST_CHUNK_CAP : CHUNK;
  }

  async close(): Promise<void> {
    this.replyChar.removeListener('data', this.onData);
    if (this.ackChar && this.onAck) this.ackChar.removeListener('data', this.onAck);
    this.listeners.clear();
    this.flowListeners.clear();
    await this.peripheral.disconnectAsync();
  }
}

async function loadNoble(): Promise<NobleLike> {
  let mod: unknown;
  try {
    mod = await import(NOBLE_MODULE);
  } catch (err) {
    throw new CarrotError('not-found', `${NOBLE_MODULE} is not installed; run: npm install ${NOBLE_MODULE}`, { cause: err });
  }
  const candidate: unknown = typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : mod;
  if (isNoble(candidate)) return candidate;
  throw new CarrotError('transport', `${NOBLE_MODULE} did not export a noble instance`);
}

function isNoble(value: unknown): value is NobleLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'startScanningAsync' in value &&
    typeof value.startScanningAsync === 'function' &&
    'on' in value &&
    typeof value.on === 'function'
  );
}
