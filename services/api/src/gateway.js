import { authorized, mailboxConfigs, readMailbox } from "./inbox.js";
import { createHostingerReader, hostingerConfig } from "./hostinger.js";

const unavailable=(account,status="unavailable")=>({account,status,unreadCount:null,messages:[]});
export function createInboxGateway({env=process.env,fetcher=fetch,imapReader=readMailbox,now=Date.now,ttl=30000}={}){
  const cache=new Map(),versions=new Map(),pending=new Map();
  let hostinger,imap,configError=false;
  try{hostinger=hostingerConfig(env);imap=mailboxConfigs(env);}catch{configError=true;}
  const addresses=hostinger?hostinger.accounts:(imap||[]).map(a=>a.email);
  const reader=hostinger?createHostingerReader(hostinger,{fetcher}):null;
  const imapByAddress=new Map((imap||[]).map(a=>[a.email,a]));
  let discovery=null;
  function invalidate(account){
    if(!addresses.includes(account))return false;
    versions.set(account,(versions.get(account)||0)+1);
    cache.delete(account);
    return true;
  }
  async function discover(signal){
    // Single flight only; do not cache token authorizations across refreshes.
    if(!discovery){
      discovery=reader.discover(signal).finally(()=>{discovery=null;});
    }
    return discovery;
  }
  async function readImap(account){
    const cfg=imapByAddress.get(account);
    if(!cfg)return unavailable(account);
    try{return await imapReader(cfg);}catch{return unavailable(account);}
  }
  async function load(account,signal){
    if(!reader)return readImap(account);
    try{
      const found=await discover(signal);
      if(!found.has(account))return unavailable(account,"not_authorized");
      return await reader.read(account,found.get(account),signal);
    }catch(error){
      // Never bypass a revocation, 401, 403, missing mailbox, or malformed contract via IMAP.
      if(hostinger.allowImapFallback&&error.transient===true&&imapByAddress.has(account))return readImap(account);
      return unavailable(account);
    }
  }
  async function get(account,signal){
    const hit=cache.get(account);
    if(hit&&hit.expires>now())return hit.result;
    const version=versions.get(account)||0;
    const existing=pending.get(account);
    if(existing&&existing.version===version)return existing.promise;
    const promise=load(account,signal).then(result=>{
      if(result.status==="connected"&&(versions.get(account)||0)===version)cache.set(account,{result,expires:now()+ttl});
      return result;
    }).finally(()=>{if(pending.get(account)?.promise===promise)pending.delete(account);});
    pending.set(account,{version,promise});
    return promise;
  }
  async function route(req,res,json){
    if(!authorized(req.headers,env))return json(res,403,{error:{code:"access_denied"}});
    if(configError)return json(res,503,{error:{code:"invalid_configuration"}});
    const signal=reader?.signal();
    const accounts=await Promise.all(addresses.map(a=>get(a,signal)));
    return json(res,200,{accounts,generatedAt:new Date(now()).toISOString()});
  }
  return {route,invalidate,hasMailbox:account=>addresses.includes(account)};
}
