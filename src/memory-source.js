import { memberQQ } from './member-memory.js';

const moment = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false });
const normalize = value => String(value ?? '').trim().toLowerCase();

// Only an actual text segment can become a quotation. Media labels, transcriptions
// and the contents of a replied-to message belong to other inputs.
export function sourceTextSegment(message) {
  let texts;
  if (typeof message === 'string') {
    if (!message.includes('[CQ:')) return message.trim().slice(0, 200);
    // 先分出 CQ 参数，再解码文字，避免把附件名或转义后的方括号误作消息段。
    texts = message.split(/\[CQ:[^\]]*(?:\]|$)/).map(text =>
      text.trim().replaceAll('&#91;', '[').replaceAll('&#93;', ']').replaceAll('&amp;', '&'));
  } else if (Array.isArray(message)) {
    texts = message.filter(s => s?.type === 'text' && typeof s.data?.text === 'string').map(s => s.data.text.trim());
  } else {
    return '';
  }
  return texts.reduce((best, text) => text.length > best.length ? text : best, '').slice(0, 200);
}

export function resolveMemorySource(st, content, sourceMessageId, authorId, redact) {
  const explicit = sourceMessageId !== undefined && sourceMessageId !== null;
  const candidates = (st.recentMessages || []).filter(m => m && (explicit
    ? String(m.messageId) === String(sourceMessageId)
    : m.sourceExcerpt && normalize(m.sourceExcerpt) === normalize(content) && (!authorId || String(m.userId) === authorId)));
  const m = candidates.length === 1 ? candidates[0] : null;
  if (!m || m.isSelf !== false || !m.messageId || !memberQQ(m.userId) || !m.sourceExcerpt?.trim()
    || (authorId && String(m.userId) !== authorId) || !Number.isFinite(m.time) || m.time <= 0) {
    if (explicit) throw Object.assign(new Error('当前会话无法核实这条来源消息的原话、作者或时间，请核对 sourceMessageId'), {statusCode:400});
    return null;
  }
  return { messageId:String(m.messageId), userId:String(m.userId), sender:redact(m.sender || String(m.userId)),
    text:redact(m.sourceExcerpt), time:m.sourceTime || m.time };
}

export function formatMemorySourceReply(st, keyword = '', quotedText = '') {
  const items = [];
  for (const t of [...(st.activeTopics || []), ...(st.pendingThoughts || []).filter(t => !t.expiresAt || t.expiresAt > Date.now())]) {
    if (t?.text) items.push({text:t.text, source:t.source});
  }
  for (const [key, person] of Object.entries(st.memberImpressions || {})) {
    for (const trait of person.traits || []) items.push({text:trait, owner:person.displayName || key, source:person.traitSources?.find(s => s.trait === trait)?.source});
  }
  if (!items.length) return '这个会话还没有记忆。';
  const needle = normalize(keyword), quote = normalize(quotedText);
  if (!needle && !quote) return '想查哪条记忆？发“记忆出处 关键词”，或引用提到那条记忆的消息再问。';
  const matches = items.filter(item => needle
    ? normalize(item.text).includes(needle) || normalize(item.owner).includes(needle)
    : quote === normalize(item.source?.text) || quote === normalize(item.text) || (item.text.length >= 2 && quote.includes(normalize(item.text))));
  if (!matches.length) return '没匹配到这个会话里的记忆。可以发“记忆出处 关键词”再查。';
  const label = item => item.owner ? `${item.owner} · ${item.text}` : item.text;
  if (matches.length > 1) return '匹配到多条记忆，请把关键词写具体些。\n' + matches.slice(0,5).map(label).join('\n');
  const item = matches[0], source = item.source;
  if (!source) return `「${label(item)}」没有可核验的来源记录。`;
  return `「${label(item)}」的出处\n${source.sender}（QQ ${source.userId}），${moment.format(source.time)}\n原话摘录：“${source.text}”`;
}
