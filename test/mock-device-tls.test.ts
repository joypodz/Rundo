import assert from 'node:assert/strict';
import {chmod,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {mockDeviceTlsServer} from '../tests/helpers/server/legacy-preview/mock-device-tls.ts';
import {mockDeviceTlsPort,readMockTlsPem} from '../tests/helpers/protocol/local-preview.ts';

test('Mock TLS is explicit, SQLite only and never shares the HTTP port',async()=>{
  assert.equal(await mockDeviceTlsServer({},8787,true),undefined);
  const configured={RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_DEVICE_TLS_PORT:'8787',
    RUNDO_MOCK_DEVICE_TLS_CERT_FILE:'/never-used',RUNDO_MOCK_DEVICE_TLS_KEY_FILE:'/never-used'};
  await assert.rejects(mockDeviceTlsServer(configured,8787,false),/要求 SQLite/);
  await assert.rejects(mockDeviceTlsServer({...configured,RUNDO_MOCK_DEVICE_WS:'0'},8787,true),/要求 SQLite/);
  await assert.rejects(mockDeviceTlsServer(configured,8787,true),/与预览 HTTP 不同/);
  await assert.rejects(mockDeviceTlsServer({RUNDO_MOCK_DEVICE_TLS_PORT:'8788'},8787,true),/证书和私钥/);
  for(const bad of ['',undefined,'65536','0',' 443','1e3','0011'])
    assert.throws(()=>mockDeviceTlsPort(bad,8787),/有效端口/);
  assert.equal(mockDeviceTlsPort('8788',8787),8788);
});

test('Mock TLS file validation bounds reads and excludes unsafe keys and leaf links',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-tls-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const real=join(dir,'key'),linked=join(dir,'link'),large=join(dir,'large');
  await writeFile(real,'fixture',{mode:0o644});
  await chmod(real,0o644);
  await symlink(real,linked);
  await writeFile(large,Buffer.alloc(65537),{mode:0o600});
  await assert.rejects(readMockTlsPem(real,true),/私有普通文件/);
  await assert.rejects(readMockTlsPem(linked),/PEM 文件/);
  await assert.rejects(readMockTlsPem(large),/PEM 文件/);
  assert.equal(String(await readMockTlsPem(real)),'fixture');
});
