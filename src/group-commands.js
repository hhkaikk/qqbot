// 只读取本条消息的文字。引用、图片描述和转发内容都不能伪装成指令。
export function commandMessage(message, selfId) {
  let body = '', atSelf = false, other = false;
  function segment(type, data) {
    if (type === 'text') body += String(data?.text ?? '');
    else if (type === 'at' && selfId && String(data?.qq) === selfId) atSelf = true;
    else if (type !== 'reply') { other = true; body += '\n'; }
  }
  if (Array.isArray(message)) {
    for (const part of message) segment(part?.type, part?.data);
  } else if (typeof message === 'string') {
    let start = 0;
    for (const part of message.matchAll(/\[CQ:([^,\]]+)(?:,([^\]]*))?\]/g)) {
      body += message.slice(start, part.index);
      segment(part[1], { qq: /(?:^|,)qq=(\d+)(?:,|$)/.exec(part[2] || '')?.[1] });
      start = part.index + part[0].length;
    }
    body += message.slice(start);
  }
  return { body: body.trim(), atSelf, clean: !other };
}

export function featureList({ group, owner, images, stickers, voiceIn, voiceOut, memory, usage }) {
  return [
    '大肥鱼功能清单', group ? '从 QQ 的 @ 列表选我，再发下面的指令：' : '私聊直接发下面的指令：',
    '• 功能：查看这份清单',
    memory && '• 记忆出处 关键词：查看本会话记忆依据；也可以引用我的回复问“你怎么记得的”',
    group && '• 刚才定了啥：查看本群近期的决定、提议和分工原话',
    group && '• 帮我蹲一句 开黑 30分钟：群里其他人提到它就提醒你一次；用“我的提醒”查看、“取消提醒 编号”撤销',
    owner && '• 状态：查看服务器状态图',
    ['我还能聊文字', images && '看图', stickers && '发表情', voiceIn && '听语音', voiceOut && '回语音', usage && '查本会话 Token 用量'].filter(Boolean).join('、') + '。',
    owner && '管理后台可以查看会话、记忆原话、用量和消息处理原因。'
  ].filter(Boolean).join('\n');
}

const stamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const recentRecaps = new WeakMap();

function recapExcerpt(message) {
  // 新记录中，空摘录表示消息没有可引用的正文。
  if (Object.hasOwn(message, 'sourceExcerpt')) {
    return typeof message.sourceExcerpt === 'string' ? message.sourceExcerpt.trim() : '';
  }
  // 旧记录只有渲染后的 plain，混有媒体标签或群名片时无法还原原话。
  const plain = typeof message.plain === 'string' ? message.plain.trim() : '';
  if (message.hasMedia || message.hasForward || /@|\[(?:CQ:|文件|表情|语音|图片|视频|引用|转发消息|拍一拍|卡片消息)/.test(plain)) return '';
  return plain;
}

export function decisionRecap(recent, now = Date.now()) {
  const latest = recent.at(-1), first = recent.at(-100) || recent[0];
  const cached = recentRecaps.get(recent);
  if (cached && cached.first === first && cached.latest === latest && cached.at <= now && now < cached.expires) return cached.text;
  const sections = new Map([['已定或变更', []], ['还在商量', []], ['谁来办', []]]);
  let expires = now + 60000;
  const seen = new Set();
  for (const m of recent.slice(-100)) {
    const line = recapExcerpt(m);
    const time = m.sourceTime || m.time;
    if (m.isSelf || !m.messageId || seen.has(m.messageId) || !(time <= now && now - time < 7200000) || !line) continue;
    seen.add(m.messageId);
    const proposal = /要不|建议|还没定|没定|待定|再商量|考虑|还没决定|不确定|尚未|要不要/.test(line);
    const task = /我来(?:订|定|买|联系|问|做|处理|安排|负责|带|拿|通知)|我负责|我去(?:订|买|联系|问)|交给我/.test(line);
    const decision = /就定|那就|确定(?:了|在|是)|最终|敲定|说好了|取消了|改到|改成|改为|定在|决定了/.test(line);
    if (!proposal && !task && !decision) continue;
    const section = proposal || /[？?]|行不行|好不好|怎么样/.test(line) ? '还在商量' : task ? '谁来办' : '已定或变更';
    const excerpt = line.length > 78 ? line.slice(0, 77) + '…' : line;
    sections.get(section).push(`${stamp.format(time)} ${String(m.sender || '群友').slice(0, 20)}「${excerpt}」〔${m.messageId}〕`);
    expires = Math.min(expires, time + 7200000);
  }
  const rows = [...sections].filter(([, list]) => list.length)
    .map(([label, list]) => label + '\n' + list.slice(-3).join('\n'));
  const text = rows.length ? '近两小时群聊原话（每类最近三条，括号内为消息号）\n' + rows.join('\n\n')
    : '近两小时保留的群消息里，没找到明确的决定、提议或分工。';
  recentRecaps.set(recent, { first, latest, at: now, expires, text });
  return text;
}
