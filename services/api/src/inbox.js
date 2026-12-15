import { timingSafeEqual } from "node:crypto";
import { messageKey } from "./hostinger.js";

const clean = (v, n) => String(v ?? "").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,n);
const equal = (a,b) => {
  const x=Buffer.from(a||""), y=Buffer.from(b||"");
  return x.length===y.length && timingSafeEqual(x,y);
};
export function authorized(headers, env=process.env) {
  return Boolean(env.TUKUMAIL_INBOX_SERVICE_TOKEN?.length>=32 && env.TUKUMAIL_INBOX_OWNER_ID &&
    equal(headers.authorization,"Bearer "+env.TUKUMAIL_INBOX_SERVICE_TOKEN) &&
    headers["x-tuku-owner-id"]===env.TUKUMAIL_INBOX_OWNER_ID);
}
export function mailboxConfigs(env=process.env) {
  if (!env.TUKUMAIL_INBOX_ACCOUNTS_JSON) return [];
  const data=JSON.parse(env.TUKUMAIL_INBOX_ACCOUNTS_JSON);
  if (!Array.isArray(data)||data.length>10) throw new Error("invalid mailbox config");
  const seen=new Set();
  return data.map(a=>{
    if (typeof a.email!=="string"||!a.email.toLowerCase().endsWith("@tukutuku.org")||
        typeof a.host!=="string"||!a.host||!a.password||seen.has(a.email.toLowerCase())) throw new Error("invalid mailbox config");
    seen.add(a.email.toLowerCase());
    return {email:a.email.toLowerCase(),host:a.host,port:993,password:a.password};
  });
}
export async function readMailbox(account, createClient) {
  const factory=createClient || (async config=>{
    const {ImapFlow}=await import("imapflow");
    return new ImapFlow(config);
  });
  const client=await factory({host:account.host,port:account.port,secure:true,
    auth:{user:account.email,pass:account.password},logger:false,
    connectionTimeout:8000,greetingTimeout:8000,socketTimeout:12000,
    tls:{rejectUnauthorized:true}});
  client.on("error",()=>{});
  try {
    await client.connect();
    const lock=await client.getMailboxLock("INBOX",{readOnly:true});
    try {
      const status=await client.status("INBOX",{unseen:true});
      const count=client.mailbox.exists;
      const messages=[];
      if (count>0) {
        for await (const m of client.fetch(Math.max(1,count-14)+":"+count,{uid:true,envelope:true,flags:true,internalDate:true})) {
          const date=new Date(m.internalDate);
          if (!Number.isFinite(date.getTime())) continue;
          const sender=m.envelope?.from?.[0];
          messages.push({id:messageKey(account.email,m.envelope?.messageId,"imap:"+String(client.mailbox.uidValidity)+":"+m.uid),source:"tuku",account:account.email,
            sender:clean(sender?.name||sender?.address||"Unknown sender",160),
            subject:clean(m.envelope?.subject||"(No subject)",240),
            receivedAt:date.toISOString(),unread:!m.flags?.has("\\Seen"),priority:!!m.flags?.has("\\Flagged")});
        }
      }
      return {account:account.email,status:"connected",transport:"imap",unreadCount:Number.isSafeInteger(status.unseen)&&status.unseen>=0?status.unseen:null,messages};
    } finally { lock.release(); }
  } finally { client.close(); }
}
export async function inboxRoute(req,res,json,env=process.env,reader=readMailbox) {
  if(!authorized(req.headers,env)) return json(res,403,{error:{code:"access_denied"}});
  let accounts;
  try {accounts=mailboxConfigs(env);}catch{return json(res,503,{error:{code:"invalid_configuration"}});}
  const results=await Promise.all(accounts.map(async a=>{
    try{return await reader(a);}catch{return {account:a.email,status:"unavailable",unreadCount:null,messages:[]};}
  }));
  return json(res,200,{accounts:results,generatedAt:new Date().toISOString()});
}
