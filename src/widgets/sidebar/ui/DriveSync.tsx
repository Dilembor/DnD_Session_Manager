import { useEffect, useRef, useState } from "react";
import { lang } from "../../../shared/lib/index.js";
import { Button } from "../../../shared/ui/index.js";

type Status = {
 dirty?:boolean; failed?:boolean; exitError?:string;
 email?:string; auto?:boolean; folder?:string; last?:number;
 message?:string; conflict?:string; busy?:boolean; changed?:boolean; url?:string;
};
async function request(action:string, data:object={}):Promise<Status> {
 const response=await fetch("/api/drive/"+action,{method:"POST",
  headers:{"Content-Type":"application/json","X-DnD":"1"},body:JSON.stringify(data)});
 if(!response.ok) throw Error(response.status===403?"Open http://localhost:5000 on this computer.":await response.text());
 return response.json();
}
export default function DriveSync() {
 const dialog=useRef<HTMLDialogElement>(null);
 const [client,setClient]=useState(()=>localStorage.getItem("dnd.google.client")||"");
 const [secret,setSecret]=useState("");
 const [status,setStatus]=useState<Status>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function perform(action="status",body:object={}) {
  setBusy(true);
  setError("");
  try {
   const result=await request(action,body);
   if(result.url){window.location.assign(result.url);return;}
   if(result.changed){if(dialog.current?.open) sessionStorage.setItem("showDriveStatus", "1");window.location.reload();return;}
   const state=action==="status"?result:await request("status");
   setStatus(state);
   if(state.conflict && !dialog.current?.open) dialog.current?.showModal();
  } catch(e){setError(String(e));}
  finally{setBusy(false);}
 }
 useEffect(()=>{
  if(location.hostname!=="localhost" || location.port!=="5000") return;
  if(sessionStorage.getItem("showDriveStatus") || new URLSearchParams(location.search).get("drive")==="connected"){
   sessionStorage.removeItem("showDriveStatus");
   history.replaceState(null,"",location.pathname);
   dialog.current?.showModal();
  }
  // Read local server state only. This never contacts Google.
  let stopped=false;
  let timer:number;
  let warned=false;
  async function refresh(){
   try {
    const state=await request("status");
    if(stopped) return;
    setStatus(state);
    if(!warned && !state.busy && (state.exitError || state.failed || state.conflict)){
     warned=true;
     if(!dialog.current?.open) dialog.current?.showModal();
    }
   } catch { /* The local server may be shutting down. */ }
   if(!stopped) timer=window.setTimeout(refresh,3000);
  }
  void refresh();
  return ()=>{stopped=true;window.clearTimeout(timer);};
 },[]);
 const locked=busy || status.busy;
 const label=status.busy ? "Syncing..." : status.conflict ? "Conflict" :
  status.failed ? "Sync failed" : status.email && status.dirty ? "Unsynced changes" :
  status.last ? "Synced" : lang.t("Sync data");
 function login(){
  localStorage.setItem("dnd.google.client",client.trim());
  void perform("login",{client_id:client.trim(),client_secret:secret.trim()});
  setSecret("");
 }
 return <>
 <Button variant="footer" onClick={()=>{dialog.current?.showModal();void perform();}}>
  <span className="Sidebar__buttonLabel">↻　{label}</span>
 </Button>
 <dialog ref={dialog} className="DriveSync">
 <h2>Google Drive · SQLite</h2>
 {status.email ? <>
  <div>{status.email}</div>
  {status.folder && <a target="_blank" rel="noreferrer" href={"https://drive.google.com/drive/folders/"+status.folder}>Open Drive folder ↗</a>}
  {status.last && <div>Last sync · {new Date(status.last).toLocaleString()}</div>}
  <label><input type="checkbox" checked={!!status.auto} disabled={locked}
   onChange={e=>void perform("auto",{enabled:e.target.checked})}/> Automatic sync on startup and exit</label>
  <Button disabled={locked} onClick={()=>void perform("sync",{manual:true})}>Sync now</Button>
  {status.conflict && ["local","drive"].map(choice=><Button key={choice} disabled={locked} onClick={()=>{
   if(confirm("Use "+choice+" for conflicts? Without a shared baseline this replaces the other library, including deletions.")) void perform("sync",{manual:true,choice});
  }}>Use {choice} library</Button>)}
  <Button variant="ghost" disabled={locked} onClick={()=>void perform("disconnect")}>Sign out</Button>
 </> : <>
  <label>Google OAuth Client ID<input value={client} onChange={e=>setClient(e.target.value)}/></label>
  <label>Client secret<input type="password" autoComplete="off" value={secret} onChange={e=>setSecret(e.target.value)}/></label>
  <small>Web client redirect URI · http://localhost:5000/api/drive/callback</small>
  <Button disabled={locked||!client||!secret} onClick={login}>Sign in with Google</Button>
 </>}
 {status.exitError && <div role="alert">Previous exit sync failed: {status.exitError}</div>}
 <div role="status">{status.busy?"Syncing...":busy?"Working…":error||(status.dirty && !status.failed && !status.changed && !status.message?.startsWith("Backup restored") ? label : status.message)}</div>
 <Button variant="ghost" onClick={()=>dialog.current?.close()}>Close</Button>
 </dialog></>;
}
