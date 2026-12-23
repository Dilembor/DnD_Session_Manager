const fs=require('fs'),assert=require('node:assert/strict');
process.env.LOCALAPPDATA=fs.mkdtempSync(require('path').join(require('os').tmpdir(),'sync-test-'));
const home=process.env.LOCALAPPDATA+'/DnDSessionManager/DriveSQLite/';
fs.mkdirSync(home,{recursive:true});
fs.writeFileSync(home+'account.json',JSON.stringify({auto:true,id:'test',refresh_token:'test'}));
require('../server/syncSound.cjs').playSyncSound=()=>{};
const d=require('../server/driveSync.cjs'),files=new Map();
const library=(...ids)=>({scope:'all',campaigns:ids.map(id=>({bundle:{meta:{id}},images:[{relativePath:'picture',base64:'aGk='}]})),applicationData:{}});
let local=library('A','B'),db={DB_PATH:'A.sqlite'};
d.configure({exportSyncPayload:()=>structuredClone(local),exportAllArchive:()=>({buffer:Buffer.from('test')}),importArchive:({payload})=>{local=payload}},{run:(_,cb)=>cb()},db);
global.fetch=async(url,o={})=>{
 if(url.includes('oauth2'))return Response.json({access_token:'test',expires_in:3600});
 const u=new URL(url),q=u.searchParams.get('q'),id=u.pathname.split('/').pop();
 if(q){const name=q.includes('mimeType')?'folder':q.split("name='")[1].split("'")[0];return Response.json({files:files.has(name.replaceAll(".","_"))?[{id:name.replaceAll(".","_")}]:[]})}
 if(o.method==='POST'){
 if(typeof o.body==='string'){files.set('folder',1);return Response.json({id:'folder'})}
 const buf=Buffer.from(await o.body.arrayBuffer()),sep=Buffer.from('\r\n\r\n'),i=buf.indexOf(sep,buf.indexOf(sep)+4)+4,n=buf.toString('utf8',0,i).match(/"name":"([^"]+)"/)[1];
 files.set(n.replaceAll(".","_"),buf.subarray(i,buf.lastIndexOf(Buffer.from('\r\n--'))));return Response.json({id:n.replaceAll(".","_")})}
 if(o.method==='PATCH') files.set(id,o.body);
 assert(files.has(id),id);return new Response(files.get(id),{headers:{etag:'test'}})
};
async function status(){let s;await d.router.stack.find(x=>x.route?.path==='/status').route.stack[0].handle({},{json:r=>s=r});return s}
async function sync(options={},mode='manual'){await d.start(mode,options);const s=await status();console.log(mode,s.message,s.history.length);return s}
(async()=>{
assert.equal((await sync()).failed,false);
d.markDirty();assert.equal((await status()).dirty,false);
local=library('A','B','real-change');d.markDirty();assert.equal((await status()).dirty,true);
local=library('A','B');d.markDirty();assert.equal((await status()).dirty,false);
const exit=await sync({},'exit');assert.equal(exit.lastExit.result,'Up to date');
db.DB_PATH='B.sqlite';local=library();await sync({},'startup');assert.deepEqual(local,library('A','B'));
local=library('A');let s=await sync({},'exit');
assert(!s.review);assert.equal(s.stats.upload.campaigns,1);
assert.equal(s.history.length,1);
local=library('A','C');await sync();local=library('A','C','D');s=await sync();assert.equal(s.history.length,2);
const restore=s.history[1].digest;s=await sync({direction:'restore',restore});assert(s.review);
s=await sync({direction:'restore',restore,confirm:s.review.token});assert(!s.failed);assert.deepEqual(local,library('A'));
local=library();await sync();assert.deepEqual(local,library('A'));
local=library('Z');s=await sync({direction:'drive'});assert(s.review);local=library('Y');assert((await sync({direction:'drive',confirm:s.review.token})).failed);assert.deepEqual(local,library('Y'));
console.log('PASS')
})().catch(e=>{console.error(e);process.exitCode=1})
