# Bootstrap execution lifecycle

Bootstrap remains an independent nonroot executor; it does not depend on Console MCP or a release broker.

- AEQH_MAX_CONCURRENCY: 4 by default, range 1–16.
- AEQH_MAX_QUEUE: 16 by default, range 0–128.
- Each request uses a monotonic end-to-end deadline (timeoutMs includes queue wait).
- Every execution must supply a nonblank workspace-relative `cwd`. Missing or blank values return `CWD_REQUIRED` before a job enters the pool. Use `cwd: "."` only when deliberately reserving the whole workspace; use the repository or worktree path for ordinary calls.
- Independent canonical working directories may run concurrently. Overlapping directories and nested paths within the same detected Git working tree are serialized; earlier conflicting queued jobs take precedence. This is advisory coordination, not a filesystem sandbox: commands can change directory, use other absolute paths, and access shared resources. Callers must choose the appropriate working directory and coordinate cross-repository changes.
- QUEUE_FULL means the request was not executed and is retryable. QUEUE_TIMEOUT means it expired before starting. TIMEOUT, CANCELLED, OUTPUT_LIMIT and CLEANUP_TIMEOUT mean execution may have started; never blindly replay mutations.
- A detached POSIX process group is terminated on deadline, cancellation, output overflow, or leader exit. Each stream is bounded to 64 KiB. A bounded cleanup grace prevents inherited pipes from retaining an execution slot indefinitely. Processes deliberately escaping their process group (for example, via setsid) cannot be guaranteed to be killed by this mechanism; durable background service launches are not supported by the executor.
- Results include executionId, elapsedMs, queueMs, exitCode (null when no exit code exists), signal, stdout and stderr. HTTP disconnection cancels work; stdio uses MCP cancellation. No additional privilege is granted.

Run regressions as the canonical nonroot engineering owner:

    node --test test/*.test.mjs

Deployment must install both native-server.mjs and execution-pool.mjs in the same runtime directory, preserve the existing systemd overrides, and verify the installed version after an authorized restart. Do not restart the executor from its own in-flight request.
