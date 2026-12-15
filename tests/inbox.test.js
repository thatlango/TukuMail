import test from "node:test";
import assert from "node:assert/strict";
import {authorized,mailboxConfigs,inboxRoute,readMailbox} from "../services/api/src/inbox.js";
const env={TUKUMAIL_INBOX_SERVICE_TOKEN:"a".repeat(40),TUKUMAIL_INBOX_OWNER_ID:"owner",TUKUMAIL_INBOX_ACCOUNTS_JSON:JSON.stringify([{email:"jacob@tukutuku.org",host:"mail.example",password:"test"}])};
const headers={authorization:"Bearer "+env.TUKUMAIL_INBOX_SERVICE_TOKEN,"x-tuku-owner-id":"owner"};
test("inbox rejects missing or mismatched owner and token",()=>{
  assert.equal(authorized(headers,env),true);
  assert.equal(authorized({...headers,"x-tuku-owner-id":"other"},env),false);
  assert.equal(authorized({},env),false);
  assert.equal(authorized(headers,{}),false);
});
test("failure is not zero unread and never returns credentials",async()=>{
  const response=await inboxRoute({headers},{},(_,status,body)=>({status,body}),env,async()=>{throw Error("secret");});
  assert.equal(response.body.accounts[0].unreadCount,null);
  assert.equal(response.body.accounts[0].status,"unavailable");
  assert.ok(!JSON.stringify(response).includes("secret"));
  assert.equal(mailboxConfigs(env).length,1);
});
test("IMAP reads envelopes in read-only mode, never bodies",async()=>{
  let released=false,closed=false;
  const client={on(){},async connect(){},mailbox:{exists:1,uidValidity:12n},
    async getMailboxLock(path,opts){assert.equal(path,"INBOX");assert.equal(opts.readOnly,true);return {release(){released=true;}};},
    async status(){return {unseen:1};},
    async *fetch(range,query){assert.equal(range,"1:1");assert.equal(query.source,undefined);yield {uid:1,envelope:{subject:"Hello",from:[{name:"Sender"}]},flags:new Set(),internalDate:new Date("2026-12-15T12:00:00Z")};},
    close(){closed=true;}};
  const result=await readMailbox(mailboxConfigs(env)[0],async cfg=>{assert.equal(cfg.secure,true);assert.equal(cfg.tls.rejectUnauthorized,true);return client;});
  assert.equal(result.unreadCount,1);assert.equal(result.messages[0].unread,true);
  assert.ok(released&&closed);
});
