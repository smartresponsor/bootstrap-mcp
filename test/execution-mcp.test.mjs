import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('MCP concurrency and recovery through real tool transport', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'bootstrap-mcp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['a', 'b']) mkdirSync(path.join(root, dir));
  const client = new Client({ name: 'execution-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../native-server.mjs', import.meta.url)), '--stdio'],
    env: { AEQH_WORKSPACE: root, AEQH_MAX_CONCURRENCY: '2', AEQH_MAX_QUEUE: '2' }
  });
  await client.connect(transport);
  const run = async (cwd, command, timeoutMs = 3000) => {
    const r = await client.callTool({ name: 'execution', arguments: { interpreter: 'bash', cwd, command, timeoutMs } });
    return JSON.parse(r.content[0].text);
  };
  try {
    const first = run('a', 'sleep 3; :', 1000);
    await new Promise(resolve => setTimeout(resolve, 100));
    const same = run('a', 'printf same');
    const other = await run('b', 'printf other');
    assert.equal(other.stdout, 'other');
    assert.equal((await first).status, 'TIMEOUT');
    const queued = await same;
    assert.equal(queued.stdout, 'same');
    assert.ok(queued.queueMs >= 500);
    assert.equal((await run('a', 'printf recovered')).stdout, 'recovered');
  } finally { await client.close(); }
});

test('HTTP sessions share the bounded pool and disconnect cancels running work', async t => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('node:net');
  const { writeFileSync, existsSync } = await import('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'bootstrap-http-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['a', 'b']) mkdirSync(path.join(root, dir));
  const token = 'a'.repeat(64);
  writeFileSync(path.join(root, 'bootstrap-token'), token);
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../native-server.mjs', import.meta.url)), '--http'], {
    env: { PATH: '/usr/bin:/bin', AEQH_WORKSPACE: root, CREDENTIALS_DIRECTORY: root,
      AEQH_PORT: String(port), AEQH_MAX_CONCURRENCY: '2', AEQH_MAX_QUEUE: '2' },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  const closed = new Promise(resolve => server.once('close', resolve));
  t.after(async () => { server.kill('SIGKILL'); await closed; });
  const url = 'http://127.0.0.1:' + port + '/mcp';
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json',
    accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26' };
  let id = 0;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const run = async (cwd, command, timeoutMs = 3000, signal) => {
    const r = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify({
      jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'execution',
        arguments: { interpreter: 'bash', cwd, command, timeoutMs } }
    }) });
    assert.equal(r.status, 200);
    const body = await r.json();
    return JSON.parse(body.result.content[0].text);
  };
  let ready = false;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(url); ready = r.status === 401; if (ready) break; } catch {}
    await delay(40);
  }
  assert.ok(ready);
  for (const cwd of [undefined, '', '   ']) {
    const result = await run(cwd, 'touch rejected-cwd');
    assert.equal(result.status, 'CWD_REQUIRED');
    assert.equal(existsSync(path.join(root, 'rejected-cwd')), false);
  }
  const broad = run('.', 'touch root-started; sleep 0.6');
  for (let i = 0; i < 50 && !existsSync(path.join(root, 'root-started')); i++) await delay(20);
  assert.ok(existsSync(path.join(root, 'root-started')));
  const behindRoot = run('b', 'printf behind-root');
  assert.equal((await broad).status, 'SUCCEEDED');
  const afterRoot = await behindRoot;
  assert.equal(afterRoot.stdout, 'behind-root');
  assert.ok(afterRoot.queueMs >= 250, 'explicit root scope must retain exclusivity');

  const abort = new AbortController();
  const first = run('a', 'touch started; sleep 2; touch unexpected', 3000, abort.signal);
  const aborted = assert.rejects(first, { name: 'AbortError' });
  for (let i = 0; i < 50 && !existsSync(path.join(root, 'a', 'started')); i++) await delay(20);
  assert.ok(existsSync(path.join(root, 'a', 'started')));
  const same = run('a', 'printf same');
  const other = await run('b', 'printf other');
  assert.equal(other.stdout, 'other');
  abort.abort();
  await aborted;
  const queued = await same;
  assert.equal(queued.stdout, 'same');
  assert.ok(queued.elapsedMs < 1500, 'disconnect should release scope before original sleep finishes');
  assert.equal(existsSync(path.join(root, 'a', 'unexpected')), false);
});
