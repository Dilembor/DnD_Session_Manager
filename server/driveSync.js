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
    if(!response.ok) throw Error("Google Drive HTTP "+response.status+". Retry Sync now or reconnect.");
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
  dirty=failed=false;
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
  dirty=failed=false;
  message=conflict=exitError="";
  res.json({});
});
route("post","status",async(req,res)=>{
  const {email,auto,last,folder}=await load("account.json");
  res.json({engine:"sqlite-sync-4",email,auto,last,folder,message,conflict,dirty,failed,exitError,busy:!!running});
});
route("post","auto",async(req,res)=>{
  const account=await load("account.json");
  if(!account.id||running) throw Error("Connect first or wait for sync.");
  await save("account.json",{...account,auto:req.body.enabled===true});
  res.json({});
});
// Sync a consistent logical snapshot, never the live SQLite database or WAL.
let cache;
async function snapshot() {
  cache ??= await load("image-cache.json");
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
  if(JSON.stringify(next)!==JSON.stringify(cache)) await save("image-cache.json",next);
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

async function sync(mode,choice) {
  const account=await load("account.json");
  if(!account.id) return;
  if(mode!=="manual" && !account.auto) {
    if(mode==="startup" && account.last) {
      const previous=await load(hash(account.id)+".json");
      dirty=(await snapshot()).digest !== (previous.localDigest || previous.digest);
    }
    return;
  }
  failed=false;
  conflict=choice ? conflict : "";
  if(mode==="manual") exitError="";
  const {client_id,client_secret,refresh_token}=account;
  if(!token || token.key!==refresh_token || token.until<=Date.now()) {
    const result=await exchange({client_id,client_secret,refresh_token,grant_type:"refresh_token"});
    token={key:refresh_token,value:result.access_token,until:Date.now()+1000*(result.expires_in-90)};
  }
  const drive=driveClient(token.value);
  const previous=await load(hash(account.id)+".json");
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
  const [folderId,known,local]=await Promise.all([find(folderQuery),cached && children(cached),snapshot()]);
  let folder=folderId;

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
  const fingerprint = hash(JSON.stringify([folder,index,backupId,local.digest,remote.digest]));
  if (choice && conflict !== fingerprint) throw Error("Files changed. Check again.");
  if (index && hash(remote.json) !== remote.digest) throw Error("Invalid Drive snapshot.");
  const localChanged = local.digest !== (previous.localDigest || previous.digest);
  const driveChanged = replaced || remote.digest !== previous.digest;
  let target = local.json;
  if (!index && backupId) {
    conflict = fingerprint;
    if (choice === "drive") {
      const archive = Buffer.from(await (await drive(api+"/"+backupId+"?alt=media")).arrayBuffer());
      const backup = JSON.parse(gunzipSync(archive).toString());
      if (backup.scope !== "all" || !Array.isArray(backup.campaigns) || !backup.applicationData)
        throw Error("Invalid Drive backup.");
      if (await find(indexQuery) || (await snapshot()).digest !== local.digest)
        throw Error("Files changed. Retry.");
      await saveLocalBackup((await backups.exportAllArchive()).buffer);
      await backups.importArchive({payload:backup,mode:"all",strategy:"wipe_and_replace"});
      changed = true;
      conflict = "";
      dirty=true;
      message = "Backup restored. Select Sync now and Use local library to rebuild the index.";
      return;
    }
    if (choice !== "local") throw Error("Missing sync index. Use Drive to restore the backup or local to rebuild from this computer.");
  }
  if (!index && !backupId && empty && !previous.index)
    throw Error("No Drive library yet. Sync the computer containing your campaigns first.");
  if (index && local.digest !== remote.digest) {
    if (!localChanged || (empty && !previous.index)) target = remote.json;
    else if (driveChanged) {
      conflict = fingerprint;
      if (!replaced && previous.json && previous.localDigest === previous.digest) {
        target = mergeLibrary(previous.json,local.json,remote.json,choice);
      } else if (choice === "drive") target = remote.json;
      else if (choice !== "local") throw Error("No shared baseline. Choose which complete library to keep.");
    }
  }
  conflict = "";
  const digest = hash(target);
  const pull = target !== local.json && (localChanged || driveChanged);
  const push = digest !== remote.digest;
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
  const write=pull && await singleRecord(local.json,target);
  if(write) {
    await verifyIndex();
    if((await snapshot()).digest!==local.digest) throw Error("Local changes pending. Retry.");
    await storage.withArchiveLock(write);
    changed=true;
  } else if (pull) {
    if (hash(remote.json) !== remote.digest) throw Error("Invalid Drive snapshot.");
    const images = new Map();
    await parallel(needed,async digest=>{
      const id = remote.images[digest];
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
  let current=head;
  let images=remote.images || {};
  if (push) {
    images={};
    await parallel(needed,async key=>{
      const name=key+".image";
      let id=remote.images?.[key] || await find(inside+"name='"+name+"'");
      if(!id) {
        const bytes=await local.images.get(key)?.();
        if(!bytes || hash(bytes)!==key) throw Error("Image changed. Retry.");
        id=await put(name,bytes);
      }
      images[key]=id;
    });
    current=await delta.publish(remote,target,images,bytes=>put(hash(bytes)+".delta.gz",bytes));
    await Promise.all([verifyIndex(),find(folderQuery).then(id=>{
      if(id!==folder) throw Error("Drive folder changed. Retry.");
    })]);
    index=await put("sync-sqlite.json",Buffer.from(JSON.stringify(current)),index,response?.headers.get("etag"));
  }
  const state={index,digest,json:target,block:current.block,images,
    localDigest:pull ? (await snapshot()).digest : local.digest};
  if(push || pull || previous.index!==index || previous.block!==current.block || previous.digest!==digest)
    await save(hash(account.id)+".json",state);
  // Refresh recovery archives at checkpoints, never for ordinary word edits.
  if(!backupId || (push && remote.depth>=64)) {
    const archive=await backups.exportAllArchive();
    await put("backup-sqlite.prma.gz",archive.buffer,backupId);
  }
  await save("account.json",{...account,folder,last:Date.now()});
  dirty=false;
  message = push && pull ? "Merged changes" : pull ? "Downloaded library" : push ? "Uploaded library" : "Up to date";
  try { require('./syncSound.cjs').playSyncSound(); }
  catch (error) { console.warn('Sync sound unavailable:', error.message); }
}
async function saveLocalBackup(bytes) {
  await fs.mkdir(home,{recursive:true,mode:0o700});
  const file=path.join(home,"before-sync.prma.gz");
  await fs.writeFile(file+".tmp",bytes);
  await fs.rename(file+".tmp",file);
}
async function run(mode,choice) {
  try {
    if(mode==="startup") {
      exitError=(await load("exit.json")).error || "";
      if(exitError) await save("exit.json",{});
    }
    deadline=mode==="startup" ? AbortSignal.timeout(12000) : undefined;
    await sync(mode,choice);
  } catch(error) {
    failed=true;
    message=error.name==="TimeoutError" ? "Drive took too long. Local data is available. Retry Sync now." : error.message;
    if(mode==="exit") {
      await save("exit.json",{error:message}).catch(err=>console.error(err.message));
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
function markDirty() { dirty=true; }
route("post","sync",async(req,res)=>{
  if(!req.body.manual || running) throw Error("Wait for sync to finish.");
  await start("manual",req.body.choice);
  res.json({changed});
});
function awaitingGoogle() {
  return Boolean(pending && pending.expires > Date.now());
}
module.exports={configure,router,start,markDirty,waitForSync,awaitingGoogle};
