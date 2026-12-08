// A summary is a session report, never proof of a website submission.
export function publicUrl(value) {
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.href.length > 2000 ||
        [...u.searchParams.keys()].some(k => /token|secret|auth|session|ticket|password/i.test(k))) return '';
    return u.href;
  } catch { return ''; }
}

export function validateOverview(value) {
  const text = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
  if (!value || !['待选岗','待确认','待登录','暂不推进','待复核','待核对'].includes(value.state) ||
      !text(value.summary, 2000) || !text(value.nextAction, 1200) ||
      !Array.isArray(value.jobs) || value.jobs.length > 30 ||
      !Array.isArray(value.login) || value.login.length > 10) throw new Error('结果摘要格式无效。');
  return {
    state:value.state, summary:value.summary, nextAction:value.nextAction,
    jobs:value.jobs.map(j => {
      if (!j || !text(j.title,200) || !text(j.city,150) || !text(j.reason,1200) ||
          !['匹配','冲刺','待核','不匹配'].includes(j.fit)) throw new Error('岗位摘要格式无效。');
      return {title:j.title, city:j.city, reason:j.reason, fit:j.fit, url:publicUrl(j.url)};
    }),
    login:value.login.map(l => {
      if (!l || !text(l.site,150) || !text(l.note,1200) || typeof l.required !== 'boolean')
        throw new Error('登录事项格式无效。');
      return {site:l.site, note:l.note, required:l.required, url:publicUrl(l.url)};
    }),
  };
}

export function parseOverview(reply, companyId) {
  if (typeof reply !== 'string') return null;
  for (const block of [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].reverse()) {
    try {
      const value = JSON.parse(block[1]);
      if (value.schema === 'application-session-report.v1' && value.companyId === companyId)
        return validateOverview(value);
    } catch { /* Unstructured replies remain visible; never guess a decision. */ }
  }
  return null;
}

export function monitorSummary(run) {
  return (run?.workers || []).filter(w => w.monitor).map(w => {
    const m=w.monitor, o=m.overview;
    return `${w.companies.map(c=>c.name).join('、')}｜${o?.state || '待核对回报'}｜${m.status || '状态待核'}\n` +
      (o ? [o.summary, ...o.jobs.map(j=>`${j.fit}｜${j.city} · ${j.title}：${j.reason}${j.url ? ' '+j.url : ''}`),
        ...o.login.map(l=>`${l.required?'需登录':'登录暂不必'}｜${l.site}：${l.note}`), `下一步：${o.nextAction}`].join('\n') :
        m.reply || '尚无会话正文；不代表无匹配岗位。');
  }).join('\n\n');
}
