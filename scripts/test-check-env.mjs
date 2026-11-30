import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runNode = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const marker = 'fixture-secret-not-for-output';

test('自检验证真实协议，且失败日志省略地址、响应正文和令牌', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qqbot-check-'));
  const seen = { nonces: [] };
  let failHttp = false, failDsh = false, failUpgrade = false, wrongAccount = false;
  const server = createServer(async (req, res) => {
    if (req.url === '/api/settings/describe' && !failDsh) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const { rpcId } = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: {} } }));
    } else if (req.url?.startsWith('/get_')) {
      if (failHttp || req.headers.authorization !== 'Bearer ' + marker) {
        res.writeHead(401).end(marker);
      } else {
        const data = req.url === '/get_status' ? { online: true, good: true } : { user_id: wrongAccount ? 10002 : 10001 };
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data }));
      }
    } else {
      res.end('<html>Login ' + marker + '</html>');
    }
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const nonce = Buffer.from(key ?? '', 'base64');
    seen.nonces.push(nonce);
    if (failUpgrade || nonce.length !== 16 || req.url !== '/bot/ws?access_token=' + marker) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.once('data', () => socket.end(Buffer.from([0x88, 0x02, 0x03, 0xe8])));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    for (const folder of ['scripts', 'src', 'state', 'dsh-home']) await fs.mkdir(path.join(dir, folder));
    await fs.symlink(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
    for (const file of ['scripts/check-env.mjs', 'scripts/setup-dsh.mjs', 'src/dsh-client.js', 'src/onebot-http.js', 'src/snowluma-conn.js']) {
      await fs.copyFile(path.join(root, file), path.join(dir, file));
    }
    const config = path.join(dir, 'config.json');
    const base = '127.0.0.1:' + server.address().port;
    await fs.writeFile(config, '\uFEFF' + JSON.stringify({
      allow: { private: [10001] },
      dsh: { baseUrl: 'http://' + base },
      snowluma: { accountId: '10001', httpUrl: 'http://' + base, wsUrl: 'ws://' + base + '/bot/ws?access_token=' + marker, accessToken: marker },
    }));
    await fs.writeFile(path.join(dir, 'state/mode.json'), '{}');
    const env = { ...process.env, DSH_HOME: path.join(dir, 'dsh-home'), DSH_LAUNCH_TOKEN: '', SNOWLUMA_HOME: '' };
    async function run(expected) {
      const result = await runNode(process.execPath, [path.join(dir, 'scripts/check-env.mjs')], { env, timeout: 12000 })
        .then(value => ({ code: 0, ...value }), error => error);
      assert.equal(result.code, expected, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker + '|127\\.0\\.0\\.1'));
      return result.stdout;
    }

    const good = await run(0);
    assert.match(good, /\[OK\] DSH.*RPC/);
    assert.match(good, /\[OK\] OneBot HTTP.*QQ 已确认在线/);
    assert.match(good, /\[OK\] OneBot WebSocket.*握手/);
    wrongAccount = true;
    assert.match(await run(1), /QQ 与配置一致/);
    wrongAccount = false;
    failDsh = failHttp = failUpgrade = true;
    const bad = await run(1);
    assert.match(bad, /\[FAIL\] DSH/);
    assert.match(bad, /\[FAIL\] OneBot HTTP.*401/);
    assert.match(bad, /\[FAIL\] OneBot WebSocket/);
    assert.ok(seen.nonces.every(nonce => nonce.length === 16));
    assert.equal(new Set(seen.nonces.map(nonce => nonce.toString('hex'))).size, 3);
    await fs.writeFile(config, '{"fixture":' + marker);
    assert.match(await run(1), /不是合法的 JSON 对象/);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
