import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOrigin, readiness } from '../scripts/github-credential-readiness.mjs';

test('recognizes only credential-free GitHub origins', () => {
  assert.equal(classifyOrigin('https://github.com/org/repo.git'), 'HTTPS');
  assert.equal(classifyOrigin('git@github.com:org/repo.git'), 'SSH');
  assert.equal(classifyOrigin('ssh://git@github.com/org/repo.git'), 'SSH');
  for (const value of ['https://secret@github.com/org/repo.git', 'https://github.com.evil/org/repo', 'file:///tmp/repo', 'ext::command', 'https://github.com/org/repo?token=secret']) {
    assert.equal(classifyOrigin(value), 'UNSUPPORTED');
  }
});
test('offline evidence never runs authentication or reports qualification', () => {
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    return { ok: true, stdout: 'synthetic-secret' };
  };
  const result = readiness({ execute, env: { SSH_AUTH_SOCK: '/secret/agent', XDG_CONFIG_HOME: '/secret/config' } });
  assert.ok(calls.every(([command, action]) => command === 'git' && ['config', 'remote'].includes(action)));
  assert.equal(result.admission, 'NOT_QUALIFIED');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});
test('failed online read blocks and unsupported origin never invokes Git transport', () => {
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    return { ok: false, stdout: 'synthetic-secret' };
  };
  const result = readiness({ online: true, execute, env: {} });
  assert.equal(result.admission, 'BLOCKED');
  assert.equal(result.gitRead, 'NOT_RUN_UNSUPPORTED_ORIGIN');
  assert.ok(!calls.some(c => c.includes('ls-remote')));
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});
test('online read success cannot claim signing, push or full admission', () => {
  const execute = (_command, args) => ({
    ok: true,
    stdout: (args.includes('remote.origin.url') || args.includes('get-url')) ? 'https://github.com/org/repo.git' : 'synthetic-secret'
  });
  const result = readiness({ online: true, execute, env: {} });
  assert.equal(result.admission, 'READ_ONLY_PASS_NOT_QUALIFIED');
  assert.equal(result.signing, 'NOT_QUALIFIED');
  assert.equal(result.push, 'NOT_QUALIFIED');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('origin rewrite prevents online transport probe', () => {
  const calls = [];
  const execute = (command, args) => {
    calls.push([command, ...args]);
    return { ok: true, stdout: args.includes('get-url') ? 'https://github.com/other/repo' : 'https://github.com/org/repo' };
  };
  const result = readiness({ online: true, execute, env: {} });
  assert.equal(result.transport, 'UNSUPPORTED');
  assert.equal(result.admission, 'BLOCKED');
  assert.ok(!calls.some(c => c.includes('ls-remote')));
});
