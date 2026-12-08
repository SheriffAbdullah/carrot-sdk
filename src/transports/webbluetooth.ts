import { CarrotError } from '../errors.js';
import { ACK_CHAR_SHORT, CHUNK, FAST_CHUNK_CAP, NAME_PREFIX, REPLY_CHAR_SHORT, SERVICE_SHORT, WRITE_CHAR_SHORT } from '../protocol.js';
import { FlowControl, ReplyListeners, SerialQueue, delay, type Transport } from '../transport.js';

// The subset of the Web Bluetooth API used here, declared locally so this compiles without the DOM lib.

export interface BluetoothCharacteristicLike {
  readonly value?: DataView | null | undefined;
  startNotifications(): Promise<unknown>;
  writeValueWithoutResponse(value: Uint8Array): Promise<void>;
  addEventListener(type: 'characteristicvaluechanged', listener: () => void): void;
  removeEventListener(type: 'characteristicvaluechanged', listener: () => void): void;
}

export interface BluetoothServiceLike {
  getCharacteristic(characteristic: number | string): Promise<BluetoothCharacteristicLike>;
}

export interface BluetoothGattServerLike {
  readonly connected: boolean;
  connect(): Promise<BluetoothGattServerLike>;
  disconnect(): void;
  getPrimaryService(service: number | string): Promise<BluetoothServiceLike>;
}

export interface BluetoothDeviceLike {
  readonly name?: string | undefined;
  readonly gatt?: BluetoothGattServerLike | undefined;
}

export interface BluetoothLike {
  requestDevice(options: {
    filters: { namePrefix: string }[];
    optionalServices: number[];
  }): Promise<BluetoothDeviceLike>;
}

export interface WebBluetoothOptions {
  /** Pause after each write. Default 12 ms, which the printer is verified to keep up with. */
  readonly interWriteMs?: number;
}

export interface RequestOptions extends WebBluetoothOptions {
  /** Defaults to `navigator.bluetooth`. Pass a polyfill's object in Node. */
  readonly bluetooth?: BluetoothLike;
}

export class WebBluetoothTransport implements Transport {
  readonly maxChunk = CHUNK;
  readonly device: BluetoothDeviceLike;
  private readonly server: BluetoothGattServerLike;
  private readonly writeChar: BluetoothCharacteristicLike;
  private readonly replyChar: BluetoothCharacteristicLike;
  private readonly onValue: () => void;
  private readonly listeners = new ReplyListeners();
  readonly flow = new FlowControl();
  private readonly flowListeners = new ReplyListeners();
  private ackChar: BluetoothCharacteristicLike | undefined;
  private readonly onAckValue: () => void;
  private writeLimit = CHUNK;
  private readonly queue = new SerialQueue();
  private readonly interWriteMs: number;

  private constructor(
    device: BluetoothDeviceLike,
    server: BluetoothGattServerLike,
    writeChar: BluetoothCharacteristicLike,
    replyChar: BluetoothCharacteristicLike,
    interWriteMs: number,
  ) {
    this.device = device;
    this.server = server;
    this.writeChar = writeChar;
    this.replyChar = replyChar;
    this.interWriteMs = interWriteMs;
    this.onValue = () => {
      const view = replyChar.value;
      if (view) this.listeners.emit(new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)));
    };
    replyChar.addEventListener('characteristicvaluechanged', this.onValue);
    this.onAckValue = () => {
      const view = this.ackChar?.value;
      if (!view) return;
      const bytes = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
      this.flow.feed(bytes);
      this.flowListeners.emit(bytes);
    };
  }

  /** Shows the browser's device chooser filtered to `PPP1_` names. Must run from a user gesture in browsers. */
  static async request(options: RequestOptions = {}): Promise<WebBluetoothTransport> {
    const bluetooth = options.bluetooth ?? defaultBluetooth();
    let device: BluetoothDeviceLike;
    try {
      device = await bluetooth.requestDevice({
        filters: [{ namePrefix: NAME_PREFIX }],
        optionalServices: [SERVICE_SHORT],
      });
    } catch (err) {
      throw new CarrotError('not-found', 'no printer selected', { cause: err });
    }
    return WebBluetoothTransport.fromDevice(device, options);
  }

  static async fromDevice(device: BluetoothDeviceLike, options: WebBluetoothOptions = {}): Promise<WebBluetoothTransport> {
    if (!device.gatt) throw new CarrotError('transport', 'device has no GATT server');
    try {
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE_SHORT);
      const writeChar = await service.getCharacteristic(WRITE_CHAR_SHORT);
      const replyChar = await service.getCharacteristic(REPLY_CHAR_SHORT);
      const transport = new WebBluetoothTransport(device, server, writeChar, replyChar, options.interWriteMs ?? 12);
      await replyChar.startNotifications();
      // FF03 carries write credits (`01 n`) and the max payload (`02 lo hi`).
      await service
        .getCharacteristic(ACK_CHAR_SHORT)
        .then(async (ack) => {
          transport.ackChar = ack;
          ack.addEventListener('characteristicvaluechanged', transport.onAckValue);
          await ack.startNotifications();
        })
        .catch(() => undefined);
      return transport;
    } catch (err) {
      if (device.gatt.connected) device.gatt.disconnect();
      throw err instanceof CarrotError ? err : new CarrotError('transport', 'GATT setup failed', { cause: err });
    }
  }

  write(chunk: Uint8Array): Promise<void> {
    if (chunk.length > this.writeLimit) {
      return Promise.reject(new CarrotError('invalid-argument', `chunk of ${chunk.length} bytes exceeds ${this.writeLimit}`));
    }
    return this.queue.run(async () => {
      try {
        await this.writeChar.writeValueWithoutResponse(chunk);
      } catch (err) {
        throw new CarrotError('transport', 'GATT write failed', { cause: err });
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
    this.replyChar.removeEventListener('characteristicvaluechanged', this.onValue);
    this.ackChar?.removeEventListener('characteristicvaluechanged', this.onAckValue);
    this.listeners.clear();
    this.flowListeners.clear();
    if (this.server.connected) this.server.disconnect();
  }
}

function defaultBluetooth(): BluetoothLike {
  const nav: unknown = Reflect.get(globalThis, 'navigator');
  const bluetooth: unknown = typeof nav === 'object' && nav !== null ? Reflect.get(nav, 'bluetooth') : undefined;
  if (isBluetooth(bluetooth)) return bluetooth;
  throw new CarrotError('not-found', 'Web Bluetooth is not available; pass options.bluetooth');
}

function isBluetooth(value: unknown): value is BluetoothLike {
  return typeof value === 'object' && value !== null && 'requestDevice' in value && typeof value.requestDevice === 'function';
}
