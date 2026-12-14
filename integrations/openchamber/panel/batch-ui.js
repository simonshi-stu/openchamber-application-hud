import { REGION, rankedReport, region, summaryText } from '../batch.js';

const phaseName = { reserved:'分派中或回执待核', failed:'未分派', uncertain:'派发待核', running:'办理中', waiting:'待本人操作', review:'待核对回报', reported:'已回报' };
const node = (tag, text = '') => Object.assign(document.createElement(tag), {textContent:text});
const norm = p => String(p || '').replaceAll('\\','/').replace(/\/$/,'').replace(/^[A-Z]:/, m => m.toLowerCase());

export function mountBatch({host,state,reload}) {
  const el = id => document.getElementById('batch-'+id);
  const note = s => { el('note').textContent = s; };
  let data = {}, slots = [], sessions = [], picked = new Set(), busy = false, timer, loading = false;
  let activeSession = null;
  const off = host.onSession(s => {
    activeSession = s;
    el('autoreturn').disabled = !s;
    if (!s) el('autoreturn').checked = false;
  });
  for (let i=1; i<=10; i++) el('count').add(new Option(String(i), String(i)));
  function reset() {
    clearTimeout(timer);
    data = {}; slots = []; sessions = []; picked.clear(); busy = loading = false;
    for (const field of ['context','names','shared','directory']) el(field).value = '';
    el('count').value = '1'; el('mode').value = 'same'; el('confirm').checked = false;
    el('autoreturn').checked = !!activeSession;
    el('models').replaceChildren(); note(''); renderWorkers(); paint();
  }
  const available = () => (state.workbench?.companies || []).filter(c => c.coreStatus === 'queued' && c.application.kind === 'none' &&
    !(data.handled || []).includes(c.id) && !(state.workbench?.ledger?.applications || []).some(a => a.companyId === c.id));
  function renderPool() {
    const companies = available(), all = el('all');
    picked = new Set([...picked].filter(k => companies.some(c => c.id === k)));
    all.checked = companies.length > 0 && picked.size === companies.length;
    all.indeterminate = picked.size > 0 && !all.checked;
    const box = el('pool'); box.replaceChildren();
    for (const c of companies) {
      const label = node('label'); label.className = 'check-row';
      const check = node('input'); check.type = 'checkbox'; check.checked = picked.has(c.id);
      check.onchange = () => { if (check.checked) picked.add(c.id); else picked.delete(c.id); renderPool(); controls(); };
      label.append(check, document.createTextNode(c.name)); box.append(label);
    }
    if (!companies.length) box.textContent = state.workbench ? '暂无可分派公司。可批量加入名称，或到「公司明细」添加招聘链接。' : '尚未载入项目公司池。';
  }
  function renderWorkers() {
    const box = el('workers'); box.replaceChildren();
    const same = el('mode').value === 'same';
    el('shared-label').hidden = !same;
    for (let i=0; i<Number(el('count').value); i++) {
      const slot = slots[i] ||= { sessionId:'', model:'' };
      const row = node('div'); row.className = 'worker'; row.append(node('span',`会话 ${i+1}`));
      const select = node('select'); select.className = 'native-select'; select.ariaLabel = `会话 ${i+1} 来源`;
      select.add(new Option('新建工作会话',''));
      for (const s of sessions) select.add(new Option(s.title || s.id, s.id));
      if (slot.sessionId && !sessions.some(s => s.id === slot.sessionId)) slot.sessionId = '';
      select.value = slot.sessionId; select.onchange = () => { slot.sessionId = select.value; renderWorkers(); controls(); };
      row.append(select);
      if (!same && !slot.sessionId) {
        const input = node('input'); input.className = 'native-input'; input.placeholder = '模型 ID，留空用宿主默认';
        input.ariaLabel = `会话 ${i+1} 模型`; input.setAttribute('list','batch-models'); input.value = slot.model;
        input.oninput = () => { slot.model = input.value; }; row.append(input);
      }
      if (slot.sessionId) row.append(node('small','沿用此会话模型'));
      box.append(row);
    }
  }
  function controls() {
    const run = data.previous || data.current, open = data.current && !data.current.closed;
    el('start').disabled = !state.directory || !data.loaded || busy || !!open || picked.size < Number(el('count').value);
    const serial = state.workbench?.queue?.coreState === 'running';
    if (serial) el('start').disabled = true;
    el('start').textContent = open ? '当前批次尚未归档' : serial ? '请先到「公司明细」暂停顺序队列' : `开始并行办理${picked.size ? ` · ${picked.size} 家` : ''}`;
    const reason=!state.directory ? '请先在顶部选择公司池所在项目。'
      : !data.loaded ? '正在读取任务流；读取失败的原因会显示在页面底部，可点「刷新」。'
      : open ? '已有未归档批次，请在下方继续办理。'
      : serial ? '顺序队列正在运行，请先到「公司明细」暂停，避免重复办理。'
      : !available().length ? '当前项目没有待投公司。若已有公司清单，请在顶部切换到它所在的项目。'
      : !picked.size ? `公司池已载入 ${available().length} 家，请勾选本轮要办理的公司。`
      : picked.size < Number(el('count').value) ? `已选 ${picked.size} 家，少于 ${el('count').value} 个会话；增加公司或减少会话数。`
      : busy ? '正在处理，请勿重复点击。' : '可以开始。点击后才会创建或派发工作会话。';
    el('start-reason').textContent=reason;el('start').title=reason;
    for (const id of ['add','list','refresh']) el(id).disabled = !state.directory || busy;
    for (const id of ['copy','return']) el(id).disabled = !run || busy;
    el('end').hidden = !open || !!data.previous;
    el('finish').disabled = busy || !el('confirm').checked;
    el('watch').hidden = !open || !!data.previous || !data.current.workers.some(w=>w.monitor);
    el('watch').disabled = busy;
    el('remind').hidden=el('watch').hidden;el('remind').disabled=busy;
  }
  const link = (url, label) => {
    const a=node('a',label); a.href=url; a.rel='noreferrer noopener'; a.target='_blank'; return a;
  };
  function paintMonitor(row,w) {
    const m=w.monitor, o=m.overview;
    row.classList.add('session-monitor');
    row.append(node('p',`会话：${({busy:'运行中',idle:'本轮已结束',waiting:'等待本人操作'})[m.status] || '待核'} · ${o?.state || '待核对回报'}`));
    if(m.error) {const p=node('p',m.error);p.className='form-error';row.append(p);}
    if(o) {
      row.append(node('p',o.summary));
      for(const j of o.jobs) {
        const p=node('p',`${j.fit}｜${j.city} · ${j.title}\n${j.reason} `);p.className='session-job';
        if(j.url) p.append(link(j.url,'岗位详情')); row.append(p);
      }
      row.append(node('h4','登录与下一步'));
      for(const l of o.login) {
        const p=node('p',`${l.required?'需登录':'暂不必登录'}｜${l.site}：${l.note} `);
        if(l.url) p.append(link(l.url,'对应入口')); row.append(p);
      }
      if(!o.login.length) row.append(node('p','没有已确认的登录请求；不代表账号已登录。'));
      row.append(node('p',`下一步：${o.nextAction}`),node('small',m.overviewSource));
    } else {
      row.append(node('p','尚无结构化分类；下面显示原始回报，不自动判为符合、跳过或已投。'));
    }
    const detail=node('details'); detail.open=!o;
    detail.append(node('summary',m.reply?'查看会话最新原文':'尚无会话正文'));
    const text=node('div',m.reply || '会话尚未返回正文；不代表没有匹配岗位。');text.className='session-reply';
    detail.append(text);row.append(detail);
    if(m.truncated) row.append(node('small','原文过长，此处显示前 64,000 字符；完整内容见原会话。'));
    row.append(node('small',`最近状态变更：${m.checkedAt?new Date(m.checkedAt).toLocaleTimeString():'未读取'} · ${m.notification==='requested'?'已请求 Windows 提醒（屏幕显示未验证）':m.notification==='unavailable'?'Windows 提醒不可用，请查看本面板':'收到新回报后提醒'}`));
  }
  function paint() {
    renderPool(); controls();
    const run = data.previous || data.current, hist = el('history');
    hist.replaceChildren(new Option('当前批次',''), ...(data.history || []).slice().reverse().map(r => new Option(new Date(r.created).toLocaleString(),r.id)));
    hist.value = data.previous?.id || '';
    const progress = el('progress'), results = el('results'); progress.replaceChildren(); results.replaceChildren();
    el('monitor-status').textContent='';
    progress.classList.remove('session-grid');
    if (!run) {progress.textContent = '暂无批次。加入公司和选择会话不会自动启动。'; return;}
    const dashboard=el('dashboard');
    if(dashboard.parentElement.firstElementChild!==dashboard) dashboard.parentElement.prepend(dashboard);
    const monitored=run.workers.filter(w=>w.monitor);
    if(monitored.length) {
      progress.classList.add('session-grid');
      const count=predicate=>monitored.filter(w=>predicate(w.monitor)).length;
      el('monitor-status').textContent=`${monitored.length} 个会话已接入 · ${count(m=>!!m.reply)} 个已有回报 · ${count(m=>m.status==='busy')} 个运行中 · ${count(m=>m.overview?.login.some(l=>l.required))} 家需登录 · ${count(m=>m.overview?.state==='暂不推进')} 家暂不推进。`+
        (run.closed?' 已归档。':run.watchUntil>Date.now()?` 后台同步至 ${new Date(run.watchUntil).toLocaleTimeString()}；关闭面板期间继续，不派发任务。`:' 后台同步已到期；面板打开时仍刷新，可延长。');
    }
    if (run.returnTo && run.delivery!=='panel') results.append(node('p',({pending:'汇总待发回',unconfirmed:'汇总回执待核，不会重复发送',sent:'汇总已发回接收会话'})[run.delivery]));
    for (const [i,w] of run.workers.entries()) {
      const current=w.companies[w.cursor];
      const stage=({search:'打开网页 / 登录 / 筛岗',choose:'待你选岗',fill:'填写中',review:'待你复核并在网页提交',blockedFill:'资料待补',done:'已办完'})[w.step];
      const row = node('div');
      row.append(node('h3',`${i+1}. ${current?.name || w.companies.map(c=>c.name).join('、')}`));
      if(!w.monitor) row.append(node('p',`${stage?stage+' · ':''}${phaseName[w.phase] || '需核对'}${w.message ? ' · '+w.message : ''}`));
      if (w.sessionId) {
        const b = node('button','打开会话'); b.type='button'; b.className='btn ghost';
        b.onclick = () => host.openSession(w.sessionId).catch(e => note(e.message)); row.append(b);
      }
      progress.append(row);
      if(w.monitor) {paintMonitor(row,w);continue;}
      if(!run.closed && !data.previous && !w.sessionId && ['failed','uncertain'].includes(w.phase)) {
        const form=node('div'), input=node('input');input.className='native-input';input.placeholder='已有会话 ID（ses_…）';
        input.ariaLabel=`${current?.name} 的已有会话 ID`;
        const button=node('button','确认对应公司，只读接入');button.className='btn outline';button.type='button';button.disabled=busy;
        button.onclick=async()=>{
          if(busy)return;
          const generation=state.generation;busy=true;controls();
          try{await request('attach',{id:run.id,input:{confirmed:true,bindings:[{worker:i,companyId:current.id,sessionId:input.value.trim()}]}});}
          catch(e){if(generation===state.generation)note(e.message);}
          finally{if(generation===state.generation){busy=false;paint();schedule();}}
        };
        form.append(input,button,node('small','只绑定并读取此会话，不重发筛岗任务，不自动填写或推进。'));row.append(form);
      }
      if (!run.closed && !data.previous && current) {
        const decide=(title,kind,key,confirmed=false)=>{
          const b=node('button',title); b.type='button';b.className='btn outline';b.disabled=busy;
          b.onclick=async()=>{
            if (busy) return;
            const gen=state.generation; busy=true; controls(); b.disabled=true;
            try { await request('decide',{id:run.id,input:{kind,key,confirmed,companyId:current.id,worker:i}}); }
            catch(e){if(gen===state.generation) note(e.message);}
            finally{if(gen===state.generation){busy=false;paint();schedule();}}
          };return b;
        };
        if(w.step==='choose'){
          if(w.popup==='unavailable') row.append(node('p','Windows 提醒不可用；可直接在这里选岗。'));
          const seen=new Set();
          for(const j of [...w.offer.jobs].sort((a,b)=>region(a.city)-region(b.city))){
            const p=node('p',`${j.city} · ${j.title} · ${j.channel} · ${j.status}：${j.reason} `);
            if(j.status==='可投' && !seen.has(j.key) && !w.offer.jobs.some(x=>x.key===j.key && ['待核','已投'].includes(x.status))){
              p.append(decide('选此岗并开始填写','choose',j.key)); seen.add(j.key);
            }
            row.append(p);
          }
          row.append(decide('本家不选，继续下一家','skip',null,true));
        } else if(w.step==='review'){
          row.append(node('p','请在招聘网页复核并亲自提交。若未读到成功回执，可在实际提交后记录：'),
            decide('我已在网页提交，继续下一家','submitted',w.selected,true));
        }
      }
    }
    const ranked = rankedReport(run);
    if (!ranked.length) {
      if(!monitored.length) results.append(node('p','等待可核对的岗位回报；会话结束不等于投递成功。'));
      return;
    }
    for (const r of ranked) {
      const d = node('details'); d.append(node('summary',`${REGION[r.tier] || '未列候选'} · ${r.name} · 可投 ${r.count ?? '待核'} · ${r.outcome}`));
      for (const j of r.jobs) {
        const p = node('p',`${j.city} · ${j.title} · ${j.channel} · ${j.status}：${j.reason} `);
        if (j.url) {const a=node('a','职位详情'); a.href=j.url; a.rel='noreferrer noopener'; a.target='_blank'; p.append(a);}
        d.append(p);
      }
      d.append(node('p',r.note)); results.append(d);
    }
  }
  async function request(op, extra = {}) {
    const gen = state.generation, directory = state.directory;
    if (!directory) throw new Error('请在投递资料所在的项目打开插件。');
    const response = await host.serviceRequest({method:'POST',path:'/api/batch',body:JSON.stringify({directory,op,...extra})});
    if (gen !== state.generation) return false;
    let body; try { body=JSON.parse(response.body); } catch { /* report as a host error */ }
    if (!body?.ok) throw new Error(body?.error?.message || '任务流服务不可用；请检查插件版本及会话权限。');
    if (!data.loaded) {
      if (!el('context').value) el('context').value=body.current?.context || body.suggestedContext || '';
      if (!el('directory').value) el('directory').value=body.current?.workerDirectory || body.suggestedDirectory || '';
      const models=new Set([...(body.suggestedModels || []), ...Array.from(el('models').options,o=>o.value)]);
      el('models').replaceChildren(...[...models].map(m=>new Option(m,m)));
    }
    data = {...body,loaded:true}; paint(); return true;
  }
  function schedule() {
    clearTimeout(timer);
    if (!data.current || data.current.closed || data.previous) return;
    timer = setTimeout(async () => {
      if (busy || loading || state.activeTab !== 'batch' || document.hidden) {schedule(); return;}
      const generation = state.generation; loading = true;
      try { await request('refresh',{id:data.current.id,input:{automatic:true}}); } catch (e) { if (generation === state.generation) note(e.message); }
      finally { if (generation === state.generation) {loading=false; schedule();} }
    },7000);
  }
  async function sync() {
    renderPool(); controls();
    if (!state.directory || loading || busy) return;
    const generation = state.generation; loading=true;
    try { await request('read',data.previous ? {id:data.previous.id}:{}); }
    catch (e) {if (generation === state.generation) note(e.message);}
    finally {if (generation === state.generation) {loading=false; schedule();}}
  }
  function action(id, fn, event='click') {
    el(id).addEventListener(event,async () => {
      if (busy) return;
      busy=true; const generation=state.generation; note(''); controls();
      try {await fn(generation);} catch (e) {if(generation===state.generation) note(e.message);}
      finally {if (generation===state.generation) {busy=false; controls(); schedule();}}
    });
  }
  el('all').onchange=()=>{picked=el('all').checked?new Set(available().map(c=>c.id)):new Set(); renderPool(); controls();};
  el('count').onchange=el('mode').onchange=()=>{renderWorkers();controls();};
  el('confirm').onchange=controls;
  action('add', async gen => {
    const names = el('names').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if (!names.length) throw new Error('请先输入公司名称，每行一家。');
    if (!await request('add',{input:{names}})) return;
    el('names').value=''; await reload(); if(gen===state.generation) note('公司池已更新；同名条目不会重复加入。');
  });
  action('list', async gen => {
    const projects=await host.listProjects();
    const workDirectory=el('directory').value.trim() || state.directory;
    const project=projects.projects.find(p=>norm(p.directory)===norm(workDirectory));
    if (!project) throw new Error('当前目录不在项目列表中；可新建工作会话，或在投递项目打开插件。');
    const snapshot=await host.listSessions(project.id);
    if(gen!==state.generation) return;
    if(snapshot.state!=='ready') throw new Error('会话清单尚未就绪，请稍后再读取。');
    sessions=snapshot.sessions.filter(s=>!s.archivedAt && !s.parentId && s.activity==='idle' && norm(s.directory)===norm(workDirectory));
    renderWorkers(); note(`已读取 ${sessions.length} 个同项目空闲会话；运行中或待本人操作的会话不会被占用。`);
  });
  action('start',async () => {
    const workers=slots.slice(0,Number(el('count').value)).map(s=>s.sessionId ? {sessionId:s.sessionId} :
      {model:(el('mode').value==='same'?el('shared').value:s.model).trim()});
    const returnTo = el('autoreturn').checked ? activeSession?.id : '';
    if (await request('start',{input:{workers,companyIds:[...picked],context:el('context').value.trim(),workerDirectory:el('directory').value.trim(),returnTo}})) {
      picked.clear(); el('confirm').checked=false; renderPool(); note('已保留本批公司；派发回执和办理结果会在下方更新。');
    }
  });
  action('history',()=>request('read',{id:el('history').value}), 'change');
  action('refresh',() => data.current && !data.current.closed && !data.previous ? request('refresh',{id:data.current.id}):request('read',{id:data.previous?.id}));
  action('watch',()=>request('watch',{id:data.current.id}));
  action('remind',async()=>{
    await request('remind',{id:data.current.id});
    note('已请求 Windows 显示当前结果；关闭提醒不表示选岗或提交。');
  });
  action('finish',async()=>{if(await request('finish',{id:data.current.id,confirmed:el('confirm').checked})) {el('confirm').checked=false;note('批次已归档。');}});
  action('copy',async()=>{await host.writeClipboard(summaryText(data.previous||data.current));note('汇总已复制。');});
  action('return',async()=>{await host.compose({text:summaryText(data.previous||data.current),mode:'append'});note('汇总已加入聊天草稿，未发送新任务。');});
  window.addEventListener('pagehide',()=>{clearTimeout(timer);off();});
  return {reset, sync:()=>{
    const models = new Set([...(data.suggestedModels || []), activeSession?.model, ...Object.values(state.workbench?.models || {}).map(r=>r.provider && r.model ? `${r.provider}/${r.model}` : '')].filter(s=>typeof s==='string' && s.includes('/')));
    el('models').replaceChildren(...[...models].map(m=>new Option(m,m))); void sync();
  }};
}
