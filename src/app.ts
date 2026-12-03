import express, { type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { compareSync } from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PGlite } from '@electric-sql/pglite';

type User = { id: string; org_id: string; role: 'reviewer'|'client' };
type Req = Request & { actor?: User };
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const cookie = (req: Request) => req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith('sid='))?.slice(4);

export function createApp(db: PGlite, dataDir: string) {
  const app = express(); app.disable('x-powered-by'); app.use(express.json({limit:'100kb'}));
  app.use((_req,res,next)=>{res.set('X-Content-Type-Options','nosniff');res.set('X-Frame-Options','DENY');res.set('Referrer-Policy','same-origin');res.set('Cache-Control','no-store');next();});
  const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1}});
  const auth = async (req: Req,_res: Response,next: NextFunction) => {
    try { const token=cookie(req); if(!token) throw fail(401,'Sign in required');
      const q=await db.query<any>('select u.id,u.org_id,u.role from sessions s join users u on u.id=s.user_id where s.token=$1 and s.expires_at>now()',[token]);
      if(!q.rows[0]) throw fail(401,'Session expired'); req.actor=q.rows[0]; next();
    } catch(e){next(e);}
  };
  const role = (r: Req, ...roles: User['role'][]) => { if(!r.actor || !roles.includes(r.actor.role)) throw fail(403,'Role not permitted'); };
  const scoped = async (r: Req, assessmentId: string) => {
    const q=await db.query<any>('select * from assessments where id=$1 and org_id=$2',[assessmentId,r.actor!.org_id]);
    if(!q.rows[0]) throw fail(404,'Assessment not found'); return q.rows[0];
  };
  app.get('/healthz',(_req,res)=>res.json({ok:true}));
  app.post('/api/login',async(req,res)=>{
    const {username,password}=req.body||{}; const q=await db.query<any>('select * from users where id=$1',[username]); const u=q.rows[0];
    if(!u||typeof password!=='string'||!compareSync(password,u.password_hash)) throw fail(401,'Invalid credentials');
    const token=randomBytes(32).toString('hex'); await db.query('insert into sessions values($1,$2,now()+interval \'8 hours\')',[token,u.id]);
    res.cookie('sid',token,{httpOnly:true,sameSite:'strict',secure:false,path:'/',maxAge:8*60*60*1000});res.json({ok:true,role:u.role});
  });
  app.post('/api/logout',auth,async(req:Req,res)=>{await db.query('delete from sessions where token=$1',[cookie(req)]);res.clearCookie('sid',{httpOnly:true,sameSite:'strict',path:'/'});res.json({ok:true});});
  app.get('/api/me',auth,(req:Req,res)=>res.json({id:req.actor!.id,role:req.actor!.role}));
  app.get('/api/dashboard',auth,async(req:Req,res)=>{
    const org=req.actor!.org_id;
    const organization=await db.query<any>('select id,name from organizations where id=$1',[org]);
    const a=await db.query<any>('select * from assessments where org_id=$1 order by created_at',[org]);
    const results=[];
    for(const x of a.rows){
      const stats=await db.query<any>(`select (select count(*)::int from evidence_requests r where r.assessment_id=$1) total,
        (select count(distinct e.request_id)::int from evidence e join evidence_requests r on r.id=e.request_id where r.assessment_id=$1) submitted,
        (select count(*)::int from findings f where f.assessment_id=$1 and f.status='Open') findings,
        (select count(*)::int from evidence e join evidence_requests r on r.id=e.request_id left join reviews v on v.evidence_id=e.id where r.assessment_id=$1 and v.id is null) pending`,[x.id]);
      results.push({...x,...stats.rows[0],progress:stats.rows[0].total?Math.round(stats.rows[0].submitted*100/stats.rows[0].total):0});
    }
    res.json({organization:organization.rows[0],assessments:results,role:req.actor!.role});
  });
  app.get('/api/assessments/:id/requests',auth,async(req:Req,res)=>{const assessmentId=String(req.params.id);await scoped(req,assessmentId);const q=await db.query<any>(`select r.*,c.title control_title,c.guidance from evidence_requests r join controls c on c.id=r.control_id where r.assessment_id=$1 order by c.id`,[assessmentId]);
    const out=[];for(const r of q.rows){const e=await db.query<any>('select e.id,e.revision,e.original_name,e.sha256,e.submitted_at,e.submitted_by,v.outcome,v.feedback,v.created_at reviewed_at from evidence e left join reviews v on v.evidence_id=e.id where e.request_id=$1 order by e.revision desc',[r.id]);out.push({...r,evidence:e.rows});}res.json(out);});
  app.post('/api/requests/:id/evidence',auth,upload.single('file'),async(req:Req,res)=>{
    const rq=await db.query<any>('select r.*,a.org_id from evidence_requests r join assessments a on a.id=r.assessment_id where r.id=$1',[req.params.id]);
    const request=rq.rows[0];if(!request||request.org_id!==req.actor!.org_id)throw fail(404,'Evidence request not found');
    if(req.actor!.role!=='client') throw fail(403,'Client role required');
    const f=req.file;if(!f||!f.size)throw fail(400,'Choose a nonempty file');
    const ext=path.extname(f.originalname).toLowerCase();
    const contentValid=(ext==='.txt'||ext==='.csv')&&!f.buffer.includes(0)&&!f.buffer.toString('utf8').includes('\uFFFD');
    const pdf=ext==='.pdf'&&f.buffer.subarray(0,5).toString()==='%PDF-'; const png=ext==='.png'&&f.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if(!contentValid&&!pdf&&!png)throw fail(400,'Use a valid UTF-8 TXT/CSV, PDF, or PNG file (5 MB maximum)');
    const last=await db.query<any>('select coalesce(max(revision),0)::int n from evidence where request_id=$1',[request.id]);
    const id=randomUUID(),key=randomUUID();await mkdir(path.join(dataDir,'objects'),{recursive:true});await writeFile(path.join(dataDir,'objects',key),f.buffer,{flag:'wx'});
    const sha=createHash('sha256').update(f.buffer).digest('hex');
    await db.query('insert into evidence(id,request_id,revision,object_key,original_name,sha256,submitted_by) values($1,$2,$3,$4,$5,$6,$7)',[id,request.id,last.rows[0].n+1,key,path.basename(f.originalname).replace(/[^\w. -]/g,'_').slice(0,120),sha,req.actor!.id]);
    res.status(201).json({id,revision:last.rows[0].n+1,sha256:sha});
  });
  app.get('/api/requests/:id/compare',auth,async(req:Req,res)=>{
    const q=await db.query<any>('select r.id,a.org_id from evidence_requests r join assessments a on a.id=r.assessment_id where r.id=$1',[String(req.params.id)]);
    if(!q.rows[0]||q.rows[0].org_id!==req.actor!.org_id)throw fail(404,'Evidence request not found');
    const revisions=await db.query<any>('select revision,original_name,sha256,submitted_at,submitted_by from evidence where request_id=$1 order by revision',[String(req.params.id)]);
    res.json({requestId:q.rows[0].id,revisions:revisions.rows.map((x:any,i:number)=>({...x,changeFromPrevious:i===0?null:{fileChanged:x.sha256!==revisions.rows[i-1].sha256,nameChanged:x.original_name!==revisions.rows[i-1].original_name}}))});
  });
  app.get('/api/evidence/:id/download',auth,async(req:Req,res)=>{
    const q=await db.query<any>('select e.*,r.assessment_id,a.org_id from evidence e join evidence_requests r on r.id=e.request_id join assessments a on a.id=r.assessment_id where e.id=$1',[req.params.id]);
    const e=q.rows[0];if(!e||e.org_id!==req.actor!.org_id)throw fail(404,'Evidence not found');
    res.type('application/octet-stream').attachment(e.original_name).send(await readFile(path.join(dataDir,'objects',e.object_key)));
  });
  app.post('/api/evidence/:id/review',auth,async(req:Req,res)=>{
    role(req,'reviewer');const q=await db.query<any>('select e.id,e.request_id,a.org_id from evidence e join evidence_requests r on r.id=e.request_id join assessments a on a.id=r.assessment_id where e.id=$1',[req.params.id]);
    if(!q.rows[0]||q.rows[0].org_id!==req.actor!.org_id)throw fail(404,'Evidence not found');const {outcome,feedback,action,owner,due,closureCriteria}=req.body||{};
    if(!['Accepted','Changes requested','Finding confirmed'].includes(outcome)||typeof feedback!=='string'||feedback.length>2000)throw fail(400,'Invalid review');
    let findingInput:any;
    if(outcome==='Finding confirmed'){
      if(typeof action!=='string'||!action.trim()||typeof owner!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due)||typeof closureCriteria!=='string'||!closureCriteria.trim())throw fail(400,'A finding needs action, owner, due date, and closure criteria');
      const reqRow=await db.query<any>('select r.assessment_id,r.control_id from evidence_requests r where r.id=$1',[q.rows[0].request_id]);
      findingInput=[randomUUID(),reqRow.rows[0].assessment_id,reqRow.rows[0].control_id,action,'Open',owner,due,closureCriteria];
    }
    const id=randomUUID();await db.query('insert into reviews values($1,$2,$3,$4,$5,now())',[id,req.params.id,req.actor!.id,outcome,feedback]);
    if(findingInput)await db.query('insert into findings values($1,$2,$3,$4,$5,$6,$7,$8,now())',findingInput);
    res.status(201).json({id});
  });
  app.post('/api/findings/:id/close',auth,async(req:Req,res)=>{role(req,'reviewer');const findingId=String(req.params.id);const f=await db.query<any>('select f.*,a.org_id from findings f join assessments a on a.id=f.assessment_id where f.id=$1',[findingId]);if(!f.rows[0]||f.rows[0].org_id!==req.actor!.org_id)throw fail(404,'Finding not found');if(f.rows[0].status!=='Open')throw fail(409,'Finding is already closed');
    const e=await db.query<any>('select e.id,r.assessment_id from evidence e join evidence_requests r on r.id=e.request_id where e.id=$1 and r.assessment_id=$2 and r.control_id=$3 and e.submitted_at>$4',[req.body.evidenceId,f.rows[0].assessment_id,f.rows[0].control_id,f.rows[0].created_at]);
    if(!e.rows[0]||!req.body.rationale?.trim())throw fail(400,'Select replacement evidence and provide closure rationale');await db.query('insert into closures values($1,$2,$3,$4,$5,now())',[randomUUID(),findingId,req.actor!.id,req.body.evidenceId,req.body.rationale]);await db.query("update findings set status='Verified closed' where id=$1",[findingId]);res.json({ok:true});});
  app.post('/api/reconcile/:assessmentId',auth,async(req:Req,res)=>{const a=await scoped(req,String(req.params.assessmentId));role(req,'reviewer');const p=await db.query<any>("select person_key,employment_status from personnel where org_id=$1",[a.org_id]);const accounts=await db.query<any>("select account_key,person_key,account_status from access_accounts where org_id=$1",[a.org_id]);const people=new Map(p.rows.map(x=>[x.person_key,x.employment_status]));const unmatched=accounts.rows.filter(x=>!people.has(x.person_key));const linked=new Set(accounts.rows.map(x=>x.person_key));const orphanPersonnel=p.rows.filter(x=>!linked.has(x.person_key));const flags=accounts.rows.filter(x=>x.account_status==='active'&&people.get(x.person_key)==='departed');const result={checkVersion:'synthetic-access-v1',accountsEvaluated:accounts.rows.length-unmatched.length,flags:flags.map(x=>({account:x.account_key,person:x.person_key,reason:'Active account belongs to departed synthetic personnel'})),unmatched:unmatched.map(x=>x.account_key),personnelWithoutAccounts:orphanPersonnel.map(x=>x.person_key)};await db.query('insert into check_runs values($1,$2,$3,$4,$5,now())',[randomUUID(),a.id,req.actor!.id,result.checkVersion,JSON.stringify(result)]);res.json(result);});
  app.post('/api/reports/:assessmentId',auth,async(req:Req,res)=>{const a=await scoped(req,String(req.params.assessmentId));role(req,'reviewer');const reqs=await db.query<any>('select r.id,r.control_id,r.due_date,r.status,c.title from evidence_requests r join controls c on c.id=r.control_id where r.assessment_id=$1',[a.id]);const evidence=await db.query<any>('select e.id,e.request_id,e.revision,e.original_name,e.sha256,e.submitted_at from evidence e join evidence_requests r on r.id=e.request_id where r.assessment_id=$1 order by e.request_id,e.revision',[a.id]);const findings=await db.query<any>('select id,control_id,title,status,owner,due_date,closure_criteria from findings where assessment_id=$1',[a.id]);const reviews=await db.query<any>('select v.* from reviews v join evidence e on e.id=v.evidence_id join evidence_requests r on r.id=e.request_id where r.assessment_id=$1',[a.id]);const closures=await db.query<any>('select c.* from closures c join findings f on f.id=c.finding_id where f.assessment_id=$1',[a.id]);const checks=await db.query<any>('select check_version,result,created_at from check_runs where assessment_id=$1',[a.id]);const snapshot={assessment:a,issuedAt:new Date().toISOString(),scope:'Synthetic portfolio demonstration; not a certification or compliance opinion.',requests:reqs.rows,evidence:evidence.rows,reviews:reviews.rows,findings:findings.rows,closures:closures.rows,reconciliationChecks:checks.rows};const id=randomUUID();await db.query('insert into reports(id,assessment_id,snapshot) values($1,$2,$3)',[id,a.id,JSON.stringify(snapshot)]);res.status(201).json({id,snapshot});});
  app.get('/api/reports/:id',auth,async(req:Req,res)=>{const r=await db.query<any>('select p.* from reports p join assessments a on a.id=p.assessment_id where p.id=$1 and a.org_id=$2',[String(req.params.id),req.actor!.org_id]);if(!r.rows[0])throw fail(404,'Report not found');res.json(r.rows[0]);});
  app.get('/api/reports/:id/download',auth,async(req:Req,res)=>{const r=await db.query<any>('select p.* from reports p join assessments a on a.id=p.assessment_id where p.id=$1 and a.org_id=$2',[String(req.params.id),req.actor!.org_id]);if(!r.rows[0])throw fail(404,'Report not found');res.attachment(`dalumat-demo-report-${r.rows[0].id}.json`).json(r.rows[0].snapshot);});
  app.get('/api/assessments/:id/reports',auth,async(req:Req,res)=>{const assessmentId=String(req.params.id);await scoped(req,assessmentId);const q=await db.query<any>('select id,issued_at from reports where assessment_id=$1 order by issued_at desc',[assessmentId]);res.json(q.rows);});
  app.get('/api/reports/:id/export',auth,async(req:Req,res)=>{const r=await db.query<any>('select p.* from reports p join assessments a on a.id=p.assessment_id where p.id=$1 and a.org_id=$2',[String(req.params.id),req.actor!.org_id]);if(!r.rows[0])throw fail(404,'Report not found');res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Synthetic review report</title><style>body{font:16px Arial;max-width:900px;margin:4rem auto;color:#172c43}h1{color:#147b7b}pre{white-space:pre-wrap} @media print{body{margin:1cm}}</style><h1>Dalumat | Portfolio Demo</h1><p>Synthetic data. Not a certified compliance service.</p><button onclick="print()">Print / Save PDF</button><pre>${escapeHtml(JSON.stringify(r.rows[0].snapshot,null,2))}</pre>`);});
  app.use(express.static(path.resolve('public')));
  app.use((err:any,_req:Request,res:Response,_next:NextFunction)=>res.status(err.status|| (err instanceof multer.MulterError?400:500)).json({error:err.status?err.message:err instanceof multer.MulterError?err.message:'Internal server error'}));
  return app;
}
function escapeHtml(v:string){return v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));}
