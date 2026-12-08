import {defineConfig} from 'vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins:[tailwindcss()],
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{
    emptyOutDir:false, // Keep the sibling SSR workspace build.
    lib:{entry:'src/web-inbox-client.ts',name:'RundoInbox',formats:['iife'],fileName:()=>'web-inbox.js',cssFileName:'web-theme'},
  },
});
