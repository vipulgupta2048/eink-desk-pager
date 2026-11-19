#!/usr/bin/env node
import { main } from '../src/cli/index.js';

main().catch((err) => {
  const json = process.argv.includes('--json');
  if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: err.message, problems: err.problems }, null, 2)}\n`);
  else console.error(`deskpager: ${err.message}`);
  if (process.env.DESKPAGER_DEBUG) console.error(err.stack);
  process.exit(1);
});
