import { spawn } from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Fixed local executable and fixed packaged script; job titles are plain argv, never code.
export function selectionPopup(offer) {
  if (process.platform!=='win32' || !process.env.SystemRoot) return Promise.resolve(false);
  const titles=Array.from(new Set(offer.jobs.filter(j=>j.status==='可投').map(j=>`${j.city} · ${j.title}`))).slice(0,3);
  const body=offer.kind==='monitor' ? offer.body :
    [offer.name,...titles,'请在 OpenChamber「简历投递任务流」选择岗位。关闭提醒不会开始填写。'].join('\n');
  return new Promise(resolve=>{
    const title=offer.kind==='monitor'?'简历投递任务流 · 会话回报更新':'简历投递任务流 · 待选岗';
    const child=spawn(path.join(process.env.SystemRoot,'System32','wscript.exe'),['//Nologo',fileURLToPath(new URL('selection-popup.vbs',import.meta.url)),title,body],{shell:false,stdio:'ignore',windowsHide:false});
    child.once('error',()=>resolve(false));
    child.once('spawn',()=>resolve(true));
    child.unref();
  });
}
