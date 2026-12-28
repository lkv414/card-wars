import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.wrangler/**',
      '**/coverage/**',
      '.archive/**',
      '.agents/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      // '_' marks intentionally unused parameters/variables (shared handler signatures in domain).
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'all',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['apps/client/src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@card-wars/domain',
              message: 'Client must not import @card-wars/domain directly; use @card-wars/protocol or @card-wars/content.',
            },
            {
              name: '@card-wars/domain/deck',
              message: 'Client should import validateDeckRules from @card-wars/content.',
            },
          ],
        },
      ],
    },
  },
  {
    // Offline bot Web Worker engine legitimately executes @card-wars/domain locally.
    files: ['apps/client/src/v4/transport/LocalMatchEngine.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    files: ['packages/domain/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            'zod',
            'react',
            'react-dom',
            'three',
            '@card-wars/protocol',
            '@card-wars/application',
            '@card-wars/content',
            '@card-wars/client',
            '@card-wars/server',
          ],
        },
      ],
    },
  },
);
