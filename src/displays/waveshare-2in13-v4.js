import { execFile } from 'node:child_process';
import { openSync, writeSync, closeSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Waveshare 2.13" e-Paper HAT (V4), 250x122, black and white.
// Controller is an SSD1680-alike. Sequence follows Waveshare's own
// epd2in13_V4 driver, just without the Python.
//
// Pins are BCM numbers and match the HAT, so you shouldn't need to touch
// them unless you've wired a bare module by hand.
export const PINS = { rst: 17, dc: 25, busy: 24, pwr: 18 };
const PANEL_W = 122; // the panel is natively portrait
const PANEL_H = 250;

// GPIO through `pinctrl`, which ships with Raspberry Pi OS. Slower than a
// native binding but there is nothing to compile, and we only flip a
// handful of pins per refresh.
export function pinctrlGpio({ bin = 'pinctrl' } = {}) {
  return {
    async output(pin, value) {
      await run(bin, ['set', String(pin), 'op', value ? 'dh' : 'dl']);
    },
    async input(pin) {
      await run(bin, ['set', String(pin), 'ip', 'pn']);
    },
    async read(pin) {
      const { stdout } = await run(bin, ['get', String(pin)]);
      return /\|\s*hi/.test(stdout) ? 1 : 0;
    },
  };
}

// SPI. Prefer the `spi-device` package if it's installed, because it lets
// us set the clock to the 4 MHz Waveshare uses. Without it we write straight
// to /dev/spidev0.0 (we never read anything back), but then the clock is the
// kernel default from the device tree, 125 MHz on a Pi, far above what the
// panel's controller is rated for. `deskpager doctor` warns about this.
export async function openSpi({ bus = 0, device = 0, speedHz = 4_000_000, log = () => {} } = {}) {
  let spi = null;
  try {
    spi = (await import('spi-device')).default;
  } catch {
    // not installed, fall back to the device file below
  }
  if (spi) {
    const dev = await new Promise((resolve, reject) => {
      const d = spi.open(bus, device, { mode: spi.MODE0, maxSpeedHz: speedHz }, (err) => (err ? reject(err) : resolve(d)));
    });
    return {
      async write(bytes) {
        for (let i = 0; i < bytes.length; i += 4096) {
          const chunk = Buffer.from(bytes.subarray(i, i + 4096));
          await new Promise((resolve, reject) =>
            dev.transfer([{ sendBuffer: chunk, byteLength: chunk.length, speedHz }], (err) => (err ? reject(err) : resolve())),
          );
        }
      },
      async close() {
        await new Promise((resolve) => dev.close(() => resolve()));
      },
    };
  }
  log(`waveshare: spi-device is not installed, writing to /dev/spidev${bus}.${device} at the kernel's default clock`);
  const fd = openSync(`/dev/spidev${bus}.${device}`, 'w');
  return {
    async write(bytes) {
      for (let i = 0; i < bytes.length; i += 4096) writeSync(fd, bytes.subarray(i, i + 4096));
    },
    async close() {
      closeSync(fd);
    },
  };
}

export function createWaveshareDisplay({ gpio, spi, pins = PINS, rotate = false, busyTimeoutMs = 10_000, powerOffDelayMs = 2000, log = () => {} } = {}) {
  let ready = false;
  const hasPwr = pins.pwr !== undefined && pins.pwr !== null;

  async function command(byte) {
    await gpio.output(pins.dc, 0);
    await spi.write(Uint8Array.of(byte));
  }

  async function data(...bytes) {
    await gpio.output(pins.dc, 1);
    await spi.write(bytes.length === 1 && bytes[0] instanceof Uint8Array ? bytes[0] : Uint8Array.from(bytes));
  }

  async function waitIdle() {
    const start = Date.now();
    while (await gpio.read(pins.busy)) {
      if (Date.now() - start > busyTimeoutMs) throw new Error('e-paper stayed busy for too long, check the ribbon cable and that SPI is enabled');
      await wait(10);
    }
  }

  async function reset() {
    await gpio.output(pins.rst, 1);
    await wait(20);
    await gpio.output(pins.rst, 0);
    await wait(2);
    await gpio.output(pins.rst, 1);
    await wait(20);
  }

  async function init() {
    if (hasPwr) await gpio.output(pins.pwr, 1);
    await gpio.input(pins.busy);
    await reset();
    await waitIdle();
    await command(0x12); // software reset
    await waitIdle();

    await command(0x01); // driver output control
    await data(0xf9, 0x00, 0x00);
    await command(0x11); // data entry mode: x+, y+
    await data(0x03);

    await command(0x44); // RAM x window, in bytes
    await data(0x00, (PANEL_W - 1) >> 3);
    await command(0x45); // RAM y window
    await data(0x00, 0x00, (PANEL_H - 1) & 0xff, (PANEL_H - 1) >> 8);
    await command(0x4e); // cursor x
    await data(0x00);
    await command(0x4f); // cursor y
    await data(0x00, 0x00);

    await command(0x3c); // border waveform
    await data(0x05);
    await command(0x21); // display update control
    await data(0x00, 0x80);
    await command(0x18); // use the built-in temperature sensor
    await data(0x80);
    await waitIdle();
    ready = true;
  }

  // Our bitmaps are landscape 250x122; the panel RAM is portrait 122x250.
  // Rotate a quarter turn anticlockwise (same as Waveshare's getbuffer) and
  // pack 1 = paper, 0 = ink.
  function toPanelBuffer(bitmap) {
    const src = rotate ? bitmap.rotate180() : bitmap;
    const rowBytes = Math.ceil(PANEL_W / 8);
    const buf = new Uint8Array(rowBytes * PANEL_H).fill(0xff);
    for (let y = 0; y < PANEL_H; y++) {
      for (let x = 0; x < PANEL_W; x++) {
        if (src.get(src.width - 1 - y, x)) buf[y * rowBytes + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
    }
    return buf;
  }

  return {
    name: 'waveshare-2in13-v4',
    width: 250,
    height: 122,
    toPanelBuffer,
    async init() {
      await init();
      log('waveshare: panel initialised');
    },
    async show(bitmap) {
      if (!ready) await init();
      await command(0x24);
      await data(toPanelBuffer(bitmap));
      await command(0x22); // full refresh
      await data(0xf7);
      await command(0x20);
      await waitIdle();
    },
    async clear() {
      if (!ready) await init();
      await command(0x24);
      await data(new Uint8Array(Math.ceil(PANEL_W / 8) * PANEL_H).fill(0xff));
      await command(0x22);
      await data(0xf7);
      await command(0x20);
      await waitIdle();
    },
    // Deep sleep. The image stays on the glass with zero power, which is the
    // whole point of e-paper. We wake it with a reset on the next show().
    async sleep() {
      if (!ready) return;
      await command(0x10);
      await data(0x01);
      ready = false;
    },
    // Shutting down: sleep, then cut the panel's power like Waveshare's
    // module_exit() does (it waits 2s after the sleep command first).
    async close() {
      const wasAwake = ready;
      await this.sleep();
      if (hasPwr) {
        if (wasAwake) await wait(powerOffDelayMs);
        await gpio.output(pins.rst, 0);
        await gpio.output(pins.dc, 0);
        await gpio.output(pins.pwr, 0);
      }
      await spi.close?.();
    },
  };
}

export async function openWaveshareDisplay(options = {}) {
  const gpio = options.gpio ?? pinctrlGpio();
  const spi = options.spi ?? (await openSpi({ ...options.spiOptions, log: options.log }));
  return createWaveshareDisplay({ ...options, gpio, spi });
}
