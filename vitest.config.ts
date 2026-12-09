import {fileURLToPath} from 'node:url';
import {defineConfig,defineProject} from 'vitest/config';

export default defineConfig({
  test:{
    // Vitest groups contract and unit together; give both the same explicit worker cap.
    projects:[
      defineProject({
        resolve:{alias:{'node:test':fileURLToPath(new URL('./tests/helpers/vitest-contract.ts',import.meta.url))}},
        test:{name:'contract',environment:'node',include:['tests/unit/contract/**/*.test.ts'],maxWorkers:2,testTimeout:30_000},
      }),
      defineProject({test:{name:'unit',environment:'node',include:['tests/unit/**/*.test.ts'],exclude:['tests/unit/contract/**'],maxWorkers:2}}),
      defineProject({test:{name:'smoke',environment:'node',include:['tests/smoke/**/*.test.ts']}}),
    ],
  },
});
