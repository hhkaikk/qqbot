// 有界消息处理元数据；不接收正文、模型输出、URL、凭据或原始错误日志。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const validKey=key=>/^(group|private):[1-9]\d{0,19}$/.test(key);
const independentReasons = new Set(['proactiveCheck', 'replyCheck', 'timeout', 'bootstrap', 'background']);
const labels={tool_json:'模型工具参数格式错误',balance:'模型账户余额不足',timeout:'请求超时',auth:'服务鉴权失败',network:'服务网络不可达',unknown:'处理失败，原因未分类',
  budget_exceeded:'当天主动聊天预算已达上限',conversation_budget_exceeded:'本会话主动聊天预算已达上限',anomaly_cooldown:'自动调用异常，冷却中',usage_unavailable:'费用暂不可核对',configuration_unavailable:'保护配置不可读',offline:'服务尚未就绪'};
export function classifyOperationalError(error) {
  const message = String(error?.message ?? error ?? '');
  const patterns = [
    ['tool_json', /tool input is invalid JSON/i],
    ['balance', /insufficient.?balance|余额不足|欠费/i],
    ['timeout', /timeout|timed out|超时|TimeoutError/i],
    ['auth', /401|403|unauthori|认证|鉴权/i],
    ['network', /ECONN|ENET|EHOST|socket|fetch failed|网络/i],
  ];
  const code = patterns.find(([, pattern]) => pattern.test(message))?.[0] ?? 'unknown';
  return { code, message: labels[code] };
}
const duration=(start,end)=>Number.isFinite(start)&&Number.isFinite(end)&&start>0&&end>=start?end-start:null;
export function createMessageDiagnostics({file,now=Date.now,maxTraces=200}={}) {
  let traces=[],incidents=[],services={},timer;
  const latest=new Map(),pending=new Map(),active=new Map();
  try{const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    if(Array.isArray(saved.traces))traces=saved.traces.filter(x=>validKey(x?.key)).slice(-maxTraces).map(x=>({
      id:/^[a-f0-9-]{36}$/i.test(x.id||'')?x.id:randomUUID(),key:x.key,messageId:/^-?\d{1,20}$/.test(x.messageId||'')?x.messageId:null,
      reason:/^[A-Za-z]+(?::[A-Za-z]+)?$/.test(x.reason||'')?x.reason:null,
      status:['queued','dispatching','model'].includes(x.status)?'interrupted':['received','replied','observed','error','blocked','interrupted','quiet_hours','not_triggered','merged','paused','disabled'].includes(x.status)?x.status:'interrupted',
      failureStage:['model','qq_send'].includes(x.failureStage)?x.failureStage:null,
      ...Object.fromEntries(['receivedAt','queuedAt','dispatchedAt','modelAt','sendStartedAt','sentAt','endedAt','notificationSentAt'].map(k=>[k,Number.isFinite(x[k])&&x[k]>0?x[k]:null])),
      ...(x.error?{error:{code:labels[x.error.code]?x.error.code:'unknown',message:labels[x.error.code]||labels.unknown}}:{}),
    }));
    if(Array.isArray(saved.incidents))incidents=saved.incidents.filter(x=>['qq','dsh_rpc','dsh_events','bridge'].includes(x.scope)&&typeof x.time==='number').slice(-60).map(x=>({time:x.time,scope:x.scope,code:labels[x.code]?x.code:'unknown',message:x.recovered?'服务连接已恢复':labels[x.code]||labels.unknown,recovered:x.recovered===true}));
  }catch{}
  function flush(){clearTimeout(timer);timer=null;if(!file)return;
    const tmp=`${file}.${process.pid}.tmp`;
    try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(tmp,JSON.stringify({traces,incidents}),{mode:0o600});fs.renameSync(tmp,file);}catch{}finally{try{fs.unlinkSync(tmp);}catch{}}
  }
  function changed(){if(file&&!timer){timer=setTimeout(flush,500);timer.unref?.();}}
  function add(key,messageId=null){if(!validKey(key))return null;const t={id:randomUUID(),key,messageId:/^-?\d{1,20}$/.test(String(messageId))?String(messageId):null,receivedAt:messageId===null?null:now(),status:'received',reason:null};traces.push(t);
    if(traces.length>maxTraces){const removed=traces.splice(0,traces.length-maxTraces);for(const r of removed){for(const map of [latest,pending,active])if(map.get(r.key)===r)map.delete(r.key);}}
    changed();return t;
  }
  // 只有另一条实际排队的来信才能合并候选，路过的闲聊不能抢占其归属。
  function replacePending(key, trace) {
    const previous = pending.get(key);
    if (previous && previous !== trace && previous.status === 'queued') {
      previous.status = 'merged';
      previous.endedAt = now();
    }
    pending.set(key, trace);
  }

  function receive(key, messageId) {
    const trace = add(key, messageId);
    if (!trace) return;
    latest.set(key, trace);
    return trace.id;
  }

  function decision(key, status) {
    const trace = latest.get(key);
    if (trace?.status !== 'received' || !['quiet_hours','not_triggered','paused','disabled'].includes(status)) return;
    trace.status = status;
    trace.endedAt = now();
    latest.delete(key);
    changed();
  }

  function candidate(key, reason, enqueue = false) {
    const held = pending.get(key);
    if (independentReasons.has(reason)) return held?.reason === reason ? held : add(key);
    return (enqueue && latest.get(key)) || held || latest.get(key) || add(key);
  }

  function queue(key, reason, fromMessage = false) {
    const trace = (fromMessage && latest.get(key)) || candidate(key, reason, true);
    if (!trace) return;
    replacePending(key, trace);
    if (latest.get(key) === trace) latest.delete(key);
    trace.queuedAt ??= now();
    trace.reason = /^[A-Za-z]+(?::[A-Za-z]+)?$/.test(reason || '') ? reason : null;
    trace.status = 'queued';
    changed();
  }

  function stopQueued(key, status) {
    const trace = pending.get(key);
    if (!trace || !['quiet_hours','paused','disabled'].includes(status)) return;
    trace.status = status;
    trace.endedAt = now();
    pending.delete(key);
    changed();
  }

  function dispatch(key, reason) {
    const trace = candidate(key, reason);
    if (!trace) return;
    if (pending.get(key) === trace) pending.delete(key);
    if (latest.get(key) === trace) latest.delete(key);
    active.set(key, trace);
    trace.reason ??= /^[A-Za-z]+$/.test(reason || '') ? reason : null;
    trace.dispatchedAt = now();
    trace.status = 'dispatching';
    changed();
  }
  function model(key){const t=active.get(key);if(t){t.modelAt??=now();t.status='model';changed();}}
  function sendStart(key,t=active.get(key)){if(t&&!t.sentAt&&!t.error){t.sendStartedAt??=now();changed();}}
  function sent(key,t=active.get(key)){if(t){if(t.error&&t.failureStage!=='qq_send'){t.notificationSentAt=now();changed();return;}t.sentAt??=now();if(!t.error)t.status='replied';changed();}}
  function fail(key,error,stage='model',t=active.get(key)){if(t&&!t.error){Object.assign(t,{error:classifyOperationalError(error),failureStage:stage,status:'error',endedAt:now()});changed();}}
  function trackSend(key) {
    const trace = active.get(key);
    return async send => {
      if (!trace) return send();
      sendStart(key, trace);
      try {
        const result = await send();
        sent(key, trace);
        return result;
      } catch (error) {
        fail(key, error, 'qq_send', trace);
        throw error;
      }
    };
  }
  function block(key,reason,wakeReason){const t=candidate(key,wakeReason);if(t){if(pending.get(key)===t)pending.delete(key);if(latest.get(key)===t)latest.delete(key);t.status='blocked';t.error={code:labels[reason]?reason:'unknown',message:labels[reason]||labels.unknown};t.endedAt=now();changed();}}
  function end(key,reason){const t=active.get(key);if(!t)return;t.endedAt=now();
    if(reason?.kind==='error')fail(key,reason.error);else if(!t.sentAt&&!t.error)t.status=reason?.kind==='completed'?'observed':'interrupted';changed();
  }
  function service(scope,ok,error){if(!['qq','dsh_rpc','dsh_events','bridge'].includes(scope))return;
    const before=services[scope];const detail=ok?null:classifyOperationalError(error);services[scope]={ok:ok===true,checkedAt:now(),error:detail};
    if(before?.ok===ok&&(ok||before?.error?.code===detail.code))return;
    if(ok&&!before)return;
    incidents.push({time:now(),scope,code:detail?.code||'unknown',message:ok?'服务连接已恢复':detail.message,recovered:ok===true});incidents=incidents.slice(-60);changed();
  }
  function snapshot(){return {generatedAt:now(),since:traces[0]?.receivedAt??null,services:structuredClone(services),incidents:structuredClone(incidents).reverse(),
    traces:traces.slice(-maxTraces).reverse().map(t=>({...structuredClone(t),queueMs:duration(t.queuedAt,t.dispatchedAt),dispatchMs:duration(t.dispatchedAt,t.modelAt),
      modelMs:duration(t.modelAt,t.sendStartedAt??t.sentAt),sendMs:duration(t.sendStartedAt,t.sentAt),totalMs:independentReasons.has(t.reason)?null:duration(t.receivedAt,t.sentAt)})),
    note:'仅保留最近的处理记录。历史消息可能缺少决策原因；发送回执表示 QQ 网关已接受。'};}
  return {receive,decision,queue,stopQueued,dispatch,model,sendStart,sent,trackSend,fail,block,end,service,snapshot,flush};
}
