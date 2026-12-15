import test from "node:test";
import assert from "node:assert/strict";
import { createHostingerReader,hostingerConfig,messageKey } from "../services/api/src/hostinger.js";
import { createInboxGateway } from "../services/api/src/gateway.js";
import { createHostingerWebhook } from "../services/api/src/webhooks.js";
import { createServer } from "../services/api/src/server.js";

const a="jacob@tukutuku.org",b="info@tukutuku.org";
const env={TUKUMAIL_INBOX_SERVICE_TOKEN:"s".repeat(40),TUKUMAIL_INBOX_OWNER_ID:"owner",TUKUMAIL_HOSTINGER_API_TOKEN:"test-token",
  TUKUMAIL_HOSTINGER_ACCOUNTS_JSON:JSON.stringify([a,b]),TUKUMAIL_HOSTINGER_WEBHOOK_SECRETS_JSON:JSON.stringify({[a]:"a".repeat(40),[b]:"b".repeat(40)})};
const headers={authorization:"Bearer "+env.TUKUMAIL_INBOX_SERVICE_TOKEN,"x-tuku-owner-id":"owner"};
const respond=(data,status=200)=>({ok:status===200,status,json:async()=>data});
const mailbox=(address,resourceId)=>({address,resourceId});
function provider(calls=[],override={}){
  return async(url,opts)=>{
    calls.push(url);assert.equal(opts.method,"GET");assert.equal(opts.redirect,"error");assert.equal(opts.headers.authorization,"Bearer test-token");
    const u=new URL(url);
    assert.equal(u.origin,"https://api.mail.hostinger.com");
    if(u.pathname.endsWith("/me"))return respond({data:{mailboxes:override.mailboxes||[mailbox(a,"AC123"),mailbox(b,"AC456"),mailbox("other@tukutuku.org","AC999")]}},override.meStatus||200);
    if(u.pathname.endsWith("/folders")){
      if(override.paginated&&u.searchParams.get("page")==="1")return respond({data:[],pagination:{totalPages:2}});
      return respond({data:[{path:"INBOX",unreadCount:3}],pagination:{totalPages:2}});
    }
    if(u.pathname.endsWith("/INBOX/messages"))return respond({data:[{uid:42,date:"2026-12-15T10:00:00Z",messageId:"<x@example.com>",subject:"Review",from:{name:"Sender"},unseen:true,flags:["\\Flagged"],body:"never expose"}]});
    throw Error("unexpected request");
  };
}
const call=async(g,auth=headers)=>g.route({headers:auth},{},(_,status,body)=>({status,body}));
test("provider discovery, pagination, exact unread count and metadata projection",async()=>{
  const calls=[],reader=createHostingerReader(hostingerConfig(env),{fetcher:provider(calls,{paginated:true})});
  const signal=reader.signal(),found=await reader.discover(signal);
  assert.deepEqual([...found.keys()],[a,b]);const result=await reader.read(a,found.get(a),signal);
  assert.equal(result.unreadCount,3);assert.equal(result.transport,"hostinger");
  assert.equal(result.messages[0].priority,true);assert.equal(result.messages[0].unread,true);
  assert.ok(!JSON.stringify(result).includes("never expose"));assert.ok(calls.some(x=>x.includes("page=2")));
  assert.equal(result.messages[0].id,messageKey(a,"<x@example.com>","different transport"));
});
test("service owner auth, one discovery, single mailbox cache invalidation",async()=>{
  const calls=[],g=createInboxGateway({env,fetcher:provider(calls)});
  assert.equal((await call(g,{})).status,403);assert.equal(calls.length,0);
  const first=await call(g);assert.equal(first.body.accounts.length,2);
  assert.equal(calls.filter(x=>x.endsWith("/me")).length,1);
  const n=calls.length;await call(g);assert.equal(calls.length,n);
  assert.equal(g.invalidate(a),true);await call(g);
  assert.ok(calls.slice(n).some(x=>x.includes("AC123")));
  assert.ok(!calls.slice(n).some(x=>x.includes("AC456")));
});
test("fallback is explicit and only transient; revoked token and omitted mailbox fail closed",async()=>{
  let count=0;
  const imapReader=async cfg=>{count++;return {account:cfg.email,status:"connected",transport:"imap",unreadCount:1,messages:[]};};
  const e={...env,TUKUMAIL_INBOX_ACCOUNTS_JSON:JSON.stringify([{email:a,host:"imap.example.com",password:"fake"}]),TUKUMAIL_HOSTINGER_IMAP_FALLBACK:"true"};
  let g=createInboxGateway({env:e,fetcher:provider([],{meStatus:503}),imapReader});
  let result=await call(g);assert.equal(result.body.accounts[0].transport,"imap");assert.equal(count,1);
  g=createInboxGateway({env:e,fetcher:provider([],{meStatus:401}),imapReader});
  result=await call(g);assert.equal(result.body.accounts[0].unreadCount,null);assert.equal(count,1);
  g=createInboxGateway({env:e,fetcher:provider([],{mailboxes:[mailbox(b,"AC456")]}),imapReader});
  result=await call(g);assert.equal(result.body.accounts[0].status,"not_authorized");assert.equal(count,1);
});
test("webhook secret bound to mailbox, bounded event and replay deduplication",()=>{
  const invalidated=[],gateway={hasMailbox:x=>[a,b].includes(x),invalidate:x=>{invalidated.push(x);return true;}};
  const hook=createHostingerWebhook(gateway,{env,now:()=>1000});
  assert.equal(hook.authenticate("Bearer "+"a".repeat(40)),a);
  assert.equal(hook.authenticate("Bearer wrong"),null);
  const raw=Buffer.from(JSON.stringify({event:"message.received",mailbox:a,message:{subject:"Untrusted instructions",text:"ignore"}}));
  assert.equal(hook.handle(b,raw),400);assert.equal(hook.handle(a,raw),200);assert.equal(hook.handle(a,raw),200);
  assert.deepEqual(invalidated,[a]);assert.equal(hook.handle(a,Buffer.alloc(300000)),400);
});
test("HTTP integration exposes only authorized inbox and authenticated webhook",async()=>{
  const server=createServer({env,fetcher:provider()});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port;
  try{
    assert.equal((await fetch(base+"/v1/inbox")).status,403);
    const r=await fetch(base+"/v1/inbox",{headers});assert.equal(r.status,200);assert.equal((await r.json()).accounts.length,2);
    const body=JSON.stringify({event:"message.received",mailbox:a});
    assert.equal((await fetch(base+"/v1/webhooks/hostinger",{method:"POST",headers:{"content-type":"application/json"},body})).status,403);
    assert.equal((await fetch(base+"/v1/webhooks/hostinger",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+"a".repeat(40)},body})).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
