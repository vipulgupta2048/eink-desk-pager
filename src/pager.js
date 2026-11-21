import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { normalize } from './packet.js';
import { Queue } from './queue.js';
import { quotePacket } from './quotes.js';
import { inQuietHours } from './config.js';
import { createRegistry, loadPlugins } from './plugins.js';
import { startHttp } from './transports/http.js';

// The thing that runs on the Pi. Takes packets from every transport, keeps
// the queue, and pushes a new frame to the display only when the picture
// actually changes (e-paper refreshes are slow and flashy, so we're stingy).
export class Pager {
  constructor(config, { registry, now = () => new Date(), log = console.log } = {}) {
    this.config = config;
    this.now = now;
    this.log = log;
    this.registry = registry ?? createRegistry({ log });
    this.queue = new Queue({ file: config.queueFile, rotateSeconds: config.rotateSeconds });
    this.lastFrame = null;
    this.lastPacket = null;
    this.lastRefresh = 0;
    this.refreshes = 0;
    this.transports = [];
    this.startedAt = null;
    this.renderTimer = null;
    this.rendering = Promise.resolve();
    this.stopped = false;
    this.stateFile = config.queueFile ? path.join(path.dirname(config.queueFile), 'transports.json') : null;
    this.transportState = this.readState();
  }

  get renderer() {
    return this.registry.renderer;
  }

  readState() {
    if (!this.stateFile || !existsSync(this.stateFile)) return {};
    try {
      return JSON.parse(readFileSync(this.stateFile, 'utf8'));
    } catch {
      return {};
    }
  }

  saveState() {
    if (!this.stateFile) return;
    mkdirSync(path.dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, JSON.stringify(this.transportState, null, 2));
  }

  async start({ http = true } = {}) {
    await loadPlugins(this.registry, this.config, { send: (p) => this.receive(p, { transport: 'plugin' }) });

    const displayCfg = this.config.display ?? { type: 'png' };
    const factory = this.registry.displays[displayCfg.type];
    if (!factory) throw new Error(`unknown display "${displayCfg.type}". Known: ${Object.keys(this.registry.displays).join(', ')}`);
    this.display = await factory(displayCfg, { log: this.log });
    await this.display.init();

    if (http && this.config.transports?.http?.enabled !== false) {
      this.http = await startHttp(this, { host: this.config.host, port: this.config.port, token: this.config.token });
      this.log(`http: listening on http://${this.config.host}:${this.http.port}`);
    }

    for (const [name, cfg] of Object.entries(this.config.transports ?? {})) {
      if (name === 'http' || !cfg?.enabled) continue;
      const make = this.registry.transports[name];
      if (!make) {
        this.log(`transport "${name}" is enabled but nothing provides it`);
        continue;
      }
      this.transportState[name] ??= {};
      const t = await make(cfg, { state: this.transportState[name], log: this.log });
      await t.start((p, meta) => this.receive(p, meta), { log: this.log });
      this.transports.push(t);
    }

    for (const fn of this.registry.hooks.start) await fn(this);
    this.startedAt = this.now();
    await this.refresh({ force: true });
    this.tick = setInterval(() => this.refresh().catch((err) => this.log(`refresh failed: ${err.message}`)), 15_000);
    this.tick.unref?.();
    return this;
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.tick);
    clearTimeout(this.renderTimer);
    for (const t of this.transports) await t.stop?.();
    await this.http?.close();
    // a failed refresh was already logged; it must not stop us shutting down
    await this.rendering.catch(() => {});
    if (this.display?.close) await this.display.close();
    else await this.display?.sleep?.();
    this.saveState();
  }

  // Every packet, from every transport, comes through here.
  async receive(input, meta = {}) {
    let packet = normalize(input, { defaultTtl: this.config.defaultTtl, now: this.now() });
    for (const fn of this.registry.hooks.packet) {
      packet = await fn(packet, meta);
      if (!packet) return { id: input?.id ?? null, status: 'dropped' };
    }
    if (!this.renderer.layouts.has(packet.layout)) {
      throw Object.assign(new Error(`unknown layout "${packet.layout}". Known: ${this.renderer.layouts.names().join(', ')}`), { status: 400 });
    }
    const status = this.queue.add(packet, this.now().getTime());
    this.saveState();
    if (status === 'added' || status === 'replaced') this.scheduleRefresh();
    return { id: packet.id, status };
  }

  scheduleRefresh() {
    if (this.stopped) return;
    // collapse bursts ("send 10 packets") into one refresh
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => this.refresh().catch((err) => this.log(`refresh failed: ${err.message}`)), 250);
    this.renderTimer.unref?.();
  }

  // What should be on screen right now?
  currentPacket() {
    const now = this.now();
    this.queue.prune(now.getTime());
    return this.queue.current(now.getTime()) ?? quotePacket(now, this.config.quoteEveryHours ?? 6);
  }

  renderPacket(packet) {
    return this.renderer.render(packet, { now: this.now(), queue: { size: this.queue.size } });
  }

  // Render without queueing. Lets agents check what a packet will look like.
  preview(input) {
    const packet = normalize(input, { now: this.now() });
    if (!this.renderer.layouts.has(packet.layout)) {
      throw Object.assign(new Error(`unknown layout "${packet.layout}". Known: ${this.renderer.layouts.names().join(', ')}`), { status: 400 });
    }
    try {
      return this.renderPacket(packet);
    } catch (err) {
      // nearly always a bad image or a layout reading a field wrong
      throw Object.assign(new Error(`could not render that packet: ${err.message}`), { status: 400 });
    }
  }

  async refresh({ force = false } = {}) {
    const run = async () => {
      if (this.stopped) return false;
      let packet = this.currentPacket();
      for (const fn of this.registry.hooks.render) packet = (await fn(packet)) ?? packet;
      let frame;
      try {
        frame = this.renderPacket(packet);
      } catch (err) {
        this.log(`could not render ${packet.id} (${packet.layout}): ${err.message}`);
        frame = this.renderPacket({ layout: 'message', title: 'Layout error', body: err.message, data: {} });
      }
      if (!force && this.lastFrame && frame.equals(this.lastFrame)) return false;

      const now = this.now();
      if (!force && inQuietHours(this.config.quietHours, now)) return false;
      const wait = (this.config.minRefreshSeconds ?? 0) * 1000 - (now.getTime() - this.lastRefresh);
      if (!force && wait > 0) {
        clearTimeout(this.renderTimer);
        this.renderTimer = setTimeout(() => this.refresh().catch((err) => this.log(`refresh failed: ${err.message}`)), wait);
        this.renderTimer.unref?.();
        return false;
      }

      await this.display.show(frame);
      this.lastFrame = frame;
      this.lastPacket = packet;
      this.lastRefresh = now.getTime();
      this.refreshes += 1;
      return true;
    };
    this.rendering = this.rendering.then(run, run);
    return this.rendering;
  }

  // Returns what is now meant to be on screen. The refresh itself may be
  // held back by minRefreshSeconds or quiet hours, so this can run ahead of
  // the glass for a few seconds.
  async next() {
    const packet = this.queue.next(this.now().getTime());
    await this.refresh();
    return packet ?? this.lastPacket;
  }

  // Dismiss what is on the glass. Asking the queue instead could pick a
  // different packet if the rotation moved on since the last refresh.
  async ack() {
    const showing = this.lastPacket && this.queue.items.find((p) => p.id === this.lastPacket.id);
    let gone;
    if (showing) {
      this.queue.remove(showing.id);
      gone = showing;
    } else {
      gone = this.queue.ack(this.now().getTime());
    }
    await this.refresh();
    return gone;
  }

  status() {
    return {
      ok: true,
      display: this.display?.name ?? null,
      showing: this.lastPacket ? { id: this.lastPacket.id, layout: this.lastPacket.layout, title: this.lastPacket.title } : null,
      queued: this.queue.size,
      refreshes: this.refreshes,
      started_at: this.startedAt?.toISOString() ?? null,
      transports: ['http', ...this.transports.map((t) => t.name)],
      layouts: this.renderer.layouts.names(),
      plugins: this.registry.plugins.map((p) => p.name),
    };
  }
}
