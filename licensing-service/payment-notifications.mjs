import { canonical, identifier, sha256 } from './auth-crypto.mjs';

const iso=value=>new Date(value).toISOString(), MINUTE=60000;
const review=reason=>{throw Object.assign(new Error('Payment reconciliation required'),{status:409,notificationReason:reason});};
const defer=reason=>{throw Object.assign(new Error('Payment notification deferred'),{status:503,notificationReason:reason});};

/** Receives only facts already authenticated by a trusted provider adapter. No customer routes. */
export function createPaymentNotifications({tx,get,all,run,fail,audit,payments}) {
  function fields(input,expected) {
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==expected.length||expected.some(key=>!Object.hasOwn(input,key)))fail('支付通知字段无效');
  }
  function id(value) {if(typeof value!=='string'||!/^notice_[a-f0-9]{32}$/.test(value))fail('支付通知编号无效');return value;}
  function normalise(input) {
    const common=['type','provider','eventId','merchantOrderId','transactionId','amountFen','currency'];
    const expected=input?.type==='paid'?[...common,'paidAt']:input?.type==='refunded'?[...common,'refundId','refundedAt','full']:null;
    if(!expected)fail('支付通知类型无效');fields(input,expected);
    for(const key of ['provider','eventId','transactionId',...(input.type==='refunded'?['refundId']:[])])if(typeof input[key]!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(input[key]))fail('渠道交易标识无效');
    if(typeof input.merchantOrderId!=='string'||!/^[a-f0-9]{32}$/.test(input.merchantOrderId)||!Number.isSafeInteger(input.amountFen)||input.amountFen<0||typeof input.currency!=='string'||!/^[A-Z]{3}$/.test(input.currency))fail('渠道金额或订单号无效');
    const value=input.type==='paid'?input.paidAt:input.refundedAt;
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)||!Number.isFinite(Date.parse(value))||iso(Date.parse(value))!==value)fail('渠道通知时间无效');
    if(input.type==='refunded'&&typeof input.full!=='boolean')fail('退款状态无效');
    return Object.fromEntries(expected.map(key=>[key,input[key]]));
  }
  async function find(value) {const row=(await get('SELECT * FROM licensing_payment_notifications WHERE id=?',id(value)));if(!row)fail('支付通知不存在',404);return row;}
  function decoded(row) {
    try{
      const payload=normalise(JSON.parse(row.payload));
      if(sha256(canonical(payload))!==row.fingerprint||payload.provider!==row.provider||payload.eventId!==row.event_id||payload.type!==row.type||payload.merchantOrderId!==row.merchant_order_id||payload.transactionId!==row.transaction_id)review('invalid-record');
      return payload;
    }catch{review('invalid-record');}
  }
  function view(row) {
    return {id:row.id,provider:row.provider,eventId:row.event_id,type:row.type,merchantOrderId:row.merchant_order_id,transactionId:row.transaction_id,
      state:row.state,receivedAt:iso(row.received_at),updatedAt:iso(row.updated_at),attempts:row.attempts,
      retryAt:row.state==='pending'?iso(row.retry_at):null,reason:row.reason,orderId:row.order_id};
  }
  async function apply(row,payload) {
    const api=payments(),order=(await api.getPurchaseOrder({provider:payload.provider,merchantOrderId:payload.merchantOrderId}));
    if(payload.type==='refunded'&&!payload.full)review('partial-refund');
    if(order.amountFen!==payload.amountFen||order.currency!==payload.currency)review('amount-mismatch');
    if(payload.type==='paid'){
      const refunds=(await all("SELECT state FROM licensing_payment_notifications WHERE provider=? AND merchant_order_id=? AND type='refunded' AND state<>'applied'",payload.provider,payload.merchantOrderId));
      if(refunds.some(item=>item.state==='review'))review('refund-reconciliation');
      if(refunds.length)defer('refund-waiting');
      const {type,...receipt}=payload;(await api.settleVerifiedPurchaseOrder(receipt));return;
    }
    if(order.status==='closed')review('order-conflict');
    if(order.transactionId&&order.transactionId!==payload.transactionId)review('transaction-conflict');
    const assigned=(await get('SELECT id FROM licensing_purchase_orders WHERE provider=? AND transaction_id=?',payload.provider,payload.transactionId));
    const period=(await get('SELECT account_id FROM licensing_periods WHERE provider=? AND external_id=?',payload.provider,payload.transactionId));
    if(assigned&&assigned.id!==order.id||period&&period.account_id!==order.accountId)review('transaction-conflict');
    (await api.applyVerifiedRefund({provider:payload.provider,eventId:payload.eventId,transactionId:payload.transactionId,amountFen:payload.amountFen,currency:payload.currency,refundedAt:payload.refundedAt,full:true}));
    // A refund can arrive first; its authenticated transaction identity must stay bound to this order.
    (await run('UPDATE licensing_purchase_orders SET transaction_id=? WHERE id=?',payload.transactionId,order.id));
  }
  async function process(value) {
    return (await tx(async at=>{
      const row=(await find(value));
      if(row.state!=='pending'||row.retry_at>at)return view(row);
      const attempts=row.attempts+1,order=(await get('SELECT id,account_id FROM licensing_purchase_orders WHERE provider=? AND merchant_order_id=?',row.provider,row.merchant_order_id));
      try{
        (await tx(async ()=>{
          const payload=decoded(row);
          (await apply(row,payload));
          (await run("UPDATE licensing_payment_notifications SET state='applied',attempts=?,updated_at=?,reason=NULL,order_id=? WHERE id=?",attempts,at,order?.id??null,row.id));
          (await audit(order?.account_id??null,'notification-applied',row.id,at));
        }));
      }catch(error){
        const reconcile=Number.isInteger(error.status)&&error.status>=400&&error.status<500&&error.status!==429;
        const reason=error.notificationReason??(error.status===404?'order-not-found':reconcile?'order-conflict':'storage-unavailable');
        const retry=at+Math.min(60*MINUTE,MINUTE*2**Math.min(attempts-1,6));
        (await run('UPDATE licensing_payment_notifications SET state=?,attempts=?,updated_at=?,retry_at=?,reason=?,order_id=? WHERE id=?',reconcile?'review':'pending',attempts,at,retry,reason,order?.id??null,row.id));
        if(reconcile)(await audit(order?.account_id??null,'notification-review',row.id,at));
      }
      return view((await find(row.id)));
    }));
  }
  return {
    async acceptVerifiedPaymentNotification(input) {
      const payload=normalise(input),text=canonical(payload),fingerprint=sha256(text);
      return (await tx(async at=>{
        let row=(await get('SELECT * FROM licensing_payment_notifications WHERE provider=? AND event_id=?',payload.provider,payload.eventId));
        if(row){if(row.fingerprint!==fingerprint||row.payload!==text)fail('支付事件与已保存回执冲突，原记录已保留',409);}
        else{
          const key=identifier('notice');
          (await run("INSERT INTO licensing_payment_notifications(id,provider,event_id,type,merchant_order_id,transaction_id,payload,fingerprint,state,received_at,updated_at,retry_at) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?)",key,payload.provider,payload.eventId,payload.type,payload.merchantOrderId,payload.transactionId,text,fingerprint,at,at,at));
          (await audit(null,'notification-received',key,at));row=(await find(key));
        }
        return {accepted:true,durable:true,notification:view(row)};
      }));
    },
    async getPaymentNotification(input) {fields(input,['id']);return (await tx(async ()=>{const row=(await find(input.id));let payload=null;try{payload=decoded(row);}catch{}return {...view(row),payload,recordReadable:payload!==null};}));},
    async listPaymentNotifications(input) {
      fields(input,['state','limit','afterId']);if(!['pending','applied','review'].includes(input.state)||!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>100)fail('通知查询范围无效');
      return (await tx(async ()=>{
        const previous=input.afterId===null?null:(await find(input.afterId));
        const rows=previous?(await all('SELECT * FROM licensing_payment_notifications WHERE state=? AND (received_at>? OR (received_at=? AND id>?)) ORDER BY received_at,id LIMIT ?',input.state,previous.received_at,previous.received_at,previous.id,input.limit)):(await all('SELECT * FROM licensing_payment_notifications WHERE state=? ORDER BY received_at,id LIMIT ?',input.state,input.limit));
        return {items:rows.map(view),nextAfterId:rows.length===input.limit?rows.at(-1).id:null};
      }));
    },
    async paymentNotificationSummary() {return (await tx(async ()=>({pending:(await get("SELECT COUNT(*) n FROM licensing_payment_notifications WHERE state='pending'")).n,review:(await get("SELECT COUNT(*) n FROM licensing_payment_notifications WHERE state='review'")).n,applied:(await get("SELECT COUNT(*) n FROM licensing_payment_notifications WHERE state='applied'")).n})));},
    async processPaymentNotifications(input) {
      fields(input,['limit']);if(!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>100)fail('通知处理数量无效');
      const rows=(await tx(async at=>(await all("SELECT id FROM licensing_payment_notifications WHERE state='pending' AND retry_at<=? ORDER BY CASE type WHEN 'refunded' THEN 0 ELSE 1 END,retry_at,received_at,id LIMIT ?",at,input.limit))));
      const items = []; for (const row of rows) items.push(await process(row.id));
      return { items };
    },
    async retryPaymentNotification(input) {fields(input,['id']);return (await tx(async at=>{
      const row=(await find(input.id));if(row.state!=='applied'){
        (await run("UPDATE licensing_payment_notifications SET state='pending',retry_at=?,updated_at=? WHERE id=?",at,at,row.id));
        (await audit(null,'notification-retry',row.id,at));
      }
      return view((await find(row.id)));
    }));},
  };
}
