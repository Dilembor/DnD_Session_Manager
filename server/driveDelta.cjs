const {gzipSync,gunzipSync}=require("node:zlib");
const hash = data=>require("node:crypto").createHash("sha256").update(data).digest("hex");

// Patches are applied only to the exact version they were computed against.
function diff(a,b,path=[],out=[]) {
  if(a===b) return out;
  if(typeof a==="string" && typeof b==="string") {
    let start=0,end=0;
    const n=Math.min(a.length,b.length);
    while(start<n && a[start]===b[start]) start++;
    while(end<n-start && a[a.length-end-1]===b[b.length-end-1]) end++;
    out.push([path,b.slice(start,b.length-end),start,end]);
  } else if(a && b && typeof a==="object" && typeof b==="object" &&
    Array.isArray(a)===Array.isArray(b) && JSON.stringify(Object.keys(a))===JSON.stringify(Object.keys(b))) {
    for(const k of Object.keys(b)) diff(a[k],b[k],path.concat(k),out);
  } else out.push([path,b]);
  return out;
}
function apply(json,ops) {
  const root={data:JSON.parse(json)};
  for(const [path,value,start,end] of ops) {
    let obj=root,key="data";
    for(const part of path) {
      obj=obj[key];
      if(typeof part!=="string" || !obj || typeof obj!=="object" || !Object.hasOwn(obj,part))
        throw Error("Invalid Drive change path.");
      key=part;
    }
    const old=obj[key];
    obj[key]=start===undefined ? value : old.slice(0,start)+value+old.slice(old.length-end);
  }
  return JSON.stringify(root.data);
}
const pack=value=>gzipSync(JSON.stringify(value),{level:2});
async function publish(remote,json,images,upload) {
  const digest=hash(json);
  let block={json,images}, depth=0;
  if(remote.json && (remote.depth||0)<64) {
    const ops=diff(JSON.parse(remote.json),JSON.parse(json));
    if(apply(remote.json,ops)!==json) throw Error("Invalid local patch.");
    const parent=remote.block || await upload(pack({json:remote.json,images:remote.images||{}}));
    const added=Object.fromEntries(Object.entries(images).filter(([k,v])=>remote.images?.[k]!==v));
    block={parent,base:remote.digest,ops,added,removed:Object.keys(remote.images||{}).filter(k=>!Object.hasOwn(images,k))};
    depth=(remote.depth||0)+1;
  }
  return {format:4,digest,depth,block:await upload(pack(block))};
}
async function resolve(head,cache,download) {
  if(!head.format) return head;
  if(head.format!==4 || !head.block) throw Error("Unsupported Drive version.");
  const stack=[];
  let id=head.block, digest=head.digest, json, images;
  for(;;) {
    if(!/^[\w-]+$/.test(id) || stack.length>64) throw Error("Invalid Drive history.");
    if(cache.block===id && cache.digest===digest && cache.images && hash(cache.json)===digest) {
      json=cache.json;
      images={...cache.images};
      break;
    }
    const item=JSON.parse(gunzipSync(await download(id),{maxOutputLength:128*1024*1024}));
    if(item.json) {
      if(hash(item.json)!==digest) throw Error("Invalid Drive checkpoint.");
      json=item.json;
      images=item.images;
      break;
    }
    stack.push({item,digest});
    id=item.parent;
    digest=item.base;
  }
  for(const {item,digest} of stack.reverse()) {
    json=apply(json,item.ops);
    if(hash(json)!==digest) throw Error("Invalid Drive patch.");
    for(const key of item.removed) delete images[key];
    images={...images,...item.added};
  }
  return {...head,json,images};
}
module.exports={publish,resolve};
