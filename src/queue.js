import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import path from 'node:path';
import { isExpired } from './packet.js';

// The pager keeps a small queue of packets and decides what's on screen.
//
// Rules, in order:
//  1. expired packets are dropped
//  2. a packet with the same `id` as one we have is ignored (dedupe)
//  3. a packet with the same `replace_key` replaces the old one in place
//  4. priority 5 pins the screen: the newest urgent packet wins until it
//     expires or someone acks it
//  5. everything else takes turns, highest priority first, every
//     `rotateSeconds`
//  6. nothing left? the caller shows a quote
export class Queue {
  constructor({ file = null, rotateSeconds = 300, maxSize = 50 } = {}) {
    this.file = file;
    this.rotateSeconds = rotateSeconds;
    this.maxSize = maxSize;
    this.items = [];
    this.cursor = 0;
    this.shownAt = 0;
    this.seen = [];
    if (file) this.load();
  }

  load() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      this.items = Array.isArray(saved.items) ? saved.items : [];
      this.seen = Array.isArray(saved.seen) ? saved.seen : [];
    } catch {
      // a corrupt queue is not worth crashing over
      this.items = [];
    }
  }

  save() {
    if (!this.file) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ items: this.items, seen: this.seen.slice(-200) }, null, 2));
    renameSync(tmp, this.file);
  }

  // Returns 'added' | 'replaced' | 'duplicate' | 'expired'
  add(packet, now = Date.now()) {
    if (isExpired(packet, now)) return 'expired';
    if (this.seen.includes(packet.id) || this.items.some((p) => p.id === packet.id)) return 'duplicate';
    this.seen.push(packet.id);
    if (this.seen.length > 400) this.seen = this.seen.slice(-200);

    let result = 'added';
    const i = packet.replace_key ? this.items.findIndex((p) => p.replace_key === packet.replace_key) : -1;
    if (i >= 0) {
      this.items[i] = packet;
      result = 'replaced';
    } else {
      this.items.push(packet);
    }
    // keep the queue bounded: drop the oldest low-priority stuff first
    while (this.items.length > this.maxSize) {
      const victim = [...this.items].sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at))[0];
      this.items = this.items.filter((p) => p !== victim);
    }
    this.save();
    return result;
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((p) => p.id !== id && p.replace_key !== id);
    if (this.items.length !== before) this.save();
    return before - this.items.length;
  }

  clear() {
    const n = this.items.length;
    this.items = [];
    this.cursor = 0;
    this.save();
    return n;
  }

  prune(now = Date.now()) {
    const before = this.items.length;
    this.items = this.items.filter((p) => !isExpired(p, now));
    if (this.items.length !== before) this.save();
    return before - this.items.length;
  }

  // Ordered the way they'll be shown.
  list(now = Date.now()) {
    return this.items
      .filter((p) => !isExpired(p, now))
      .sort((a, b) => b.priority - a.priority || b.created_at.localeCompare(a.created_at));
  }

  current(now = Date.now()) {
    const live = this.list(now);
    if (!live.length) return null;

    const urgent = live.filter((p) => p.priority >= 5);
    if (urgent.length) return urgent[0];

    // Rotate within the top priority band only. A pile of priority-1
    // chatter shouldn't push a priority-4 message off the screen.
    const top = live[0].priority;
    const band = live.filter((p) => p.priority === top || p.priority >= 3);
    if (now - this.shownAt >= this.rotateSeconds * 1000 || this.shownAt === 0) {
      if (this.shownAt !== 0) this.cursor += 1;
      this.shownAt = now;
    }
    return band[this.cursor % band.length];
  }

  // Skip to the next message now (button press, or `deskpager next`).
  next(now = Date.now()) {
    this.cursor += 1;
    this.shownAt = now;
    return this.current(now);
  }

  // Dismiss whatever is showing.
  ack(now = Date.now()) {
    const cur = this.current(now);
    if (cur) this.remove(cur.id);
    return cur;
  }

  get size() {
    return this.items.length;
  }
}
