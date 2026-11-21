import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Quick sanity checks for a real Pi. Each one says how to fix itself.
export async function doctor(config) {
  const checks = [];
  const add = (name, ok, hint) => checks.push({ name, ok, ...(ok ? {} : { hint }) });

  const [major] = process.versions.node.split('.').map(Number);
  add(`node ${process.versions.node}`, major >= 20, 'install Node 20 or newer, see the README');

  const model = existsSync('/proc/device-tree/model') ? readFileSync('/proc/device-tree/model', 'utf8').replace(/\0/g, '') : '';
  add(`board: ${model || 'not a Raspberry Pi (fine for development)'}`, true);

  if (config.display?.type === 'waveshare-2in13-v4') {
    add('SPI enabled (/dev/spidev0.0)', existsSync('/dev/spidev0.0'), 'run: sudo raspi-config nonint do_spi 0 && sudo reboot');
    let pinctrl = false;
    try {
      await run('pinctrl', ['get', '24']);
      pinctrl = true;
    } catch {}
    add('pinctrl available for GPIO', pinctrl, 'pinctrl ships with Raspberry Pi OS; on DietPi run: sudo apt install raspi-utils-core');
    let spiDevice = false;
    try {
      await import('spi-device');
      spiDevice = true;
    } catch {}
    add(
      `spi-device module ${spiDevice ? 'installed' : 'not installed'}`,
      spiDevice,
      'without it SPI runs at the kernel default clock (125 MHz on a Pi), too fast for the panel. Run: sudo apt install build-essential, then reinstall deskpager so the optional spi-device module builds',
    );
  } else {
    add(`display: ${config.display?.type} (set display.type to "waveshare-2in13-v4" on the Pi)`, true);
  }

  add(`config: ${existsSync(config.configFile) ? config.configFile : 'defaults (no config file yet)'}`, true);
  add(`listening on port ${config.port}${config.token ? ' with a token' : ' (no token, LAN only please)'}`, true);
  return checks;
}
