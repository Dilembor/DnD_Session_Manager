const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const {gunzipSync} = require("node:zlib");
const delta=require("./driveDelta.cjs");
let storage;
let reader, token, deadline;
const timeout=ms=>deadline ? AbortSignal.any([deadline,AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
let backups;
function configure(commands, imageReader, sqlite) {
  storage=sqlite;
  reader=imageReader;
  backups = commands;
}
const router = express.Router();
const home = path.join(process.env.LOCALAPPDATA || require("os").homedir(), "DnDSessionManager", "DriveSQLite");
const origin = "http://localhost:5000";
const redirect_uri = origin + "/api/drive/callback";
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function library() { return hash(path.resolve(storage.DB_PATH)); }
function key(account) { return hash(account.id+"|"+library()); }
function inventory(json) {
  const rows=new Map();
  const data=JSON.parse(json || '{"campaigns":[]}');
  function add(group,list=[]) {
    if(Array.isArray(list)) list.forEach((v,i)=>{
      const name=group+"/"+(v?.relativePath||v?.id||v?.fileName||v?.slug||i);
      rows.set(name,hash(JSON.stringify(v)));
    });
  }
  for(const [i,c] of data.campaigns.entries()) {
    const b=c.bundle, id=b.meta?.id||i;
    rows.set("campaign/"+id,hash(JSON.stringify(b.meta||{})));
    add("image/"+id,c.images);
    add("session/"+id,b.sessions);
    add("chat/"+id,c.aiChats);
    for(const [type,list] of Object.entries(b.entities||{})) add(type+"/"+id,list);
  }
  for(const [type,list] of Object.entries(data.applicationData||{}))
    add(type==="images"?"image/app":type,list);
  return rows;
}
function compare(from,to) {
  let records=0,images=0,deleted=0,removedImages=0,campaigns=0;
  for(const [k,v] of to) if(from.get(k)!==v) k.startsWith("image/")?images++:records++;
  for(const k of from.keys()) if(!to.has(k)){
    deleted++;
    if(k.startsWith("image/")) removedImages++;
    if(k.startsWith("campaign/")) campaigns++;
  }
  return {records,images,deleted,removedImages,campaigns};
}
function summary(json) {
  const rows=inventory(json);
  return {campaigns:JSON.parse(json).campaigns.length,images:[...rows.keys()].filter(k=>k.startsWith("image/")).length};
}
let review=null, versions=null, catalogue=null;
const historyApi=require("./driveHistory.cjs");
async function load(name) {
  try { return JSON.parse(await fs.readFile(path.join(home,name),"utf8")); }
  catch(error) { if(error.code !== "ENOENT") throw error; return {}; }
}
async function save(name,value) {
  await fs.mkdir(home,{recursive:true,mode:0o700});
  const file = path.join(home,name);
  await fs.writeFile(file+".tmp",JSON.stringify(value),{mode:0o600});
  await fs.rename(file+".tmp",file);
}
let dirty=false, failed=false, exitError="";
let localRevision=0, verifiedRevision=0, checking=null;
async function verifyLocal(account,baseline) {
  if(!account.id || running || verifiedRevision===localRevision) return;
  if(!checking){
    const revision=localRevision;
    checking=(async()=>{
      const saved=baseline?null:await load(key(account)+".json");
      const expected=baseline || saved?.localDigest || saved?.digest;
      const actual=(await snapshot(false)).digest;
      if(!running && revision===localRevision) {
        dirty=actual!==expected;
        verifiedRevision=revision;
      }
    })().finally(()=>{ checking=null; });
  }
  await checking;
}
let pending, running, message="", conflict="", changed=false;
async function exchange(params) {
  const response = await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",body:new URLSearchParams(params),signal:timeout(15000)
  });
  if(!response.ok) throw Error("Google authorization expired or rejected. Reconnect Google Drive.");
  return response.json();
}
const api="https://www.googleapis.com/drive/v3/files";
function driveClient(bearer) {
  return async (url,options={})=>{
    const response=await fetch(url,{...options,signal:timeout(90000),
      headers:{...options.headers,Authorization:"Bearer "+bearer}});
    if(response.status===401) token=null;
    if(response.status===412) throw Error("Drive changed during the operation. Refresh versions.");
    if(!response.ok) {
      const detail=await response.json().catch(()=>null);
      throw Error("Google Drive HTTP "+response.status+": "+(detail?.error?.message || "Retry or reconnect."));
    }
    return response;
  };
}
router.use((req,res,next)=>{
  res.set("Cache-Control","no-store");
  if(!["127.0.0.1","::1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress) ||
    req.headers.host!=="localhost:5000" || (req.path!=="/callback" &&
    (req.method!=="POST" || req.headers.origin!==origin || req.get("X-DnD")!=="1"))) return res.sendStatus(403);
  next();
});
function route(method,name,fn) {
  router[method]("/"+name,async(req,res)=>{
    try {await fn(req,res);}
    catch(error){res.status(400).send(error.message);}
  });
}
route("post","login",async(req,res)=>{
  const {client_id,client_secret}=req.body;
  if(!/^[\w-]+\.apps\.googleusercontent\.com$/.test(client_id)||!client_secret) throw Error("Enter Web client credentials.");
  const state=crypto.randomBytes(32).toString("hex");
  const code_verifier=crypto.randomBytes(48).toString("base64url");
  pending={state,code_verifier,client_id,client_secret,expires:Date.now()+600000};
  res.json({url:"https://accounts.google.com/o/oauth2/v2/auth?"+new URLSearchParams({
    client_id,redirect_uri,state,response_type:"code",access_type:"offline",prompt:"consent select_account",
    scope:"https://www.googleapis.com/auth/drive.file",code_challenge_method:"S256",
    code_challenge:crypto.createHash("sha256").update(code_verifier).digest("base64url")
  })});
});
route("get","callback",async(req,res)=>{
  if(!pending||pending.state!==req.query.state||Date.now()>pending.expires||!req.query.code||running)
    throw Error("Sign-in cancelled or expired. Return to Sync data.");
  const {client_id,client_secret,code_verifier}=pending;
  pending=null;
  const tokens=await exchange({client_id,client_secret,code_verifier,redirect_uri,code:req.query.code,grant_type:"authorization_code"});
  if(!tokens.refresh_token) throw Error("Offline access was not granted.");
  const drive=driveClient(tokens.access_token);
  const {user}=await (await drive("https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)")).json();
  await save("account.json",{client_id,client_secret,refresh_token:tokens.refresh_token,email:user.emailAddress,id:user.permissionId,auto:true});
  catalogue=review=versions=null; dirty=failed=false;
  exitError="";
  message="Connected. Select Sync now to compare files.";
  conflict="";
  res.redirect("/?drive=connected");
});
route("post","disconnect",async(req,res)=>{
  if(running) throw Error("Sync in progress.");
  pending=null;
  token=null;
  await save("account.json",{});
  catalogue=review=versions=null; dirty=failed=false;
  message=conflict=exitError="";
  res.json({});
});
route("post","status",async(req,res)=>{
  const account=await load("account.json");
  const {email,auto,folder}=account;
  const {last,stats,history=[],baseline,mode,cleanupWarning}=account.id ? await load(key(account)+".status.json") : {};
  await verifyLocal(account,baseline);
  const lastExit=account.id ? await load(key(account)+".last-exit.json") : {};
  res.json({historyLock:2,statusVersion:3,mode,lastExit,cleanupWarning,checking:verifiedRevision!==localRevision && !!account.id,engine:"sqlite-sync-4",email,auto,last,folder,stats,history:versions||history,review,message,conflict,dirty,failed,exitError,busy:!!running});
});
route("post","auto",async(req,res)=>{
  const account=await load("account.json");
  if(!account.id||running) throw Error("Connect first or wait for sync.");
  await save("account.json",{...account,auto:req.body.enabled===true});
  res.json({});
});
// Sync a consistent logical snapshot, never the live SQLite database or WAL.
let cache;
async function snapshot(writeCache=true) {
  cache ??= await load(library()+".images.json");
  const images=new Map(), next={};
  async function image(file) {
    const stat=await fs.stat(file,{bigint:true});
    const key=hash(file+"|"+stat.ino+"|"+stat.size+"|"+stat.mtimeNs+"|"+stat.ctimeNs);
    const digest=cache[key] || hash(await fs.readFile(file));
    next[key]=digest;
    images.set(digest,async()=>fs.readFile(file));
    return "sync:"+digest;
  }
  const payload=await reader.run(image,()=>backups.exportSyncPayload());
  delete payload.exportedAt;
  const json=JSON.stringify(payload,(key,value)=>{
    if(key!=="base64" || typeof value!=="string") return value;
    if(value.startsWith("sync:") && images.has(value.slice(5))) return {imageDigest:value.slice(5)};
    const bytes=Buffer.from(value,"base64");
    const digest=hash(bytes);
    images.set(digest,async()=>bytes);
    return {imageDigest:digest};
  });
  if(writeCache && JSON.stringify(next)!==JSON.stringify(cache)) await save(library()+".images.json",next);
  cache=next;
  return {json,images,digest:hash(json)};
}
async function parallel(items,fn) {
  const queue=[...items];
  const results=await Promise.allSettled(Array.from({length:Math.min(4,queue.length)},async()=>{
    while(queue.length) await fn(queue.shift());
  }));
  for(const result of results) if(result.status==="rejected") throw result.reason;
}

// Match archive images by their full path. Missing entries represent deletions.
function mergeLibrary(base, local, remote, choice) {
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  function merge(old, here, there, field) {
    if (same(here,there) || same(old,there)) return here;
    if (same(old,here)) return there;
    const values = [old,here,there];
    if (values.every(Array.isArray) && ["campaigns","images"].includes(field)) {
      const key = item => field === "images" ? item.relativePath : item.bundle?.meta?.id;
      const maps = values.map(list => new Map(list.map(item => [key(item),item])));
      if (maps.every((map,i) => !map.has(undefined) && map.size === values[i].length)) {
        const keys = new Set(maps.flatMap(map => [...map.keys()]));
        return [...keys].map(id => merge(maps[0].get(id),maps[1].get(id),maps[2].get(id),id))
          .filter(item => item !== undefined);
      }
    }
    if (values.every(item => item && typeof item === "object" && !Array.isArray(item))) {
      const keys = new Set(values.flatMap(item => Object.keys(item)));
      return Object.fromEntries([...keys].map(key => [key,merge(old[key],here[key],there[key],key)])
        .filter(([,value]) => value !== undefined));
    }
    if (choice === "local") return here;
    if (choice === "drive") return there;
    throw Error("Conflicting changes to "+field+". Select the version to keep for conflicts.");
  }
  return JSON.stringify(merge(JSON.parse(base),JSON.parse(local),JSON.parse(remote),"library"));
}

// Only overwrite a single existing SQLite record when all other fields match.
async function singleRecord(before,target) {
  if(!storage) return;
  const after=JSON.parse(target);
  const here=JSON.parse(before);
  let write;
  for(const [i,campaign] of here.campaigns.entries()) {
    const bundle=campaign.bundle;
    const next=after.campaigns[i]?.bundle;
    if(!bundle?.meta?.id || next?.meta?.id!==bundle.meta.id) return;
    const groups=[["sessions",bundle.sessions,next.sessions],
      ...Object.keys(bundle.entities||{}).map(k=>[k,bundle.entities[k],next.entities?.[k]])];
    for(const [type,rows,updates] of groups) {
      if(!Array.isArray(rows) || rows.length!==updates?.length) return;
      for(let j=0;j<rows.length;j++) {
        const a=rows[j], b=updates[j];
        if(JSON.stringify(a)===JSON.stringify(b)) continue;
        if(write || !a || !b) return;
        const slugs=await storage.findCampaignSlugsById(bundle.meta.id);
        if(slugs.length!==1) return;
        if(type==="sessions") {
          if(!a.fileName || a.fileName!==b.fileName || !b.content || typeof b.content!=="object" ||
             a.content?.id!==b.content.id) return;
          write=()=>storage.writeSession(slugs[0],a.fileName,b.content);
        } else {
          if(!a.slug || a.slug!==b.slug || a.id!==b.id) return;
          write=()=>storage.writeEntity(slugs[0],type,a.slug,b);
        }
        rows[j]=b;
      }
    }
  }
  if(JSON.stringify(here)===target) return write;
}

async function authorizedClient(account) {
  const {client_id,client_secret,refresh_token}=account;
  if(!token || token.key!==refresh_token || token.until<=Date.now()) {
    const result=await exchange({client_id,client_secret,refresh_token,grant_type:"refresh_token"});
    token={key:refresh_token,value:result.access_token,until:Date.now()+1000*(result.expires_in-90)};
  }
  return driveClient(token.value);
}
async function listVersions(body){
  const account=await load("account.json");
  if(!account.id) throw Error("Sign in first.");
  const drive=await authorizedClient(account);
  async function find(q){
    const query=new URLSearchParams({q:"trashed=false and "+q,fields:"files(id)",pageSize:"2"});
    const {files}=await (await drive(api+"?"+query)).json();
    if(files.length!==1) throw Error(files.length?"Duplicate Drive libraries.":"No shared library found.");
    return files[0].id;
  }
  const folder=await find("mimeType='application/vnd.google-apps.folder' and appProperties has { key='dndSync' and value='v1' }");
  const index=await find("'"+folder+"' in parents and name='sync-sqlite.json'");
  const response=await drive(api+"/"+index+"?alt=media");
  const head=await response.json();
  if(!body.remove){
    const report=await historyApi.scan(drive,index,folder,head,parallel,summary,inventory,compare);
    const local=await snapshot();
    const matching=report.rows.find(row=>row.digest===local.digest);
    if(matching) matching.onPC=true;
    report.localImages=local.images.size;
    report.localCampaigns=JSON.parse(local.json).campaigns.length;
    catalogue={index,account:account.id,report,nonce:crypto.randomUUID()};
    return {...report,nonce:catalogue.nonce};
  }
  if(!catalogue || catalogue.account!==account.id || catalogue.index!==index ||
     catalogue.nonce!==body.nonce || !Array.isArray(body.remove)) throw Error("Refresh versions first.");
  const ids=[...new Set(body.remove)];
  const {rows,headId}=catalogue.report;
  const selected=ids.map(id=>rows.find(r=>r.id===id));
  if(!ids.length || selected.some(r=>!r)) throw Error("Invalid selection.");
  const all=ids.length===rows.length;
  const replace=ids.includes(headId);
  const meta=await historyApi.metadata(drive,index);
  if(meta.headRevisionId!==headId) throw Error("The current Drive version changed. Refresh versions.");
  if(meta.trashed || !meta.parents?.includes(folder) ||
     meta.name!=="sync-sqlite.json" || meta.mimeType?.startsWith("application/vnd.google-apps."))
    throw Error("The sync index was moved, renamed or trashed. Check the Drive folder.");
  if(all) {
    if(body.phrase!=="DELETE ALL" || catalogue.report.partial) throw Error("Full deletion requires a complete scan and DELETE ALL.");
    const lock=await historyApi.indexLock(drive,index,meta,response.headers.get("etag"));
    catalogue=null;
    await drive("https://www.googleapis.com/drive/"+lock.version+"/files/"+index,{method:"DELETE",headers:{"If-Match":lock.etag}});
    versions=[];
    conflict="pending";
    message="Drive version history removed. Local data kept. Use Upload to Drive to start again.";
    await save(key(account)+".hold.json",{reason:message});
    await save(key(account)+".status.json",{});
    return {cleared:true};
  }
  let next=head;
  if(replace){
    const row=rows.find(r=>r.id===body.replacement && !ids.includes(r.id) && !r.error);
    if(!row || body.phrase!=="DELETE CURRENT") throw Error("Choose an unchecked version to make current.");
    next=row.saved ? head.history.find(h=>"saved-"+h.digest===row.id) : await historyApi.revision(drive,index,row.id);
    if(!next || next.digest!==row.digest) throw Error("Replacement changed.");
    const checked=await delta.resolve(next,{},async id=>Buffer.from(await (await drive(api+"/"+id+"?alt=media")).arrayBuffer()));
    if(hash(checked.json)!==row.digest || !inventory(checked.json).size) throw Error("Choose a valid non-empty replacement.");
  }
  const keep=(head.history||[]).filter(h=>h.digest!==next.digest&&!selected.some(r=>r.digest===h.digest));
  const revisions=selected.filter(r=>!r.saved).map(r=>r.id);
  catalogue=null;
  let active=headId;
  if(replace || keep.length!==(head.history||[]).length){
    const data={...next,history:keep};
    const lock=await historyApi.indexLock(drive,index,meta,response.headers.get("etag"));
    await drive("https://www.googleapis.com/upload/drive/"+lock.version+"/files/"+index+"?uploadType=media",{
      method:lock.method,body:JSON.stringify(data),
      headers:{"If-Match":lock.etag,"Content-Type":meta.mimeType||"application/octet-stream"}});
    active=(await historyApi.metadata(drive,index)).headRevisionId;
    if(active===headId || (await (await drive(api+"/"+index+"?alt=media")).json()).digest!==next.digest)
      throw Error("Drive changed. Refresh versions.");
  }
  if(replace){
    message="Current Drive version replaced. Download latest to update this computer.";
    conflict="pending";
    await save(key(account)+".hold.json",{reason:message});
  }
  await historyApi.remove(drive,index,revisions,active);
  return {};
}
let scanning=null;
route("post","versions",async(req,res)=>{
  if(running || review) throw Error("Finish the current action first.");
  if(!req.body.remove){
    if(!scanning) scanning=listVersions({}).finally(()=>{scanning=null;});
    res.json(await scanning);
    return;
  }
  if(scanning) throw Error("Wait for the version list.");
  const job=listVersions(req.body);
  running=job.catch(()=>{});
  try{res.json(await job)}finally{running=null}
});
async function sync(mode,options={}) {
  const {direction="sync",restore,confirm}=options;
  const manual=mode==="manual";
  if(!manual && (conflict || review)) return;
  if(!["sync","local","drive","restore","download"].includes(direction)) throw Error("Invalid action.");
  if(["restore","download"].includes(direction) && !restore) throw Error("Choose a version.");
  const choice=direction==="sync"?undefined:direction;
  const account=await load("account.json");
  if(!account.id) { if(manual) throw Error("Sign in first."); return; }
  if(mode!=="manual" && !account.auto) {
    if(mode==="startup") {
      const previous=await load(key(account)+".json");
      dirty=(await snapshot()).digest !== (previous.localDigest || previous.digest);
    }
    return;
  }
  failed=false; conflict="";
  if(mode==="manual") exitError="";
  const drive=await authorizedClient(account);
  const previous=await load(key(account)+".json");
  async function find(q) {
    const query=new URLSearchParams({q:"trashed=false and "+q,fields:"files(id,name)",pageSize:"2"});
    const {files}=await (await drive(api+"?"+query)).json();
    if(files.length>1) throw Error("Multiple matching Drive files. Check duplicates in Drive.");
    return files[0]?.id;
  }
  const folderQuery="mimeType='application/vnd.google-apps.folder' and appProperties has { key='dndSync' and value='v1' }";
  // Resolve the cached folder, its children and local data concurrently.
  const cached=/^[\w-]+$/.test(account.folder||"") ? account.folder : null;
  const children=id=>Promise.all(["sync-sqlite.json","backup-sqlite.prma.gz"].map(name=>
    find("'"+id+"' in parents and name='"+name+"'")));
  const snapshotRevision=localRevision;
  const [folderId,known,local]=await Promise.all([find(folderQuery),cached && children(cached),snapshot()]);
  let folder=folderId;

  if(!folder && (previous.index || account.folder || direction!=="sync" || !inventory(local.json).size))
    throw Error("Drive folder missing. Check your account and Drive trash before syncing.");
  if(!folder) {
    folder=(await (await drive(api,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"DnD Session Manager",mimeType:"application/vnd.google-apps.folder",appProperties:{dndSync:"v1"}})})).json()).id;
  }
  const inside="'"+folder+"' in parents and ";
  const uploadApi="https://www.googleapis.com/upload/drive/v3/files";
  async function put(name,bytes,id,etag) {
    if(id) {
      await drive(uploadApi+"/"+id+"?uploadType=media",{method:"PATCH",body:bytes,
        headers:{"Content-Type":"application/octet-stream",...(etag?{"If-Match":etag}:{})}});
      return id;
    }
    const boundary=crypto.randomUUID();
    const metadata=JSON.stringify({name,parents:[folder]});
    const body=new Blob(["--"+boundary+"\r\nContent-Type: application/json\r\n\r\n",metadata,
      "\r\n--"+boundary+"\r\nContent-Type: application/octet-stream\r\n\r\n",bytes,"\r\n--"+boundary+"--\r\n"]);
    return (await (await drive(uploadApi+"?uploadType=multipart",{method:"POST",body,
      headers:{"Content-Type":"multipart/related; boundary="+boundary}})).json()).id;
  }
  const indexQuery=inside+"name='sync-sqlite.json'";
  const [indexId,backupId]=folder===cached ? known : await children(folder);
  let index=indexId;
  const replaced=Boolean(index && previous.index && previous.index!==index);
  const response=index && await drive(api+"/"+index+"?alt=media");
  const head=response ? await response.json() : {};
  const remote=await delta.resolve(head,previous,async id=>
    Buffer.from(await (await drive(api+"/"+id+"?alt=media")).arrayBuffer()));
  const payloadInfo = JSON.parse(local.json);
  const app = payloadInfo.applicationData || {};
  const empty = !payloadInfo.campaigns.length && !local.images.size &&
    !app.customBestiary?.length && !app.favorites?.length;
  const fingerprint = hash(JSON.stringify([account.id,folder,index,backupId,local.digest,remote.digest,head.block,direction,restore]));
  const confirmed=manual && confirm && confirm===review?.token && review.fingerprint===fingerprint;
  review=null;
  if(confirm && !confirmed) throw Error("Files changed. Review again.");
  const history=(head.history||[]).slice(0,2);
  const visible=list=>list.map(({digest,at,campaigns,imagesCount})=>({digest,at,campaigns,images:imagesCount}));
  versions=visible(history);

  function pause(reason,stats) {
    review={reason,stats,direction,restore,fingerprint,token:crypto.randomUUID()};
    conflict=fingerprint;
    throw Error(reason);
  }
  if (index && hash(remote.json) !== remote.digest) throw Error("Invalid Drive snapshot.");
  const localChanged = local.digest !== (previous.localDigest || previous.digest);
  const driveChanged = replaced || remote.digest !== previous.digest;
  let target = local.json, source=remote;
  const here=inventory(local.json), there=inventory(remote.json);
  const blank=empty && !here.size;
  if (!index && (backupId || previous.index) && direction!=="local")
    throw Error("Missing Drive index. Check Drive trash or restore your archive before uploading.");
  if (!index && direction!=="local" && direction!=="sync") throw Error("No Drive library found.");
  if (!index && blank) throw Error("No data to sync.");
  const historic=direction==="download";
  if (direction==="restore" || historic) {
    let selected=history.find(v=>v.digest===restore || "saved-"+v.digest===restore);
    if(!selected) selected=await historyApi.revision(drive,index,restore);
    if(!selected) throw Error("Version unavailable. Refresh history.");
    source=await delta.resolve(selected,{},async id=>Buffer.from(await (await drive(api+"/"+id+"?alt=media")).arrayBuffer()));
    if(!source.json || hash(source.json)!==selected.digest) throw Error("Invalid version.");
    target=source.json;
  } else if(direction==="drive") target=remote.json;
  else if(direction==="local") {
    if(blank && index) throw Error("An empty library cannot replace Drive.");
  } else if(index && local.digest!==remote.digest) {
    if(previous.inspection && localChanged && !blank){
      conflict=fingerprint;
      throw Error("This historical copy was edited. Choose Download latest or Upload to Drive.");
    }
    if(blank || !localChanged) target=remote.json;
    else if(!previous.index || replaced || (driveChanged && (!previous.json || previous.localDigest!==previous.digest))) {
      conflict=fingerprint;
      throw Error("No shared baseline. Review and choose Download or Upload.");
    } else if(driveChanged) {
      conflict=fingerprint;
      target=mergeLibrary(previous.json,local.json,remote.json);
    }
  }
  conflict="";
  const digest=hash(target);
  const pull=target!==local.json && (choice!==undefined || localChanged || driveChanged || previous.inspection || blank);
  const push=!historic && digest!==remote.digest;
  const desired=inventory(target);
  if(!desired.size && there.size && push) throw Error("An empty library cannot replace Drive.");
  const stats={download:compare(here,desired),upload:compare(there,historic?there:desired)};
  if(choice && !confirmed) {
    const counts=summary(target);
    pause("Confirm replacement: "+counts.campaigns+" campaigns, "+counts.images+" images",stats);
  }
  const needed = new Set();
  JSON.parse(target,(key,value)=>{
    if (key === "base64" && value?.imageDigest) needed.add(value.imageDigest);
    return value;
  });
  async function verifyIndex() {
    const [id,latest]=await Promise.all([find(indexQuery),
      index && drive(api+"/"+index+"?alt=media").then(res=>res.json())]);
    if(id!==index || (index && (latest.digest!==remote.digest || latest.block!==head.block)))
      throw Error("Drive changed. Retry.");
  }
  const write=pull && !choice && !confirmed && await singleRecord(local.json,target);
  if(write) {
    await verifyIndex();
    if((await snapshot()).digest!==local.digest) throw Error("Local changes pending. Retry.");
    await storage.withArchiveLock(write);
    changed=true;
  } else if (pull) {
    if (hash(source.json) !== source.digest) throw Error("Invalid Drive snapshot.");
    const images = new Map();
    await parallel(needed,async digest=>{
      const id = source.images[digest];
      if (!local.images.has(digest) && (!id || !/^[\w-]+$/.test(id))) throw Error("Invalid file ID.");
      let bytes = await local.images.get(digest)?.();
      if (!bytes) bytes = Buffer.from(await (await drive(api+"/"+id+"?alt=media")).arrayBuffer());
      if (hash(bytes) !== digest) throw Error("Image checksum failed.");
      images.set(digest,bytes.toString("base64"));
    });
    const payload = JSON.parse(target,(key,value)=>{
      if (key !== "base64" || !value?.imageDigest) return value;
      if (!images.has(value.imageDigest)) throw Error("Missing Drive image.");
      return images.get(value.imageDigest);
    });
    if (payload.scope !== "all" || !Array.isArray(payload.campaigns) || !payload.applicationData)
      throw Error("Invalid backup.");
    await verifyIndex();
    await saveLocalBackup((await backups.exportAllArchive()).buffer);
    if ((await snapshot()).digest !== local.digest) throw Error("Local changes pending. Retry.");
    await backups.importArchive({payload,mode:"all",strategy:"wipe_and_replace"});
    changed = true;
  }
  if(historic && digest!==remote.digest){
    const note="Previous version downloaded locally. Sync now returns to latest. Upload to Drive publishes this copy. Automatic sync paused.";
    const baseline={index,digest:remote.digest,json:remote.json,images:remote.images,block:remote.block,localDigest:(await snapshot()).digest,inspection:true};
    await save(key(account)+".hold.json",{reason:note});
    await save(key(account)+".json",baseline);
    await save(key(account)+".status.json",{last:Date.now(),stats,history:versions});
    dirty=false;
    conflict="preview";
    message=note;
    return;
  }
  let current=head;
  let images=remote.images || {};
  if (push) {
    images={};
    await parallel(needed,async key=>{
      const name=key+".image";
      let id=source.images?.[key] || await find(inside+"name='"+name+"'");
      if(!id) {
        const bytes=await local.images.get(key)?.();
        if(!bytes || hash(bytes)!==key) throw Error("Image changed. Retry.");
        id=await put(name,bytes);
      }
      images[key]=id;
    });
    current=await delta.publish(remote,target,images,bytes=>put(hash(bytes)+".delta.gz",bytes));
    current.at=Date.now();
    current.history=history;
    if(index) {
      const prior={format:head.format,block:head.block,digest:head.digest,depth:head.depth,at:head.at,
        campaigns:JSON.parse(remote.json).campaigns.length,imagesCount:summary(remote.json).images};
      if(!prior.block) Object.assign(prior,await delta.publish({},remote.json,remote.images,bytes=>put(hash(bytes)+".delta.gz",bytes)));
      current.history=[prior,...history.filter(v=>v.digest!==digest && v.digest!==prior.digest)].slice(0,2);
    }
    await Promise.all([verifyIndex(),find(folderQuery).then(id=>{
      if(id!==folder) throw Error("Drive folder changed. Retry.");
    })]);
    index=await put("sync-sqlite.json",Buffer.from(JSON.stringify(current)),index,response?.headers.get("etag"));
  }
  const state={index,digest,json:target,block:current.block,images,
    localDigest:pull ? (await snapshot()).digest : local.digest};
  if(previous.inspection || push || pull || previous.index!==index || previous.block!==current.block || previous.digest!==digest)
    await save(key(account)+".json",state);
  // Refresh recovery archives at checkpoints, never for ordinary word edits.
  if(!backupId || (push && (!indexId || remote.depth>=64))) {
    const archive=await backups.exportAllArchive();
    await put("backup-sqlite.prma.gz",archive.buffer,backupId);
  }
  versions=visible(current.history||[]);
  const statusFile=key(account)+".status.json";
  const lastStatus=await load(statusFile);
  let cleanupWarning="";
  if(push || lastStatus.cleanupWarning || !lastStatus.limitChecked || driveChanged) {
    try {
      await historyApi.trim(drive,index,folder,current);
    } catch(error) {
      cleanupWarning="History cleanup pending. "+error.message;
    }
  }
  await save(statusFile,{last:Date.now(),mode,baseline:state.localDigest,stats,history:versions,limitChecked:true,cleanupWarning});
  await save("account.json",{...account,folder});
  verifiedRevision=snapshotRevision;
  dirty=false;
  exitError="";
  if(push) catalogue=null;
  message = !push && !pull && direction==="drive" ? "Already identical to latest. Select an earlier version below." : direction==="restore" ? "Version restored" : push && pull ? "Merged changes" : pull ? "Downloaded library" : push ? "Uploaded library" : "Up to date";
  const sound=Promise.resolve().then(()=>require('./syncSound.cjs').playSyncSound()).catch(error=>{
    console.warn('Sync sound unavailable:',error.message);
    return false;
  });
  if(mode==="exit") return {sound:await sound};
}
async function saveLocalBackup(bytes) {
  await fs.mkdir(home,{recursive:true,mode:0o700});
  const file=path.join(home,library()+".before-sync.prma.gz");
  await fs.writeFile(file+".tmp",bytes);
  await fs.rename(file+".tmp",file);
}
async function run(mode,choice) {
  try {
    if(mode==="startup") {
      exitError=(await load(library()+".exit.json")).error || "";
      if(exitError) await save(library()+".exit.json",{});
      if(exitError==="Multiple deletions need approval.") exitError="";
    }
    deadline=mode==="startup" ? AbortSignal.timeout(12000) : undefined;
    if(mode!=="manual" && (await load("account.json")).id) {
      const account=await load("account.json");
      const hold=await load(key(account)+".hold.json");
      if(hold.reason==="Multiple deletions need approval.") {
        await save(key(account)+".hold.json",{});
      } else if(hold.reason) {
        conflict="pending"; failed=true; message=hold.reason;
        if(mode==="exit") await save(key(account)+".last-exit.json",{at:Date.now(),result:"Paused for review"});
        return;
      }
    }
    const outcome=await sync(mode,choice);
    if(mode==="exit"){
      const account=await load("account.json");
      if(account.id) await save(key(account)+".last-exit.json",{
        at:Date.now(),result:outcome?message:account.auto?"Paused for review":"Auto sync off",sound:outcome?.sound
      });
    }
    if(mode==="manual" && !failed && !conflict) {
      const account=await load("account.json");
      if(account.id) await save(key(account)+".hold.json",{});
    }
  } catch(error) {
    failed=true;
    message=error.name==="TimeoutError" ? "Drive took too long. Local data is available. Retry Sync now." : error.message;
    if(conflict || review || choice?.confirm) {
      const account=await load("account.json");
      if(account.id) await save(key(account)+".hold.json",{reason:message});
    }
    if(mode==="exit") {
      const account=await load("account.json");
      if(account.id) await save(key(account)+".last-exit.json",{at:Date.now(),result:message}).catch(()=>{});
      await save(library()+".exit.json",{error:message}).catch(err=>console.error(err.message));
    }
  } finally { deadline=undefined; }
}
function start(mode,choice) {
  if(running) return running.then(()=>start(mode,choice));
  changed=false;
  running=run(mode,choice).finally(()=>{running=null;});
  return running;
}
// Hold library requests until a possible SQLite replacement has finished.
async function waitForSync(req,res,next) {
  while(running) await running;
  if(!res.destroyed) next();
}
function markDirty() { localRevision++; }
route("post","cancel",async(req,res)=>{
  if(running) throw Error("Wait for sync to finish.");
  review=null;
  conflict="pending";
  message="Cancelled. Automatic sync paused until a successful manual sync.";
  const account=await load("account.json");
  if(account.id) await save(key(account)+".hold.json",{reason:message});
  res.json({});
});
route("post","sync",async(req,res)=>{
  if(!req.body.manual || running) throw Error("Wait for sync to finish.");
  await start("manual",req.body);
  res.json({changed});
});
function awaitingGoogle() {
  return Boolean(pending && pending.expires > Date.now());
}
module.exports={configure,router,start,markDirty,waitForSync,awaitingGoogle};
