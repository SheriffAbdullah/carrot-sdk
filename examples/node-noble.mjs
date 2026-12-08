// Usage: npm install @abandonware/noble && npm run build && node examples/node-noble.mjs [--density 0|1|2]
import { Printer } from '../dist/src/index.js';
import { NobleTransport } from '../dist/src/transports/noble.js';

function testPattern(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const band = Math.floor(y / (height / 4));
      let v;
      if (band === 0) v = ((x >> 4) + (y >> 4)) % 2 ? 0 : 255;
      else if (band === 1) v = Math.round((x / (width - 1)) * 255);
      else if (band === 2) v = Math.hypot(x - width / 2, y - height * 0.625) < height / 10 ? 0 : 255;
      else v = x % 8 < 2 || y % 8 < 2 ? 0 : 255;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

const densityArg = process.argv.indexOf('--density');
const density = densityArg > 0 ? Number(process.argv[densityArg + 1]) : 2;

const printer = new Printer(await NobleTransport.scan({ timeoutMs: 20_000 }));
try {
  console.log(await printer.info());
  await printer.printImage(testPattern(384, 256), { density });
  console.log('printed');
} catch (err) {
  console.error(`error: ${err.code ?? ''} ${err.message}`);
  process.exitCode = 1;
} finally {
  await printer.close();
  // noble keeps its HCI socket open, which would keep Node alive.
  process.exit();
}
