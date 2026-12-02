// Safe audit suite: fixtures and mocks only, never production QQ/DSH.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const tests = [
  'test-audit-bridge.mjs', 'test-audit-protocol.mjs', 'test-audit-protocol-helpers.mjs',
  'test-audit-security.mjs', 'test-audit-security-mcp.mjs',
  'test-audit-setup.mjs', 'test-audit-setup-guards.mjs', 'test-audit-summary.mjs',
  'test-check-env.mjs', 'test-group-commands.mjs', 'test-group-watch.mjs', 'test-activity-schedule.mjs',
  // DSH 会话队列（inbox 投影）解析：0.2.0 把队列从 control baseline 的
  // `value.queues[<id>]` 挪进了 `value.projections[<id>].values.inbox`。
  // 认错形状的后果不是"少清几条"，而是**每一次退役会话都抛错**、旧任务继续跑，
  // 且只留下一行日志 —— 必须有登记期断言钉住（活 DSH 侧的实测见
  // scripts/test-dsh-session-retire.mjs）。
  'test-dsh-inbox-projection.mjs', 'test-offline-prompts.mjs',
  'test-md-to-plain.mjs', 'test-slang-learn.mjs', 'test-mux-reconnect.mjs', 'test-mux-handshake.mjs', 'test-event-readiness.mjs',
  'test-token-economy.mjs', 'test-qq-model-view.mjs', 'test-qq-preset-contract.mjs', 'test-speaker-identity.mjs', 'test-conversation-coherence.mjs', 'test-member-memory.mjs', 'test-message-relations.mjs',
  'test-reply-wait.mjs', 'test-provider-error-recovery.mjs', 'test-preset-prompt.mjs', 'test-role-card.mjs',
  // NapCat 适配与状态管理指令：仅使用模拟网关，不运行真实发送脚本。
  'test-napcat-stickers.mjs', 'test-service-health.mjs', 'test-server-status.mjs',
  'test-social-economy.mjs', 'test-direct-only.mjs', 'test-onebot-http.mjs', 'test-token-routes.mjs', 'test-agent-token-usage.mjs',
  // 体检修复回归：无令牌智能体调用面、send-burst 失败回滚、唤醒限频重试、
  // 定时器类暂存唤醒补发、collector 生命周期、ownerQQ 覆盖语义、预设名校验、
  // wake triggers 白名单、memory-update 边界、wait 租约归一化、md/黑话/表情/账本；
  // 本轮新增：/api/send/* 失败路径的作用域错误（R15）、reserved2 落库丢表情识别字段（R16）。
  'test-audit-regressions.mjs',
  // 图片/表情链路（动图/表情包字段、CDN 优先与 emoji_id 兜底）+ 联网搜索
  // （DSH 同一路 DeepSeek 搜索、Bing RSS 兜底、凭据优先级与端点安全；
  //  本轮新增：空结果 note 必须在写缓存之前生成，否则缓存命中丢掉提示）。
  'test-media-search.mjs',
  // GitHub issue 回归：#22 模式 user 层优先 / #11/#19 回合判忙租约 / #29 机器人身份注入。
  'test-issue-regressions.mjs',
  // 二代「会话初始提示词」：只在首次唤醒注入、管理面隔离、损坏文件只读降级、
  // 以及控制台「立即唤醒」不得顶掉首次 bootstrap（否则初始提示词永远发不出去）。
  'test-v2-initial-prompt.mjs',
  // 令牌账本 / 价目表 与 体检修复回归（纯函数，无外部依赖）
  'test-token-usage.mjs', 'test-chat-context-budget.mjs', 'test-token-replay-identity.mjs', 'test-hardening.mjs',
  'test-spend-guard.mjs', 'test-operations-ledger.mjs', 'test-operations-bridge.mjs',
  // 语音发送（纯函数 + 端点存在性；真发语音只在 --live 或 CLI 里做）
  'test-voice.mjs',
  'test-speech-input.mjs', 'test-speech-output.mjs', 'test-speech-bridge.mjs',
  'test-speech-siliconflow.mjs', 'test-speech-provider-admin.mjs', 'test-speech-provider-routes.mjs',
  'test-speech-quality.mjs', 'test-speech-quality-audio.mjs',
  'test-gateway-account-setup.mjs', 'test-gateway-health-exit.mjs',
  'test-gateway-recovery.mjs',
  'test-gateway-recovery-status.mjs',
  'test-dashboard.mjs', 'test-dashboard-routes.mjs', 'test-dashboard-client.mjs', 'test-message-diagnostics.mjs',
  // 管理配置拆分：独立接口与真实 HTTP 权限/持久化/模型热更新回归。
  'test-management-module.mjs', 'test-management-routes.mjs',
  'test-napcat-offline-diagnostics.mjs',
  // 音量：参数校验 + 真的调用 ffmpeg 调音量 + 自算 RMS 验证增益
  'test-voice-volume.mjs',
  // 边界：并发/异常输入/上传限额/越权（纯函数段 + 可选的 live 段）
  'test-voice-edge.mjs',
  // 语音图形界面（参数解析/鉴权/路径穿越/文件名净化；live 段需普通终端）
  'test-voice-gui.mjs',
  // 控制台静态契约（跑不了 Playwright 的环境下的替代回归）
  'test-console-static.mjs',
  // 语音系统整体结构检查（入口/依赖/端点/开关/文档一致性）
  'test-voice-system.mjs',
  // SnowLuma 账号/token 自发现（换 QQ 账号后 token 会变，写死的工具会 401）
  'test-snowluma-conn.mjs',
  // 启动器与编码（乱码根因：.cmd 里的非 ASCII 会被 cmd 按 ANSI 解码）
  'test-encoding.mjs',
  // 控制台乱码机制（UTF-8 字节被按 GBK 解码）+ chcp 修复
  'test-console-encoding.mjs',
  // 🔴 铁律 L7（仿真会话不得拥有本地执行能力）：注册期断言——
  //    preset 挂了守卫、守卫的 restrict 名单覆盖全部已知本地工具、且执行期一律拒绝。
  //    这是唯一挡住"绕过桥接直连 OneBot HTTP"的东西（见 QSH_PLAN.md §0.1/§5.2），
  //    所以必须在每次回归里跑，而不是一次性验收。
  'test-preset-local-tools.mjs',
  // qq-mode-console 的 settings 契约：0.2.0 删除了 ctx.settings.register()，
  // 命名空间改为由 loader entry id + 导出的 Config 推导。断言三点前提都在，
  // 并且那条已删除的 API 不会被照旧注释加回来。
  'test-qq-mode-plugin.mjs',
  // SnowLuma 上游健康（被误诊成「qq-bridge 注入失败」的那个失败形态）：
  //   · good 必须取自心跳 status.good / get_status —— 取自 get_login_info 会**静默失效**
  //     （SDK 不校验 data 载荷，good 会永远停在 null，整条权威信号变成死分支）；
  //   · 静默检测不得冒充 hook 检测（心跳是 SnowLuma 本地定时器无条件发的）；
  //   · 客户端库版本不得低于 bot_status 出现的版本。
  'test-snowluma-upstream-health.mjs',
];
export function skippedAuditLines(stdout) {
  return stdout.split(/\r?\n/).filter(line =>
    /^\s*ok \d+ .* # SKIP\b|^\s*⏭\s+跳过|^## .*（跳过：/.test(line));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const passed = [];
  const failed = [];
  const partial = [];
  for (const test of tests) {
    console.log(`\nRunning ${test}`);
    const result = spawnSync(process.execPath, ['--test-reporter=tap', path.join(root, 'scripts', test)], {
      cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, QQ_BRIDGE_TEST_LIVE: '0' },
    });
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
    if (result.status !== 0 || result.error) {
      failed.push(test);
      console.error(`FAILED ${test}: ${result.error?.message || `exit ${result.status}`}`);
      continue;
    }
    const skipped = skippedAuditLines(result.stdout ?? '');
    if (skipped.length) partial.push({ test, skipped });
    else passed.push(test);
  }
  console.log(`\n总审计（${tests.length} 个脚本）\n完整通过 ${passed.length}，失败 ${failed.length}，含跳过 ${partial.length}。`);
  for (const test of failed) console.log(`失败  ${test}`);
  for (const { test, skipped } of partial) {
    console.log(`含跳过  ${test}（${skipped.length} 项或组）`);
    for (const line of skipped) console.log(`  ${line.trim()}`);
  }
  process.exitCode = failed.length ? 1 : 0;
}
