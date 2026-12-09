import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import tailwindcss from '@tailwindcss/vite';

const fixtureDir=fileURLToPath(new URL('.',import.meta.url));
export default defineConfig({
  root:fixtureDir,
  plugins:[tailwindcss()],
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{
    emptyOutDir:false, // Keep the sibling preview SSR assets.
    lib:{entry:fileURLToPath(new URL('./inbox/client.ts',import.meta.url)),name:'RundoInbox',formats:['iife'],fileName:()=>'web-inbox.js',cssFileName:'web-theme'},
  },
});
