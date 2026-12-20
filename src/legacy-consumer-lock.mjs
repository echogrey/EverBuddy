import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {acquireServiceLock} from './service-lock.mjs';

function sourceHash(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size>8*1024*1024)throw Error('旧服务入口无效');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(bytes.length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('旧服务入口正在变化');return crypto.createHash('sha256').update(bytes).digest('hex')}finally{fs.closeSync(fd)}
}

// Both participants must use the same exclusive lock. This cannot detect
// consumers on other machines or old code that ignores/overwrites the lock.
export function acquireLegacyConsumerLock({legacyRoot,expectedPatchedMain}){
 if(!path.isAbsolute(legacyRoot||'')||!/^[a-f0-9]{64}$/.test(expectedPatchedMain||''))throw Error('旧服务共享锁配置无效');
 const root=fs.realpathSync(legacyRoot);if(root!==path.resolve(legacyRoot))throw Error('旧服务目录不能是链接');
 const privateDir=path.join(root,'.private'),src=path.join(root,'src'),dirs=[root,privateDir,src];
 const identify=dir=>{const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir)throw Error('旧服务目录无效');return `${s.dev}:${s.ino}`};
 const identities=dirs.map(identify);
 const main=path.join(src,'main.mjs'),legacyLockModule=path.join(src,'service-lock.mjs'),currentLockModule=fileURLToPath(new URL('./service-lock.mjs',import.meta.url));
 const verify=()=>{if(dirs.some((dir,i)=>identify(dir)!==identities[i]))throw Error('旧服务目录已变化');if(sourceHash(main)!==expectedPatchedMain||sourceHash(legacyLockModule)!==sourceHash(currentLockModule))throw Error('旧服务适配入口或锁模块与已核验草案不一致')};verify();
 const release=acquireServiceLock(path.join(privateDir,'service.lock'));
 try{verify();const held=release.assertHeld;release.assertHeld=()=>{try{verify();return held()}catch{return false}};return release}catch(error){release();throw error}
}
