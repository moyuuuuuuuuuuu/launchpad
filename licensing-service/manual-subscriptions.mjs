import {addCalendarMonths,calculateSubscription} from '../agent/subscription-policy.mjs';
import {canonical,emailAddress,identifier,sha256} from './auth-crypto.mjs';
const iso=t=>new Date(t).toISOString();
const fields=(input,allowed,fail)=>{if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))fail('管理请求字段无效');};
const note=(value,name,fail)=>{if(typeof value!=='string'||!value.trim()||value.length>300||/[\x00-\x1f]/.test(value))fail(name+'需要 1–300 个可见字符');return value.trim();};
export function manualSubscriptionEntitlement({periods,grants,releases,trial,at}){
 const mapped=grants.map(g=>({id:g.id,plan:g.plan,status:g.state==='active'?'paid':'refunded',startsAt:g.starts_at,endsAt:g.ends_at,paidAt:iso(g.created_at),anchorDay:g.anchor_day}));
 const coverage=calculateSubscription({periods:[...periods,...mapped],releases,trial,at});
 const qualified=calculateSubscription({periods:[...periods,...mapped.filter((_,i)=>grants[i].counts_for_fallback===1)],releases,trial,at});
 return {...coverage,access:coverage.subscription.active?'subscription':qualified.access,fallback:qualified.fallback,
  subscription:{...coverage.subscription,continuousSince:qualified.subscription.continuousSince,continuousPaidMonths:qualified.subscription.continuousPaidMonths},
  allowedVersions:coverage.subscription.active?coverage.allowedVersions:qualified.allowedVersions,
  manualSubscription:{active:grants.some(g=>g.state==='active'&&Date.parse(g.starts_at)<=Date.parse(at)&&Date.parse(at)<Date.parse(g.ends_at))}};
}
/** Trusted operator surface only; never exposed by customer HTTP or recorded as a payment. */
export function createManualSubscriptions({tx,get,all,run,fail,audit,bump,accountView}){
 const resolve=async email=>{const account=(await get('SELECT * FROM licensing_accounts WHERE email=?',emailAddress(email)));if(!account)fail('账户不存在，请先注册',404);return account;};
 const view=row=>({id:row.id,accountId:row.account_id,plan:row.plan,state:row.state,startsAt:row.starts_at,endsAt:row.ends_at,countsForFallback:row.counts_for_fallback===1,
  operator:row.operator,reason:row.reason,createdAt:iso(row.created_at),revokedAt:row.revoked_at===null?null:iso(row.revoked_at),revokedBy:row.revoked_by,revokeReason:row.revoke_reason});
 return {
  async inspectManualSubscriptions(input){fields(input,['email'],fail);return (await tx(async at=>{const account=(await resolve(input.email));return {account:(await accountView(account,at)),grants:(await all('SELECT * FROM licensing_manual_subscriptions WHERE account_id=? ORDER BY created_at DESC,id LIMIT 100',account.id)).map(view)};}));},
  async grantManualSubscription(input){fields(input,['email','requestId','plan','startsAt','countsForFallback','operator','reason'],fail);
   if(typeof input.requestId!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(input.requestId)||!['monthly','annual'].includes(input.plan)||typeof input.countsForFallback!=='boolean')fail('授予编号、订阅类型或回退选项无效');
   const operator=note(input.operator,'操作人',fail),reason=note(input.reason,'授予原因',fail),email=emailAddress(input.email);
   const fingerprint=sha256(canonical({...input,email,operator,reason}));
   return (await tx(async at=>{const account=(await resolve(email));if(account.state!=='active')fail('账户已停用',409);
    const old=(await get('SELECT * FROM licensing_manual_subscriptions WHERE request_id=?',input.requestId));if(old){if(old.fingerprint!==fingerprint)fail('相同授予编号内容冲突',409);return {duplicate:true,grant:view(old),account:(await accountView(account,at))};}
    if((await get("SELECT id FROM licensing_purchase_orders WHERE account_id=? AND state='pending'",account.id)))fail('账户存在待核对订单，请先处理订单再授予',409);
    const start=input.startsAt??iso(at);if(typeof start!=='string'||!Number.isFinite(Date.parse(start))||iso(Date.parse(start))!==start||Date.parse(start)<at-300000||Date.parse(start)>at+366*86400000)fail('授予起点需为当前或未来一年内的 UTC 时间，不接受历史补单');
    const anchors=(await all("SELECT anchor_day FROM licensing_periods WHERE account_id=? AND status='paid' AND ends_at=? UNION SELECT anchor_day FROM licensing_manual_subscriptions WHERE account_id=? AND state='active' AND ends_at=?",account.id,start,account.id,start));if(anchors.length>1)fail('连续订阅扣费日冲突，请先核对',409);
    const anchor=anchors[0]?.anchor_day??new Date(start).getUTCDate(),end=addCalendarMonths(start,input.plan==='annual'?12:1,anchor);
    if((await get('SELECT id FROM licensing_manual_subscriptions WHERE account_id=? AND state=\'active\' AND starts_at<? AND ends_at>?',account.id,end,start))||(await get('SELECT id FROM licensing_periods WHERE account_id=? AND status=\'paid\' AND starts_at<? AND ends_at>?',account.id,end,start)))fail('授予时间与已有订阅重叠，请调整起点',409);
    if((await get('SELECT COUNT(*) n FROM licensing_manual_subscriptions WHERE account_id=?',account.id)).n>=1200)fail('手动订阅记录已达上限，请联系维护',409);
    const id=identifier('grant');(await run('INSERT INTO licensing_manual_subscriptions(id,account_id,request_id,fingerprint,plan,state,starts_at,ends_at,anchor_day,counts_for_fallback,operator,reason,created_at) VALUES(?,?,?,?,?,\'active\',?,?,?,?,?,?,?)',id,account.id,input.requestId,fingerprint,input.plan,start,end,anchor,input.countsForFallback?1:0,operator,reason,at));
    (await bump(account.id,'refresh',at));(await audit(account.id,'manual-subscription-grant',id,at));
    return {duplicate:false,grant:view((await get('SELECT * FROM licensing_manual_subscriptions WHERE id=?',id))),account:(await accountView(account,at))};
   }));
  },
  async revokeManualSubscription(input){fields(input,['email','grantId','operator','reason'],fail);const operator=note(input.operator,'操作人',fail),reason=note(input.reason,'撤销原因',fail);
   if(typeof input.grantId!=='string'||!/^grant_[a-f0-9]{32}$/.test(input.grantId))fail('授予编号无效');
   return (await tx(async at=>{const account=(await resolve(input.email)),row=(await get('SELECT * FROM licensing_manual_subscriptions WHERE id=? AND account_id=?',input.grantId,account.id));if(!row)fail('授予记录不属于此账户',404);
    if(row.state==='active'){(await run('UPDATE licensing_manual_subscriptions SET state=\'revoked\',revoked_at=?,revoked_by=?,revoke_reason=? WHERE id=?',at,operator,reason,row.id));(await bump(account.id,'refresh',at));(await audit(account.id,'manual-subscription-revoke',row.id,at));}
    return {duplicate:row.state==='revoked',grant:view((await get('SELECT * FROM licensing_manual_subscriptions WHERE id=?',row.id))),account:(await accountView(account,at))};
   }));
  }
 };
}
