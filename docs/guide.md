# Guide

Each section is one task. All examples use a connected `printer`.

## Print text

```js
import { textBitmap } from 'carrot-sdk';

await printer.printBitmap(textBitmap('Line one\nLine two', { size: 3, bold: true, align: 'center' }));
```

The built-in font covers printable ASCII. For other characters, pass a `glyphs` source to `textBitmap`.

## Print a QR code or a barcode

```js
import { qrBitmap, code128Bitmap } from 'carrot-sdk';

await printer.printBitmap(qrBitmap('https://example.com', { ecLevel: 'M' }));
await printer.printBitmap(code128Bitmap('CARROT-1'));
```

Other symbologies: `ean13Bitmap`, `ean8Bitmap`, `upcaBitmap`, `upceBitmap`, `code39Bitmap`, `code93Bitmap`, `itfBitmap`, `codabarBitmap`, `dataMatrixBitmap`.

## Print a photo

Decode the file to RGBA pixels with any library. Then call `printImage`.

```js
import { PHOTO_PRESET } from 'carrot-sdk';

await printer.printImage({ width, height, data: rgba }, { ...PHOTO_PRESET, density: 2 });
```

To print a person on a white background, use `PORTRAIT_PRESET`. It prints darker than `PHOTO_PRESET`.

## Remove the background from a portrait

On macOS 14 or later, use `examples/portrait`. It cuts out the subject with the system Vision framework and prints the result.

## Print copies

```js
await printer.printBitmap(bitmap, { copies: 3 });
```

The SDK waits 1500 ms between copies. A shorter pause can make the printer ignore the next copy.

## Print a long image

A job can have at most 65535 rows. Split a taller bitmap first.

```js
import { splitBitmap } from 'carrot-sdk';

for (const page of splitBitmap(tall, 2000)) await printer.printBitmap(page);
```

## Combine items on one slip

```js
import { concatBitmaps, blankBitmap, textBitmap, qrBitmap } from 'carrot-sdk';

await printer.printBitmap(concatBitmaps([textBitmap('Scan me'), blankBitmap(10), qrBitmap('hello')]));
```

## Leave space below the print

The paper tears below the print head. Add blank rows and a feed so the tear does not cut into the print.

```js
await printer.printBitmap(concatBitmaps([bitmap, blankBitmap(40)]), { feedDots: 96 });
```

## Read and change settings

```js
await printer.query('health');   // { printing, coverOpen, paperOut, battery, tm }
await printer.setDensity(1);     // saved in the printer
await printer.setAutoOff(30);    // saved in the printer, in minutes. 0 means never.
await printer.getAutoOff();      // 30
```

## Close the link when idle

A connected printer uses battery even when it prints nothing. To release the link between jobs, use `IdleSession`.

```js
const session = new IdleSession({ open: () => NobleTransport.scan(), idleMs: 60_000 });
await session.run((printer) => printer.printBitmap(bitmap));
```

After 60 seconds without work, the session closes the link. The next `run()` opens it again.

## Handle errors

Every failure is a `CarrotError` with a `code`. Check it with `isCarrotError(err, code)`.

| Code | Cause |
|---|---|
| `printer-error` | The printer reports no paper, an open cover, overheating, or low battery. |
| `timeout` | The printer did not answer in time. |
| `aborted` | You aborted the call with an `AbortSignal`. |
| `not-found` | No printer was found. |
| `transport` | The Bluetooth link failed. |
| `bad-reply` | The printer sent a reply the SDK cannot read. |
| `invalid-argument` | An argument is out of range. |

## Print faster

For long jobs, turn on 200-byte writes.

```js
const printer = new Printer(transport, { fastWrite: true });
```

## Write your own transport

Implement `write`, `onReply`, `close`, and `maxChunk`. See `Transport` in the [reference](reference.md). Use `MockTransport` from `carrot-sdk/testing` in tests.
