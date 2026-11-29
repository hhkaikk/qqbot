// 消息展示收据与宿主观察策略；不执行模型调用、不创建轮询或定时唤醒。
export const hostObservationEnabled = cfg => cfg?.socialV2?.economy?.hostObservation === true;

export { daytimeQuiet, activityWakeAllowed, explicitWakeAllowed } from './activity-policy.js';

// 两个窗口共用发送预占记录。retryAfterMs 是没有新增发送时整批最早可发的时间差。
export function sendQuotaStatus(times, cfg, count, now = Date.now()) {
  let availableNow = Infinity;
  let retryAfterMs = 0;
  for (const [windowMs, limit] of [[60000, Number(cfg?.maxSendPerMinute)], [3600000, Number(cfg?.maxSendPerHour)]]) {
    if (!(limit > 0)) continue;
    const recent = times.filter(t => now - t < windowMs);
    const capacity = Math.floor(limit);
    availableNow = Math.min(availableNow, Math.max(0, capacity - recent.length));
    if (count > capacity) retryAfterMs = null;
    else if (retryAfterMs !== null && recent.length + count > capacity) {
      recent.sort((a, b) => a - b);
      const expires = Number(recent[recent.length + count - capacity - 1]) + windowMs;
      retryAfterMs = Math.max(retryAfterMs, expires - now);
    }
  }
  return { availableNow, retryAfterMs };
}

// 主动检查通常间隔 30~90 分钟；超过两小时的沉寂不再用于自动补话。
// 这是主动机会的期限，不删除消息，也不影响显式互动或管理员唤醒。
export function proactiveContextFresh(st, now = Date.now()) {
  const incoming = Number(st?.lastIncomingAt);
  const age = now - incoming;
  return Number.isFinite(now) && Number.isFinite(incoming) && incoming > 0
    && age >= 0 && age <= 2 * 60 * 60 * 1000;
}

export function unreadPage(st, { limit, afterSeq = null, unseenOnly = false }) {
  const all = Array.isArray(st.unread) ? st.unread : [];
  const unseen = all.filter(m => !Number.isSafeInteger(m.seq) || !st.modelSeenSeqs?.has(m.seq));
  const pool = unseenOnly ? unseen : all;
  const messages = afterSeq !== null ? pool.filter(m => Number.isSafeInteger(m.seq) && m.seq > afterSeq).slice(0, limit)
    : unseenOnly ? pool.slice(0, limit) : pool.slice(-limit);
  return { messages, unseenUnreadCount: unseen.length, omittedSeenCount: unseenOnly ? all.length - unseen.length : 0 };
}

export function beginHostObservation(st, cfg, now = Date.now()) {
  const value = Number(cfg?.socialV2?.economy?.followupWindowMs ?? 30000);
  const duration = Number.isFinite(value) ? Math.max(1000, Math.min(120000, value)) : 30000;
  const previous = st.hostObservation;
  // 单纯看过新消息不等于参与互动，不能每次 followup 都把观察窗往后推。
  if (previous?.token === st.agentToken && st.lastWakeReason === 'followup'
      && Number.isFinite(previous.startedAt) && Number.isFinite(previous.until)
      && !(Number(st.lastAiReplyAt) > previous.startedAt)) return previous.until;
  st.hostObservation = { token: st.agentToken, startedAt: now, until: now + duration };
  return st.hostObservation.until;
}

export function proactiveLocalHour(cfg, now = Date.now()) {
  const timeZone = cfg?.socialV2?.proactive?.timeZone;
  try {
    const value = new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23',
      ...(typeof timeZone === 'string' && timeZone.trim() ? { timeZone: timeZone.trim() } : {}) }).format(new Date(now));
    const hour = Number(value);
    return Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : null;
  } catch { return null; }
}

export function hostObservationActive(st, cfg, now = Date.now()) {
  return hostObservationEnabled(cfg) && st?.hostObservation?.token === st?.agentToken
    && Number(st.hostObservation?.until) > now;
}
