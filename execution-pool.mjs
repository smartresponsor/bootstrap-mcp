import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const OUTPUT_LIMIT = 65536;
const CLEANUP_GRACE_MS = 500;
const overlap = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);

export function executionScope(root, directory) {
  for (let cursor = directory; cursor !== root; cursor = path.dirname(cursor)) {
    if (existsSync(path.join(cursor, '.git'))) return cursor;
  }
  return directory;
}

export function integerSetting(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min || Number(raw) > max) {
    throw Error('Invalid ' + name);
  }
  return Number(raw);
}

export class ExecutionPool {
  #active = new Set();
  #queue = [];
  constructor({ concurrency = 4, queueLimit = 16 } = {}) {
    this.concurrency = concurrency;
    this.queueLimit = queueLimit;
  }

  run(spec, signal) {
    return new Promise(resolve => {
      const job = { ...spec, signal, resolve, id: randomUUID(), admitted: performance.now() };
      job.deadline = job.admitted + spec.timeoutMs;
      if (signal?.aborted) return this.#finish(job, 'CANCELLED');
      const canStart = this.#canStart(job, this.#queue);
      if (!canStart && this.#queue.length >= this.queueLimit) {
        return this.#finish(job, 'QUEUE_FULL', { retryable: true, active: this.#active.size, queued: this.#queue.length });
      }
      job.onAbort = () => {
        if (this.#active.has(job)) job.stop?.('CANCELLED');
        else {
          this.#remove(job);
          this.#finish(job, 'CANCELLED');
          this.#drain();
        }
      };
      signal?.addEventListener('abort', job.onAbort, { once: true });
      if (canStart) this.#start(job);
      else {
        this.#queue.push(job);
        job.queueTimer = setTimeout(() => {
          this.#remove(job);
          this.#finish(job, 'QUEUE_TIMEOUT');
          this.#drain();
        }, spec.timeoutMs);
      }
    });
  }

  #canStart(job, earlier) {
    return this.#active.size < this.concurrency &&
      ![...this.#active, ...earlier].some(other => overlap(job.scope, other.scope));
  }

  #remove(job) {
    const index = this.#queue.indexOf(job);
    if (index !== -1) this.#queue.splice(index, 1);
    clearTimeout(job.queueTimer);
  }

  #finish(job, status, fields = {}) {
    if (job.finished) return;
    job.finished = true;
    clearTimeout(job.queueTimer);
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    const now = performance.now();
    job.resolve({
      ok: status === 'SUCCEEDED', status, executionId: job.id,
      elapsedMs: Math.round(now - job.admitted),
      queueMs: Math.round((job.started ?? now) - job.admitted),
      exitCode: null, signal: null, stdout: '', stderr: '', uid: process.getuid(),
      ...fields
    });
  }

  #drain() {
    for (let i = 0; i < this.#queue.length;) {
      const job = this.#queue[i];
      if (job.signal?.aborted || performance.now() >= job.deadline) {
        this.#remove(job);
        this.#finish(job, job.signal?.aborted ? 'CANCELLED' : 'QUEUE_TIMEOUT');
      } else if (this.#canStart(job, this.#queue.slice(0, i))) {
        this.#remove(job);
        this.#start(job);
      } else i++;
    }
  }

  #start(job) {
    job.started = performance.now();
    this.#active.add(job);
    const complete = (status, fields) => {
      this.#active.delete(job);
      this.#finish(job, status, fields);
      this.#drain();
    };
    try {
      runProcess(job, complete);
    } catch (error) {
      complete('FAILED', { error: error.message });
    }
  }
}

function runProcess(job, complete) {
  const child = spawn(job.exe, job.argv, {
    cwd: job.directory, env: job.env, detached: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let reason, spawnError, done = false, timer, grace;
  let code = null, exitSignal = null;
  const chunks = { stdout: [], stderr: [] };
  const lengths = { stdout: 0, stderr: 0 };
  const truncated = { stdout: false, stderr: false };

  // A detached child is the leader of a separate POSIX process group.
  // Never signal the Bootstrap service's own process group.
  function killGroup() {
    if (!child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) {
      if (error.code !== 'ESRCH') {
        spawnError ??= error;
        try { child.kill('SIGKILL'); } catch {}
      }
    }
  }
  function finish() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    clearTimeout(grace);
    const status = reason ?? (spawnError || code !== 0 || exitSignal ? 'FAILED' : 'SUCCEEDED');
    complete(status, {
      exitCode: code, signal: exitSignal,
      stdout: Buffer.concat(chunks.stdout).toString('utf8'),
      stderr: Buffer.concat(chunks.stderr).toString('utf8'),
      ...(truncated.stdout || truncated.stderr ? { truncated } : {}),
      ...(spawnError ? { error: spawnError.message } : {})
    });
  }
  function armCleanup() {
    if (grace) return;
    grace = setTimeout(() => {
      // A descendant that escaped the group may still hold the pipes.
      child.stdout.destroy();
      child.stderr.destroy();
      if (!done) {
        reason ??= 'CLEANUP_TIMEOUT';
        child.unref();
        finish();
      }
    }, CLEANUP_GRACE_MS);
  }
  job.stop = status => {
    if (done || reason) return;
    reason = status;
    killGroup();
    armCleanup();
  };
  for (const stream of ['stdout', 'stderr']) {
    child[stream].on('data', chunk => {
      const remaining = OUTPUT_LIMIT - lengths[stream];
      if (remaining > 0) {
        const part = chunk.subarray(0, remaining);
        chunks[stream].push(part);
        lengths[stream] += part.length;
      }
      if (chunk.length > remaining) {
        truncated[stream] = true;
        job.stop('OUTPUT_LIMIT');
      }
    });
  }
  child.once('error', error => { spawnError = error; armCleanup(); });
  child.once('exit', (exitCode, signal) => {
    code = exitCode;
    exitSignal = signal;
    // Background children are not a durable service-launch mechanism.
    killGroup();
    armCleanup();
  });
  child.once('close', (exitCode, signal) => {
    code = exitCode;
    exitSignal = signal;
    finish();
  });
  timer = setTimeout(() => job.stop('TIMEOUT'), Math.max(0, job.deadline - performance.now()));
  if (job.signal?.aborted) job.stop('CANCELLED');
}
