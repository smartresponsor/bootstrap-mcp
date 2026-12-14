import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExecutionPool, executionScope } from '../execution-pool.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixture(t, concurrency = 2, queueLimit = 2) {
  const root = mkdtempSync(path.join(tmpdir(), 'bootstrap-pool-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = ['a', 'b', 'c', 'd'].map(name => path.join(root, name));
  for (const dir of dirs) mkdirSync(dir);
  const pool = new ExecutionPool({ concurrency, queueLimit });
  const run = (i, command, timeoutMs = 3000, signal) => pool.run({
    exe: '/usr/bin/bash', argv: ['-c', command], directory: dirs[i],
    scope: dirs[i], timeoutMs, env: { PATH: '/usr/bin:/bin' }
  }, signal);
  return { root, dirs, run };
}
function live(pid) {
  try { return !/^\d+ \(.*\) Z /.test(readFileSync('/proc/' + pid + '/stat', 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function gone(pid) {
  for (let i = 0; i < 40 && live(pid); i++) await wait(25);
  assert.equal(live(pid), false, 'descendant must not remain running: ' + pid);
}
test('independent scopes execute concurrently, same scope waits in FIFO order', async t => {
  const { run } = fixture(t);
  const a = run(0, 'sleep .4; printf A');
  const b = run(0, 'printf B');
  const c = run(1, 'printf C');
  const cr = await c;
  assert.equal(cr.stdout, 'C');
  assert.ok(cr.elapsedMs < 350);
  const [ar, br] = await Promise.all([a, b]);
  assert.equal(ar.stdout, 'A');
  assert.equal(br.stdout, 'B');
  assert.ok(br.queueMs >= 350);
  assert.notEqual(ar.executionId, br.executionId);
});
test('bounded queue rejects saturation and expires queued requests without execution', async t => {
  const { run } = fixture(t, 1, 1);
  const first = run(0, 'sleep 1.4; :');
  const queued = run(1, 'printf MUST_NOT_RUN', 1000);
  const rejected = await run(2, 'printf MUST_NOT_RUN');
  assert.equal(rejected.status, 'QUEUE_FULL');
  assert.equal(rejected.retryable, true);
  const expired = await queued;
  assert.equal(expired.status, 'QUEUE_TIMEOUT');
  assert.equal(expired.stdout, '');
  assert.equal((await first).status, 'SUCCEEDED');
  assert.equal((await run(2, 'printf OK')).stdout, 'OK');
});
test('deadline kills child process group and releases scope with nonzero semantics', async t => {
  const { run } = fixture(t, 1);
  const result = await run(0, 'sleep 30 & p=$!; printf "%s" "$p"; wait', 1000);
  assert.equal(result.status, 'TIMEOUT');
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.signal, 'SIGKILL');
  await gone(Number(result.stdout));
  assert.equal((await run(0, 'printf OK')).stdout, 'OK');
});
test('normal exit cleans background descendants holding pipes', async t => {
  const { run } = fixture(t);
  const result = await run(0, 'sleep 30 & printf "%s" "$!"');
  assert.equal(result.status, 'SUCCEEDED');
  await gone(Number(result.stdout));
});
test('active and queued cancellations release capacity without executing cancelled queue item', async t => {
  const { run } = fixture(t, 1);
  const active = new AbortController();
  const queued = new AbortController();
  const a = run(0, 'sleep 30 & printf "%s" "$!"; wait', 3000, active.signal);
  const b = run(1, 'printf MUST_NOT_RUN', 3000, queued.signal);
  queued.abort();
  assert.equal((await b).status, 'CANCELLED');
  await wait(150);
  active.abort();
  const result = await a;
  assert.equal(result.status, 'CANCELLED');
  await gone(Number(result.stdout));
  assert.equal((await run(1, 'printf OK')).stdout, 'OK');
});
test('output cap terminates producer and allows next job', async t => {
  const { run } = fixture(t);
  const result = await run(0, 'yes x');
  assert.equal(result.status, 'OUTPUT_LIMIT');
  assert.equal(Buffer.byteLength(result.stdout), 65536);
  assert.equal(result.truncated.stdout, true);
  assert.equal((await run(0, 'exit 7')).exitCode, 7);
});
test('nested paths within same repository share scope', t => {
  const { root, dirs } = fixture(t);
  mkdirSync(path.join(dirs[0], '.git'));
  const nested = path.join(dirs[0], 'src');
  mkdirSync(nested);
  assert.equal(executionScope(root, nested), dirs[0]);
  assert.equal(executionScope(root, dirs[1]), dirs[1]);
});
