import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skippedAuditLines } from './test-audit.mjs';

test('审计保留顶层和嵌套 TAP 跳过项及原因，忽略汇总和普通通过项', () => {
  const nested = '    ok 1 - 子检查 # SKIP 缺少外部依赖';
  const top = 'ok 2 - 另一项 # SKIP';
  const output = [
    'TAP version 13', nested, '    1..1', 'ok 1 - 父检查', top,
    'ok 3 - 正常处理 SKIP 标志', '# skipped 2',
  ].join('\r\n');
  assert.deepEqual(skippedAuditLines(output), [nested, top]);
});

test('审计仍识别旧脚本的跳过标记，说明文字不重复计数', () => {
  const marker = '  ⏭  跳过：文件缺失';
  const heading = '## 并发/端点（跳过：需要 GUI）';
  assert.deepEqual(skippedAuditLines([marker, '注意：这是跳过', heading].join('\n')), [marker, heading]);
  assert.deepEqual(skippedAuditLines('ok 1 - 全部通过\n# skipped 0'), []);
});
