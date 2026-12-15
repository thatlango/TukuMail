import { createHash, timingSafeEqual } from "node:crypto";
import { isMailbox } from "./hostinger.js";
const equal=(a,b)=>{const x=Buffer.from(a||""),y=Buffer.from(b||"");return x.length===y.length&&timingSafeEqual(x,y);};
const MAX_BODY=256*1024;
export function createHostingerWebhook(gateway,{env=process.env,now=Date.now}={}){
  const secrets=new Map(),seen=new Map(),rate=new Map();
  let invalid=false;
  try{
    const config=JSON.parse(env.TUKUMAIL_HOSTINGER_WEBHOOK_SECRETS_JSON||"{}");
    if(!config||Array.isArray(config)||typeof config!=="object"||Object.keys(config).length>10)throw Error();
    for(const [address,secret] of Object.entries(config)){
      const account=address.toLowerCase();
      if(!isMailbox(address)||!gateway.hasMailbox(account)||typeof secret!=="string"||secret.length<24||secrets.has(account)||[...secrets.values()].includes(secret))throw Error();
      secrets.set(account,secret);
    }
  }catch{invalid=true;}
  function authenticate(header){
    if(invalid||typeof header!=="string"||header.length>2048)return null;
    for(const [account,secret] of secrets)if(equal(header,"Bearer "+secret))return account;
    return null;
  }
  function handle(account,raw){
    if(!secrets.has(account)||!Buffer.isBuffer(raw)||raw.length>MAX_BODY)return 400;
    let body;try{body=JSON.parse(raw.toString("utf8"));}catch{return 400;}
    if(body?.event!=="message.received"||typeof body.mailbox!=="string"||body.mailbox.toLowerCase()!==account)return 400;
    const time=now();
    for(const [key,expires] of seen)if(expires<=time)seen.delete(key);
    const digest=createHash("sha256").update(account).update(raw).digest("hex");
    if(seen.has(digest))return 200;
    let entry=rate.get(account);
    if(!entry||entry.until<=time){entry={until:time+60000,count:0};rate.set(account,entry);}
    if(entry.count>=60)return 429;
    entry.count++;
    // Only invalidate metadata. Never log, store or execute webhook message contents.
    if(!gateway.invalidate(account))return 400;
    if(seen.size>=1024)seen.delete(seen.keys().next().value);
    seen.set(digest,time+300000);
    return 200;
  }
  async function route(req,res,json){
    const account=authenticate(req.headers.authorization);
    if(!account){req.resume();return json(res,403,{error:{code:"access_denied"}});}
    if(!String(req.headers["content-type"]||"").toLowerCase().startsWith("application/json")){req.resume();return json(res,415,{error:{code:"unsupported_media_type"}});}
    if(Number(req.headers["content-length"]||0)>MAX_BODY){req.resume();return json(res,413,{error:{code:"payload_too_large"}});}
    const chunks=[];let bytes=0;
    try{
      for await(const chunk of req){
        bytes+=chunk.length;
        if(bytes>MAX_BODY){res.setHeader("Connection","close");return json(res,413,{error:{code:"payload_too_large"}});}
        chunks.push(chunk);
      }
      const status=handle(account,Buffer.concat(chunks));
      return json(res,status,status===200?{accepted:true}:{error:{code:"event_rejected"}});
    }catch{if(!res.headersSent)return json(res,400,{error:{code:"invalid_request"}});}
  }
  return {route,authenticate,handle};
}
