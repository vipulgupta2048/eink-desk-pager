import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createWaveshareDisplay, PINS } from '../../src/displays/waveshare-2in13-v4.js';
import { Bitmap } from '../../src/render/bitmap.js';
import { fakeHardware } from '../helpers/index.js';

const ROW_BYTES = 16; // 122 px / 8, rounded up
const BUF_LEN = ROW_BYTES * 250;

describe('waveshare 2.13" V4 driver', () => {
  test('init: power, reset pulse, then software reset 0x12', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.init();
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
    // first command is the software reset
    const cmds = hw.commands();
    assert.equal(cmds[0], 0x12);
    assert.deepEqual(cmds, [0x12, 0x01, 0x11, 0x44, 0x45, 0x4e, 0x4f, 0x3c, 0x21, 0x18]);
    // RAM windows cover the whole portrait panel
    const dataAfter = (cmd) => {
      const i = hw.log.findIndex((e) => e.op === 'spi' && e.dc === 0 && e.bytes[0] === cmd);
      return [...hw.log.slice(i + 1).find((e) => e.op === 'spi').bytes];
    };
    assert.deepEqual(dataAfter(0x01), [0xf9, 0x00, 0x00]);
    assert.deepEqual(dataAfter(0x44), [0x00, 15]);
    assert.deepEqual(dataAfter(0x45), [0x00, 0x00, 249, 0]);
  });

  test('pwr pin is optional', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, pins: { ...PINS, pwr: null } });
    await d.init();
    assert.ok(!hw.log.some((e) => e.op === 'output' && e.pin === PINS.pwr));
  });

  test('show(): 0x24 + 4000 byte buffer, then 0x22 0xF7 0x20 and wait', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.init();
    hw.log.length = 0;
    const bmp = new Bitmap(250, 122);
    bmp.set(0, 0);
    await d.show(bmp);
    const spi = hw.log.filter((e) => e.op === 'spi');
    assert.deepEqual(spi.map((e) => [e.dc, e.bytes.length]), [[0, 1], [1, BUF_LEN], [0, 1], [1, 1], [0, 1]]);
    assert.equal(spi[0].bytes[0], 0x24);
    assert.deepEqual([...spi[1].bytes], [...d.toPanelBuffer(bmp)]);
    assert.equal(spi[2].bytes[0], 0x22);
    assert.equal(spi[3].bytes[0], 0xf7);
    assert.equal(spi[4].bytes[0], 0x20);
    // waits for the refresh to finish
    assert.equal(hw.log.at(-1).op, 'read');
  });

  test('show() initialises a sleeping panel first', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.show(new Bitmap(250, 122));
    assert.equal(hw.commands()[0], 0x12);
    hw.log.length = 0;
    await d.sleep();
    assert.deepEqual(hw.commands(), [0x10]);
    hw.log.length = 0;
    await d.show(new Bitmap(250, 122));
    assert.equal(hw.commands()[0], 0x12, 'woken with a reset');
    hw.log.length = 0;
    await d.sleep();
    await d.sleep(); // already asleep: no-op
    assert.deepEqual(hw.commands(), [0x10]);
  });

  test('clear() writes an all-paper buffer', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi });
    await d.clear();
    const buf = hw.log.filter((e) => e.op === 'spi' && e.bytes.length === BUF_LEN)[0].bytes;
    assert.ok(buf.every((b) => b === 0xff));
  });

  test('close() sleeps, cuts power like Waveshare\'s module_exit, then closes spi', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, powerOffDelayMs: 0 });
    await d.init();
    hw.log.length = 0;
    await d.close();
    assert.deepEqual(hw.commands(), [0x10]);
    const after = hw.log.slice(hw.log.findIndex((e) => e.op === 'spi' && e.bytes[0] === 0x01) + 1);
    assert.deepEqual(after, [
      { op: 'output', pin: PINS.rst, value: 0 },
      { op: 'output', pin: PINS.dc, value: 0 },
      { op: 'output', pin: PINS.pwr, value: 0 },
      { op: 'close' },
    ]);
  });

  test('close() without a pwr pin leaves the pins alone', async () => {
    const hw = fakeHardware();
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, pins: { ...PINS, pwr: null }, powerOffDelayMs: 0 });
    await d.init();
    hw.log.length = 0;
    await d.close();
    assert.ok(!hw.log.some((e) => e.op === 'output' && e.value === 0 && e.pin !== PINS.dc));
    assert.equal(hw.log.at(-1).op, 'close');
  });

  test('busy timeout throws a helpful error', async () => {
    const hw = fakeHardware({ busy: () => 1 });
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 30 });
    await assert.rejects(d.init(), /stayed busy for too long/);
  });

  test('busy that clears after a while is waited out', async () => {
    let reads = 0;
    const hw = fakeHardware({ busy: () => (++reads < 3 ? 1 : 0) });
    const d = createWaveshareDisplay({ gpio: hw.gpio, spi: hw.spi, busyTimeoutMs: 1000 });
    await d.init();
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
