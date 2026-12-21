import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {prepareJulyPromotion} from '../scripts/prepare-july-promotion.mjs';

test('target startup gates events and requires evidence after a restart',async t=>{
 const base=process.cwd(),root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'everbuddy-target-startup-'))),old=path.join(root,'old'),target=path.join(root,'target');
 let child;t.after(async()=>{if(child&&child.exitCode===null){child.kill('SIGTERM');await once(child,'exit').catch(()=>{})}fs.rmSync(root,{recursive:true,force:true})});
 for(const dir of [path.join(old,'src'),path.join(old,'.private'),path.join(target,'config'),path.join(target,'.private/apps'),path.join(target,'.private/main')])fs.mkdirSync(dir,{recursive:true,mode:0o700});
 for(const dir of ['src','scripts','skills'])fs.cpSync(path.join(base,dir),path.join(target,dir),{recursive:true});fs.symlinkSync(path.join(base,'node_modules'),path.join(target,'node_modules'),'dir');
 const oldMain="import {acquireServiceLock} from './service-lock.mjs';\nconst releaseServiceLock=acquireServiceLock('unused');\n";fs.writeFileSync(path.join(old,'src/main.mjs'),oldMain);fs.copyFileSync(path.join(base,'src/service-lock.mjs'),path.join(old,'src/service-lock.mjs'));
 const id='0123456789abcdef0123456789abcdef',bufferDir=path.join(old,'.private','cutover-'+id),journalDir=path.join(target,'.private','cutover-journal-'+id);fs.mkdirSync(bufferDir,{mode:0o700});fs.mkdirSync(journalDir,{mode:0o700});
 fs.writeFileSync(path.join(old,'.private','cutover-active.json'),JSON.stringify({format:'everbuddy-legacy-cutover-v1',id,apps:['main']}),{mode:0o600});
 fs.writeFileSync(path.join(old,'.private','cutover-sealed-'+id+'.json'),JSON.stringify({format:'everbuddy-legacy-seal-v1',id,apps:['main']}),{mode:0o600});
 const c=JSON.parse(fs.readFileSync(path.join(base,'config/buddy.example.json')));for(const a of c.apps)a.enabled=a.id==='main';for(const j of c.schedules)j.enabled=false;
 const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');c.port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 c.legacyConsumerLock={legacyRoot:old,expectedPatchedMain:crypto.createHash('sha256').update(oldMain).digest('hex')};c.cutoverTarget={app:'main',bufferDir,journalDir};fs.writeFileSync(path.join(target,'config/buddy.json'),JSON.stringify(c));
 fs.writeFileSync(path.join(target,'.private/apps/main.env'),'FEISHU_APP_ID=cli_fake\n'+'FEISHU_APP_'+'SECRET'+'=fake\n',{mode:0o600});fs.writeFileSync(path.join(target,'.private/main/state.json'),JSON.stringify({users:['ou_owner'],pairing:null,threads:{},seen:{},jobs:{},groups:[],chats:{oc_chat:{type:'p2p'}}}));
 const main=path.join(target,'src/main.mjs');let source=fs.readFileSync(main,'utf8');assert.match(source,/import \* as lark from '@larksuiteoapi\/node-sdk'/);source=source.replace("import * as lark from '@larksuiteoapi/node-sdk'","import * as lark from './fake-lark.mjs'").replace('const brokerToken=crypto.randomBytes',"Scheduler.prototype.start=function(){throw Error('unexpected scheduler start')};QuotaQueue.prototype.start=function(){throw Error('unexpected retry start')};\nconst brokerToken=crypto.randomBytes");fs.writeFileSync(main,source);
 fs.writeFileSync(path.join(target,'src/fake-lark.mjs'),"export const LoggerLevel={error:0};export class Client{async request(){return {code:0,bot:{open_id:'ou_bot',app_name:'fake'}}}};export class EventDispatcher{constructor(){this.handles={}}register(h){this.handles=h;return this}};export class WSClient{constructor(){this.state='disconnected'}getConnectionStatus(){return {state:this.state}}async start({eventDispatcher:d}){this.state='connected';d.handles['im.message.receive_v1']({message:{message_id:'om_mock',chat_id:'oc_chat',chat_type:'p2p',message_type:'text',create_time:'100',content:JSON.stringify({text:'/ping'})},sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}}})}close(){this.state='disconnected'}}");
 fs.writeFileSync(path.join(target,'src/feishu.mjs'),"export class Feishu{constructor(o){Object.assign(this,o)}async request(){return {message_id:'om_fake_reply',items:[]}}} export function documentId(x){return x} export function outputFile(root,name){return name}");
 const baseUrl='http://127.0.0.1:'+c.port;
 async function start(){child=spawn(process.execPath,['src/main.mjs'],{cwd:target,stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',x=>errors+=x);for(let i=0;i<120;i++){if(child.exitCode!==null)throw Error('isolated target exited: '+errors);try{const response=await fetch(baseUrl+'/');const html=await response.text(),match=html.match(/const token='([^']+)'/);if(match)return match[1]}catch{}await new Promise(resolve=>setTimeout(resolve,50))}throw Error('isolated target did not start')}
 async function stop(){const p=child;if(p.exitCode===null){p.kill('SIGTERM');await once(p,'exit')}child=null}
 async function post(token,body){const r=await fetch(baseUrl+'/api/cutover',{method:'POST',headers:{origin:baseUrl,'content-type':'application/json','x-buddy-token':token},body:JSON.stringify(body)});return {status:r.status,body:await r.json()}}
 let token=await start(),status=await post(token,{action:'status'});assert.equal(status.body.wasOpened,false);assert.equal(status.body.messages[0].state,'not_attempted');assert.equal((await post(token,{action:'attempt',messageId:'om_mock'})).body.invoked,true);assert.equal((await post(token,{action:'resume',reviewedDisconnectWindow:true})).status,400);await stop();
 token=await start();status=await post(token,{action:'status'});assert.equal(status.body.messages[0].state,'invoked');assert.equal((await post(token,{action:'resume',reviewedDisconnectWindow:true})).status,400);assert.equal((await post(token,{action:'resolve',messageId:'om_mock',outcome:'handled',evidence:'mock:checked'})).body.resolved,true);assert.equal((await post(token,{action:'resume',reviewedDisconnectWindow:true})).body.paused,false);
 const promotion={targetRoot:target,destination:path.join(root,'normal.json'),acceptedTrial:true,reviewedDisconnectWindow:true};
 assert.throws(()=>prepareJulyPromotion(promotion),/服务锁已存在/);
 await stop();
 assert.deepEqual(prepareJulyPromotion(promotion),{prepared:true,migratedSchedulesEnabled:0,retainsLegacyLock:true});
 const normal=JSON.parse(fs.readFileSync(promotion.destination));
 assert.equal(normal.cutoverTarget,undefined);assert.deepEqual(normal.legacyConsumerLock,c.legacyConsumerLock);
 assert(normal.schedules.every(j=>!j.enabled));
 const installed=path.join(target,'config/buddy.json');
 assert.deepEqual(JSON.parse(fs.readFileSync(installed)).cutoverTarget,c.cutoverTarget);
 // Start the accepted configuration in the same isolated process fixture with normal producers.
 fs.writeFileSync(installed,JSON.stringify(normal));
 const producerGuard="Scheduler.prototype.start=function(){throw Error('unexpected scheduler start')};QuotaQueue.prototype.start=function(){throw Error('unexpected retry start')};";
 assert(source.includes(producerGuard));fs.writeFileSync(main,source.replace(producerGuard,''));
 const sdk=path.join(target,'src/fake-lark.mjs'),trialSdk=fs.readFileSync(sdk,'utf8');
 fs.writeFileSync(sdk,trialSdk.replace('om_mock','om_after_promotion'));
 token=await start();
 const normalState=await (await fetch(baseUrl+'/api/state')).json();
 assert(normalState.config.apps.find(a=>a.id==='main').enabled);assert(normalState.config.schedules.every(j=>!j.enabled));
 assert.equal((await post(token,{action:'status'})).status,400);
 assert.equal(fs.readFileSync(path.join(old,'.private/service.lock'),'utf8'),String(child.pid));
 assert(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(target,'.private/main/state.json'))).seen,'om_after_promotion'));
 await stop();
 // Restore the trial fixture and verify the alternative rollback path separately.
 fs.writeFileSync(installed,JSON.stringify(c));fs.writeFileSync(main,source);fs.writeFileSync(sdk,trialSdk);
 token=await start();
 assert.deepEqual((await post(token,{action:'beginRollback'})).body,{paused:true,rollingBack:true});await stop();
 assert.throws(()=>prepareJulyPromotion({...promotion,destination:path.join(root,'blocked.json')}),/已进入回退/);
 token=await start();status=await post(token,{action:'status'});assert.equal(status.status,200,JSON.stringify(status.body));assert.equal(status.body.paused,true);assert.equal(status.body.wasOpened,true);assert.equal(status.body.rollingBack,true);assert.equal(status.body.activity.idle,true);
 assert.equal((await post(token,{action:'resume',reviewedDisconnectWindow:true})).status,400);
 assert.equal((await post(token,{action:'attempt',messageId:'om_mock'})).status,400);await stop();
});
