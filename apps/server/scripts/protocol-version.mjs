// Reads PROTOCOL_VERSION from @card-wars/protocol without invoking Node's
// extensionless TS import resolution (packages/protocol exports raw ./src/index.ts).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const entry = require.resolve('@card-wars/protocol');
const source = readFileSync(entry, 'utf8');
const match = source.match(/export\s+const\s+PROTOCOL_VERSION\s*=\s*(\d+)/);
if (!match) {
  throw new Error(`Could not locate PROTOCOL_VERSION in ${entry}`);
}

export const PROTOCOL_VERSION = Number(match[1]);
