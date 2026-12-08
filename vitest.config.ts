import {defineConfig,defineProject} from 'vitest/config';

export default defineConfig({
  test:{
    projects:[
      defineProject({test:{name:'unit',environment:'node',include:['tests/unit/**/*.test.ts']}}),
      defineProject({test:{name:'smoke',environment:'node',include:['tests/smoke/**/*.test.ts']}}),
    ],
  },
});
