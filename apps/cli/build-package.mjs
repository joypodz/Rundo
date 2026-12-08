import {isBuiltin} from 'node:module';
import {chmod,readFile,rm,writeFile} from 'node:fs/promises';

const packageFile=new URL('./package.json',import.meta.url);
const {name,version}=JSON.parse(await readFile(packageFile,'utf8'));
const distribution=new URL('./dist/',import.meta.url);
const metadata=new URL('metafile-esm.json',distribution);
const graph=JSON.parse(await readFile(metadata,'utf8'));
if(!Object.keys(graph.inputs).some(path=>path.replaceAll('\\','/').endsWith('src/production-cli.ts'))||
  Object.keys(graph.inputs).some(path=>/(?:^|[\/\\])(?:tests?|fixtures|mock[^\/\\]*)(?:[\/\\]|$)/.test(path))||
  Object.values(graph.outputs).some(output=>output.imports.some(item=>!item.external||!isBuiltin(item.path))))
  throw Error('CLI build crosses its production boundary');
await rm(metadata);
await writeFile(new URL('package.json',distribution), JSON.stringify({
  name,version,private:true,type:'module',engines:{node:'>=24'},
  bin:{rundo:'./rundo.mjs'},files:['rundo.mjs'],
},null,2)+'\n');
await chmod(new URL('rundo.mjs',distribution),0o755);
