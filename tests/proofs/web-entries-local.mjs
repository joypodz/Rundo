import {createRequire} from 'node:module';
import {isAbsolute,join} from 'node:path';
import {exerciseEntries} from '../../scripts/proof-browser-entries.mjs';

// A local UX test, never accepted as the Linux release proof.
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:bin}=process.env;
if(!tool||!bin||![tool,bin].every(isAbsolute))throw Error('Supply absolute local Playwright and Chromium paths.');
const load=createRequire(join(tool,'proof.cjs'));
const version=await exerciseEntries(load('playwright-core').chromium,bin);
console.log('Local developer smoke only. Both entries passed with Chromium '+version+' and Playwright '+load('playwright-core/package.json').version+'.');
