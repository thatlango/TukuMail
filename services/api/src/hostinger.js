import { createHash } from "node:crypto";

const BASE="https://api.mail.hostinger.com/api/v1";
const clean=(v,n)=>String(v??"").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,n);
export const isMailbox=(a)=>typeof a==="string"&&/^[^\s@]+@tukutuku\.org$/i.test(a)&&a.length<=320;
export function messageKey(account,messageId,fallback){
  const stable=typeof messageId==="string"&&messageId.trim()?["message-id",messageId.trim()]:["transport",fallback];
  return createHash("sha256").update(JSON.stringify([account.toLowerCase(),...stable])).digest("hex");
}
export class ProviderError extends Error {
  constructor(code,transient=false){super(code);this.code=code;this.transient=transient;}
}
export function hostingerConfig(env=process.env){
  const token=env.TUKUMAIL_HOSTINGER_API_TOKEN;
  const raw=env.TUKUMAIL_HOSTINGER_ACCOUNTS_JSON;
  if(!token&&!raw)return null;
  if(!token||!raw)throw Error("Hostinger configuration incomplete");
  const list=JSON.parse(raw);
  if(!Array.isArray(list)||list.length<1||list.length>10||!list.every(isMailbox))throw Error("Invalid mailbox allowlist");
  const accounts=list.map(a=>a.toLowerCase());
  if(new Set(accounts).size!==accounts.length)throw Error("Duplicate mailbox");
  return {token,accounts,allowImapFallback:env.TUKUMAIL_HOSTINGER_IMAP_FALLBACK==="true"};
}
export function createHostingerReader(config,{fetcher=fetch,timeout=8000}={}){
  async function request(path,signal){
    let response;
    try{response=await fetcher(BASE+path,{method:"GET",headers:{authorization:"Bearer "+config.token,accept:"application/json"},redirect:"error",signal});}
    catch{throw new ProviderError("network_unavailable",true);}
    if(!response.ok)throw new ProviderError("http_"+response.status,response.status===429||response.status>=500);
    try{return await response.json();}catch{throw new ProviderError("invalid_response");}
  }
  async function discover(signal){
    const result=await request("/me",signal);
    if(!Array.isArray(result.data?.mailboxes))throw new ProviderError("invalid_discovery");
    const found=new Map();
    for(const row of result.data.mailboxes){
      if(typeof row.address!=="string"||!config.accounts.includes(row.address.toLowerCase()))continue;
      const address=row.address.toLowerCase();
      if(!/^AC[A-Za-z0-9]+$/.test(row.resourceId)||found.has(address)||[...found.values()].includes(row.resourceId))throw new ProviderError("invalid_mailbox_identity");
      found.set(address,row.resourceId);
    }
    return found;
  }
  async function read(account,resourceId,signal){
    if(!config.accounts.includes(account)||!/^AC[A-Za-z0-9]+$/.test(resourceId))throw new ProviderError("mailbox_not_authorized");
    const root="/mailboxes/"+encodeURIComponent(resourceId)+"/folders";
    let inbox=null;
    for(let page=1;page<=10;page++){
      const result=await request(root+"?page="+page+"&perPage=100",signal);
      if(!Array.isArray(result.data)||!Number.isSafeInteger(result.pagination?.totalPages)||result.pagination.totalPages<0)throw new ProviderError("invalid_folders");
      inbox=result.data.find(row=>typeof row.path==="string"&&row.path.toUpperCase()==="INBOX");
      if(inbox||page>=result.pagination.totalPages)break;
    }
    if(!inbox)throw new ProviderError("inbox_not_found");
    const result=await request(root+"/"+encodeURIComponent(inbox.path)+"/messages?page=1&perPage=15&sort=-uid",signal);
    if(!Array.isArray(result.data))throw new ProviderError("invalid_messages");
    const messages=[];
    for(const m of result.data.slice(0,15)){
      if(typeof m.date!=="string"||!Number.isSafeInteger(m.uid)||m.uid<1||typeof m.unseen!=="boolean")continue;
      const date=new Date(m.date);
      if(!Number.isFinite(date.getTime()))continue;
      messages.push({id:messageKey(account,m.messageId,"hostinger:"+resourceId+":"+inbox.path+":"+m.uid+":"+date.toISOString()),
        source:"tuku",account,sender:clean(m.from?.name||m.from?.address||"Unknown sender",160),
        subject:clean(m.subject||"(No subject)",240),receivedAt:date.toISOString(),unread:m.unseen,
        priority:Array.isArray(m.flags)&&m.flags.includes("\\Flagged")});
    }
    return {account,status:"connected",transport:"hostinger",unreadCount:Number.isSafeInteger(inbox.unreadCount)&&inbox.unreadCount>=0?inbox.unreadCount:null,messages};
  }
  return {discover,read,signal:()=>AbortSignal.timeout(timeout)};
}
