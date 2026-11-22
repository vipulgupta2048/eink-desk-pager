import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createWaveshareDisplay, PINS } from '../../src/displays/waveshare-2in13-v4.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { fakeHardware } from '../helpers/index.js';

const ROW_BYTES = 16; // 122 px / 8, rounded up
const BUF_LEN = ROW_BYTES * 250;

// Waveshare's init(): SWRESET, then driver output, data entry mode, RAM
// window and cursor, border, display update control, temperature sensor.
const INIT = [0x12, 0x01, 0x11, 0x44, 0x45, 0x4e, 0x4f, 0x3c, 0x21, 0x18];
// display() + TurnOnDisplay(), then sleep()
const REFRESH = [0x24, 0x22, 0x20];
const SLEEP = [0x10];

// The data bytes sent right after the first `cmd` command.
const dataAfter = (hw, cmd) => {
  const i = hw.log.findIndex((e) => e.op === 'spi' && e.dc === 0 && e.bytes[0] === cmd);
  return [...hw.log.slice(i + 1).find((e) => e.op === 'spi').bytes];
};

describe('waveshare 2.13" V4 driver', () => {
  test('init() leaves the panel asleep until there is something to show', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.init();
    assert.deepEqual(hw.log, []);
  });

  test('a refresh starts like Waveshare\'s init(): power, reset pulse, then software reset 0x12', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.show(new Bitmap(250, 122));
    const firstSpi = hw.log.findIndex((e) => e.op === 'spi');
    const before = hw.log.slice(0, firstSpi);
    // power on and busy as input
    assert.deepEqual(before[0], { op: 'output', pin: PINS.pwr, value: 1 });
    assert.deepEqual(before[1], { op: 'input', pin: PINS.busy });
    // reset pulse: high, low, high
    const rst = before.filter((e) => e.op === 'output' && e.pin === PINS.rst).map((e) => e.value);
    assert.deepEqual(rst, [1, 0, 1]);
    // waited for busy before talking
    assert.ok(before.some((e) => e.op === 'read' && e.pin === PINS.busy));
    assert.deepEqual(hw.commands(), [...INIT, ...REFRESH, ...SLEEP]);
    // RAM windows cover the whole portrait panel
    assert.deepEqual(dataAfter(hw, 0x01), [0xf9, 0x00, 0x00]);
    assert.deepEqual(dataAfter(hw, 0x44), [0x00, 15]);
    assert.deepEqual(dataAfter(hw, 0x45), [0x00, 0x00, 249, 0]);
  });

  test('pwr pin is optional', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, pins: { ...PINS, pwr: null } });
    await d.show(new Bitmap(250, 122));
    assert.ok(!hw.log.some((e) => e.op === 'output' && e.pin === PINS.pwr));
  });

  test('show(): 0x24 + 4000 byte buffer, 0x22 0xF7 0x20, wait, then deep sleep 0x10 0x01', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    const bmp = new Bitmap(250, 122);
    bmp.set(0, 0);
    await d.show(bmp);
    const from = hw.log.findIndex((e) => e.op === 'spi' && e.dc === 0 && e.bytes[0] === 0x24);
    const tail = hw.log.slice(from);
    const spi = tail.filter((e) => e.op === 'spi');
    assert.deepEqual(spi.map((e) => [e.dc, e.bytes.length]), [[0, 1], [1, BUF_LEN], [0, 1], [1, 1], [0, 1], [0, 1], [1, 1]]);
    assert.deepEqual([...spi[1].bytes], [...d.toPanelBuffer(bmp)]);
    assert.deepEqual(spi.map((e) => (e.bytes.length === 1 ? e.bytes[0] : 'frame')), [0x24, 'frame', 0x22, 0xf7, 0x20, 0x10, 0x01]);
    // the sleep command only goes once the refresh has finished
    const go = tail.findIndex((e) => e.op === 'spi' && e.dc === 0 && e.bytes[0] === 0x20);
    const sleep = tail.findIndex((e) => e.op === 'spi' && e.dc === 0 && e.bytes[0] === 0x10);
    assert.ok(tail.slice(go, sleep).some((e) => e.op === 'read' && e.pin === PINS.busy));
  });

  test('every refresh wakes the panel with a full init and leaves it asleep', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.show(new Bitmap(250, 122));
    await d.show(new Bitmap(250, 122));
    assert.deepEqual(hw.commands(), [...INIT, ...REFRESH, ...SLEEP, ...INIT, ...REFRESH, ...SLEEP]);
    hw.log.length = 0;
    await d.sleep(); // already asleep: nothing to send
    assert.deepEqual(hw.log, []);
  });

  test('clear() writes an all-paper buffer, then sleeps', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.clear();
    const buf = hw.log.filter((e) => e.op === 'spi' && e.bytes.length === BUF_LEN)[0].bytes;
    assert.ok(buf.every((b) => b === 0xff));
    assert.deepEqual(hw.commands().slice(-4), [...REFRESH, ...SLEEP]);
  });

  test('a refresh that never finishes still puts the panel to sleep and reports the busy error', async () => {
    let stuck = true;
    let refreshing = false;
    const hw = fakeHardware({ busy: () => (stuck && refreshing ? 1 : 0) });
    const write = hw.spi.write;
    hw.spi.write = async (bytes) => {
      if (bytes.length === 1 && bytes[0] === 0x20) refreshing = true;
      return write(bytes);
    };
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 30 });
    await assert.rejects(d.show(new Bitmap(250, 122)), /stayed busy for too long/);
    assert.deepEqual(hw.commands().slice(-1), SLEEP);

    // the next refresh starts from scratch and works
    stuck = false;
    hw.log.length = 0;
    await d.show(new Bitmap(250, 122));
    assert.deepEqual(hw.commands(), [...INIT, ...REFRESH, ...SLEEP]);
  });

  test('a sleep that fails after a failed refresh does not hide the first error', async () => {
    const hw = fakeHardware({ busy: () => 1 });
    const write = hw.spi.write;
    hw.spi.write = async (bytes) => {
      if (bytes.length === 1 && bytes[0] === 0x10) throw new Error('spi gone');
      return write(bytes);
    };
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 30 });
    await assert.rejects(d.show(new Bitmap(250, 122)), /stayed busy for too long/);
  });

  test('close() right after a refresh waits out Waveshare\'s 2s, then cuts power and closes spi', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, powerOffDelayMs: 120 });
    await d.show(new Bitmap(250, 122));
    hw.log.length = 0;
    const started = Date.now();
    await d.close();
    assert.ok(Date.now() - started >= 100, `waited ${Date.now() - started}ms`);
    assert.deepEqual(hw.log, [
      { op: 'output', pin: PINS.rst, value: 0 },
      { op: 'output', pin: PINS.dc, value: 0 },
      { op: 'output', pin: PINS.pwr, value: 0 },
      { op: 'close' },
    ]);
  });

  test('close() of a panel that never woke cuts power straight away', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, powerOffDelayMs: 5000 });
    await d.init();
    const started = Date.now();
    await d.close();
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(hw.commands(), []);
    assert.equal(hw.log.at(-1).op, 'close');
  });

  test('close() without a pwr pin leaves the pins alone', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, pins: { ...PINS, pwr: null }, powerOffDelayMs: 0 });
    await d.show(new Bitmap(250, 122));
    hw.log.length = 0;
    await d.close();
    assert.deepEqual(hw.log, [{ op: 'close' }]);
  });

  test('busy timeout throws a helpful error', async () => {
    const hw = fakeHardware({ busy: () => 1 });
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 30 });
    await assert.rejects(d.show(new Bitmap(250, 122)), /stayed busy for too long/);
  });

  test('busy that clears after a while is waited out', async () => {
    let reads = 0;
    const hw = fakeHardware({ busy: () => (++reads < 3 ? 1 : 0) });
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 1000 });
    await d.show(new Bitmap(250, 122));
    assert.ok(reads >= 3);
  });

  describe('toPanelBuffer', () => {
    const bitIsInk = (buf, x, y) => (buf[y * ROW_BYTES + (x >> 3)] & (0x80 >> (x & 7))) === 0;
    const inkCount = (buf) => {
      let n = 0;
      for (let y = 0; y < 250; y++) for (let x = 0; x < 122; x++) n += bitIsInk(buf, x, y);
      return n;
    };

    test('blank bitmap is all paper', () => {
      const d = createWaveshareDisplay(fakeHardware());
      const buf = d.toPanelBuffer(new Bitmap(250, 122));
      assert.equal(buf.length, BUF_LEN);
      assert.ok(buf.every((b) => b === 0xff));
    });

    test('pixel (0,0) lands bottom-left of the portrait panel', () => {
      const d = createWaveshareDisplay(fakeHardware());
      const bmp = new Bitmap(250, 122);
      bmp.set(0, 0);
      const buf = d.toPanelBuffer(bmp);
      assert.equal(inkCount(buf), 1);
      assert.ok(bitIsInk(buf, 0, 249));
      assert.equal(buf[249 * ROW_BYTES], 0x7f);
    });

    test('quarter turn anticlockwise: landscape (x,y) -> panel (y, 249-x)', () => {
      const d = createWaveshareDisplay(fakeHardware());
      for (const [x, y] of [[249, 0], [0, 121], [249, 121], [100, 50]]) {
        const bmp = new Bitmap(250, 122);
        bmp.set(x, y);
        const buf = d.toPanelBuffer(bmp);
        assert.equal(inkCount(buf), 1);
        assert.ok(bitIsInk(buf, y, 249 - x), `(${x},${y})`);
      }
    });

    test('rotate:true turns the picture upside down first', () => {
      const d = createWaveshareDisplay({ ...fakeHardware(), rotate: true });
      const bmp = new Bitmap(250, 122);
      bmp.set(0, 0);
      const buf = d.toPanelBuffer(bmp);
      assert.equal(inkCount(buf), 1);
      // (0,0) -> (249,121) after 180 -> panel (121, 0)
      assert.ok(bitIsInk(buf, 121, 0));
      assert.equal(buf[15], 0xff & ~0x40);
    });
  });
});
