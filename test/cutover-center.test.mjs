import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startCenter} from '../src/center.mjs';

test('cutover control requires local admin authorization and blocks normal writes while paused',async t=>{
 const actions=[],control={paused:true,run(value){actions.push(value.action);return {paused:this.paused}}};
 const server=startCenter({apps:new Map(),scheduler:{state:{}},cutoverControl:control,loadConfig:()=>({schedules:[]}),port:0});await once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port,html=await(await fetch(base)).text(),token=html.match(/const token='([^']+)'/)[1];
 const post=(url,body,valid=true)=>fetch(base+url,{method:'POST',headers:{origin:base,'content-type':'application/json','x-buddy-token':valid?token:'wrong'},body:JSON.stringify(body)});
 assert.equal((await post('/api/cutover',{action:'attempt'},false)).status,400);assert.deepEqual(actions,[]);
 assert.equal((await post('/api/cutover',{action:'status'})).status,200);assert.deepEqual(actions,['status']);
 const blocked=await post('/api/run',{id:'job'});assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/切换期间/);
});
test('a lost shared lease blocks new bridge tool authorization',async t=>{
 const context={scope:{app:'main',type:'private',chat:'private'},owner:true,senderType:'user',senderId:'owner'},server=startCenter({apps:new Map([['main',{store:{data:{users:['owner']}}}]]),scheduler:{state:{}},leaseValid:()=>false,brokerToken:'test-capability',memoryRequests:new Map([['ctx',context]]),loadConfig:()=>({schedules:[]}),port:0});await once(server,'listening');t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port,r=await fetch(base+'/internal/authorize',{method:'POST',headers:{'content-type':'application/json','x-buddy-capability':'test-capability'},body:JSON.stringify({context:'ctx',action:'image'})});assert.equal(r.status,400);assert.match((await r.json()).error,/共享锁/);
 const html=await(await fetch(base)).text(),token=html.match(/const token='([^']+)'/)[1],manual=await fetch(base+'/api/run',{method:'POST',headers:{origin:base,'content-type':'application/json','x-buddy-token':token},body:JSON.stringify({id:'job'})});assert.equal(manual.status,400);assert.match((await manual.json()).error,/共享锁/);
});
