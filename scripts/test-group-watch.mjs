import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GroupWatchStore } from '../src/group-watch.js';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-group-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state', 'group-watches.json');
  let time = Date.parse('2026-11-30T21:05:00+08:00');
  const now = () => time;
  const open = () => new GroupWatchStore(file, { now });
  const store = open();
  return {
    file, open, store, advance: ms => { time += ms; },
    cmd: (text, userId = '101', groupId = '201') => store.command({ groupId, userId, text }),
    match: (text, userId = '102', groupId = '201', flags = {}) => store.match({ groupId, userId, text, ...flags }),
  };
}

test('中文自然指令按北京时间解释，同词续期，到期重启清除', t => {
  const {cmd, advance, file, open} = fixture(t);
  assert.match(cmd('这群里有人说“开黑”就叫我，今晚十点前有效'), /已设置.*22:00/);
  assert.match(cmd('帮我蹲一句 开黑 22:31前'), /已更新.*22:31/);
  assert.match(cmd('帮我蹲一句 开黑 20:00前'), /请填写/);
  assert.match(cmd('帮我蹲一句 开黑 今晚十点半前'), /已更新.*22:30/);
  advance(85 * 60_000);
  assert.deepEqual(open().match({groupId: '201', userId: '102', text: '开黑'}), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), []);
});

test('群与订阅人隔离，跳过本人、机器人及命令；只按字面匹配', t => {
  const {cmd, match, store, open} = fixture(t);
  assert.match(cmd('帮我蹲一句 .* 30分钟'), /已设置/);
  assert.match(cmd('帮我蹲一句 .* 1小时', '103'), /已设置/);
  assert.deepEqual(match('开黑'), []);
  assert.deepEqual(match('.*', '102', '202'), []);
  assert.deepEqual(match('.*', '102', '201', {isBot:true}), []);
  assert.deepEqual(match('.*', '102', '201', {isCommand:true}), []);
  assert.deepEqual(match('/其他 .*'), []);
  assert.deepEqual(match('帮我蹲一句 .* 30分钟'), []);
  assert.deepEqual(match('.*', '101').map(r => r.userId), ['103']);
  const [first, second] = match('发个 .*');
  assert.equal(store.claim(first), true);
  assert.equal(store.claim({...first}), false);
  assert.deepEqual(match('.*').map(r => r.id), [second.id]);
  store.finish(first, false);
  assert.equal(store.claim(first), true);
  store.finish(first, true);
  assert.deepEqual(open().match({groupId:'201',userId:'102',text:'.*'}).map(r => r.id), [second.id]);
});

test('列表和取消只作用于本群本人，取消、续期与发送可以交错', t => {
  const {cmd, match, store} = fixture(t);
  const add = cmd('帮我蹲一句 开黑 30分钟');
  const id = /#([a-f0-9]{8})/.exec(add)[1];
  assert.match(cmd('我的提醒'), new RegExp(id));
  assert.match(cmd('我的提醒', '102'), /没有/);
  assert.match(cmd('取消提醒 '+id, '101','202'), /没有/);
  assert.match(cmd('取消提醒 '+id, '102'), /没有/);
  const [pending] = match('开黑');
  assert.ok(store.claim(pending));
  assert.match(cmd('帮我蹲一句 开黑 2小时'), /已更新/);
  store.finish(pending, true);
  assert.equal(match('开黑').length, 1);
  assert.match(cmd('取消提醒 #' + id), /已取消/);
  assert.deepEqual(match('开黑'), []);
});

test('每人限额、期限校验，普通聊天不视为命令', t => {
  const {cmd} = fixture(t);
  assert.equal(cmd('有人说周末有雨'), null);
  assert.match(cmd('帮我蹲一句 雨 8天'), /请填写/);
  assert.match(cmd('帮我蹲一句 雨 26:00前'), /请填写/);
  for (let i = 1; i <= 5; i++) assert.match(cmd('帮我蹲一句 雨'+i+' 30分钟'), /已设置/);
  assert.match(cmd('帮我蹲一句 雨6 30分钟'), /上限/);
  assert.match(cmd('帮我蹲一句 雨6 30分钟', '101','202'), /已设置/);
});

test('同群 50 条总限额与其他群隔离，过期自动腾出位置', t => {
  const {cmd, advance} = fixture(t);
  for (let i = 0; i < 50; i++) assert.match(cmd('帮我蹲一句 组队 1分钟', String(1500+i)), /已设置/);
  assert.match(cmd('帮我蹲一句 组队 1分钟'), /上限/);
  assert.match(cmd('帮我蹲一句 组队 1分钟', '101', '202'), /已设置/);
  advance(60_000);
  assert.match(cmd('帮我蹲一句 组队 1分钟'), /已设置/);
});

test('落盘失败保留原有提醒，重启拒绝覆盖损坏的文件', t => {
  const {cmd, store, match, file, open} = fixture(t);
  cmd('帮我蹲一句 “game on” 2小时');
  const [candidate] = match('game on!');
  assert.ok(store.claim(candidate));
  const original = fs.readFileSync(file, 'utf8');
  store.file = path.join(file, 'bad-target');
  assert.throws(() => store.finish(candidate, true));
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  store.file = file;
  store.finish(candidate, true);
  assert.deepEqual(match('game on!'), []);
  fs.writeFileSync(file, '{');
  assert.throws(open);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
