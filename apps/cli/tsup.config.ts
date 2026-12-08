import {defineConfig} from 'tsup';

export default defineConfig({
  entry:{rundo:'src/production-cli.ts'},platform:'node',target:'node24',
  format:['esm'],splitting:false,clean:true,sourcemap:false,shims:true,minify:true,
  metafile:true,noExternal:[/.*/],banner:{js:'#!/usr/bin/env node'},outExtension:()=>({js:'.mjs'}),
});
