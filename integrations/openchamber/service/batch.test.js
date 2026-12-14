import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makeBatch, parseReport, rankedReport } from '../batch.js';
import { createServiceServer } from './entry.js';
import { batchRunner } from './batch-runner.js';

const companies = Array.from({length:10},(_,i) => ({id:`c${i}`,name:`虚构企业${i}`,links:[]}));
const job = (key,city,status='可投',channel='官网') => ({key,title:key,city,status,channel,reason:'虚构岗位要求匹配',url:'https://example.invalid/jobs'});
test('one to ten non-overlapping workers, quota shared across cities, cross-channel and stale reply guards', () => {
  const input = {workers:companies.map((_,i)=>({model:`demo/model-${i}`})),companyIds:companies.map(c=>c.id)};
  const run = makeBatch(input,companies,'batch1');
  assert.equal(new Set(run.workers.flatMap(w=>w.companies.map(c=>c.id))).size,10);
  assert.throws(()=>makeBatch({...input,workers:[]},companies,'bad'));
  assert.throws(()=>makeBatch({...input,workers:[...input.workers,{}]},companies,'bad'));
  assert.throws(()=>makeBatch({...input,workers:[{sessionId:'ses_demo'},{sessionId:'ses_demo'}]},companies,'bad'));
  function apply(i,remaining,jobs){
    const w=run.workers[i]; const doc={batch:run.id,results:[{companyId:w.companies[0].id,outcome:'已筛',note:'已核验虚构条件',remaining,jobs}]};
    assert.equal(parseReport(JSON.stringify({...doc,batch:'foreign'}),run,w),null);
    w.reports=parseReport('```json\n'+JSON.stringify(doc)+'\n```',run,w);
  }
  apply(0,2,[job('A','广州'),job('A','广州','可投','智联'),job('B','上海'),job('C','杭州')]);
  apply(1,'不限',[job('D','深圳'),job('E','广州')]); apply(2,null,[job('F','北京')]);
  const rows=rankedReport(run);
  assert.deepEqual(rows.map(r=>[r.tier,r.name,r.count]),[[0,companies[1].name,2],[0,companies[0].name,1],[1,companies[0].name,1],[1,companies[2].name,null],[2,companies[0].name,0]]);
});

test('guided session gates selection and review, signals Windows once, and advances only on matching submission',async t=>{
  for(const proof of ['receipt','human']){
    let db={handled:[],history:[],current:null};let tail=Promise.resolve();
    const sent=[],popups=[];let reply='',reads=0;
    const runner=batchRunner({uuid:()=>proof,directory:'fixture',eligible:async()=>companies,popup:async r=>{popups.push(r.name);return true;},
      sessions:{start:async({prompt})=>{sent.push(prompt);return {sessionId:'ses_one'};},send:async(_,prompt)=>{sent.push(prompt);return {sent:true};},
        status:async()=>({status:'idle'}),lastReply:async()=>{reads++;return {reply};}},
      transact:fn=>{const p=tail.then(()=>fn(structuredClone(db),async next=>{db=structuredClone(next);}));tail=p.catch(()=>{});return p;}});
    t.after(runner.stop);
    const id=await runner.start({companyIds:['c0','c1'],workers:[{}]}); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sent.length,1);assert.doesNotMatch(sent[0],/虚构企业1/);
    const decision={worker:0,companyId:'c0',key:'K',kind:'choose'};
    await assert.rejects(runner.decide(id,decision));
    reply=JSON.stringify({batch:id,results:[{companyId:'c0',outcome:'已筛',remaining:1,note:'虚构岗位匹配',jobs:[job('K','广州')]}]});
    await runner.refresh(id);
    assert.equal(db.current.workers[0].step,'choose');const before=reads;
    await runner.refresh(id);assert.equal(reads,before);assert.equal(popups.length,1);assert.equal(sent.length,1);
    const clicks=await Promise.allSettled([runner.decide(id,decision),runner.decide(id,decision)]);
    assert.equal(clicks.filter(x=>x.status==='fulfilled').length,1);assert.equal(sent.length,2);
    const submitted={...decision,kind:'submitted',confirmed:true};
    await assert.rejects(runner.decide(id,submitted));
    reply=JSON.stringify({batch:id,companyId:'c0',jobKey:'K',step:'review',note:'已读回测试字段'});
    await runner.refresh(id);assert.equal(db.current.workers[0].step,'review');assert.equal(sent.length,2);
    if(proof==='receipt'){
      reply=JSON.stringify({batch:id,companyId:'c1',jobKey:'K',step:'receipt',note:'错误公司'});await runner.refresh(id);assert.equal(sent.length,2);
      reply=JSON.stringify({batch:id,companyId:'c0',jobKey:'K',step:'receipt',note:'虚构的本人提交成功回执'});await runner.refresh(id);
    }else await runner.decide(id,submitted);
    assert.equal(sent.length,3);assert.match(sent[2],/虚构企业1/);
    assert.equal(db.current.workers[0].reports[0].jobs[0].status,'已投');
    await assert.rejects(runner.decide(id,submitted));await runner.refresh(id);assert.equal(sent.length,3);
  }
});

test('authenticated batch route: add, dispatch, recover, collect and send consolidated report once', async t=>{
  const directory=fileURLToPath(new URL(`../../../.cache/batch-${randomUUID()}/`,import.meta.url));
  await fs.mkdir(directory,{recursive:true});
  let delivered=[], newSessions=[], sent=[], apps=[], workerCalls=0;
  let dispatchDone;
  const done = new Promise(resolve=>{dispatchDone=resolve;});
  const sessions = {
    status:async()=>({status:'idle'}),
    start:async input=>{newSessions.push(input); if(++workerCalls===2) dispatchDone(); return {sessionId:'ses_new'};},
    send:async(id,prompt)=>{if(id==='ses_inbox') delivered.push(prompt); else {sent.push([id,prompt]); if(++workerCalls===2) dispatchDone();} return {sent:true};},
    lastReply:async(id)=>({reply: replies.get(id) || ''}),
  };
  const replies = new Map();
  async function boot(){
    const app=createServiceServer({token:'fixture-token',projectRoot:directory,batchSessions:sessions});
    const {port}=await app.start(); apps.push(app);
    return async(path,body)=>{
      const result=await fetch(`http://127.0.0.1:${port}${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer fixture-token','content-type':'application/json'},body:body?JSON.stringify({directory,...body}):undefined});
      return result.json();
    };
  }
  t.after(async()=>{for(const app of apps) await app.stop();await fs.rm(directory,{recursive:true,force:true});});
  let api=await boot();
  const batch=(op,args={})=>api('/api/batch',{op,...args});
  assert.equal((await batch('add',{input:{names:['虚构甲','虚构乙','虚构甲']}})).ok,true);
  const state=await api(`/api/state?directory=${encodeURIComponent(directory)}`);
  assert.equal(state.state.companies.length,2);
  const input={workers:[{model:'demo/alpha'},{sessionId:'ses_existing'}],companyIds:state.state.companies.map(c=>c.id),returnTo:'ses_inbox'};
  const started=await batch('start',{input});
  assert.equal(started.ok,true,JSON.stringify(started.error));
  const id=started.current.id;
  await done;
  assert.equal((await batch('start',{input})).ok,false);
  assert.equal((await api('/api/command',{command:'user.start',input:{}})).ok,false);
  assert.equal(newSessions[0].model,'demo/alpha');
  assert.equal(sent[0][0],'ses_existing');
  for(const [index,sid] of ['ses_new','ses_existing'].entries()) {
    replies.set(sid,JSON.stringify({batch:id,results:[{companyId:input.companyIds[index],outcome:'无匹配',remaining:null,note:'虚构检索证据',jobs:[]}]}));
  }
  const result=await batch('refresh',{id});
  assert.equal(result.current.workers.every(w=>w.phase==='reported'),true);
  assert.equal(result.current.delivery,'sent');
  assert.equal(delivered.length,1);
  await batch('refresh',{id});assert.equal(delivered.length,1);
  await apps[0].stop();api=await boot();
  assert.equal((await batch('read')).current.id,id);
  assert.equal(newSessions.length,1);
  const ended=await batch('finish',{id,confirmed:true});assert.equal(ended.current.closed,true);
  assert.equal((await batch('start',{input})).ok,false);
});
