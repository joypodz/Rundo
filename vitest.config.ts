import {fileURLToPath} from 'node:url';
import {defineConfig,defineProject} from 'vitest/config';

const setupFiles=[fileURLToPath(new URL('./tests/helpers/test-loopback-only.ts',import.meta.url))];

export default defineConfig({
  test:{
    projects:[
      defineProject({test:{name:'unit',environment:'node',setupFiles,include:['tests/unit/**/*.test.ts'],
        exclude:['tests/unit/contract/**'],maxWorkers:2}}),
      defineProject({
        // Run historical Node HTTP/DB contracts and main smoke cases in the default suite.
        resolve:{alias:{'node:test':fileURLToPath(new URL('./tests/helpers/vitest-contract.ts',import.meta.url))}},
        test:{name:'integration',environment:'node',setupFiles,
          include:['tests/integration/**/*.test.ts','tests/unit/contract/**/*.test.ts','tests/smoke/**/*.test.ts'],
          maxWorkers:2,testTimeout:30_000},
      }),
      defineProject({test:{name:'e2e-real',environment:'node',include:['tests/e2e-real/**/*.test.ts'],maxWorkers:1,
        testTimeout:120_000}}),
    ],
  },
});
