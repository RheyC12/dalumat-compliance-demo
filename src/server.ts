import { createApp } from './app.js';
import { openStore } from './db.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function start() {
  const dataDir=path.resolve(process.env.DALUMAT_DATA_DIR||'.data');
  const host=process.env.HOST||'127.0.0.1';
  if(host!=='127.0.0.1'&&host!=='localhost'&&process.env.DEMO_ALLOW_NON_LOOPBACK!=='true') throw new Error('This synthetic demo binds to loopback by default; set DEMO_ALLOW_NON_LOOPBACK=true only in an isolated environment.');
  const db=await openStore(dataDir);const app=createApp(db,dataDir);const port=Number(process.env.PORT||3000);
  const server=app.listen(port,host,()=>console.log(`Synthetic Dalumat demo at http://${host}:${port}`));
  const close=async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await db.close();};
  process.once('SIGINT',()=>void close());process.once('SIGTERM',()=>void close());return {server,db,close};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) start().catch(e=>{console.error(e.message);process.exitCode=1;});
