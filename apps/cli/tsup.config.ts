import {dirname} from 'node:path';
import {defineConfig} from 'tsup';

export default defineConfig({
  entry:{rundo:'src/production-cli.ts'},platform:'node',target:'node24',
  format:['esm'],splitting:false,clean:true,sourcemap:false,shims:true,minify:true,
  // SQLite is a prefix-only Node builtin; the unprefixed name would resolve as a package.
  removeNodeProtocol:false,
  // This standalone CLI never exposes Zod configuration or translated Zod
  // diagnostics; retain the default English fallback and omit unused locales.
  esbuildPlugins:[{name:'cli-default-validation-locale',setup(build){
    build.onLoad({filter:/[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/},({path})=>({
      resolveDir:dirname(path),contents:'export { default as en } from "./en.js";',loader:'js',
    }));
  }}],
  metafile:true,noExternal:[/.*/],banner:{js:'#!/usr/bin/env node'},outExtension:()=>({js:'.mjs'}),
});
