const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const storage = require("./storage");
const {createBackupCommands} = require("./modules/backups/application/backupCommands");
const {createFileBackupRepository} = require("./modules/backups/infrastructure/fileBackupRepository");
const backups = createBackupCommands(createFileBackupRepository(storage));
const router = express.Router();
const root = storage.DATA_DIR;
const home = path.join(process.env.LOCALAPPDATA || require("os").homedir(), "DnDSessionManager", "Drive");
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
let pending, running, message="", conflict="", changed=false;
async function exchange(params) {
  const response = await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",body:new URLSearchParams(params),signal:AbortSignal.timeout(15000)
  });
  if(!response.ok) throw Error("Google authorization expired or rejected. Reconnect Google Drive.");
  return response.json();
}
const api="https://www.googleapis.com/drive/v3/files";
function driveClient(token) {
  return async (url,options={})=>{
    const response=await fetch(url,{...options,signal:AbortSignal.timeout(90000),
      headers:{...options.headers,Authorization:"Bearer "+token}});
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
  await save("account.json",{client_id,client_secret,refresh_token:tokens.refresh_token,email:user.emailAddress,id:user.permissionId,auto:false});
  message="Connected. Select Sync now to compare files.";
  conflict="";
  res.redirect("/?drive=connected");
});
route("post","disconnect",async(req,res)=>{
  if(running) throw Error("Sync in progress.");
  pending=null;
  await save("account.json",{});
  message=conflict="";
  res.json({});
});
route("post","status",async(req,res)=>{
  const {email,auto,last,folder}=await load("account.json");
  res.json({email,auto,last,folder,message,conflict,busy:!!running});
});
route("post","auto",async(req,res)=>{
  const account=await load("account.json");
  if(!account.id||running) throw Error("Connect first or wait for sync.");
  await save("account.json",{...account,auto:req.body.enabled===true});
  res.json({});
});
function valid(name) {
  return /^(campaigns\/|images\/|custom-bestiary\.json$|settings\.json$|favorites\.json$|_aiResponses-bestiary\.json$)/.test(name)
    && !/[\\:*?"<>|\x00-\x1f]/.test(name) && name.split("/").every(part=>part && !part.startsWith(".") && !/[. ]$/.test(part))
    && !name.endsWith(".tmp") && !name.endsWith("_changeHistory.json") && !name.endsWith("desktop.ini");
}
async function inventory(dir=root,prefix="",out={}) {
  for(const item of await fs.readdir(dir,{withFileTypes:true})) {
    const name=prefix+item.name;
    if(item.isSymbolicLink()) throw Error("Linked data folder: "+name);
    if(item.isDirectory()) await inventory(path.join(dir,item.name),name+"/",out);
    else if(valid(name)) out[name]=hash(await fs.readFile(path.join(root,name)));
  }
  return out;
}
async function sync(mode,choice) {
  const account=await load("account.json");
  if(!account.id || (mode==="automatic"&&!account.auto)) return;
  const {client_id,client_secret,refresh_token}=account;
  const {access_token}=await exchange({client_id,client_secret,refresh_token,grant_type:"refresh_token"});
  const drive=driveClient(access_token);
  const previous=await load(hash(account.id)+".json");
  async function find(q) {
    const query=new URLSearchParams({q:"trashed=false and "+q,fields:"files(id,name)",pageSize:"2"});
    const {files}=await (await drive(api+"?"+query)).json();
    if(files.length>1) throw Error("Multiple matching Drive files. Check duplicates in Drive.");
    return files[0]?.id;
  }
  const folderQuery="mimeType='application/vnd.google-apps.folder' and appProperties has { key='dndSync' and value='v1' }";
  let folder=await find(folderQuery);
  if(!folder && previous.index) throw Error("Original Drive folder missing.");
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
  const indexQuery=inside+"name='sync-v2.json'";
  let index=await find(indexQuery);
  if(previous.index && previous.index!==index) throw Error("Drive index changed or missing.");
  const response=index && await drive(api+"/"+index+"?alt=media");
  const remote=response?await response.json():{};
  const local=await inventory();
  const base=previous.files||{};
  const next={...remote}, pulls=[], pushes=[], clashes=[];
  const fingerprint=hash(JSON.stringify([local,remote]));
  if(choice && conflict!==fingerprint) throw Error("Files changed. Check again.");
  for(const name of new Set([...Object.keys(local),...Object.keys(remote),...Object.keys(base)])) {
    if(!valid(name) || (remote[name] && !/^[\w-]+$/.test(remote[name].id))) throw Error("Invalid sync entry.");
    const here=local[name], there=remote[name]?.hash;
    if(here===there) continue;
    let pull=here===base[name];
    if(!pull && there!==base[name]) {
      if(!choice) clashes.push(name);
      pull=choice==="drive";
    }
    if(pull) pulls.push(name);
    else pushes.push(name);
  }
  if(clashes.length) {
    conflict=fingerprint;
    throw Error("Both copies differ: "+clashes.slice(0,4).join(", ")+". Choose which version to use for conflicting files.");
  }
  conflict="";
  const staged=new Map();
  for(const name of pulls) {
    if(!remote[name]) continue;
    const bytes=Buffer.from(await (await drive(api+"/"+remote[name].id+"?alt=media")).arrayBuffer());
    if(hash(bytes)!==remote[name].hash) throw Error("Damaged file: "+name);
    if(name.endsWith(".json")) JSON.parse(bytes.toString());
    staged.set(name,bytes);
  }
  if(pulls.length) {
    const backup=await backups.exportAllArchive();
    await saveLocalBackup(backup.buffer);
  }
  for(const name of pushes) {
    if(!local[name]) {delete next[name];continue;}
    const bytes=await fs.readFile(path.join(root,name));
    if(hash(bytes)!==local[name]) throw Error("Local changes pending. Retry.");
    const filename=local[name]+"-"+path.basename(name);
    const id=await find(inside+"name='"+filename.replaceAll("'","\\'")+"'") || await put(filename,bytes);
    next[name]={id,hash:local[name]};
  }
  if((await find(indexQuery))!==index) throw Error("Another device synced. Retry.");
  if(index) {
    const check=await drive(api+"/"+index+"?alt=media");
    if(JSON.stringify(await check.json())!==JSON.stringify(remote)) throw Error("Drive changed. Retry.");
  }
  if(pushes.length || !index) index=await put("sync-v2.json",Buffer.from(JSON.stringify(next)),index,response?.headers.get("etag"));
  for(const name of pulls) {
    const file=path.join(root,name);
    const current=await fs.readFile(file).catch(error=>{if(error.code!=="ENOENT") throw error;});
    if((current && hash(current))!==local[name]) throw Error("Local file changed. Retry.");
    if(staged.has(name)) {
      await fs.mkdir(path.dirname(file),{recursive:true});
      const temp=file+"."+crypto.randomUUID()+".tmp";
      await fs.writeFile(temp,staged.get(name));
      await fs.rename(temp,file);
    } else await fs.unlink(file);
  }
  changed=!!pulls.length;
  const state={index,files:Object.fromEntries(Object.entries(next).map(([key,item])=>[key,item.hash]))};
  await save(hash(account.id)+".json",state);
  const day=new Date().toISOString().slice(0,10);
  if(account.day!==day && (pushes.length||pulls.length||!account.day)) {
    const archive=await backups.exportAllArchive();
    await put("backup.prma.gz",archive.buffer,await find(inside+"name='backup.prma.gz'"));
    account.day=day;
  }
  await save("account.json",{...account,folder,last:Date.now()});
  message="Uploaded "+pushes.length+" · Downloaded "+pulls.length;
}
async function saveLocalBackup(bytes) {
  const file=path.join(home,"before-sync.prma.gz");
  await fs.writeFile(file+".tmp",bytes);
  await fs.rename(file+".tmp",file);
}
function start(mode="automatic",choice) {
  if(running) return running;
  changed=false;
  running=sync(mode,choice).catch(error=>{message=error.message;}).finally(()=>{running=null;});
  return running;
}
route("post","sync",async(req,res)=>{
  await start(req.body.manual?"manual":"automatic",req.body.choice);
  res.json({changed});
});
function awaitingGoogle() {
  return Boolean(pending && pending.expires > Date.now());
}
module.exports={router,start,awaitingGoogle};
