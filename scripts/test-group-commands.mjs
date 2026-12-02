import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bridgeHarness} from './audit-bridge-harness.mjs';
import {commandMessage,decisionRecap} from '../src/group-commands.js';
import { sourceTextSegment } from '../src/memory-source.js';

test('没有真实 @ 时普通文字不构成点名，引用内容不能伪造命令', () => {
  assert.equal(commandMessage('@大肥鱼 功能','42').atSelf,false);
  assert.deepEqual(commandMessage('[CQ:at,qq=42] 功能','42'),{atSelf:true,body:'功能',clean:true});
  assert.equal(commandMessage([{type:'image',data:{summary:'功能'}}],'42').clean,false);
});

test('摘要保留来源与改期，排除旧消息、机器人和无关问题；缓存随新消息更新', () => {
  const now=Date.now();
  const row=(messageId,plain,extra={})=>({messageId,plain,sender:'阿星',time:now,...extra});
  const rows=[row('1','就定明天五点',{time:now-7200001}),row('2','建议周六见'),row('3','我来订票'),row('4','最终改到周日'),row('5','那就周一',{isSelf:true}),row('6','你好吗？')];
  const first=decisionRecap(rows,now);
  for(const word of ['还在商量','谁来办','已定或变更','阿星','〔2〕','〔3〕','〔4〕']) assert.ok(first.includes(word));
  assert.doesNotMatch(first,/〔[156]〕/);
  rows.push(row('7','取消了'));
  assert.match(decisionRecap(rows,now+1),/取消了/);
  assert.doesNotMatch(decisionRecap(rows,now+7200001),/取消了/);
});

test('群指令端到端使用本群数据，提醒一次并真实构造 at 段，功能清单不花模型用量', async () => {
  const h=await bridgeHarness({config:{sendDelayMs:0}});
  h.setMode('reserved2'); h.setSelfIdentity('大肥鱼','42');
  const run=async (user,body,at=true,group=456)=>{
    const message=[...(at?[{type:'at',data:{qq:'42'}}]:[]),{type:'text',data:{text:body}}];
    await h.handleIncoming('group',group,{self_id:42,user_id:user,group_id:group,sender:{nickname:'小明'},message},h.cfg);
  };
  const sends=()=>h.calls.http.filter(r=>r.url.endsWith('/send_group_msg')).map(r=>r.body.message);
  try {
    await run(789,'功能'); assert.match(sends().at(-1).at(-1).data.text,/我的提醒/);
    assert.doesNotMatch(sends().at(-1).at(-1).data.text,/服务器状态图/);
    assert.equal(h.calls.prompts.length,0);
    await run(789,'帮我蹲一句 开黑 30分钟');
    assert.match(sends().at(-1).at(-1).data.text,/已设置/);
    await run(789,'开黑',false);
    await run(888,'开黑',false,999);
    await run(888,'那就今晚八点开黑',false);
    await run(888,'开黑',false);
    const alerts=sends().filter(m=>m.some(s=>s.type==='at'));
    assert.equal(alerts.length,1);
    assert.equal(alerts[0][0].data.qq,'789');
    await run(789,'刚才定了啥');
    await run(789,'我的提醒');assert.match(sends().at(-1).at(-1).data.text,/没有/);
    await run(789,'记忆出处 外套');assert.match(sends().at(-1).at(-1).data.text,/记忆/);
  } finally {await h.close();}
});

test('群聊回顾只引述发送者写下的文字，保留带文件及 CQ 提及的留言', async t => {
  const h = await bridgeHarness({ config: { sendDelayMs: 0, socialV2: { proactive: { enabled: false } } } });
  t.after(() => h.close());
  h.setMode('reserved2');
  h.setSelfIdentity('大肥鱼', '42');
  const send = (id, message) => h.handleIncoming('group', 456, {
    self_id: 42, group_id: 456, user_id: 789, message_id: id, sender: { nickname: '小明' }, message,
  }, h.cfg);
  const file = { type: 'file', data: { name: '最终改到周五.xlsx' } };
  const text = value => ({ type: 'text', data: { text: value } });
  await send(101, [file]);
  await send(102, [file, text('最终改到周六')]);
  await send(103, '[CQ:at,qq=888] 我来订票');
  await send(104, [{ type: 'at', data: { qq: '42' } }, text('刚才定了啥')]);
  const sent = h.calls.http.filter(call => call.url.endsWith('/send_group_msg'));
  const reply = sent.at(-1).body.message.at(-1).data.text;
  assert.doesNotMatch(reply, /周五|xlsx|〔101〕|CQ:/);
  assert.match(reply, /小明「最终改到周六」〔102〕/);
  assert.match(reply, /小明「我来订票」〔103〕/);
  assert.equal(h.calls.prompts.length, 0);
});

test('旧记录保留普通正文，媒体占位和群名片不作引文', () => {
  const now = Date.now();
  const row = (messageId, plain, extra) => ({ messageId, plain, sender: '群友', time: now, ...extra });
  const recap = decisionRecap([
    row('1', '就定周四'), row('2', '[文件最终改到周五.xlsx]'), row('3', '@我来订票'),
    row('4', '[语音转写]我来联系'), row('5', '那就周日', { sourceExcerpt: '' }),
    row('6', '[CQ:file,name=最终改到周五]'),
  ], now);
  assert.match(recap, /群友「就定周四」〔1〕/);
  assert.doesNotMatch(recap, /〔[2-6]〕/);
});

test('CQ 字符串只取连续正文，附件、引用和残缺标记内的内容均不作引文', () => {
  assert.equal(sourceTextSegment('[CQ:reply,id=3][CQ:file,name=最终改到周五]'), '');
  assert.equal(sourceTextSegment('我来订票[CQ:file,name=最终改到周五]好'), '我来订票');
  assert.equal(sourceTextSegment('[CQ:file,name=最终改到周五'), '');
  assert.equal(sourceTextSegment('[CQ:at,qq=789]建议去 A&amp;B 店'), '建议去 A&B 店');
});
