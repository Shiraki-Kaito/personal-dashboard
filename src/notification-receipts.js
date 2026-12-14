
import { agendaAccounts, agendaClient } from "./agenda-google.js";

const pageSize = 6;
export const alertSubject = "personal-dashboard: セキュリティ・障害通知";

// 送信済みだけでは到達としない。本人宛ての受信箱にある固定通知に限定する。
function matchReceipt(message, alerts) {
  if (!message?.labelIds?.includes("INBOX") || !message.labelIds.includes("SENT") ||
      typeof message.snippet !== "string") return null;
  const marker = message.snippet.match(/検知日時:\s*(\S+)\s*通知ID:\s*([a-f0-9-]{36})(?![a-f0-9-])/i);
  if (!marker) return null;
  return alerts.find(item => item.id === marker[2] && new Date(item.createdAt).toISOString() === marker[1]);
}

export async function lookupReceipts(env,storage,alerts,send,cursor) {
  const email=env.SECURITY_ALERT_TO?.toLowerCase();
  if(!/^[a-z0-9._%+-]+@gmail[.]com$/.test(email))return {status:"unavailable"};
  const account=(await agendaAccounts(storage)).find(a=>!a.disconnectedAt && a.email===email);
  if(!account)return {status:"unavailable"};
  const read=await agendaClient(env,storage,account,send,{remaining:pageSize+4});
  const profile=await read("gmail","profile",{fields:"emailAddress"});
  if(profile.emailAddress?.toLowerCase()!==email)return {status:"unavailable"};
  // 受付から到達まで日をまたぐ場合がある。上限日は設けない。
  const after=Math.floor(Math.min(...alerts.map(a=>a.createdAt))/1000)-300;
  const list=await read("gmail","messages",{
    q:'from:'+email+' to:'+email+' subject:"personal-dashboard" after:'+after,
    ...(cursor?.after===after && cursor.account===account.id ? {pageToken:cursor.page}:{}),
    labelIds:"INBOX",maxResults:String(pageSize),fields:"messages(id),nextPageToken"
  });
  const ids=new Set();
  for(const row of list.messages || []){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(row.id))throw Error("Invalid Gmail message");
    const message=await read("gmail","messages/"+row.id,{format:"full",fields:"snippet,labelIds"});
    const matched=matchReceipt(message,alerts);
    if(matched)ids.add(matched.id);
  }
  const next=list.nextPageToken ? {page:list.nextPageToken,after,account:account.id}:null;
  return {status:next?"limited":"checked",ids,next};
}
