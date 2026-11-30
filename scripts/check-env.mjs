#!/usr/bin/env node
// 启动前通过只读请求核对 DSH、OneBot HTTP 和 WebSocket。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeApiClient } from '../src/dsh-client.js';
import { createOneBotHttp } from '../src/onebot-http.js';
import { readOneBotTokens, snowLumaHomeCandidates } from '../src/snowluma-conn.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const timeoutMs = 3000;
const results = [];

function report(name, status, detail) {
  results.push(status);
  console.log(`[${status}] ${name}：${detail}`);
}

function readJson(file) {
  const value = JSON.parse(readFileSync(join(root, file), 'utf8').replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid JSON object');
  return value;
}

function endpoint(raw, fallback, protocols) {
  const url = new URL(raw || fallback);
  if (!protocols.includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('invalid endpoint');
  }
  return url;
}

async function checkDsh(config = {}) {
  try {
    const url = endpoint(config.baseUrl, 'http://127.0.0.1:3080', ['http:', 'https:']);
    if (url.search) throw new Error('invalid DSH endpoint');
    const api = new NodeApiClient(url.href, timeoutMs, {
      token: config.authToken,
      tokenExplicit: Boolean(config.authToken),
      header: config.authHeader,
      prefix: config.authPrefix,
      allowRemote: config.allowRemote === true,
    });
    const reply = await api.callUnary('settings.describe', {}, AbortSignal.timeout(timeoutMs));
    if (reply?.result?.ok !== true) throw new Error('invalid DSH response');
    report('DSH', 'OK', '只读 RPC settings.describe 返回成功');
  } catch {
    report('DSH', 'FAIL', '无法完成只读 RPC。请检查 DSH Web、dsh.baseUrl 和鉴权配置。');
  }
}

async function checkOneBot(config) {
  const gateway = config.snowluma ?? {};
  let userId = String(gateway.accountId ?? '');
  try {
    const url = endpoint(gateway.httpUrl, 'http://127.0.0.1:3000', ['http:', 'https:']);
    if (url.search) throw new Error('invalid OneBot HTTP endpoint');
    const call = createOneBotHttp({ ...gateway, httpUrl: url.href }, {
      timeoutMs,
      fetchImpl: (url, options) => fetch(url, { ...options, redirect: 'error' }),
    });
    const info = await call('get_status');
    if (info?.online !== true || info.good === false) {
      report('OneBot HTTP', 'FAIL', '已收到有效回执，但 QQ 未确认在线或网关接收异常。');
      return userId;
    }
    const login = await call('get_login_info');
    const actual = String(login?.user_id ?? '');
    if (!/^[1-9]\d*$/.test(actual) || (userId && userId !== actual)) {
      report('OneBot HTTP', 'FAIL', '未确认已登录的 QQ 与配置一致。');
      return userId;
    }
    userId = actual;
    report('OneBot HTTP', 'OK', '接口鉴权成功，QQ 已确认在线');
  } catch (error) {
    const status = error?.httpStatus;
    report('OneBot HTTP', 'FAIL', Number.isInteger(status)
      ? `请求返回 HTTP ${status}。请检查 HTTP 端口和访问令牌。`
      : '无法获得有效的 OneBot 回执。请检查 HTTP 端口、令牌和网关状态。');
  }
  return userId;
}

function waitForWebSocket(url) {
  return new Promise((resolve, reject) => {
    // Node 的 WebSocket 实现生成合规随机 Key，并校验升级回执。
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('timeout'));
    }, timeoutMs);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      socket.close();
      resolve();
    }, { once: true });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('upgrade failed'));
    }, { once: true });
    socket.addEventListener('close', () => {
      clearTimeout(timer);
      reject(new Error('closed'));
    }, { once: true });
  });
}

async function checkWebSocket(config, userId) {
  const gateway = config.snowluma ?? {};
  try {
    const url = endpoint(gateway.wsUrl, 'ws://127.0.0.1:3001', ['ws:', 'wss:']);
    if (!url.searchParams.has('access_token')) {
      const local = snowLumaHomeCandidates({ cfg: config })
        .flatMap(readOneBotTokens)
        .find(entry => userId && entry.uin === userId && entry.ws
          && entry.ws.host === url.hostname && entry.ws.port === Number(url.port || (url.protocol === 'wss:' ? 443 : 80)));
      const token = local?.ws?.token ?? gateway.accessToken;
      if (token) url.searchParams.set('access_token', token);
    }
    await waitForWebSocket(url.href);
    report('OneBot WebSocket', 'OK', '握手与升级回执验证成功');
  } catch {
    report('OneBot WebSocket', 'FAIL', '握手未通过。请检查 WS 地址、路径、TLS 和 WS 专用令牌。');
  }
}

async function main() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const supported = typeof WebSocket === 'function' && (major > 22 || (major === 22 && minor >= 13));
  report('Node.js', supported ? 'OK' : 'FAIL', `当前 ${process.version}，要求 22.13 或更高`);
  if (results.includes('FAIL')) { process.exitCode = 1; return; }

  let config;
  try {
    config = readJson('config.json');
    report('config.json', 'OK', '可读取');
  } catch (error) {
    report('config.json', 'FAIL', error?.code === 'ENOENT'
      ? '未找到，请复制 config.example.json 并按 README 填写。'
      : '读取失败或内容不是合法的 JSON 对象。');
  }

  if (config) {
    const allowed = [config.allow?.private, config.allow?.groups].some(ids => Array.isArray(ids) && ids.length > 0);
    report('消息白名单', allowed || config.allowAllWhenEmpty === true ? 'OK' : 'WARN',
      allowed ? '已填写' : config.allowAllWhenEmpty === true ? '显式允许空白名单接收' : '尚未填写，机器人不会响应普通来信。');
    await Promise.all([checkDsh(config.dsh), (async () => {
      const userId = await checkOneBot(config);
      await checkWebSocket(config, userId);
    })()]);
  }

  try {
    readJson('state/mode.json');
    report('state/mode.json', 'OK', '本地模式文件可读取');
  } catch {
    report('state/mode.json', 'WARN', '本地模式文件未就绪，首次部署请按 README 安装 DSH 端。');
  }
  const setupExists = existsSync(join(root, 'scripts', 'setup-dsh.mjs'));
  report('DSH 安装脚本', setupExists ? 'OK' : 'FAIL', setupExists ? '已找到' : '请检查是否完整拉取仓库。');

  const failed = results.filter(status => status === 'FAIL').length;
  console.log(failed
    ? `自检未通过（${failed} 项失败）。修复失败项后再试。`
    : '连接自检通过。QQ 实际收发仍需启动桥接后测试。');
  process.exitCode = failed ? 1 : 0;
}

main().catch(() => {
  console.error('[FAIL] 自检遇到意外错误。');
  process.exitCode = 1;
});
