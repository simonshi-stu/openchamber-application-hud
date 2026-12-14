import test from 'node:test';
import assert from 'node:assert/strict';
import { batchRunner } from './batch-runner.js';
import { makeBatch, summaryText } from '../batch.js';
import { parseOverview, validateOverview } from '../session-overview.js';

const companies=Array.from({length:5},(_,i)=>({id:`demo-${i}`,name:`虚构公司${i}`,links:[]}));
const overview={state:'待确认',summary:'虚构岗位资格仍需核对，不代表可投。',nextAction:'先核对毕业窗口，未提交。',
  jobs:[{title:'虚构数据岗',city:'测试城市',fit:'待核',reason:'窗口待核',url:'https://example.invalid/job'}],
  login:[{site:'虚构招聘站',required:false,note:'暂不必登录',url:'javascript:alert(1)'}]};

function fixture() {
  const run=makeBatch({workers:companies.map(()=>({})),companyIds:companies.map(c=>c.id)},companies,'demo-batch');
  run.workers.forEach(w=>{w.phase='uncertain';});
  let db={version:1,current:run,history:[],handled:[]}, tail=Promise.resolve();
  const statuses=['idle','waiting','busy','idle','idle'];
  const replies=['虚构回报一','虚构登录待处理','虚构筛选中','','虚构回报五'];
  let broken=-1;
  const sent=[], popups=[];
  const deps={directory:'fixture',uuid:()=>'',eligible:async()=>companies,
    sessions:{start:async()=>{sent.push('start');},send:async()=>{sent.push('send');},
      status:async id=>{
        const i=Number(id.slice(-1));
        if(i===broken) throw Object.assign(new Error('private error text'),{code:'HOST_UNAVAILABLE',status:503});
        return {status:statuses[i]};
      },lastReply:async id=>({reply:replies[Number(id.slice(-1))]})},
    popup:async value=>{popups.push(value);return true;},
    transact:fn=>{
      const p=tail.then(()=>fn(structuredClone(db),async value=>{db=structuredClone(value);}));
      tail=p.catch(()=>{});return p;
    }};
  return {deps,statuses,replies,sent,popups,db:()=>db,setBroken:i=>{broken=i;},
    bindings:companies.map((c,i)=>({worker:i,companyId:c.id,sessionId:`ses_demo${i}`}))};
}

test('five existing sessions: read-only binding, partial progress, notification dedupe and recovery',async t=>{
  const f=fixture();let runner=batchRunner(f.deps);t.after(()=>runner.stop());
  await runner.attach('demo-batch',{confirmed:true,bindings:f.bindings});
  assert.equal(f.db().current.workers.filter(w=>w.monitor).length,5);
  assert.equal(f.db().current.workers[2].monitor.reply,'虚构筛选中');
  assert.equal(f.popups.length,1);
  assert.doesNotMatch(f.popups[0].body,/虚构公司2/);
  assert.deepEqual(f.sent,[]);
  await runner.refresh('demo-batch');assert.equal(f.popups.length,1);
  const w=f.db().current.workers[0];
  await runner.annotate('demo-batch',{worker:0,sessionId:w.sessionId,replyHash:w.monitor.replyHash,overview});
  assert.match(summaryText(f.db().current),/虚构数据岗/);
  await assert.rejects(runner.annotate('demo-batch',{worker:0,sessionId:'ses_foreign',replyHash:w.monitor.replyHash,overview}));
  await assert.rejects(runner.decide('demo-batch',{worker:0,companyId:'demo-0',kind:'choose',key:'unsafe'}));
  f.setBroken(0);await runner.refresh('demo-batch');
  assert.match(f.db().current.workers[0].monitor.error,/HOST_UNAVAILABLE/);
  assert.doesNotMatch(f.db().current.workers[0].monitor.error,/private error text/);
  assert.equal(f.db().current.workers[0].monitor.reply,'虚构回报一');
  assert.equal(f.db().current.workers[0].monitor.overview.summary,overview.summary);
  f.setBroken(-1);f.replies[0]='修改后的虚构回报';f.statuses[2]='idle';
  await runner.refresh('demo-batch');
  assert.equal(f.db().current.workers[0].monitor.overview,null);
  assert.equal(f.popups.length,2);
  await assert.rejects(runner.annotate('demo-batch',{worker:0,sessionId:w.sessionId,replyHash:w.monitor.replyHash,overview}));
  f.replies[1]='```json\n'+JSON.stringify({schema:'application-session-report.v1',companyId:'demo-1',...overview})+'\n```';
  await runner.refresh('demo-batch');
  assert.equal(f.db().current.workers[1].monitor.overview.state,'待确认');
  assert.match(f.popups.at(-1).body,/待确认.*\n虚构岗位资格/);
  assert.match(f.popups.at(-1).body,/待核：虚构数据岗/);
  runner.stop();runner=batchRunner(f.deps);
  await runner.resumeWatch();await runner.refresh('demo-batch');
  assert.equal(f.popups.length,3);assert.deepEqual(f.sent,[]);
});

test('bindings reject duplicate sessions, wrong companies and replacement of existing owners',async t=>{
  const f=fixture(), runner=batchRunner(f.deps);t.after(runner.stop);
  await assert.rejects(runner.attach('demo-batch',{confirmed:true,bindings:[f.bindings[0],{...f.bindings[1],sessionId:'ses_demo0'}]}));
  await assert.rejects(runner.attach('demo-batch',{confirmed:true,bindings:[{...f.bindings[0],companyId:'foreign'}]}));
  await runner.attach('demo-batch',{confirmed:true,bindings:f.bindings});
  await assert.rejects(runner.attach('demo-batch',{confirmed:true,bindings:[{...f.bindings[0],sessionId:'ses_other'}]}));
  assert.deepEqual(f.sent,[]);
});

test('structured summaries are company-bound, validated, and never infer success from free text',()=>{
  assert.equal(parseOverview('已投递，所有岗位都符合。','demo-0'),null);
  const text='```json\n'+JSON.stringify({schema:'application-session-report.v1',companyId:'demo-0',...overview})+'\n```';
  assert.equal(parseOverview(text,'other'),null);
  assert.equal(parseOverview(text,'demo-0').login[0].url,'');
  assert.throws(()=>validateOverview({...overview,state:'已投递'}));
  const unsafe=validateOverview({...overview,jobs:[{...overview.jobs[0],url:'https://example.invalid/job?token=secret'}]});
  assert.equal(unsafe.jobs[0].url,'');
});
