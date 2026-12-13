import {parentPort,workerData} from 'node:worker_threads';
import {Script} from 'node:vm';
import {runtimeAssets} from '../apps/server/src/gateway/assets-routes.ts';

// Use a fresh module graph for each batch. Invalid edits never replace the last
// good preview. Exiting the worker releases the old TypeScript module cache.
const assets=runtimeAssets(workerData.modelChat);
for(const [path,,body] of assets)if(path.endsWith('.js'))new Script(body,{filename:path});
parentPort!.postMessage(assets);
