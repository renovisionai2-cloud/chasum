// Task-only PostgreSQL transport adapter. Actual action/engine/notification-context code runs;
// Supabase Auth/PostgREST, database schema/RLS and scheduling RPC parity are NOT claimed.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const quote=v=>"'"+String(v).replaceAll("'","''")+"'";
const pgBin='/opt/homebrew/opt/postgresql@17/bin';
export function createRuntime(output) {
 const dir=mkdtempSync('/private/tmp/gvm-tz01-pg-'); const data=join(dir,'data'),sock=join(dir,'sock');mkdirSync(sock,{mode:0o700});
 const env={PATH:'/opt/homebrew/bin:/usr/bin:/bin',HOME:dir,TMPDIR:dir,TZ:'UTC',LC_ALL:'C',PGCONNECT_TIMEOUT:'3'};
 const pg=(exe,args)=>execFileSync(join(pgBin,exe),args,{env,encoding:'utf8',timeout:30000});
 pg('initdb',['-D',data,'--no-locale','--encoding=UTF8','--username=tz01','--auth-local=trust','--auth-host=reject']);
 pg('pg_ctl',['-D',data,'-l',join(dir,'postgres.log'),'-o',`-k ${sock} -h '' -p 5432 -c unix_socket_permissions=0700`,'-w','start']);
 const sql=s=>pg('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',sock,'-U','tz01','-d','postgres','-c',s]).trim();
 const identity=JSON.parse(sql(`select json_build_object('data_directory',current_setting('data_directory'),'listen_addresses',current_setting('listen_addresses'),'socket',current_setting('unix_socket_directories'),'database',current_database(),'user',current_user,'version',version(),'pid',pg_backend_pid())`));
 if(identity.data_directory!==data||identity.listen_addresses!==''||identity.user!=='tz01'||identity.socket!==sock)throw Error('Wrong database identity');
 writeFileSync(join(output,'database-identity.json'),JSON.stringify(identity,null,2));
 sql(`create schema tz01; revoke all on schema tz01 from public; create table tz01.entities(kind text not null,id text not null,payload jsonb not null,primary key(kind,id)); create table tz01.appointments(id text primary key,payload jsonb not null,start_time timestamptz not null,end_time timestamptz not null,check(end_time>start_time));`);
 let cfg, trace=[], notifications=[], currentCase='';
 const all=kind=>kind==='appointments'?JSON.parse(sql("select coalesce(json_agg(payload || jsonb_build_object('id',id,'start_time',to_char(start_time at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),'end_time',to_char(end_time at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))),'[]'::json) from tz01.appointments")):JSON.parse(sql(`select coalesce(json_agg(payload),'[]'::json) from tz01.entities where kind=${quote(kind)}`));
 const put=(kind,row)=>{const id=row.id??randomUUID();row={...row,id};if(kind==='appointments')sql(`insert into tz01.appointments values(${quote(id)},${quote(JSON.stringify(row))}::jsonb,${quote(row.start_time)},${quote(row.end_time)})`);else sql(`insert into tz01.entities values(${quote(kind)},${quote(id)},${quote(JSON.stringify(row))}::jsonb)`);return row};
 const enrich=row=>({...row,business:cfg.business,location:cfg.locations.find(x=>x.id===row.location_id),customer:cfg.customers.find(x=>x.id===row.customer_id),service:cfg.services.find(x=>x.id===row.service_id),staff:cfg.staff.find(x=>x.id===row.staff_id)});
 function from(kind){let filters=[],mode='read',payload,one=false;
  const q={select(){return q},eq(k,v){filters.push(r=>r[k]===v);return q},neq(k,v){filters.push(r=>r[k]!==v);return q},match(o){Object.entries(o).forEach(([k,v])=>q.eq(k,v));return q},in(k,vs){filters.push(r=>vs.includes(r[k]));return q},is(k,v){return q.eq(k,v)},lt(k,v){filters.push(r=>r[k]<v);return q},lte(k,v){filters.push(r=>r[k]<=v);return q},gt(k,v){filters.push(r=>r[k]>v);return q},gte(k,v){filters.push(r=>r[k]>=v);return q},order(){return q},limit(){return q},insert(x){mode='insert';payload=x;return q},update(x){mode='update';payload=x;return q},maybeSingle(){one=true;return q},single(){one=true;return q},then(resolve,reject){try{
    let rows=all(kind).filter(r=>filters.every(f=>f(r)));
    if(mode==='insert')rows=(Array.isArray(payload)?payload:[payload]).map(r=>put(kind,r));
    if(mode==='update'){if(kind!=='appointments')throw Error('Out of scope update '+kind);rows=rows.map(r=>{let next={...r,...payload};sql(`update tz01.appointments set payload=${quote(JSON.stringify(next))}::jsonb,start_time=${quote(next.start_time)},end_time=${quote(next.end_time)} where id=${quote(r.id)}`);return next})}
    if(mode!=='read')trace.push({stage:'database-write',kind,mode,payload,rows:rows.map(r=>r.id)});
    if(kind==='appointments')rows=rows.map(enrich);
    return Promise.resolve({data:one?rows[0]??null:rows,error:null,count:rows.length}).then(resolve,reject);
   }catch(e){return Promise.reject(e).then(resolve,reject)}}};return q;
 }
 function instant(date,clock){return sql(`select to_char((timestamp ${quote(date+' '+clock)} at time zone ${quote(cfg.operationalTimezone)}) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`)}
 const client={from,async rpc(name,args){
   if(name!=='validate_appointment_slot')throw Error('Unsupported synthetic RPC '+name);
   trace.push({stage:'writer-requestedStart',requestedStart:args.p_start_time,args});
   if(args.p_business_id!==cfg.business.id||args.p_service_id!==cfg.services[0].id||args.p_staff_id!==cfg.staff[0].id||args.p_location_id!==cfg.location.id)throw Error('Synthetic RPC tenant/reference mismatch');
   const conflicts=all('appointments').filter(r=>r.id!==args.p_exclude_appointment_id&&r.start_time<args.p_end_time&&r.end_time>args.p_start_time);
   return {data:null,error:conflicts.length?{message:'STAFF_BUSY'}:null};
 }};
 function setup(date,zone='America/Toronto',key='case',businessZone='America/Toronto'){
  sql('truncate tz01.appointments,tz01.entities');trace=[];notifications=[];currentCase=key;
  const business={id:'tz01-business',name:'Synthetic Studio',timezone:businessZone,currency:'cad',email:'owner@example.invalid',notification_email:'owner@example.invalid',email_notifications_enabled:true,owner_notifications_enabled:true,staff_notifications_enabled:true,sms_notifications_enabled:false,subscription_plan_key:'starter',min_notice_minutes:0,booking_limit_days:1000,booking_confirmation_mode:'automatic',appointment_interval_minutes:15};
  const location={id:'tz01-location',business_id:business.id,name:'Synthetic location',timezone:zone,is_active:true,is_default:true};
  const service={id:'tz01-service',business_id:business.id,location_id:location.id,name:'Synthetic consultation',is_active:true,price:0,duration_minutes:30,color:'#2563eb',online_booking:true,buffer_before_minutes:0,buffer_after_minutes:0,deposit_required:false,deposit_cents:0,tax_rate_bps:0,service_locations:[{location_id:location.id}]};
  const staff={id:'tz01-staff',business_id:business.id,location_id:location.id,name:'Synthetic employee',email:'staff@example.invalid',is_active:true,accept_online_bookings:true,staff_services:[{service_id:service.id}],staff_locations:[{location_id:location.id}]};
  const customer={id:'tz01-customer',business_id:business.id,name:'Synthetic customer',email:'customer@example.invalid',phone:null};
  cfg={business,location,locations:[location],services:[service],staff:[staff],customers:[customer],date,operationalTimezone:zone||businessZone};
  for(const [kind,rows] of Object.entries({businesses:[business],locations:[location],services:[service],staff:[staff],customers:[customer],staff_services:[{id:'link',staff_id:staff.id,service_id:service.id}],service_locations:[{id:'sl',service_id:service.id,location_id:location.id}],staff_locations:[{id:'stl',staff_id:staff.id,location_id:location.id}],location_settings:[{id:'ls',location_id:location.id}]}))for(const row of rows)put(kind,row);
  cfg.seedStart=instant(date,'09:45');return cfg;
 }
 const runtime={dir,client,from,sql,setup,get cfg(){return cfg},get trace(){return trace},get notifications(){return notifications},appointments:()=>all('appointments').map(enrich),instant,
  slots(date){return ['09:45','10:45','11:45','12:45','16:45','17:45'].map(t=>instant(date,t))},
  clearFixture(){const before=all('appointments').length;sql('truncate tz01.appointments,tz01.entities');const after=all('appointments').length;if(after!==0)throw Error('Fixture cleanup failed');return {case:currentCase,before,after};},
  log(x){trace.push(x)},
  async notify(id,type='appointment.confirmation'){const ctx=await runtime.loadContext(id,cfg.business.id);if(!ctx)throw Error('Notification context missing');for(const template of [type,'appointment.staff','appointment.business']){const rendered=runtime.render(template,ctx);const record={case:currentCase,template,input:ctx,rendered,transport:'LOCAL_CAPTURE_ONLY'};notifications.push(record);writeFileSync(join(output,`${currentCase}-${notifications.length}-${template}.json`),JSON.stringify(record,null,2));writeFileSync(join(output,`${currentCase}-${notifications.length}-${template}.html`),rendered.html)}return {items:[],emailConfigured:false,smsConfigured:false,smsPlanIncluded:false}},
  async event(event){trace.push({stage:'booking-event',event});if(event.type==='appointment.rescheduled')await runtime.notify(event.appointmentId,'appointment.reschedule');return event},
  stop(){const rows=all('appointments').length;pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);let stopped=false;try{pg('pg_ctl',['-D',data,'status'])}catch{stopped=true}writeFileSync(join(output,'database-cleanup.json'),JSON.stringify({dir,stopped,taskOnly:true,retainedSyntheticRows:rows},null,2));writeFileSync(join(output,'postgres.log'),readFileSync(join(dir,'postgres.log')));if(!stopped)throw Error('Database cleanup unverified')}
 };return runtime;
}
