import { useEffect, useState } from "react";

import { Button } from "../../../shared/ui/index.js";

type Counts={records:number;images:number;deleted:number;removedImages:number;campaigns:number};
type Stats={upload:Counts;download:Counts};
type Status = {
 cleanupWarning?:string;checking?:boolean;mode?:string;lastExit?:{at?:number;result?:string;sound?:boolean};
 stats?:Stats; history?:{digest:string;at?:number;campaigns:number;images:number}[];
 review?:{reason:string;direction:string;restore?:string;token:string;stats:Stats};
 dirty?:boolean; failed?:boolean; exitError?:string;
 email?:string; auto?:boolean; folder?:string; last?:number;
 message?:string; conflict?:string; busy?:boolean; changed?:boolean; url?:string;
};
async function request<T=Status>(action:string, data:object={}):Promise<T> {
 const response=await fetch("/api/drive/"+action,{method:"POST",
  headers:{"Content-Type":"application/json","X-DnD":"1"},body:JSON.stringify(data)});
 if(!response.ok) throw Error(response.status===403?"Open http://localhost:5000 on this computer.":await response.text());
 return response.json();
}
function label(s:Status) {
 return s.busy?"Syncing":s.review||s.conflict?"Review":s.failed||s.exitError?"Error":!s.email?"Offline":s.checking?"Checking":s.dirty?"Unsynced":s.last?"Synced":"Not synced";
}
function useDriveStatus(){
 const [status,setStatus]=useState<Status>({});
 useEffect(()=>{
  if(location.hostname!=="localhost"||location.port!=="5000") return;
  let stop=false;
  let latest=0;
  const refresh=()=>{
   const id=++latest;
   return request("status").then(s=>{if(!stop&&id===latest)setStatus(s)})
    .catch(e=>{if(!stop&&id===latest)setStatus({failed:true,message:String(e)})});
  };
  void refresh();
  const id=setInterval(refresh,3000);
  window.addEventListener("drive:refresh",refresh);
  return ()=>{stop=true;clearInterval(id);window.removeEventListener("drive:refresh",refresh)};
 },[]);
 return status;
}
function showDrive(){ window.dispatchEvent(new Event("prm:drive")); }
export function DriveBadge(){
 const state=useDriveStatus();
 useEffect(()=>{
  if(!sessionStorage.getItem("showDriveStatus")&&new URLSearchParams(location.search).get("drive")!=="connected")return;
  const timer=setTimeout(()=>{
   sessionStorage.removeItem("showDriveStatus");
   history.replaceState(null,"",location.pathname+location.hash);
   showDrive();
  },100);
  return ()=>clearTimeout(timer);
 },[]);
 return <button className="DriveBadge" data-state={label(state)} title={state.dirty?label(state):state.message||"Google Drive settings"} onClick={showDrive}>{label(state)}</button>;
}
function Summary({stats}:{stats:Stats}){
 return <div className="DriveStats">{(["download","upload"] as const).map(k=>{
 const c=stats[k];
 return <div key={k}><strong>{k==="download"?"On this computer":"On Google Drive"}</strong>
 <div>{c.records} records · {c.images} images added or updated</div>
 <div>{c.deleted} deletions{c.deleted>0?" (including "+c.campaigns+" campaigns and "+c.removedImages+" images)":""}</div></div>;
 })}</div>;
}
type Version={id:string;onPC?:boolean;latest?:boolean;at?:number;campaigns:number;images:number;bytes:number;diff?:Counts;error?:string};
type Catalogue={localImages:number;localCampaigns:number;rows:Version[];nonce:string;bytes:number;extra:number;partial:boolean};
function size(n:number){
 return n>=1048576?(n/1048576).toFixed(2)+" MiB":n>=1024?(n/1024).toFixed(1)+" KiB":n+" B";
}
function date(v:Version){return v.at?new Date(v.at).toLocaleString():"Saved checkpoint"}
function Versions({locked,sync}:{locked:boolean;sync:(mode:string,id?:string)=>void}){
 const [report,setReport]=useState<Catalogue>();
 const [checked,setChecked]=useState<string[]>([]);
 const [picked,pick]=useState("");
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState("");
 const [deleting,setDeleting]=useState(false);
 const [phrase,setPhrase]=useState("");
 const rows=report?.rows||[];
 const selected=rows.find(v=>v.id===picked);
 const all=!!rows.length&&checked.length===rows.length;
 const current=rows.some(v=>v.latest&&checked.includes(v.id));
 const required=all?"DELETE ALL":current?"DELETE CURRENT":"";
 const disabled=locked||loading;
 async function refresh(remove=false){
  setLoading(true);setError("");setDeleting(false);setPhrase("");
  try{
   if(remove){
    const result=await request<{cleared?:boolean}>("versions",{remove:checked,nonce:report?.nonce,phrase,replacement:picked});
    window.dispatchEvent(new Event("drive:refresh"));
    if(result.cleared){setReport(undefined);setChecked([]);return;}
   }
   const data=await request<Catalogue>("versions");
   setReport(data);setChecked([]);
   pick("");
  }catch(e){setError(String(e));setReport(undefined);setChecked([])}
  finally{setLoading(false)}
 }
 return <div className="DriveVersions">
  <div className="DriveActions"><strong>Drive versions {report?"("+rows.length+")":""}</strong>
   <Button disabled={disabled} onClick={()=>void refresh()}>{loading?"Reading Drive…":report?"Refresh":"Find all versions"}</Button></div>
  {error&&<div role="alert">{error}</div>}
  {report&&<>
   <div><strong>This PC at last check</strong> · {report.localCampaigns} campaigns · {report.localImages} images · {rows.some(v=>v.onPC)?(rows.some(v=>v.onPC&&v.latest)?"Matches latest":"Matches an earlier version"):"No exact match"}</div>
   <div>Previous versions · {report.partial?"at least ":""}{size(report.bytes)} total · {size(report.extra)} exclusive to history</div>
   <small>Shared files counted once. Sizes include the index, compressed data and images. Changes compare each version with the preceding one.</small>
   <div className="DriveActions"><label><input type="checkbox" disabled={disabled||deleting} checked={all} onChange={()=>setChecked(all?[]:rows.map(v=>v.id))}/> Select all for deletion</label>
   <Button variant="ghost" disabled={!checked.length||disabled||deleting} onClick={()=>setDeleting(true)}>Delete selected ({checked.length})</Button></div>
   <div className="DriveVersionList">
    {rows.map(v=><div className="DriveVersion" data-picked={picked===v.id} key={v.id}>
     <input aria-label={"Mark for deletion "+date(v)} type="checkbox" disabled={disabled||deleting} checked={checked.includes(v.id)} onChange={()=>setChecked(checked.includes(v.id)?checked.filter(k=>k!==v.id):[...checked,v.id])}/>
     <label><input type="radio" name="version" disabled={disabled||!!v.error} checked={picked===v.id} onChange={()=>pick(v.id)}/>
      <span><strong>{date(v)} {v.latest?"· Latest":""}{v.onPC?" · This PC":""}</strong>
      {v.error?<small>{v.error}</small>:<><small>{v.campaigns} campaigns · {v.images} images</small>
       {v.diff&&<small>{v.diff.records} records and {v.diff.images} images added or updated · {v.diff.deleted} deleted</small>}</>}</span>
      <strong>{v.bytes!=null?size(v.bytes):"—"}</strong></label>
    </div>)}
   </div>
   {deleting?<div className="DriveReview">
     <strong>Permanently delete {checked.length} version(s)?</strong>
     <p>This cannot be undone. Local data, the separate backup and shared image and delta files remain. Deleting versions may free very little space.</p>
     {all?<p>The current index and all its revisions will be removed. Sync will pause.</p>:current&&<p>Use the radio button to choose an unchecked replacement. New current version: {selected?date(selected):"none"}.</p>}
     {required&&<label>Type {required}<input value={phrase} onChange={e=>setPhrase(e.target.value)}/></label>}
     {all&&report.partial&&<p>Full deletion is disabled because the scan was incomplete.</p>}
     <div className="DriveActions"><Button disabled={disabled} onClick={()=>{setDeleting(false);setPhrase("")}}>Cancel</Button>
     <Button disabled={disabled||phrase!==required||(all&&report.partial)||(current&&!all&&(!selected||checked.includes(picked)))} onClick={()=>void refresh(true)}>Permanently delete</Button></div>
   </div>:<>
    <small>Choose one version with the round selector. Checkboxes are only for deletion.</small>
    <div className="DriveActions">
     <Button disabled={disabled||!selected} onClick={()=>sync(selected?.latest?"drive":"download",selected?.latest?undefined:picked)}>Download selected to this PC</Button>
     <Button disabled={disabled||!selected||selected.latest} onClick={()=>sync("restore",picked)}>Make current on Drive &amp; PC</Button>
    </div>
   </>}
  </>}
 </div>
}
export default function DriveSync(){
 const status=useDriveStatus();
 const [generation,reset]=useState(0);
 const [client,setClient]=useState(()=>localStorage.getItem("dnd.google.client")||"");
 const [secret,setSecret]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function perform(action:string,body:object={}){
  setBusy(true);
  setError("");
  try{
   const result=await request(action,body);
   if(result.url){window.location.assign(result.url);return;}
   if(action==="disconnect" || (action==="sync" && (result.changed || ("confirm" in body && body.confirm))))reset(n=>n+1);
   if(result.changed){sessionStorage.setItem("showDriveStatus","1");window.location.reload();return;}
  }catch(e){setError(String(e))}
  finally{window.dispatchEvent(new Event("drive:refresh"));setBusy(false)}
 }
 const locked=busy || status.busy;
 const sync=(direction:string,restore?:string,confirm?:string)=>void perform("sync",{manual:true,direction,restore,confirm});
 const review=status.review;
 useEffect(()=>{
  if(review?.token) document.getElementById("drive-confirm")?.scrollIntoView({block:"nearest"});
 },[review?.token]);
 function login(){
  localStorage.setItem("dnd.google.client",client.trim());
  void perform("login",{client_id:client.trim(),client_secret:secret.trim()});
  setSecret("");
 }
 return <section className="DriveSync">
 <h2>Google Drive</h2>
 <div role="status">{busy||status.busy?"Checking Drive…":error|| (status.checking?"Checking local data…":status.dirty&&!status.failed&&!status.conflict?"Unsynced changes":status.message||label(status))}</div>
 {status.email ? <>
  <div>{status.email}</div>
  {status.folder && <a target="_blank" rel="noreferrer" href={"https://drive.google.com/drive/folders/"+status.folder}>Open Drive folder ↗</a>}
  {status.last && <div>Last successful sync · {new Date(status.last).toLocaleString()} {status.mode&&"· "+status.mode}</div>}
  {status.lastExit?.at&&<small>Last exit · {new Date(status.lastExit.at).toLocaleString()} · {status.lastExit.result}{status.lastExit.sound===false?" · Sound unavailable":""}</small>}
  <label><input type="checkbox" checked={!!status.auto} disabled={locked}
   onChange={e=>void perform("auto",{enabled:e.target.checked})}/> Automatic sync on startup and exit</label>
  <div className="DriveActions">
   <Button variant="primary" disabled={locked||!!review} onClick={()=>sync("sync")}>Sync now</Button>
   <Button disabled={locked||!!review} onClick={()=>sync("drive")}>Download latest from Drive</Button>
   <Button disabled={locked||!!review} onClick={()=>sync("local")}>Upload this PC to Drive</Button>
  </div>
  {review && <div id="drive-confirm" className="DriveReview" role="alert">
    <strong>{review.reason}</strong>
    <p>{review.direction==="download"?"Replace only this computer’s library? Drive stays unchanged and automatic sync pauses.":review.direction==="restore"?"Use this version on this PC and publish it as the latest for all devices?":review.direction==="local"?"Replace Google Drive with this computer’s library?":review.direction==="drive"?"Replace this computer’s library with Google Drive?":"Apply these deletions?"}</p>
    <Summary stats={review.stats}/>
    <div className="DriveActions"><Button disabled={locked} onClick={()=>void perform("cancel")}>Cancel</Button>
    <Button disabled={locked} onClick={()=>sync(review.direction,review.restore,review.token)}>Confirm changes</Button></div>
  </div>}
  {status.stats && <><strong>Last successful sync</strong><Summary stats={status.stats}/></>}
  <small>Drive keeps the latest version and up to 6 previous versions. Older index revisions are deleted automatically.</small>
  {status.cleanupWarning&&<div role="alert">{status.cleanupWarning}</div>}
  <Versions key={generation} locked={!!locked||!!review} sync={sync}/>
  <Button variant="ghost" disabled={locked} onClick={()=>void perform("disconnect")}>Sign out</Button>
 </> : <>
  <label>Google OAuth Client ID<input value={client} onChange={e=>setClient(e.target.value)}/></label>
  <label>Client secret<input type="password" autoComplete="off" value={secret} onChange={e=>setSecret(e.target.value)}/></label>
  <small>Web client redirect URI · http://localhost:5000/api/drive/callback</small>
  <Button disabled={locked||!client||!secret} onClick={login}>Sign in with Google</Button>
 </>}
 {status.exitError && <div role="alert">Previous exit sync failed: {status.exitError}</div>}
 </section>;
}
