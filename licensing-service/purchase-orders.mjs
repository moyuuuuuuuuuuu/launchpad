import { randomBytes } from 'node:crypto';
import { canonical, identifier, sha256 } from './auth-crypto.mjs';
import { addCalendarMonths } from '../agent/subscription-policy.mjs';

const iso = value => new Date(value).toISOString(), MINUTE = 60000;
/** Internal contract for a future authenticated payment adapter, never a customer RPC. */
export function createPurchaseOrders({tx,get,all,run,fail,recordPayment,entitlement,audit,releases,purchasePricing}) {
  function fields(input, expected) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== expected.length || expected.some(key=>!Object.hasOwn(input,key))) fail('订单字段无效');
  }
  function external(value) { if(typeof value!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(value)) fail('订单或支付标识无效'); return value; }
  function timestamp(value) {
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)||!Number.isFinite(Date.parse(value))||iso(Date.parse(value))!==value)fail('订单时间无效');
    return Date.parse(value);
  }
  function money(amount, currency) { if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000||currency!=='CNY')fail('订单金额或币种无效'); }
  const ledgerTag = async account => {const paid=(await all('SELECT id,status,starts_at,ends_at,paid_at,anchor_day,amount_fen,currency FROM licensing_periods WHERE account_id=? ORDER BY id',account)),manual=(await all('SELECT id,state,starts_at,ends_at,anchor_day,counts_for_fallback FROM licensing_manual_subscriptions WHERE account_id=? ORDER BY id',account));return sha256(canonical(manual.length?{paid,manual}:paid));};
  async function find(input) {
    const provider=external(input.provider);
    if(typeof input.merchantOrderId!=='string'||!/^[a-f0-9]{32}$/.test(input.merchantOrderId))fail('商户订单号无效');
    const row=(await get('SELECT * FROM licensing_purchase_orders WHERE provider=? AND merchant_order_id=?',provider,input.merchantOrderId));
    if(!row)fail('订单不存在',404);
    return row;
  }
  async function view(row, at) {
    const period=row.period_id?(await get('SELECT * FROM licensing_periods WHERE id=?',row.period_id)):null;
    const queued=row.renew_at&&Date.parse(row.renew_at)>=at;
    return {id:row.id,accountId:row.account_id,provider:row.provider,merchantOrderId:row.merchant_order_id,
      plan:row.plan,priceId:row.price_id,amountFen:row.amount_fen,currency:row.currency,
      status:period?.status==='refunded'?'refunded':row.state,createdAt:iso(row.created_at),expiresAt:iso(row.expires_at),
      paymentWindowElapsed:at>=row.expires_at,startsOnPayment:period?period.starts_at!==row.renew_at:!queued,renewalBoundary:row.renew_at,
      startsAt:period?.starts_at??(queued?row.renew_at:null),endsAt:period?.ends_at??(queued?addCalendarMonths(row.renew_at,row.plan==='annual'?12:1,row.anchor_day):null),
      transactionId:row.transaction_id,paidAt:period?.paid_at??null,closedAt:row.closed_at};
  }
  const api = {
    /** Future checkout adapters submit identity and plan, never a customer-selected amount. */
    async preparePricedPurchaseOrder(input) {
      fields(input,['accountId','provider','requestId','plan']);
      external(input.provider);external(input.requestId);
      if(typeof input.accountId!=='string'||!/^acct_[a-f0-9]{32}$/.test(input.accountId)||!['monthly','annual'].includes(input.plan))fail('订单账户或订阅周期无效');
      return (await tx(async at=>{
        const account=(await get('SELECT * FROM licensing_accounts WHERE id=?',input.accountId));
        if(!account||account.state!=='active')fail('订单账户不可用',403);
        const old=(await get('SELECT * FROM licensing_purchase_orders WHERE account_id=? AND request_id=?',input.accountId,input.requestId));
        if(old){if(old.provider!==input.provider||old.plan!==input.plan)fail('相同下单请求的周期或渠道已变化，原订单已保留',409);return (await view(old,at));}
        if(!purchasePricing)fail('正式价格策略尚未配置，暂不能下单',503);
        // Trial is not paid history. Refunded purchases remain history, preventing offer reuse.
        const hasPaidHistory=!!(await get('SELECT id FROM licensing_periods WHERE account_id=? LIMIT 1',account.id));
        const quote=(await purchasePricing.quote({plan:input.plan,hasPaidHistory,at:iso(at)}));
        return (await api.preparePurchaseOrder({...input,...quote}));
      }));
    },
    /** Price is supplied by a trusted server quotation policy; this does not decide the unconfirmed monthly price. */
    async preparePurchaseOrder(input) {
      fields(input,['accountId','provider','requestId','plan','priceId','amountFen','currency','expiresAt']);
      external(input.provider);external(input.requestId);external(input.priceId);money(input.amountFen,input.currency);
      if(typeof input.accountId!=='string'||!/^acct_[a-f0-9]{32}$/.test(input.accountId)||!['monthly','annual'].includes(input.plan))fail('订单账户或订阅周期无效');
      const expires=timestamp(input.expiresAt),fingerprint=sha256(canonical(input));
      return (await tx(async at=>{
        const account=(await get('SELECT * FROM licensing_accounts WHERE id=?',input.accountId));
        if(!account||account.state!=='active')fail('订单账户不可用',403);
        const old=(await get('SELECT * FROM licensing_purchase_orders WHERE account_id=? AND request_id=?',input.accountId,input.requestId));
        if(old){if(old.fingerprint!==fingerprint)fail('相同下单请求的报价已变化，原订单已保留',409);return (await view(old,at));}
        if(expires<=at||expires>at+15*MINUTE)fail('订单支付期限须在当前时间后 15 分钟内');
        if(!releases.some(value=>value.channel==='stable'&&Date.parse(value.releasedAt)<=at))fail('正式 Pro 尚未开放，不能建立购买订单',503);
        // Timeout alone is not proof that an external transaction cannot still succeed.
        if((await get("SELECT id FROM licensing_purchase_orders WHERE account_id=? AND state='pending'",input.accountId)))fail('已有订单等待支付或渠道核对，请勿重复下单',409);
        const rights=(await entitlement(account,at));
        if((await get("SELECT id FROM licensing_periods WHERE account_id=? AND status='paid' AND starts_at>? AND starts_at>=?",account.id,iso(at),rights.subscription.endsAt??iso(at)))||(await get("SELECT id FROM licensing_manual_subscriptions WHERE account_id=? AND state='active' AND starts_at>? AND starts_at>=?",account.id,iso(at),rights.subscription.endsAt??iso(at))))fail('存在不连续的未来账期，需核对后再下单',409);
        const previous=(await get("SELECT ends_at FROM (SELECT ends_at FROM licensing_periods WHERE account_id=? AND status='paid' UNION ALL SELECT ends_at FROM licensing_manual_subscriptions WHERE account_id=? AND state='active') AS previous_periods WHERE ends_at<=? ORDER BY ends_at DESC LIMIT 1",account.id,account.id,iso(at)));
        const renewAt=rights.subscription.active?rights.subscription.endsAt:previous?.ends_at??null;
        const anchors=renewAt?(await all("SELECT anchor_day FROM licensing_periods WHERE account_id=? AND status='paid' AND ends_at=? UNION SELECT anchor_day FROM licensing_manual_subscriptions WHERE account_id=? AND state='active' AND ends_at=?",account.id,renewAt,account.id,renewAt)):[];
        if(renewAt&&anchors.length!==1)fail('订阅扣费日需要核对，尚未建立新订单',409);
        const id=identifier('order'),merchant=randomBytes(16).toString('hex');
        (await run(`INSERT INTO licensing_purchase_orders(id,account_id,provider,merchant_order_id,request_id,fingerprint,plan,price_id,amount_fen,currency,state,created_at,expires_at,ledger_tag,renew_at,anchor_day)
          VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?)`,id,account.id,input.provider,merchant,input.requestId,fingerprint,input.plan,input.priceId,input.amountFen,input.currency,at,expires,(await ledgerTag(account.id)),renewAt,anchors[0]?.anchor_day??null));
        (await audit(account.id,'order-created',id,at));
        return (await view((await get('SELECT * FROM licensing_purchase_orders WHERE id=?',id)),at));
      }));
    },
    async getPurchaseOrder(input) { fields(input,['provider','merchantOrderId']);return (await tx(async at=>(await view((await find(input)),at)))); },
    /** Caller must authenticate/query the real provider first, including merchant and application identity. */
    async settleVerifiedPurchaseOrder(input) {
      fields(input,['provider','merchantOrderId','eventId','transactionId','amountFen','currency','paidAt']);
      external(input.eventId);external(input.transactionId);money(input.amountFen,input.currency);const paid=timestamp(input.paidAt);
      return (await tx(async at=>{
        const row=(await find(input));
        if(row.state==='closed')fail('已确认关闭的订单收到付款冲突，需渠道对账，未发放授权',409);
        if(row.amount_fen!==input.amountFen||row.currency!==input.currency)fail('渠道订单金额与固定报价不符，未发放授权',409);
        if(paid<Math.floor(row.created_at/1000)*1000||paid>row.expires_at||paid>at+5*MINUTE)fail('付款时间不在订单有效窗口内，需渠道对账',409);
        const assigned=(await get('SELECT id FROM licensing_purchase_orders WHERE provider=? AND transaction_id=?',input.provider,input.transactionId));
        if(assigned&&assigned.id!==row.id)fail('此渠道交易已归属其他订单，未重复发放',409);
        if(row.transaction_id&&row.transaction_id!==input.transactionId)fail('订单已有另一笔付款或退款凭据，需渠道核对',409);
        if((await get("SELECT id FROM licensing_payment_notifications WHERE provider=? AND merchant_order_id=? AND type='refunded' AND state<>'applied'",input.provider,input.merchantOrderId)))fail('退款通知尚待核对，暂不发放新权益',409);
        const prior=row.period_id?(await get('SELECT * FROM licensing_periods WHERE id=?',row.period_id)):null;
        if(row.state==='paid'&&(row.transaction_id!==input.transactionId||prior?.paid_at!==input.paidAt))fail('同一订单不能归入另一笔付款，需渠道对账',409);
        if(!prior&&row.ledger_tag!==(await ledgerTag(row.account_id)))fail('下单后账期已变化，需核对原订单，未重复发放',409);
        // First purchase starts when actually paid. Late renewal starts a new segment; no unpaid gap is backfilled.
        const start=prior?.starts_at??(row.renew_at&&paid<=Date.parse(row.renew_at)?row.renew_at:input.paidAt);
        const anchor=prior?.anchor_day??(start===row.renew_at?row.anchor_day:new Date(paid).getUTCDate());
        const end=prior?.ends_at??addCalendarMonths(start,row.plan==='annual'?12:1,anchor);
        if(!prior&&(await get("SELECT id FROM licensing_periods WHERE account_id=? AND status='paid' AND starts_at<? AND ends_at>?",row.account_id,end,start)))fail('新账期会与已付账期重叠，需渠道核对',409);
        const result=(await recordPayment({provider:input.provider,eventId:input.eventId,transactionId:input.transactionId,accountId:row.account_id,
          plan:row.plan,startsAt:start,endsAt:end,paidAt:input.paidAt,anchorDay:anchor,amountFen:row.amount_fen,currency:row.currency},at));
        const period=(await get('SELECT id FROM licensing_periods WHERE provider=? AND external_id=?',input.provider,input.transactionId));
        if(!period)fail('订单付款未能确认入账',500);
        (await run("UPDATE licensing_purchase_orders SET state='paid',transaction_id=?,period_id=? WHERE id=?",input.transactionId,period.id,row.id));
        if(!prior)(await audit(row.account_id,'order-paid',row.id,at));
        return {...result,order:(await view((await get('SELECT * FROM licensing_purchase_orders WHERE id=?',row.id)),at))};
      }));
    },
    /** A local expiry or a network failure is insufficient; caller must confirm the provider's unpaid terminal state. */
    async closeVerifiedPurchaseOrder(input) {
      fields(input,['provider','merchantOrderId','eventId','closedAt']);external(input.eventId);const closed=timestamp(input.closedAt);
      return (await tx(async at=>{
        const row=(await find(input));
        if(row.state==='paid')fail('已付款订单不能按未支付关闭',409);
        if(row.transaction_id||(await get('SELECT id FROM licensing_payment_notifications WHERE provider=? AND merchant_order_id=?',input.provider,input.merchantOrderId)))fail('已有付款或退款通知，不能按未支付关闭，需渠道核对',409);
        if(closed<row.created_at||closed>at+5*MINUTE)fail('渠道关单时间无效');
        const used=(await get('SELECT id FROM licensing_purchase_orders WHERE provider=? AND closed_event_id=?',input.provider,input.eventId));
        if(used&&used.id!==row.id)fail('渠道关单事件已归属其他订单',409);
        if(row.state==='closed'){
          if(row.closed_event_id!==input.eventId||row.closed_at!==input.closedAt)fail('关单记录冲突，原记录已保留',409);
          return {duplicate:true,order:(await view(row,at))};
        }
        (await run("UPDATE licensing_purchase_orders SET state='closed',closed_event_id=?,closed_at=? WHERE id=?",input.eventId,input.closedAt,row.id));
        (await audit(row.account_id,'order-closed',row.id,at));
        return {recorded:true,order:(await view((await get('SELECT * FROM licensing_purchase_orders WHERE id=?',row.id)),at))};
      }));
    },
  };
  return api;
}
