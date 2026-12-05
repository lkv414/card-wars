/** Shared Vitest base config for fast threaded execution across workspace packages. */
export function makeVitestConfig(maxWorkers = 2) {
  return {
    test: {
      pool: 'threads',
      poolOptions: {
        threads: {
          minThreads: 1,
          maxThreads: maxWorkers,
        },
      },
    },
  };
}
