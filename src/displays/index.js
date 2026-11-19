import { createPngDisplay } from './png.js';
import { openWaveshareDisplay } from './waveshare-2in13-v4.js';

// name -> async factory(displayConfig, { log }). Plugins add to this.
export const builtinDisplays = {
  png: async (cfg, ctx) => createPngDisplay({ ...cfg, log: ctx.log }),
  'waveshare-2in13-v4': async (cfg, ctx) => openWaveshareDisplay({ ...cfg, log: ctx.log }),
  // "null" draws nothing, handy for running the API on a laptop
  null: async () => ({ name: 'null', width: 250, height: 122, async init() {}, async show() {}, async sleep() {}, async close() {} }),
};
