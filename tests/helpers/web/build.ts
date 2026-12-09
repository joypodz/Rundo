import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import inbox from './vite.inbox.config.ts';

const root=fileURLToPath(new URL('.',import.meta.url));
// Rehearsal assets never land in the package's production output.
await build({configFile:false,root,build:{ssr:fileURLToPath(new URL('./workspace.ts',import.meta.url))}});
await build({...inbox,configFile:false});
