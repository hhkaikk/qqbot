# 大肥鱼 QQ 群友

把 QQ 消息接入 DeepSeek Harness（DSH）agent：QQ 好友/群发来的消息变成 DSH 会话里的用户消息，agent 的回复（含提问、工具审批）发回 QQ。

基于 [qq-bridge](https://github.com/Derpyu520/qq-bridge) 的维护版，使用 DeepSeek Harness 与 OneBot/NapCat 接入 QQ。来源与版权见 [UPSTREAM.md](UPSTREAM.md)。当前版本 **v0.2.0-r4，适配 DSH 0.2.0-rc.2**（逐项实测：`npm run verify:adaptation`）。英文版见 [README.en.md](README.en.md)。

> ⚠️ 仓库只含脱敏源码，账号示例均为占位值。配置、API Key、QQ 登录态、聊天、记忆与音频数据不进入 Git。不要直接复用任何示例账号，也不要在公网暴露 QQ 登录面板。

## 快速开始（6 步）

运行需要 **DeepSeek Harness Web + OneBot v11 QQ 网关 + 本桥接**。下面以 SnowLuma 为例，使用 NapCat 时填写它的 OneBot HTTP 和 WebSocket 地址。

1. **确认 DSH 已运行**：浏览器能打开 `http://127.0.0.1:3080` 即可。
2. **装桥接并复制配置**（Node.js ≥ 22.13）：
   ```bash
   git clone https://github.com/hhkaikk/qqbot.git
   cd qqbot
   npm install
   copy config.example.json config.json   # Windows CMD；其他系统用 cp config.example.json config.json
   ```
3. **装 DSH 端（preset + MCP），然后重启 DSH**——这步最容易漏：
   ```bash
   node scripts/setup-dsh.mjs
   ```
   装两个聊天 preset（`qq-chat` / `qq-chat-v2`）并挂载 MCP。装完**必须重启 DSH**，否则桥接会拒绝建会话（有意的安全设计：绝不回退到带 bash/文件工具的默认 preset）。详见 [docs/guides/DSH_SETUP.md](docs/guides/DSH_SETUP.md)。
4. **启动 SnowLuma**：从官方渠道下载解压，双击 `launcher.bat`，在 WebUI 里扫码登录 QQ，并开启 OneBot **WebSocket 服务端**（默认 `3001`）和 **HTTP API**（默认 `3000`），记下端口和 accessToken。桥接**只探测、不部署、不启动** SnowLuma。
5. **填 `config.json`**：`snowluma.wsUrl` / `snowluma.httpUrl` / `accessToken`，以及 `allow.private` / `allow.groups`（填你自己的 QQ 号/群号）。空白名单 + `allowAllWhenEmpty: false` 时桥接不响应任何消息，这是刻意的 fail-closed 默认值。`wsUrl` 是 WS 端口，`httpUrl` 是 HTTP 端口，不要填成同一个，否则报 HTTP 426。
6. **启动桥接**：
   ```bash
   npm run check      # 检查 DSH RPC、OneBot HTTP 鉴权及 QQ 在线状态、WebSocket 握手
   npm start          # 前台运行；Windows 守护模式（崩溃自动重启）用 start.bat
   ```
   自检通过后启动桥接，再从 QQ 发一条消息核对收发。控制台在 `http://127.0.0.1:3100`。默认生成的访问令牌保存在本机 `state/console-token`。

## 架构

```
QQ 消息 ──► SnowLuma（OneBot v11 WS）──► 本桥接进程 ──► DSH Web API (127.0.0.1:3080/api)
                                                ▲                      │
                                                └── agent 回复/提问/审批 ┘
```

- **QQ 侧**：`@snowluma/sdk` 的 `SnowLumaWebSocketClient`（OneBot v11 WebSocket，自动重连）。
- **DSH 侧**：Cookie 鉴权（`~/.dsh` 持久化签名密钥离线铸造，DSH 0.1.7 起启动 token 只在内存里）、斜杠 RPC、`/api/remote.mux` 事件流；每个 QQ 会话对应一个独立 DSH 会话，归组到「QQ 聊天」工作区，映射存 `state/sessions.json`。
- **Agent 自主收发**：DSH 的 MCP 客户端挂三个 MCP server——`snowluma`（QQ 动作安全子集，发送强制白名单）、`snowluma-host`（只有只读的 `snowluma_status`）、`web-search-safe`（只读搜索/抓取，带 SSRF 防护；搜索优先复用 DSH 的 DeepSeek 搜索，Bing 仅兜底）。

## 核心功能

- **网页工作台**（`http://127.0.0.1:3100`）：运行总览、会话与审批、人格与角色、二代/一代仿真、黑话词库、令牌与花费、访问与安全、调试与运维、工具参考；浅色/深色双主题。
- **四种运行模式**：`chat`（白名单安全聊天）、`closed-agent`（仅 owner 私聊，可在 QQ 上操控 DSH）、`reserved`（一代仿真群友）、`reserved2`（二代仿真，AI 自主看消息、发言、等待、唤醒/潜水，默认模式）。
- **成员记忆与引用识别**：群聊引用解析成「被引用人 + 原文」注入 DSH；图片/表情（含动图 GIF）走 QQ CDN 直链，`emoji_id` 兜底；IPv4 优先 + 逐地址故障切换。
- **Token 账本**：实时 token 消耗与折算金额，可下钻到每个群/好友/每一轮对话，按高峰/空闲时段计价。详见 [docs/guides/TOKEN_USAGE_CONSOLE.md](docs/guides/TOKEN_USAGE_CONSOLE.md)。
- **QQ 指令**：在群里发 `@大肥鱼 功能` 查看清单。二代仿真模式支持 `刚才定了啥`、`帮我蹲一句 开黑 30分钟` 和 `记忆出处 关键词`。网页工作台可展开记忆原话和消息处理原因。
- **语音与交互**：可开启收到的 QQ 语音转写和语音回复，语音合成可用 Edge TTS 或硅基流动。支持 DSH 提问、审批、斜杠命令与 `/reset`。

## 常见问题

**连上了但收不到消息？**
先看控制台「运行总览」的 `SnowLuma 上游` 卡片。SnowLuma 的 `[Hook]` 会退化：进程和 WebSocket 都活着、心跳 `status.good` 翻 `false`，但收不到 QQ 数据。排查顺序：控制台卡片 → SnowLuma 的 `logs/snowluma-*.log` 里的 `[Hook]` 行 → 再考虑升级 SnowLuma。升级不会换原生组件，修不了 hook 挂不上的问题。

**HTTP token 与 WS token 是两个不同的值**
SnowLuma 同一账号的 HTTP token（3000 端口）与 WebSocket token（3001 端口）并不相同，`snowluma.accessToken` 里通常只能存一个（HTTP 那个）。所以桥接每次启动首次 WS 连接几乎必然失败一次（`code=1006`），随后自愈重新发现 WS token、重连成功——**这条序列是正常的，不是故障**。一直连不上时，先确认 `snowluma.homeDir` 指向真正的 SnowLuma 安装目录，否则自愈无从下手。

**端点自愈会覆盖我写的 `wsUrl`？**
会的。换 QQ 账号后端口与 token 都会变，桥接连不上时会重新发现端点并**写回 `config.json`**。想跑第二个实例或指向另一份 SnowLuma 安装时，设 `"snowluma": { "followDiscoveredEndpoint": false }`，之后只自愈 token，绝不动 URL。

**DSH 版本对不上？**
本仓库适配 **DSH 0.2.0-rc.2**。更早的 DSH 请用上游对应 tag：DSH 0.1.1-rc.2 及更早用 `v0.1.0`，0.1.5-rc.1 用 `v0.1.5`，0.1.7-rc.2 用 `v0.1.7`。SnowLuma 运行时 **1.14.20 已实测**（1.14.9 亦兼容）；`bot_status` 只有 1.14.20 有，老版本优雅降级。改动明细见 [docs/guides/DSH_020_ADAPTATION.md](docs/guides/DSH_020_ADAPTATION.md)。

## 测试

```bash
npm run check        # 环境自检：Node 版本、config.json、DSH、SnowLuma WS/HTTP、state/mode.json
npm run test:audit   # 离线回归（临时目录 + 模拟服务，不读真实配置、不发 QQ 消息）
npm run self-test    # 验证 DSH 侧链路（建独立测试会话，不影响现有会话）
```

真实模型/QQ 测试是单独的显式脚本，可能产生费用或发送消息，不纳入离线入口。

## 文档与合规

- 文档索引：[docs/README.md](docs/README.md)；目录与脚本约定：[docs/FOLDER_MAP.md](docs/FOLDER_MAP.md)
- 权限边界与安全承诺：[RULES.md](RULES.md)；来源：[UPSTREAM.md](UPSTREAM.md)
- 许可证：本项目代码为 MIT，见 [LICENSE](LICENSE)；第三方组件与合规边界（SnowLuma 许可、数据出机清单等）见 [LICENSE-NOTES.md](LICENSE-NOTES.md)——MIT 许可**不覆盖** SnowLuma 等第三方组件，使用前请自行阅读并遵守其许可。SnowLuma 与腾讯/QQ 无隶属关系，仅供学习与技术研究。

## 已知限制

- Agent 回复在回合结束时一次性发送（不做流式转发）；超长回复按句读/URL 边界分段。
- 语音转写和文字合成语音需按部署启用。视频目前只显示占位文本。
- `@snowluma/sdk` 的 npm 发布版存在 ESM 扩展名 bug，本仓库通过 postinstall 补丁修复（见 `scripts/patch-snowluma-sdk.mjs`）。
