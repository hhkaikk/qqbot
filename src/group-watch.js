import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { memberQQ } from './member-memory.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_AGE = 7 * DAY;
const LIMIT_USER = 5, LIMIT_GROUP = 50, LIMIT_TOTAL = 1000;
const HOW = '例如：这群里有人说“开黑”就叫我，今晚十点前有效；或：帮我蹲一句 开黑 30分钟。查看用“我的提醒”，删除用“取消提醒 编号”。';
const bjClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const validWord = word => typeof word === 'string' && word.trim() === word &&
  [...word].length >= 1 && [...word].length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(word);

function numberOf(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const digits = '零一二三四五六七八九';
  const n = s.replaceAll('两', '二').replaceAll('〇', '零');
  if (/^[零一二三四五六七八九]$/.test(n)) return digits.indexOf(n);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(n);
  if (tens) return (tens[1] ? digits.indexOf(tens[1]) : 1) * 10 + (tens[2] ? digits.indexOf(tens[2]) : 0);
  if (/^零[一二三四五六七八九]$/.test(n)) return digits.indexOf(n[1]);
  return NaN;
}

function deadline(value, now) {
  const s = value.trim().replace(/[。！!]$/, '').replace(/有效$/, '').trim();
  const rel = /^(\d{1,5}|[零〇两一二三四五六七八九十]{1,3})\s*(分钟|小时|天)(?:内)?$/.exec(s);
  if (rel) {
    const age = numberOf(rel[1]) * { 分钟: MINUTE, 小时: 60 * MINUTE, 天: DAY }[rel[2]];
    return age > 0 && age <= MAX_AGE ? now + age : null;
  }
  const abs = /^(今晚|今天晚上|晚上|今天)?\s*([\d零〇两一二三四五六七八九十]+)(?:[:：]([0-9]{2})|[点时](半|[\d零〇一二三四五六七八九十]+分?)?)\s*前$/.exec(s);
  if (!abs) return null;
  let hour = numberOf(abs[2]);
  const minute = abs[3] ? Number(abs[3]) : abs[4] === '半' ? 30 : abs[4] ? numberOf(abs[4].replace(/分$/, '')) : 0;
  const evening = ['今晚', '今天晚上', '晚上'].includes(abs[1]);
  if (evening && hour >= 1 && hour <= 11) hour += 12;
  if (evening && hour === 12) hour = 24;
  if (!Number.isInteger(hour) || hour > 24 || !Number.isInteger(minute) || minute > 59 || (hour === 24 && minute !== 0)) return null;
  const midnight = Math.floor((now + 8 * 60 * MINUTE) / DAY) * DAY - 8 * 60 * MINUTE;
  const end = midnight + (hour * 60 + minute) * MINUTE;
  return end > now ? end : null;
}

function parseCommand(raw) {
  const s = raw.trim().replace(/^[/／]/, '').trim();
  if (s === '我的提醒') return { action: 'list' };
  const cancel = /^取消提醒(?:\s*#?([0-9a-f]{8}))?$/i.exec(s);
  if (cancel) return { action: 'cancel', id: cancel[1]?.toLowerCase() };
  if (/^取消提醒/.test(s)) return { action: 'invalid' };
  if (!/^(?:这群里有人说|群里有人说|有人说|帮我蹲一句)/.test(s)) return null;
  const natural = /^(?:这群里|群里)?有人说\s*[“「"](.+?)[”」"]\s*就(?:叫我|提醒我)[，,、\s]*(.+)$/.exec(s);
  const short = /^帮我蹲一句\s+(“[^”]+”|「[^」]+」|"[^"]+"|\S+)\s+(.+)$/.exec(s);
  if (!natural && !short && !/^帮我蹲一句/.test(s) && !/就(?:叫我|提醒我)/.test(s)) return null;
  const match = natural || short;
  if (!match) return { action: 'invalid' };
  const word = match[1].trim();
  const quoted = short && /^[“「"]/.test(word) && /[”」"]$/.test(word);
  return { action: 'add', keyword: quoted ? word.slice(1, -1) : word, duration: match[2] };
}

export class GroupWatchStore {
  constructor(file, { now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.rows = [];
    this.inFlight = new Map();
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(rows) || !rows.every(r => r && /^[0-9a-f]{8}$/.test(r.id) &&
        typeof r.groupId === 'string' && memberQQ(r.groupId) === r.groupId &&
        typeof r.userId === 'string' && memberQQ(r.userId) === r.userId &&
        validWord(r.keyword) && Number.isSafeInteger(r.expires))) throw Error('群提醒状态格式错误');
      this.rows = rows;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    this.prune();
  }

  save(rows) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, this.file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    this.rows = rows;
  }

  prune() {
    const now = this.now();
    const live = this.rows.filter(r => r.expires > now);
    if (live.length !== this.rows.length) this.save(live);
  }

  command({ groupId, userId, text }) {
    groupId = memberQQ(groupId);
    userId = memberQQ(userId);
    if (!groupId || !userId || typeof text !== 'string') return null;
    const cmd = parseCommand(text);
    if (!cmd) return null;
    this.prune();
    const group = this.rows.filter(r => r.groupId === groupId);
    const mine = group.filter(r => r.userId === userId);
    const describe = r => '#' + r.id + ' “' + r.keyword + '” 北京时间 ' + bjClock.format(r.expires) + ' 前';
    if (cmd.action === 'list') return mine.length ? ['你在本群的一次性提醒', ...mine.map(describe)].join('\n') : '你在本群没有待触发的提醒。';
    if (cmd.action === 'cancel') {
      if (!cmd.id) return '请用“我的提醒”查编号，再发“取消提醒 编号”。';
      const row = mine.find(r => r.id === cmd.id);
      if (!row) return '你在本群没有这条提醒。';
      this.save(this.rows.filter(r => r !== row));
      return '已取消提醒 #' + row.id + '。';
    }
    if (cmd.action !== 'add') return HOW;
    if (!validWord(cmd.keyword)) return '关键词需要 1 至 40 个可见字符。';
    const expires = deadline(cmd.duration, this.now());
    if (!expires) return '请填写未来 7 天内的有效期限，钟点按北京时间当天计算。' + HOW;
    const prior = mine.find(r => r.keyword === cmd.keyword);
    if (!prior && (mine.length >= LIMIT_USER || group.length >= LIMIT_GROUP || this.rows.length >= LIMIT_TOTAL)) return '待触发提醒已达上限。你在本群可保留 5 条，请取消旧提醒或等它到期。';
    let id = prior?.id;
    while (!id || (!prior && this.rows.some(r => r.id === id))) id = randomUUID().slice(0, 8);
    const row = { id, groupId, userId, keyword: cmd.keyword, expires };
    this.save([...this.rows.filter(r => r !== prior), row]);
    return (prior ? '已更新' : '已设置') + '一次性提醒 ' + describe(row) + '。';
  }

  match({ groupId, userId, text, isBot = false, isCommand = false }) {
    groupId = memberQQ(groupId);
    userId = memberQQ(userId);
    if (!groupId || !userId || isBot || isCommand || typeof text !== 'string' || !text || /^\s*[/／]/.test(text) || parseCommand(text)) return [];
    this.prune();
    return this.rows.filter(r => r.groupId === groupId && r.userId !== userId &&
      !this.inFlight.has(r.id) && text.includes(r.keyword)).map(r => ({ ...r }));
  }

  claim(candidate) {
    const row = this.rows.find(r => r.id === candidate.id && r.groupId === candidate.groupId &&
      r.userId === candidate.userId && r.expires === candidate.expires);
    if (!row || row.expires <= this.now() || this.inFlight.has(row.id)) return false;
    this.inFlight.set(row.id, { candidate, row });
    return true;
  }

  finish(candidate, delivered) {
    const pending = this.inFlight.get(candidate.id);
    if (!pending || pending.candidate !== candidate) return;
    if (delivered && this.rows.includes(pending.row)) this.save(this.rows.filter(r => r !== pending.row));
    this.inFlight.delete(candidate.id);
  }
}
