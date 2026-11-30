#!/usr/bin/env node
// check-env.mjs — 一键自检：启动桥接之前，先确认三件套都就绪。
//
// 只检查、不改任何配置、不启动任何服务、不发任何消息。
// 用法（Windows / macOS / Linux 通用，Node >= 22.13）：
//   node scripts/check-env.mjs
//   npm run check
//
// 退出码：全部必查项通过为 0，任一必查项失败为 1。
// 带 [WARN] 的是提醒项（不通过也能启动，但可能影响功能），不影响退出码。

import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 3000;

const results = []; // { name, ok, warn, detail, fix }

function report(name, ok, detail, fix = "", warn = false) {
  results.push({ name, ok, detail, fix, warn });
  const tag = ok ? "[ OK ]" : warn ? "[WARN]" : "[FAIL]";
  console.log(`${tag} ${name}: ${detail}`);
  if (!ok && fix) console.log(`       -> ${fix}`);
}

function parseVersion(v) {
  return v.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
}

function versionGte(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return true;
}

function readConfig() {
  const path = join(ROOT, "config.json");
  if (!existsSync(path)) return { exists: false, config: null };
  try {
    return { exists: true, config: JSON.parse(readFileSync(path, "utf-8")) };
  } catch (err) {
    return { exists: true, config: null, parseError: String(err.message || err) };
  }
}

function httpReachable(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: TIMEOUT_MS }, (res) => {
      // 任何 HTTP 响应（包括 404 / 405）都说明服务在监听；只认“通不通”，不认状态码。
      res.resume();
      resolve({ ok: true, detail: `HTTP ${res.statusCode}` });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => resolve({ ok: false, detail: err.code || err.message }));
  });
}

function wsReachable(wsUrl) {
  // 不依赖 ws 包：先做 TCP 连接，再发一个 WebSocket 握手，收到 101 即确认是 WS 服务。
  // 只通 TCP 但握手不是 101 时记为 WARN（端口有人监听，但可能不是 OneBot WS）。
  return new Promise((resolve) => {
    const u = new URL(wsUrl);
    const port = Number(u.port || 80);
    const host = u.hostname || "127.0.0.1";
    const socket = net.connect({ host, port, timeout: TIMEOUT_MS });
    let settled = false;
    const done = (r) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(r);
      }
    };
    socket.on("timeout", () => done({ ok: false, detail: "timeout" }));
    socket.on("error", (err) => done({ ok: false, detail: err.code || err.message }));
    socket.on("connect", () => {
      const key = Buffer.from("qqbot-check-env-1234").toString("base64");
      socket.write(
        `GET ${u.pathname || "/"} HTTP/1.1\r\nHost: ${host}:${port}\r\n` +
          "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    socket.on("data", (chunk) => {
      const head = chunk.toString("utf-8", 0, 200);
      if (head.startsWith("HTTP/1.1 101") || head.startsWith("HTTP/1.0 101")) {
        done({ ok: true, detail: "WebSocket 握手 101" });
      } else {
        done({ ok: true, warn: true, detail: `TCP 通，但握手返回 ${head.split("\r\n")[0]}` });
      }
    });
  });
}

async function main() {
  console.log("qqbot 环境自检（只检查，不改配置、不启动服务）");
  console.log(`仓库目录：${ROOT}\n`);

  // 1. Node 版本
  const nodeOk = versionGte(parseVersion(process.version), [22, 13, 0]);
  report(
    "Node.js >= 22.13",
    nodeOk,
    `当前 ${process.version}`,
    "请升级 Node.js 到 22.13 或更高版本（https://nodejs.org/）。",
  );

  // 2. config.json
  const { exists, config, parseError } = readConfig();
  if (!exists) {
    report(
      "config.json 存在",
      false,
      "未找到 config.json",
      "先复制模板：Windows 用 copy config.example.json config.json，其他系统用 cp config.example.json config.json，然后按 README 填白名单和地址。",
    );
  } else if (!config) {
    report(
      "config.json 可解析",
      false,
      `config.json 不是合法 JSON：${parseError}`,
      "检查 config.json 的括号/逗号，或从 config.example.json 重新复制一份再改。",
    );
  } else {
    report("config.json 存在且可解析", true, "已读取 config.json");
    const allowPrivate = config.allow?.private?.length || 0;
    const allowGroups = config.allow?.groups?.length || 0;
    if (!config.allowAllWhenEmpty && allowPrivate === 0 && allowGroups === 0) {
      report(
        "白名单已填",
        false,
        "allow.private / allow.groups 均为空，且 allowAllWhenEmpty 为 false，桥接不会响应任何消息",
        "把你自己的 QQ 号填进 allow.private、群号填进 allow.groups（config.json 里改，改完重启桥接）。",
        true,
      );
    } else {
      report("白名单已填", true, `私聊 ${allowPrivate} 个，群 ${allowGroups} 个`);
    }
  }

  const dshUrl = config?.dsh?.baseUrl || "http://127.0.0.1:3080";
  const wsUrl = config?.snowluma?.wsUrl || "ws://127.0.0.1:3001";
  const httpUrl = config?.snowluma?.httpUrl || "http://127.0.0.1:3000";

  // 3. DSH
  const dsh = await httpReachable(dshUrl);
  report(
    `DSH 可达 (${dshUrl})`,
    dsh.ok,
    dsh.ok ? dsh.detail : `连不上：${dsh.detail}`,
    "先启动 DeepSeek Harness Web，确认浏览器能打开 http://127.0.0.1:3080；若改了端口，以 config.json 的 dsh.baseUrl 为准。",
  );

  // 4. SnowLuma HTTP API
  const snowlumaHttp = await httpReachable(httpUrl);
  report(
    `SnowLuma HTTP API 可达 (${httpUrl})`,
    snowlumaHttp.ok,
    snowlumaHttp.ok ? snowlumaHttp.detail : `连不上：${snowlumaHttp.detail}`,
    "先启动 SnowLuma 并在 WebUI 里开启 OneBot HTTP API（默认 3000 端口）；注意 httpUrl 是 HTTP 端口，不要填成 WS 端口，否则会报 HTTP 426。",
  );

  // 5. SnowLuma WebSocket
  const snowlumaWs = await wsReachable(wsUrl);
  report(
    `SnowLuma WebSocket 可达 (${wsUrl})`,
    snowlumaWs.ok,
    snowlumaWs.ok ? snowlumaWs.detail : `连不上：${snowlumaWs.detail}`,
    "先启动 SnowLuma 并在 WebUI 里开启 OneBot WebSocket 服务端（默认 3001 端口）；首次连接失败一次（code=1006）后自愈重连是正常的，见 README 常见问题。",
    snowlumaWs.warn === true,
  );

  // 6. state/mode.json（DSH 端安装的兜底文件）
  const modePath = join(ROOT, "state", "mode.json");
  if (existsSync(modePath)) {
    try {
      const mode = JSON.parse(readFileSync(modePath, "utf-8"));
      report("state/mode.json 存在", true, `已读取，mode=${mode.mode || mode.current || "（未注明）"}`);
    } catch {
      report("state/mode.json 存在", true, "文件存在但解析失败，桥接启动时会按默认值处理");
    }
  } else {
    report(
      "state/mode.json 存在",
      false,
      "未找到 state/mode.json（可能是还没跑过 DSH 端安装）",
      "运行 node scripts/setup-dsh.mjs 安装 qq-chat / qq-chat-v2 preset 并挂载 MCP，然后重启 DSH；漏了这步 QQ 上会毫无反应。",
      true,
    );
  }

  // 7. DSH 端安装脚本存在
  report(
    "scripts/setup-dsh.mjs 存在",
    existsSync(join(ROOT, "scripts", "setup-dsh.mjs")),
    existsSync(join(ROOT, "scripts", "setup-dsh.mjs")) ? "已找到" : "未找到",
    "请确认在仓库根目录运行本脚本（git pull 后文件缺失请重新拉取）。",
  );

  const failed = results.filter((r) => !r.ok && !r.warn);
  const warned = results.filter((r) => r.warn);
  console.log("");
  if (failed.length === 0) {
    console.log(
      `自检通过：${results.filter((r) => r.ok).length}/${results.length} 项通过` +
        (warned.length ? `，${warned.length} 项提醒（见上 [WARN]，不影响启动）` : "") +
        "，可以启动桥接：npm start",
    );
    process.exitCode = 0;
  } else {
    console.log(
      `自检未通过：${failed.length} 项失败，${warned.length} 项提醒。` +
        "按上面每项的 -> 提示修好后再运行 npm run check，全部通过再 npm start。",
    );
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[FAIL] 自检脚本异常：${err.message}`);
  process.exit(1);
});
