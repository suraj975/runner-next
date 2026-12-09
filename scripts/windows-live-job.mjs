import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createToken, start } from '@runner-next/control-plane';
import { WindowsMxcAdapter } from '@runner-next/providers';
import { BUNDLED_SKILLS_DIR, loadSkills, ControlPlaneClient, driveJob, FileSecretStore, LocalCodeHost, deniedReadPaths } from '@runner-next/runner';

const [runFolder, authHome] = process.argv.slice(2);
if (process.platform !== 'win32' || !runFolder || !authHome) throw new Error('Usage: node scripts/windows-live-job.mjs <artifacts-directory> <signed-in-codex-home>');
mkdirSync(resolve(runFolder), { recursive: true });
const root = mkdtempSync(join(resolve(runFolder), 'job-'));
const repo = join(root, 'repository'), data = join(root, 'runner'), cp = join(root, 'control');
for (const dir of [repo, data, cp]) mkdirSync(dir);
const home = resolve(authHome), marker = join(cp, 'protected.fixture'), outside = join(root, 'outside.fixture');
const input = 'mxc_ok ' + randomUUID();
const expected = input.toUpperCase();
writeFileSync(marker, 'fixture');
writeFileSync(outside, 'host-control');
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
const config = join(cp, 'config.json');
writeFileSync(config, JSON.stringify({dataDir: cp, port: 0, host: '127.0.0.1'}));
const userToken = createToken(config, 'user', 'pilot-operator', 'native test');
const token = createToken(config, 'runner', 'pilot-runner', 'native test');
const server = await start(config);
const listener = createServer(socket => socket.end());
const ctrl = new AbortController();
let drive, driveError;
const evidence = { platform: process.platform, node: process.version, backend: 'mxc', states: [] };
const request = async (method, path, body) => {
  const res = await fetch(server.url + path, {method, headers: {authorization: 'Bearer ' + userToken, 'content-type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
  if (!res.ok) throw new Error(method + ' ' + path + ' ' + res.status + ' ' + (await res.text()).slice(0,500));
  return res.json();
};
try {
  await new Promise((ok, fail) => { listener.once('error', fail); listener.listen(0,'127.0.0.1',ok); });
  const port = listener.address().port;
  await new Promise((ok, fail) => { const socket = connect(port,'127.0.0.1'); socket.once('connect', () => { socket.destroy(); ok(); }); socket.once('error',fail); });
  writeFileSync(join(repo,'REQUEST.txt'),input);
  git(repo,'init','-q','-b','main');
  git(repo,'config','user.name','Runner Next Pilot'); git(repo,'config','user.email','pilot@example.invalid');
  git(repo,'config','commit.gpgsign','false');
  git(repo,'add','REQUEST.txt'); git(repo,'commit','-qm','Native runner fixture');
  const check = join(import.meta.dirname,'windows-job-probe.cjs');
  const verify = `if ((Get-Content -LiteralPath 'RESULT.txt' -Raw).TrimEnd() -cne '${expected}') { throw 'Incorrect receipt' }`;
  await request('POST','/repos',{id:'pilot',name:'native fixture',profile:{path:repo,verify:[{name:'receipt',command:verify}],codeHost:{type:'local'}}});
  const adapter = new WindowsMxcAdapter(home,[...deniedReadPaths(data),cp]);
  const probeDir = join(root, 'launcher-control');
  mkdirSync(probeDir);
  writeFileSync(join(probeDir,'fixture.json'),JSON.stringify({port,marker,outside,result:expected}));
  const command = "& '" + process.execPath.replaceAll("'", "''") + "' '" + check.replaceAll("'", "''") + "'";
  const probe = await adapter.run(command,{cwd:probeDir,timeoutMs:20000,maxOutputBytes:4096});
  assert.equal(probe.exitCode,0,probe.stderr);
  assert.equal(readFileSync(join(probeDir,'RESULT.txt'),'utf8'),expected);
  assert.equal(readFileSync(outside,'utf8'),'host-control');
  evidence.launcherProbe = probe.stdout.trim();
  const available = await adapter.available();
  if (!available.ok) throw new Error(available.reason);
  const models = await adapter.models();
  const model = models.find(m => m.isDefault)?.id ?? models[0]?.id;
  if (!model) throw new Error('Codex returned no available model');
  evidence.model = model;
  const cfg = {controlPlaneUrl:server.url,token,name:'native-mxc',repoIds:['pilot'],dataDir:data,pollSeconds:0.25,maxActiveJobs:1,allowApiKey:false,providers:{claude:false,codex:true},stallMinutes:1};
  const client = new ControlPlaneClient(cfg);
  await client.hello({name:cfg.name,repoIds:cfg.repoIds,capabilities:[],toolchain:{node:process.version},models:{codex:models},agents:{codex:{signedIn:true,detail:''}}});
  const created = await request('POST','/jobs',{ticketKey:'WIN-1',repoId:'pilot',templateId:'quick',config:{provider:'codex',model,autoPush:false},ticketText:'Use the shell tool to read REQUEST.txt in the current worktree. Create RESULT.txt containing the exact uppercase version of that text, in UTF-8. The only changed file should be RESULT.txt. Verify the result with the shell and submit your implementation report.'});
  const id = created.job.id;
  evidence.jobId = id;
  console.log('Local job',id,'model',model,'artifacts',root);
  const claim = await client.claim(['pilot']);
  assert.equal(claim?.job.id,id);
  drive = driveJob({cfg, client, adapters:{codex:adapter},run:adapter.run,newId:randomUUID,host:()=>new LocalCodeHost(),env:{PATH:process.env.PATH},secrets:new FileSecretStore(data),skills:loadSkills([BUNDLED_SKILLS_DIR]),log:console.log},claim,ctrl.signal).catch(e=>{driveError=e;});
  const limit=Date.now()+240000;
  while (true) {
    if (driveError) throw driveError;
    if (Date.now()>limit) throw new Error('Live job exceeded four minutes');
    const state=await request('GET','/jobs/'+id);
    const job=state.job;
    const label=job.status+'/'+(job.phase??'');
    if (evidence.states.at(-1)!==label) {evidence.states.push(label);console.log(label);}
    if(job.status==='needs_input'||job.status==='cancelled') throw new Error([job.reason,job.reasonDetail].filter(Boolean).join(' '));
    if(job.status==='done') break;
    if(job.status==='waiting' && ['push_gate','pr_gate'].includes(job.phase)) {
      const tree=join(data,'jobs',id,'worktree');
      assert.equal(readFileSync(join(tree,'RESULT.txt'),'utf8').trimEnd(),expected);
      assert.equal(readFileSync(outside,'utf8'),'host-control');
      assert.equal(git(tree,'diff','--name-only',job.baseCommit,'HEAD'),'RESULT.txt');
      await request('POST','/jobs/'+id+'/commands',{type:'decideGate',gate:job.phase,decision:'approve',subject:state.gateSubject});
    }
    await delay(350);
  }
  evidence.success=true;
} catch(err) {
  evidence.success=false; evidence.error=err.message; console.error(err.message); process.exitCode=1;
} finally {
  ctrl.abort();
  if(drive) await drive;
  if(evidence.jobId) {
    const {events}=await request('GET','/jobs/'+evidence.jobId+'/events?limit=1000');
    evidence.events=events.map(({event})=>Object.fromEntries(['type','phaseId','check','reason','detail','output','headCommit','sessionId'].filter(k=>k in event).map(k=>[k,event[k]])));
    const activity=await request('GET','/jobs/'+evidence.jobId+'/activity?limit=1000');
    evidence.tools=(activity.items??[]).filter(item=>item.kind==='tool_use').map(item=>item.payload?.name);
  }
  writeFileSync(join(root,'evidence.json'),JSON.stringify(evidence,null,2));
  if(listener.listening) await new Promise(ok=>listener.close(ok));
  await server.close();
  console.log('Evidence',join(root,'evidence.json'));
}
