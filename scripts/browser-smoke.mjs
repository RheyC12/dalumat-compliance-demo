import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root=process.cwd(),data=await mkdtemp(path.join(os.tmpdir(),'dalumat-browser-')),port=3178;
const env={...process.env,PORT:String(port),DALUMAT_DATA_DIR:data,HOST:'127.0.0.1'};
const server=spawn(process.execPath,['--import','tsx','src/server.ts'],{cwd:root,env,stdio:'ignore'});
let browser;
try{
  const base=`http://127.0.0.1:${port}`;let ready=false;
  for(let i=0;i<80;i++){try{if((await fetch(`${base}/healthz`)).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,250))}
  assert(ready,'demo server did not start');
  const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:process.platform==='win32'&&existsSync(edge)?{executablePath:edge}:{})});
  const out=path.join(root,'docs','screenshots');await mkdir(out,{recursive:true});
  const reviewer=await browser.newPage({viewport:{width:1440,height:1000}});const pageErrors=[];reviewer.on('pageerror',e=>pageErrors.push(e.message));
  await reviewer.goto(base);await reviewer.locator('[name=username]').fill('reviewer');await reviewer.locator('[name=password]').fill('Demo-review-2026!');await reviewer.getByRole('button',{name:'Sign in'}).click();await reviewer.getByText('Assessment portfolio').waitFor();
  await reviewer.screenshot({path:path.join(out,'dashboard.png'),fullPage:true});
  await reviewer.locator('.nav[data-view="requests"]').click();await reviewer.getByText('CONTROL / REQUEST').waitFor();
  const client=await browser.newPage({viewport:{width:1280,height:900}});await client.goto(base);await client.locator('[name=username]').fill('client');await client.locator('[name=password]').fill('Demo-client-2026!');await client.getByRole('button',{name:'Sign in'}).click();await client.locator('.nav[data-view="requests"]').click();await client.getByText('CONTROL / REQUEST').waitFor();
  const upload=client.locator('.upload-form').first();await upload.locator('input[type=file]').setInputFiles({name:'synthetic-account-review.txt',mimeType:'text/plain',buffer:Buffer.from('Fictional account owners reviewed on 2026-12-03.')});await upload.getByRole('button',{name:'Submit'}).click();await client.getByText('Rev 1').waitFor();
  await reviewer.reload();await reviewer.getByText('Assessment portfolio').waitFor();await reviewer.locator('.nav[data-view="requests"]').click();await reviewer.locator('.download').first().waitFor();await reviewer.screenshot({path:path.join(out,'evidence-requests.png'),fullPage:true});
  await reviewer.locator('.nav[data-view="findings"]').click();await reviewer.getByText('Reviewer workbench').waitFor();await reviewer.screenshot({path:path.join(out,'reviewer-workbench.png'),fullPage:true});
  await reviewer.locator('.nav[data-view="access"]').click();await reviewer.getByRole('button',{name:'Run reconciliation'}).click();await reviewer.getByText('ACCOUNTS EVALUATED').waitFor();await reviewer.screenshot({path:path.join(out,'access-reconciliation.png'),fullPage:true});
  await reviewer.setViewportSize({width:390,height:844});await reviewer.locator('.nav[data-view="overview"]').click();await reviewer.getByText('Assessment portfolio').waitFor();
  const width=await reviewer.evaluate(()=>({body:document.body.scrollWidth,viewport:innerWidth}));assert(width.body<=width.viewport,`mobile overflow: ${JSON.stringify(width)}`);await reviewer.screenshot({path:path.join(out,'dashboard-mobile.png'),fullPage:true});
  const other=await browser.newPage();await other.goto(base);await other.locator('[name=username]').fill('other-reviewer');await other.locator('[name=password]').fill('Demo-other-2026!');await other.getByRole('button',{name:'Sign in'}).click();await other.getByText('Quarterly readiness check — Q4').waitFor();assert.equal(await other.getByText('Annual controls review — 2026').count(),0);
  assert.deepEqual(pageErrors,[],'browser runtime errors');console.log('Browser smoke passed: login, client upload, reviewer views, reconciliation, responsive layout, and cross-tenant dashboard. Captured 5 synthetic screenshots.');
}finally{if(browser)await browser.close();server.kill();await rm(data,{recursive:true,force:true});}
