import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import { makeVitestConfig } from '../../vitest.base.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(
  mergeConfig(makeVitestConfig(3), {
    resolve: {
      alias: {
        '@card-wars/bot-core': resolve(here, '../server/src'),
      },
    },
  }),
);
