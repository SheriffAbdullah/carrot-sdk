# Reference

## Printer

`new Printer(transport, options?)`

| Option | Default | Meaning |
|---|---|---|
| `replyTimeoutMs` | 3000 | Reply timeout for queries. |
| `jobTimeoutMs` | 120000 | Job timeout for prints. |
| `fastWrite` | `false` | Write up to 200 bytes per write, and obey the printer flow control. |
| `creditTimeoutMs` | 30000 | Wait time for a write credit in `fastWrite` mode. |

| Method | Returns | Notes |
|---|---|---|
| `info()` | `PrinterInfo` | Model, firmware, serial number, battery, status. |
| `query(name)` | See below | Read-only query. |
| `printBitmap(bitmap, options?)` | `Promise<void>` | Print a 1-bit bitmap. |
| `printImage(image, options?)` | `Promise<void>` | Convert an RGBA or gray image, then print it. |
| `setDensity(0 \| 1 \| 2)` | `Promise<void>` | Saved in the printer. |
| `setAutoOff(minutes)` | `Promise<void>` | Saved in the printer. 0 means never. |
| `getAutoOff()` | `Promise<number>` | Reads the saved delay in minutes. |
| `sendRaw(bytes, options?)` | `Promise<Uint8Array[]>` | Send bytes and collect replies. |
| `onEvent(cb)` | Unsubscribe function | Receives asynchronous printer events. |
| `close()` | `Promise<void>` | Disconnect. |

The printer runs one operation at a time. The SDK queues calls in order.

### Query names

| Name | Result |
|---|---|
| `model`, `firmware`, `serial` | String. |
| `battery` | Percent. |
| `status` | `{ kind: 'ok' }` or `{ kind: 'error', code, flags }`. |
| `details` | `{ bleName, mac, bootVersion, firmware, serial, battery }`. |
| `deviceInfo` | Hardware version, classic Bluetooth address and name, print head id. |
| `health` | `{ printing, coverOpen, paperOut, battery, tm }`. |
| `density` | Saved density. |
| `autoOff` | Saved auto power-off, in minutes. |

### Print options

| Option | Default | Meaning |
|---|---|---|
| `density` | printer setting | 0, 1, or 2. |
| `feedDots` | SDK default | Blank dots fed after the print. |
| `copies` | 1 | Number of jobs. |
| `copyGapMs` | 1500 | Pause between copies. |
| `checkStatus` | `true` | Read the status first. Throw `printer-error` if paper is out, the cover is open, the head is hot, or the battery is low. |
| `markLast` | `false` | Send the vendor end-of-stack marker on the last copy. |
| `timeoutMs` | `jobTimeoutMs` | Job timeout. |
| `signal` | none | An `AbortSignal`. |

`printImage` also accepts every `BitmapOptions` field.

## Images

`toBitmap(image, options)` converts an `RgbaImage` or `GrayImage` to a bitmap that is 384 dots wide.

| Option | Meaning |
|---|---|
| `dither` | `floyd-steinberg`, `atkinson`, `bayer`, `adaptive`, `threshold`, or `vendor`. |
| `gamma` | Output equals input to the power 1/gamma. A value below 1 darkens. |
| `autoGamma` | `true`, `'vendor'`, or `false`. |
| `brightness`, `contrast`, `sharpen`, `invert`, `mirror`, `rotate` | Image adjustments. |
| `fit`, `scale`, `align`, `crop` | Placement. |
| `bayerSize` | 2, 4, or 8. |

Presets: `PHOTO_PRESET` and `PORTRAIT_PRESET`.

## IdleSession

`new IdleSession({ open, idleMs?, printer? })` keeps the BLE link open only while work runs.

| Member | Description |
|---|---|
| `open` | Function that returns a new `Transport`. Called again after each idle disconnect. |
| `idleMs` | Milliseconds without work before the link closes. Default 60000. |
| `run(work)` | Opens the link if needed, calls `work(printer)`, and starts the idle timer. |
| `connected` | `true` while a link is open. |
| `close()` | Closes the link now. Later `run()` calls fail. |

## Bitmap tools

| Function | Purpose |
|---|---|
| `blankBitmap`, `concatBitmaps`, `padBitmap`, `splitBitmap` | Build and cut bitmaps. |
| `cropBitmap`, `alignBitmap`, `scaleBitmap`, `gridBitmap`, `rotateBitmap` | Place and turn bitmaps. |
| `textBitmap`, `bannerBitmaps` | Text. |
| `shapeBitmap`, `tableBitmap`, `lineBoldBitmap` | Drawing. |
| `qrBitmap`, `dataMatrixBitmap` | 2D codes. |
| `code128Bitmap`, `code39Bitmap`, `code93Bitmap`, `itfBitmap`, `codabarBitmap`, `ean13Bitmap`, `ean8Bitmap`, `upcaBitmap`, `upceBitmap` | 1D barcodes. |

A `Bitmap1bpp` has `rows` and `data`. Each row is 48 bytes. The leftmost dot is the most significant bit. A set bit prints black.

## Transport

```ts
interface Transport {
  readonly maxChunk: number;
  write(chunk: Uint8Array): Promise<void>;
  onReply(cb: (data: Uint8Array) => void): () => void;
  close(): Promise<void>;
}
```

Included: `NobleTransport` (`carrot-sdk/noble`) and `WebBluetoothTransport` (`carrot-sdk/webbluetooth`). `MockTransport` is in `carrot-sdk/testing`.

## Profile

`P1_PROFILE` holds the constants of the P1. `profileForModel(type)` returns the profile for a type string.
