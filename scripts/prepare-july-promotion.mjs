import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {validate} from '../src/config.mjs';
import {openCutoverHandoff} from '../src/cutover-handoff.mjs';
import {assertLegacyCutoverSealed} from '../src/legacy-cutover-seal.mjs';
import {acquireLegacyConsumerLock} from '../src/legacy-consumer-lock.mjs';
import {acquireServiceLock} from '../src/service-lock.mjs';

export function prepareJulyPromotion({targetRoot,destination,acceptedTrial,reviewedDisconnectWindow}){
 if(acceptedTrial!==true||reviewedDisconnectWindow!==true)throw Error('须先独立核实试运行与断线窗口');
 const target=fs.realpathSync(targetRoot),privateDir=path.join(target,'.private');
 if(fs.realpathSync(privateDir)!==privateDir)throw Error('新版私有目录无效');
 const requested=path.resolve(destination),output=path.join(fs.realpathSync(path.dirname(requested)),path.basename(requested));
 const releaseTarget=acquireServiceLock(path.join(privateDir,'service.lock'));
 let releaseLegacy;
 try{
  const configFile=path.join(target,'config','buddy.json'),stat=fs.lstatSync(configFile);
  if(!stat.isFile()||stat.nlink!==1||stat.size>8*1024*1024||fs.realpathSync(configFile)!==configFile)throw Error('新版配置无效');
  const source=fs.readFileSync(configFile),config=JSON.parse(source);validate(config);
  const {cutoverTarget:handoff,legacyConsumerLock:lock}=config;
  if(!handoff||!lock||fs.realpathSync(lock.legacyRoot)===target)throw Error('尚未使用独立切换模式');
  if(output===configFile||output===target||output.startsWith(target+path.sep)||output===lock.legacyRoot||output.startsWith(lock.legacyRoot+path.sep))throw Error('配置草案须保存到两处安装之外');
  releaseLegacy=acquireLegacyConsumerLock(lock);
  const {app,bufferDir,journalDir}=handoff;
  assertLegacyCutoverSealed({legacyRoot:lock.legacyRoot,bufferDir,app});
  if(path.join(privateDir,'cutover-journal-'+path.basename(bufferDir).slice('cutover-'.length))!==fs.realpathSync(journalDir))throw Error('交接日志不属于当前切换');
  const journal=openCutoverHandoff({app,bufferDir,journalDir,authorize:()=>false});
  if(!journal.wasOpened()||journal.isRollingBack()||journal.list().some(row=>row.state!=='resolved'))throw Error('交接尚未核实或已进入回退');
  if(!releaseTarget.assertHeld()||!releaseLegacy.assertHeld()||!fs.readFileSync(configFile).equals(source))throw Error('配置或共享锁在准备期间变化');
  delete config.cutoverTarget;
  validate(config);
  fs.writeFileSync(output,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
  return {prepared:true,migratedSchedulesEnabled:0,retainsLegacyLock:true};
 }finally{releaseLegacy?.();releaseTarget();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [spec,destination,...extra]=process.argv.slice(2);
 if(!spec||!destination||extra.length)throw Error('用法：prepare-july-promotion.mjs <本地验收 JSON> <新配置草案>');
 const input=JSON.parse(fs.readFileSync(spec,'utf8'));
 console.log(JSON.stringify(prepareJulyPromotion({...input,destination})));
}
