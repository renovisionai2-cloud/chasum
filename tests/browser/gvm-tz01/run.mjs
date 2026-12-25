// node tests/browser/gvm-tz01/run.mjs <evidence-dir> before|after
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import ts from 'typescript';
import {chromium,webkit,expect} from '@playwright/test';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createRuntime} from './runtime.mjs';
import http from 'node:http';import https from 'node:https';import net from 'node:net';
const root=process.cwd(),out=resolve(process.argv[2]),phase=process.argv[3];
if(!['before','after'].includes(phase))throw Error('Explicit phase required');
for(const key of Object.keys(process.env))if(/SUPABASE|VERCEL|RESEND|TWILIO|STRIPE|TOKEN|SECRET|PASSWORD|DATABASE_URL|PGHOST|PGSERVICE/.test(key))throw Error('Credential/config environment forbidden: '+key);
await mkdir(out,{recursive:false});
const blocked=[];
globalThis.fetch=async()=>{blocked.push('node-fetch');throw Error('External fetch forbidden')};
for(const mod of [http,https])for(const method of ['request','get']){const original=mod[method];mod[method]=function(...args){const arg=args[0];const host=typeof arg==='string'||arg instanceof URL?new URL(arg).hostname:(arg.hostname??arg.host??'localhost');if(!['127.0.0.1','localhost','::1'].includes(host)){blocked.push(String(host));throw Error('Non-loopback HTTP denied')}return original.apply(this,args)}};
const connect=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...args){let a=args[0];if(Array.isArray(a))a=a[0];const host=typeof a==='object'?a.host:args[1];if(host&&typeof host==='string'&&!['localhost','127.0.0.1','::1'].includes(host)&&!host.startsWith('/private/tmp/gvm-tz01-pg-')){blocked.push(host);throw Error('External socket denied')}return connect.apply(this,args)};
let runtime,server,browser,context,lastPage;const results=[],extras=[],fixtureCleanup=[],errors=[],browserErrors=[];
try{
 runtime=createRuntime(out);globalThis.__tz01=runtime;
 const virtual=new Map([['\0tz01:next-cache', 'export const revalidatePath=()=>{};']]);
 const ssrStubs={
  '@/lib/actions/business':`export async function getOrCreateBusiness(){return globalThis.__tz01.cfg.business}`,
  '@/lib/actions/location':`export async function getLocations(){return globalThis.__tz01.cfg.locations};export async function getLocationScope(){return {mode:'single',locationId:globalThis.__tz01.cfg.location.id}};export async function getActiveLocationId(){return globalThis.__tz01.cfg.location.id}`,
  '@/lib/supabase/server':`export async function createClient(){return globalThis.__tz01.client}`,
  '@/lib/supabase/service':`export function createServiceClient(){return globalThis.__tz01.client}`,
  '@/lib/booking-engine/events':`export const createBookingEvent=x=>x;export const emitBookingEvent=x=>globalThis.__tz01.event(x);`,
  '@/lib/booking-engine/conflicts/audit':`export const logAppointmentChange=async x=>globalThis.__tz01.log({stage:'audit',...x});`,
  '@/lib/notifications/booking-delivery':`export const deliverBookingNotifications=async id=>globalThis.__tz01.notify(id);`,
  '@/lib/communications/delivery':`export const sendEmail=async()=>{throw Error('External delivery forbidden')};export const sendSMS=sendEmail;`,
  'next/cache':`export const revalidatePath=()=>{};`,
  'server-only':`export {};`,
 };
 server=await createServer({root,configFile:false,define:{'process.env':'{}'},cacheDir:join(out,'vite-cache'),plugins:[{
  name:'tz01-contained-boundaries',enforce:'pre',
  configureServer(s){s.middlewares.use(async(req,res,next)=>{
   if(!req.url?.startsWith('/__fixture/'))return next();
   res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');
   try{
    if(req.url==='/__fixture/config')return res.end(JSON.stringify(runtime.cfg));
    if(req.url==='/__fixture/appointments')return res.end(JSON.stringify(runtime.appointments()));
    if(req.url!=='/__fixture/action'||req.method!=='POST')throw Error('Unsupported fixture route');
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const {name,args}=JSON.parse(Buffer.concat(chunks));
    let result;
    if(['createAppointment','updateAppointment'].includes(name)){
     const fd=new FormData();for(const [k,v] of args[1].__form)fd.set(k,v);
     runtime.log({stage:'submitted-start_time',action:name,start_time:fd.get('start_time'),fields:Object.fromEntries(fd)});
     const m=await server.ssrLoadModule('/lib/actions/appointments.ts?tz-real');result=await m[name]({},fd);
    }else if(name==='previewBookingSheetAvailability')result={slots:runtime.slots(args[0].date).map(start=>({start,end:new Date(Date.parse(start)+1800000).toISOString(),score:1})),emptyReason:null,alternativeStaff:[],alternativeDays:[]};
    else if(name==='getDashboardAvailableSlots')result=runtime.slots(typeof args[0]==='object'?args[0].date:args[2]);
    else if(name==='getEligibleStaffForBooking')result=runtime.cfg.staff;
    else if(['getBookingSheetCustomerSnapshot','getCustomerProfile','loadAppointmentFinancialActivity'].includes(name))result=null;
    else if(name==='loadAppointmentCommunicationsAction')result={items:[]};
    else if(['listPackages','getAppointmentTimeline','getAppointmentChanges','listAppointmentPayments'].includes(name))result=[];
    else if(name==='getAppointmentById')result=runtime.appointments().find(x=>x.id===args[0]);
    else throw Error('Unapproved fixture action '+name);
    res.end(JSON.stringify(result));
   }catch(e){errors.push(e.stack);res.statusCode=500;res.end(JSON.stringify({error:e.message}))}
  })},
  async resolveId(id,importer,options){
   if(virtual.has(id))return id;
   if(id.includes('?tz-real'))return;
   const key=id.startsWith(root+'/')?'@/'+id.slice(root.length+1).replace(/\.tsx?$/,''):id;
   let code;
   if(options?.ssr)code=ssrStubs[key];
   else if(key.startsWith('@/lib/actions/')){
    const file=await readFile(resolve(root,key.replace('@/','')+'.ts'),'utf8');const ast=ts.createSourceFile(key,file,ts.ScriptTarget.Latest,true);
    const names=ast.statements.flatMap(s=>{if(ts.isExportDeclaration(s)&&s.exportClause&&ts.isNamedExports(s.exportClause))return s.exportClause.elements.filter(e=>!e.isTypeOnly).map(e=>e.name.text);if(!s.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword))return [];if(ts.isFunctionDeclaration(s))return [s.name.text];if(ts.isVariableStatement(s))return s.declarationList.declarations.map(d=>d.name.text);return []});
    code=`const call=async(name,args)=>{const safe=args.map(x=>x instanceof FormData?{__form:[...x]}:x);const r=await fetch('/__fixture/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name,args:safe})});const v=await r.json();if(!r.ok)throw Error(v.error);return v};`+names.map(n=>`export const ${n}=(...args)=>call('${n}',args);`).join('\n');
   }else if(key==='next/navigation')code=`export const useRouter=()=>({refresh(){},push(){},replace(){}});export const usePathname=()=>'/dashboard/calendar';export const useSearchParams=()=>new URLSearchParams();`;
   else if(key==='next/link')code=`import React from 'react';export default function Link({children,...props}){return React.createElement('a',props,children)}`;
   else if(key==='@/providers/toast-provider')code=`export const useToast=()=>({toast(...args){window.__toasts??=[];window.__toasts.push(args)}})`;
   if(code!==undefined){const name='\0tz01:'+String(options?.ssr)+':'+key;virtual.set(name,code);return name}
   if(!options?.ssr&&(key.includes('supabase')||key==='server-only'))throw Error('Hosted module reached browser');
  },load(id){return virtual.get(id)}
 },react()],resolve:{alias:{'@':root,'next/cache':'\0tz01:next-cache'}},server:{host:'127.0.0.1',port:0,watch:{ignored:['**/.next/**']}},ssr:{noExternal:['next']}});
 await server.listen();const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
 await writeFile(join(out,'local-server.json'),JSON.stringify({origin,host:'127.0.0.1',source:root,phase},null,2));
 runtime.loadContext=(await server.ssrLoadModule('/lib/notifications/booking-delivery.ts?tz-real')).loadAppointmentNotifyContext;
 runtime.render=(await server.ssrLoadModule('/lib/communications/templates/index.ts')).renderEmailTemplate;
 const cache=(await server.ssrLoadModule('/lib/booking-engine/availability/cache.ts'));
 for(const [engine,launcher] of [['chromium',chromium],['webkit',webkit]]){
  browser=await launcher.launch({headless:true});
  for(const device of ['America/Port_of_Spain','America/Toronto'])for(const date of ['2026-12-29','2027-07-29'])for(const mode of ['create','reschedule']){
   if(process.argv[4]==='extras'||(process.argv[4]==='first'&&results.length))continue;
   console.log('START',engine,device,date,mode);
   const key=`${phase}-${engine}-${device.split('/')[1]}-${date}-${mode}`;runtime.setup(date,'America/Toronto',key);cache.clearAvailabilityCache();
   context=await browser.newContext({viewport:{width:390,height:844},timezoneId:device,isMobile:true,hasTouch:true,serviceWorkers:'block'});
   const external=[],pageErrors=[];await context.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort()});
   const page=await context.newPage();lastPage=page;page.setDefaultTimeout(30000);page.setDefaultNavigationTimeout(120000);page.on('pageerror',e=>{pageErrors.push(e.message);browserErrors.push(e.stack)});await page.clock.setFixedTime(new Date('2026-12-16T16:00:00Z'));
   await page.goto(origin+'/tests/browser/gvm-tz01/index.html');
   const browserZone=await page.evaluate(d=>({zone:Intl.DateTimeFormat().resolvedOptions().timeZone,offset:new Date(d+'T16:45:00Z').getTimezoneOffset()}),date);
   expect(browserZone.zone).toBe(device);expect(browserZone.offset).toBe(device==='America/Toronto'&&date==='2026-12-29'?300:240);
   await page.getByRole('button',{name:'New appointment',exact:true}).click();
   await page.getByRole('button',{name:'Available time',exact:true}).click();
   if(mode==='reschedule')await page.locator('button[role="option"]').first().click();else await page.getByRole('option',{name:'11:45 AM',exact:true}).click();
   if(mode==='reschedule'){
    await expect(page.getByRole('button',{name:'Confirm appointment',exact:true})).toBeEnabled();await page.getByRole('button',{name:'Confirm appointment',exact:true}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByTestId('saved-id')).toBeVisible();
    await page.getByRole('button',{name:'Reschedule saved appointment',exact:true}).click();await writeFile(join(out,key+'-edit-open.html'),await page.content());
    await page.getByRole('button',{name:'Available time',exact:true}).click();await page.getByRole('option',{name:'11:45 AM',exact:true}).click();
    const originalStart=runtime.appointments()[0].start_time;await page.getByRole('button',{name:'Keep original time',exact:true}).click();expect(await page.locator('input[name="start_time"]').inputValue()).toBe(originalStart);
    await page.getByRole('button',{name:'Available time',exact:true}).click();await page.getByRole('option',{name:'11:45 AM',exact:true}).click();
   }
   const noticeOffset=runtime.notifications.length;const beforeRows=runtime.appointments(),selected=await page.locator('input[name="start_time"]').inputValue();
   const review=await page.getByRole('region',{name:'Review appointment'}).textContent();
   const banner=await page.getByRole('region',{name:'Selected appointment'}).textContent();
   await page.getByRole('region',{name:'Review appointment'}).scrollIntoViewIfNeeded();await page.screenshot({path:join(out,key+'-review.png'),fullPage:false});
   const submit=page.getByRole('button',{name:mode==='create'?'Confirm appointment':'Save changes',exact:true});await expect(submit).toBeEnabled();await submit.click();
   await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByTestId('saved-id')).toBeVisible();
   const persisted=runtime.appointments();expect(persisted).toHaveLength(1);if(mode==='reschedule')expect(persisted[0].id).toBe(beforeRows[0].id);
   const calendar=await page.getByTestId('calendar').textContent();
   await page.getByRole('button',{name:'Open saved drawer'}).click();await expect(page.getByRole('dialog')).toBeVisible();const drawer=await page.getByRole('dialog').textContent();await page.screenshot({path:join(out,key+'-drawer.png')});
   const expected=date==='2026-12-29'?'2026-12-29T16:45:00.000Z':'2027-07-29T15:45:00.000Z';expect(runtime.instant(date,'11:45')).toBe(expected);
   const row={key,engine,browserVersion:browser.version(),device,browserZone,locationZone:runtime.cfg.location.timezone,date,chosenLabel:'11:45 AM',rawSlot:selected,review,banner,expectedStart:expected,persisted,calendar,drawer,trace:runtime.trace,notices:runtime.notifications.slice(noticeOffset).map(x=>({template:x.template,inputStart:x.input.startTime,inputEnd:x.input.endTime,timezone:x.input.timezone,text:x.rendered.text})),external,pageErrors};
   row.matchesContract=selected===expected&&persisted[0].start_time===expected;row.firstDivergence=row.matchesContract?null:'slot label before submission';
   results.push(row);await writeFile(join(out,'results.json'),JSON.stringify(results,null,2));
   expect(external).toEqual([]);expect(pageErrors).toEqual([]);
   if(phase==='after'){expect(row.matchesContract).toBe(true);expect(persisted[0].end_time).toBe(new Date(Date.parse(expected)+1800000).toISOString());expect(runtime.trace.filter(x=>x.stage==='writer-requestedStart').at(-1).requestedStart).toBe(selected);expect(runtime.trace.filter(x=>x.stage==='database-write'&&x.kind==='appointments'&&x.mode==='insert')).toHaveLength(1);expect(runtime.trace.filter(x=>x.stage==='database-write'&&x.kind==='appointments'&&x.mode==='update')).toHaveLength(mode==='reschedule'?1:0);expect(review).toContain('11:45');expect(banner).toContain('11:45');expect(calendar).toContain('11:45');expect(drawer).toContain('11:45');expect(row.notices).toHaveLength(3);for(const n of row.notices){expect(n.inputStart).toBe(expected);expect(n.text).toContain('11:45');}}
   await context.close();context=null;
   // New browser context in the other device zone; reads the existing PostgreSQL row.
   const other=device==='America/Toronto'?'America/Port_of_Spain':'America/Toronto';context=await browser.newContext({viewport:{width:390,height:844},timezoneId:other,serviceWorkers:'block'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());const reopen=await context.newPage();reopen.setDefaultNavigationTimeout(120000);await reopen.goto(origin+'/tests/browser/gvm-tz01/index.html');await reopen.getByRole('button',{name:'Read saved appointment'}).click();await expect(reopen.getByTestId('saved-id')).toHaveText(persisted[0].id);await reopen.getByRole('button',{name:'Open saved drawer'}).click();await expect(reopen.getByRole('dialog')).toBeVisible();row.reopened={device:other,zone:await reopen.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),drawer:await reopen.getByRole('dialog').textContent(),rows:runtime.appointments()};expect(row.reopened.zone).toBe(other);expect(row.reopened.rows).toHaveLength(1);expect(row.reopened.rows[0].start_time).toBe(persisted[0].start_time);if(phase==='after')expect(row.reopened.drawer).toContain('11:45');await context.close();context=null;
   await writeFile(join(out,'results.json'),JSON.stringify(results,null,2));console.log(key,row.matchesContract?'MATCH':'BASELINE_DIVERGENCE');fixtureCleanup.push(runtime.clearFixture());await writeFile(join(out,'fixture-cleanup.json'),JSON.stringify(fixtureCleanup,null,2));
  }
  if(phase==='after'&&process.argv[4]!=='first')for(const scenario of [
   {name:'quick-phone',quick:true,zone:'America/Toronto',business:'America/Toronto',width:390,height:844},
   {name:'location-tablet',quick:false,zone:'Asia/Kolkata',business:'America/Toronto',width:834,height:1112},
   {name:'business-fallback-desktop',quick:false,zone:null,business:'Asia/Kolkata',width:1440,height:900},
  ]){
   const key=`extra-${engine}-${scenario.name}`;console.log('START',key);
   runtime.setup('2026-12-29',scenario.zone,key,scenario.business);cache.clearAvailabilityCache();
   context=await browser.newContext({viewport:{width:scenario.width,height:scenario.height},timezoneId:'America/Port_of_Spain',isMobile:scenario.width<1000,hasTouch:scenario.width<1000,serviceWorkers:'block'});
   const external=[],pageErrors=[];await context.route('**/*',r=>{if(new URL(r.request().url()).origin===origin)return r.continue();external.push(r.request().url());return r.abort()});
   const page=await context.newPage();lastPage=page;page.setDefaultTimeout(30000);page.setDefaultNavigationTimeout(120000);page.on('pageerror',e=>{pageErrors.push(e.message);browserErrors.push(e.stack)});await page.clock.setFixedTime(new Date('2026-12-16T16:00:00Z'));
   await page.goto(origin+'/tests/browser/gvm-tz01/index.html');
   await page.getByRole('button',{name:scenario.quick?'Quick appointment':'New appointment',exact:true}).click();
   const zoneLabel=page.getByTestId('studio-timezone');await expect(zoneLabel).toContainText(runtime.cfg.operationalTimezone);
   await zoneLabel.scrollIntoViewIfNeeded();const labelBox=await zoneLabel.boundingBox();expect(labelBox).not.toBeNull();expect(labelBox.x).toBeGreaterThanOrEqual(0);expect(labelBox.x+labelBox.width).toBeLessThanOrEqual(scenario.width);
   await page.screenshot({path:join(out,key+'-selector.png')});
   const trigger=page.getByRole('button',{name:'Available time',exact:true});if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click();
   await page.getByRole('option',{name:'11:45 AM',exact:true}).click();
   const rawSlot=await page.locator('input[name="start_time"]').inputValue();expect(rawSlot).toBe(runtime.instant('2026-12-29','11:45'));
   const summary=page.getByRole('region',{name:scenario.quick?'Selected appointment':'Review appointment'});await expect(summary).toContainText('11:45');await expect(summary).toContainText(runtime.cfg.operationalTimezone);await summary.scrollIntoViewIfNeeded();await page.screenshot({path:join(out,key+'-review.png')});
   const submit=page.getByRole('button',{name:'Confirm appointment',exact:true});await expect(submit).toBeEnabled();await submit.scrollIntoViewIfNeeded();
   const actionBox=await submit.boundingBox();const unobscured=await submit.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))});expect(unobscured).toBe(true);await submit.click();
   if(scenario.quick)await expect(page.getByText('Appointment confirmed',{exact:true})).toBeVisible();else await expect(page.getByRole('dialog')).toHaveCount(0);
   await expect(page.getByTestId('saved-id')).toBeVisible();const persisted=runtime.appointments();expect(persisted).toHaveLength(1);expect(persisted[0].start_time).toBe(rawSlot);
   expect(runtime.trace.filter(x=>x.stage==='submitted-start_time')).toHaveLength(1);
   expect(runtime.notifications).toHaveLength(3);for(const notice of runtime.notifications){expect(notice.input.startTime).toBe(rawSlot);expect(notice.input.timezone).toBe(runtime.cfg.operationalTimezone);expect(notice.rendered.text).toContain('11:45');}
   const confirmation=await page.locator('main').innerText();if(scenario.quick){expect(confirmation).toContain('11:45');expect(confirmation).toContain('Studio time');}
   await page.screenshot({path:join(out,key+'-confirmation.png')});expect(external).toEqual([]);expect(pageErrors).toEqual([]);
   extras.push({key,browserVersion:browser.version(),scenario,browserZone:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),operationalZone:runtime.cfg.operationalTimezone,rawSlot,persisted,trace:runtime.trace,notices:runtime.notifications,labelBox,actionBox,unobscured,confirmation,external,pageErrors});
   await writeFile(join(out,'extras.json'),JSON.stringify(extras,null,2));await context.close();context=null;fixtureCleanup.push(runtime.clearFixture());await writeFile(join(out,'fixture-cleanup.json'),JSON.stringify(fixtureCleanup,null,2));console.log(key,'PASS');
  }
  await browser.close();browser=null;
 }
 if(phase==='after'&&!process.argv[4]){expect(results).toHaveLength(16);expect(extras).toHaveLength(6);expect(fixtureCleanup).toHaveLength(22);}
 if(errors.length)throw Error('Server errors: '+errors.join('\n'));
 await writeFile(join(out,'summary.json'),JSON.stringify({phase,cases:results.length,extraCases:extras.length,skips:0,matches:results.filter(x=>x.matchesContract).length,divergences:results.filter(x=>!x.matchesContract).length,blocked,errors},null,2));
}catch(e){if(lastPage&&!lastPage.isClosed()){await writeFile(join(out,'failure.html'),await lastPage.content());await lastPage.screenshot({path:join(out,'failure.png')});await writeFile(join(out,'failure-state.json'),JSON.stringify({error:e.stack,trace:runtime?.trace,toasts:await lastPage.evaluate(()=>window.__toasts??[]),errors,browserErrors},null,2));}throw e;}finally{
 const cleanup={};if(context){await context.close();cleanup.context=true}if(browser){await browser.close();cleanup.browser=true}if(server){await server.close();cleanup.server=true}if(runtime){runtime.stop();cleanup.database=true}await writeFile(join(out,'cleanup.json'),JSON.stringify({phase,cleanup,errors,blocked,urlRunning:false},null,2));
}
