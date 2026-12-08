# carrot-sdk

TypeScript SDK for the LuckJingle P1 pocket thermal printer. Use it to print and to read printer data over Bluetooth Low Energy.

The core has no runtime dependencies. It runs in Node 20 or later and in Chrome or Edge (Web Bluetooth).

> **Unofficial.** This project is not affiliated with or endorsed by LuckJingle. It was written from observation of one printer. Product names belong to their owners.

<p align="center"><img src="docs/images/sample-slip.png" alt="A slip printed with the SDK: a title, a QR code, a barcode, and a table" width="260"></p>

The slip above is the SDK output (text, QR code, Code 128, table), shown as the printer prints it.

## Printer

| Item | Value |
|---|---|
| Model | LuckJingle P1 (GI-2408T, type `P1_JPHL48D`) |
| Bluetooth name | `PPP1_xxxx` |
| Print head | 203 dpi, 384 dots wide, black and white only |
| Paper | 50 mm roll |
| Density | 0, 1, or 2 |

## Dither modes

The print head is black and white. The SDK turns grey images into dots with a dither mode. This image shows the five modes on the same test picture.

![The same test image printed with threshold, floyd-steinberg, atkinson, bayer, and vendor dither modes](docs/images/dither-modes.png)

Use `PHOTO_PRESET` or `PORTRAIT_PRESET` for photos. See the [guide](docs/guide.md).

## Install

```sh
npm install carrot-sdk
npm install @abandonware/noble   # Node only
```

## Print from Node

```js
import { Printer, textBitmap } from 'carrot-sdk';
import { NobleTransport } from 'carrot-sdk/noble';

const printer = new Printer(await NobleTransport.scan({ timeoutMs: 20_000 }));
console.log(await printer.info());
await printer.printBitmap(textBitmap('Hello', { size: 4, align: 'center' }), { density: 2 });
await printer.close();
```

## Print from a browser

Serve the page from `https://` or `http://localhost`. Call `request()` from a click handler.

```js
import { Printer, textBitmap } from 'carrot-sdk';
import { WebBluetoothTransport } from 'carrot-sdk/webbluetooth';

button.onclick = async () => {
  const printer = new Printer(await WebBluetoothTransport.request());
  await printer.printBitmap(textBitmap('Hello'));
  await printer.close();
};
```

## Features

- Print images with Floyd-Steinberg, Atkinson, Bayer, adaptive, threshold, or vendor-style dithering.
- Print text, QR codes, Data Matrix, and nine 1D barcode types.
- Draw shapes and tables. Print sideways banners.
- Print several copies, with a pause between copies.
- Read model, firmware, serial number, battery, status, and head temperature.
- Read and write the saved density and auto power-off time.
- Check the printer status before each print.

The SDK does not update firmware, reset the printer, or rename it. These commands can make the printer unusable.

## Documentation

- [Guide](docs/guide.md): how to do common tasks.
- [Reference](docs/reference.md): the API.
- [Protocol](docs/protocol.md): the Bluetooth commands and replies.
- [Hardware notes](docs/hardware-notes.md): behavior of the printer that can surprise you.

## Develop

```sh
npm install
npm test
```

## License

MIT. See [LICENSE](LICENSE).
