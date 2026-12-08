import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Printer, hex, isCarrotError } from '../src/index.js';
import { NobleTransport, type NobleCharacteristicLike, type NobleLike, type NoblePeripheralLike } from '../src/transports/noble.js';
import {
  WebBluetoothTransport,
  type BluetoothCharacteristicLike,
  type BluetoothDeviceLike,
  type BluetoothGattServerLike,
} from '../src/transports/webbluetooth.js';

function fakeGattChar(onWrite: (bytes: Uint8Array, self: FakeGattChar) => void = () => {}): FakeGattChar {
  return new FakeGattChar(onWrite);
}

class FakeGattChar implements BluetoothCharacteristicLike {
  value: DataView | null = null;
  notifying = false;
  private listener: (() => void) | null = null;
  constructor(private readonly onWrite: (bytes: Uint8Array, self: FakeGattChar) => void) {}
  async startNotifications(): Promise<unknown> {
    this.notifying = true;
    return this;
  }
  async writeValueWithoutResponse(value: Uint8Array): Promise<void> {
    this.onWrite(value.slice(), this);
  }
  addEventListener(_type: 'characteristicvaluechanged', listener: () => void): void {
    this.listener = listener;
  }
  removeEventListener(): void {
    this.listener = null;
  }
  notify(bytes: readonly number[]): void {
    this.value = new DataView(Uint8Array.from(bytes).buffer);
    this.listener?.();
  }
}

test('WebBluetoothTransport subscribes FF01, forwards only FF01 replies, and paces 20-byte writes', async () => {
  const writes: string[] = [];
  const ff01 = fakeGattChar();
  const ff03 = fakeGattChar();
  const ff02 = fakeGattChar((bytes) => {
    writes.push(hex(bytes));
    ff03.notify([0x01, 0x01]);
    if (hex(bytes) === '10 ff 40') setTimeout(() => ff01.notify([0x00]), 0);
  });
  const chars = new Map<number | string, FakeGattChar>([[0xff01, ff01], [0xff02, ff02], [0xff03, ff03]]);
  const requested: unknown[] = [];
  let connected = false;
  const server: BluetoothGattServerLike = {
    get connected() {
      return connected;
    },
    async connect() {
      connected = true;
      return server;
    },
    disconnect() {
      connected = false;
    },
    async getPrimaryService(uuid) {
      assert.equal(uuid, 0xff00);
      return {
        async getCharacteristic(c) {
          const ch = chars.get(c);
          if (!ch) throw new Error(`no char ${String(c)}`);
          return ch;
        },
      };
    },
  };
  const device: BluetoothDeviceLike = { name: 'PPP1_AAAA_BLE', gatt: server };
  const transport = await WebBluetoothTransport.request({
    bluetooth: {
      async requestDevice(options) {
        requested.push(options);
        return device;
      },
    },
    interWriteMs: 1,
  });

  assert.deepEqual(requested, [{ filters: [{ namePrefix: 'PPP1_' }], optionalServices: [0xff00] }]);
  assert.equal(ff01.notifying, true);

  const printer = new Printer(transport, { replyTimeoutMs: 200 });
  assert.deepEqual(await printer.query('status'), { kind: 'ok' });
  assert.deepEqual(writes, ['10 ff 40']);

  await assert.rejects(transport.write(new Uint8Array(21)), (e) => isCarrotError(e, 'invalid-argument'));
  await printer.close();
  assert.equal(connected, false);
});

test('NobleTransport.scan picks the PPP1_ peripheral, subscribes ff01 and writes without response', async () => {
  const writes: { hex: string; withoutResponse: boolean }[] = [];
  const dataListeners = new Map<string, (data: Uint8Array, isNotification: boolean) => void>();
  const subscribed: string[] = [];
  const char = (uuid: string): NobleCharacteristicLike => ({
    uuid,
    async subscribeAsync() {
      subscribed.push(uuid);
    },
    async writeAsync(data, withoutResponse) {
      writes.push({ hex: hex(data), withoutResponse });
      setTimeout(() => dataListeners.get('ff01')?.(Uint8Array.of(0x00, 0x64), true), 0);
    },
    on(_event, listener) {
      dataListeners.set(uuid, listener);
    },
    removeListener() {
      dataListeners.delete(uuid);
    },
  });
  let disconnected = false;
  const peripheral = (localName: string): NoblePeripheralLike => ({
    advertisement: { localName },
    async connectAsync() {},
    async disconnectAsync() {
      disconnected = true;
    },
    async discoverSomeServicesAndCharacteristicsAsync(services, characteristics) {
      assert.deepEqual(services, ['ff00']);
      assert.deepEqual(characteristics, ['ff01', 'ff02', 'ff03']);
      return { characteristics: [char('ff01'), char('ff02'), char('ff03')] };
    },
  });
  let onDiscover: ((p: NoblePeripheralLike) => void) | null = null;
  const noble: NobleLike = {
    state: 'poweredOn',
    on(event: 'stateChange' | 'discover', listener: never) {
      if (event === 'discover') onDiscover = listener;
    },
    removeListener() {},
    async startScanningAsync() {
      setTimeout(() => {
        onDiscover?.(peripheral('SomethingElse'));
        onDiscover?.(peripheral('PPP1_AAAA_BLE'));
      }, 0);
    },
    async stopScanningAsync() {},
  };

  const transport = await NobleTransport.scan({ noble, timeoutMs: 500, interWriteMs: 1 });
  assert.equal(transport.peripheral.advertisement.localName, 'PPP1_AAAA_BLE');
  assert.deepEqual(subscribed, ['ff01', 'ff03']);

  const printer = new Printer(transport, { replyTimeoutMs: 200 });
  assert.equal(await printer.query('battery'), 100);
  assert.deepEqual(writes, [{ hex: '10 ff 50 f1', withoutResponse: true }]);
  await printer.close();
  assert.equal(disconnected, true);
});

const nobleInstalled = ((): boolean => {
  try {
    import.meta.resolve('@abandonware/noble');
    return true;
  } catch {
    return false;
  }
})();

test('NobleTransport.scan without @abandonware/noble installed fails with not-found', { skip: nobleInstalled && 'noble is installed here; loading it opens the radio' }, async () => {
  await assert.rejects(NobleTransport.scan({ timeoutMs: 10 }), (e) => isCarrotError(e, 'not-found'));
});

test('NobleTransport surfaces FF03 data, tracks credits/max payload, and allows 200-byte writes only when enabled', async () => {
  const listeners = new Map<string, (data: Uint8Array, isNotification: boolean) => void>();
  const writes: number[] = [];
  const char = (uuid: string): NobleCharacteristicLike => ({
    uuid,
    async subscribeAsync() {
      // The printer sends these right after subscribe, before any Printer exists.
      if (uuid === 'ff03') {
        listeners.get('ff03')?.(Uint8Array.of(0x01, 0x05), true);
        listeners.get('ff03')?.(Uint8Array.of(0x02, 0xc8, 0x00), true);
      }
    },
    async writeAsync(data) {
      writes.push(data.length);
    },
    on(_e, l) {
      listeners.set(uuid, l);
    },
    removeListener() {
      listeners.delete(uuid);
    },
  });
  const peripheral: NoblePeripheralLike = {
    advertisement: { localName: 'PPP1_X' },
    async connectAsync() {},
    async disconnectAsync() {},
    async discoverSomeServicesAndCharacteristicsAsync() {
      return { characteristics: [char('ff01'), char('ff02'), char('ff03')] };
    },
  };
  const transport = await NobleTransport.fromPeripheral(peripheral, { interWriteMs: 0 });
  assert.equal(transport.flow.credits, 5);
  assert.equal(transport.flow.maxPayload, 200);
  const seen: string[] = [];
  transport.onFlow((d) => seen.push(hex(d)));
  listeners.get('ff03')?.(Uint8Array.of(0x01, 0x01), true);
  assert.deepEqual(seen, ['01 01']);
  assert.equal(transport.flow.credits, 6);

  await assert.rejects(transport.write(new Uint8Array(200)), (e) => isCarrotError(e, 'invalid-argument'));
  const printer = new Printer(transport, { fastWrite: true });
  await transport.write(new Uint8Array(200));
  assert.deepEqual(writes, [200]);
  await assert.rejects(transport.write(new Uint8Array(201)), (e) => isCarrotError(e, 'invalid-argument'));
  await printer.close();
});

test('WebBluetoothTransport surfaces FF03 data and credit state', async () => {
  const ff01 = fakeGattChar();
  const ff02 = fakeGattChar();
  const ff03 = fakeGattChar();
  const chars = new Map<number | string, FakeGattChar>([[0xff01, ff01], [0xff02, ff02], [0xff03, ff03]]);
  const server: BluetoothGattServerLike = {
    connected: true,
    async connect() {
      return server;
    },
    disconnect() {},
    async getPrimaryService() {
      return {
        async getCharacteristic(c) {
          return chars.get(c) as FakeGattChar;
        },
      };
    },
  };
  const transport = await WebBluetoothTransport.fromDevice({ gatt: server }, { interWriteMs: 0 });
  const seen: string[] = [];
  transport.onFlow((d) => seen.push(hex(d)));
  ff03.notify([0x02, 0xc8, 0x00]);
  ff03.notify([0x01, 0x03]);
  assert.deepEqual(seen, ['02 c8 00', '01 03']);
  assert.equal(transport.flow.maxPayload, 200);
  assert.equal(transport.flow.credits, 3);
  transport.enableLargeWrites(true);
  await transport.write(new Uint8Array(200));
  await assert.rejects(transport.write(new Uint8Array(201)), (e) => isCarrotError(e, 'invalid-argument'));
  await transport.close();
});
