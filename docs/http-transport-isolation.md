# Split HTTP transport and command executor

## Design and threat boundary

The prior HTTP server and spawned commands shared one Linux identity and service mount namespace. Filtering environment variables did not prevent a command from reading the service's systemd credential file. Running as an administrator's UID also inherits their supplementary groups. A successful HTTP 401 test alone therefore did not establish isolation.

The HTTP path now has two processes:

1. `native-bootstrap.service` runs as `aeqh-transport` (nonroot, no extra groups), owns the synthetic or enrolled bearer credential and listens only at 127.0.0.1:18768. The transport sends the existing execution schema only, without authorization headers, token, arbitrary executable paths or environment. It never starts an executor locally.
2. `native-bootstrap-executor.socket` is a kernel-authenticated Unix socket owned by the transport, mode 0600. The systemd manager passes exactly one listening descriptor to the `aeqh-executor` service. The executor does not receive the token or an SSH agent. The directory is hidden from the executor namespace; no new Unix-family socket is permitted. The listener is verified close-on-exec, and the command child receives only its existing stdio pipes.
3. The executor validates the typed request independently, then uses the existing scope-aware bounded pool. The IPC protocol is one length-prefixed JSON request (64 KiB) and one bounded response (1 MiB), with capped connection count, handshake deadline, cancellation on disconnect and no local fallback. An unavailable socket before dispatch returns EXECUTOR_UNAVAILABLE; after dispatch a broken IPC connection returns EXECUTOR_RESULT_UNKNOWN, never a signal to replay mutations.

Only the two dedicated identities are admitted at their production entrypoints, with exactly their primary groups. The units deny privilege elevation, use empty capability sets, private /run, private IPC/network namespaces on the executor, and restrict Unix sockets, ptrace/process memory access, pidfd_getfd and io_uring for the executor. The dedicated workspace and runtime files are deliberately separate. No credential is put in the executor environment or IPC payload. The existing trusted local STDIO path remains available without service credentials.

## Source-only verification

From a fresh pinned clone (not an active runtime directory), with Node 22 and npm 10:

```sh
npm ci --ignore-scripts
node --test test/*.test.mjs
systemd-analyze verify ./native-bootstrap.service ./native-bootstrap-executor.service ./native-bootstrap-executor.socket
```

The Node tests exercise actual localhost MCP HTTP between separate processes, unauthorized/wrong bearer, bounded execution, IPC shape/size rejection, cancellation, no local fallback, identity refusal, and listener noninheritance. These are same-user test fixtures, **not** the cross-UID runtime qualification. The Linux systemd administrator test below is mandatory on the target. Do not enable any public tunnel during source tests or runtime qualification.

## Owner-admin installation on Control (Ubuntu 24.04)

The following procedure applies only to an explicitly approved local Bootstrap installation. It neither installs nor modifies Console MCP, Proxmox, other services or Tailscale. Use the direct owner SSH shell and a verified exact source SHA; do not execute these administrative commands via Bootstrap itself.

1. Record old unit, drop-ins, executable path and service/socket states without printing credential values; securely preserve old runtime and credential sources. Keep the known vulnerable old HTTP endpoint stopped. Verify no external listener or public tunnel is active. Do not copy the old user's home, tokens, SSH keys or Git settings.
2. Prepare exact candidate source in the owner's fresh checkout using the source-only commands above. Install the root-owned, read-only runtime from that reviewed checkout to a freshly staged directory under /opt (all top-level .mjs files, package.json, package-lock.json and locked node_modules); archive/rename the prior runtime before selecting /opt/aeqh-native. Verify the runtime tree does not contain personal artifacts and is not writable by either dedicated service account.
3. As owner administrator, create the two static service accounts and a new dedicated workspace. Fail if the account names or workspace already refer to unrelated data; verify each account's group list contains only its own primary group.

```sh
sudo systemd-sysusers "$SOURCE/ops/sysusers.d/aeqh-bootstrap.conf"
id aeqh-transport
id aeqh-executor
# Fresh path only; if it already exists, inspect and verify rather than changing ownership.
sudo install -d -m 0700 -o aeqh-executor -g aeqh-executor /srv/aeqh-workspace
sudo install -d -m 0700 -o root -g root /etc/aeqh-native
```

4. Back up and move aside the old Bootstrap-specific drop-in directory (including any old GPU or SGID profiles); never reinterpret those legacy overrides as HTTP transport overrides. Preserve all prior bytes for rollback. Install only the three reviewed units from the candidate with root:root 0644. Keep old system state separate; no recursive chown of the owner's workspace. The canonical default uses separate executor-owned state and workspace.

```sh
sudo install -o root -g root -m 0644 "$SOURCE/native-bootstrap.service" /etc/systemd/system/native-bootstrap.service
sudo install -o root -g root -m 0644 "$SOURCE/native-bootstrap-executor.service" /etc/systemd/system/native-bootstrap-executor.service
sudo install -o root -g root -m 0644 "$SOURCE/native-bootstrap-executor.socket" /etc/systemd/system/native-bootstrap-executor.socket
sudo systemd-analyze verify /etc/systemd/system/native-bootstrap.service /etc/systemd/system/native-bootstrap-executor.service /etc/systemd/system/native-bootstrap-executor.socket
sudo systemctl daemon-reload
```

5. After securely backing up any preexisting credential, create a fresh **synthetic fixture token** using `umask 077; openssl rand -hex 32 > /etc/aeqh-native/bootstrap-token` from the root shell. Do not print it. Verify root ownership and mode 0600. Start only the HTTP transport, which pulls in the socket; the executor starts on first admitted request. Do not enable auto-start yet.

```sh
sudo systemctl start native-bootstrap.service
sudo python3 "$SOURCE/scripts/qualify-http-transport-isolation.py" \
  --fixture-token-file /etc/aeqh-native/bootstrap-token --confirm-synthetic-token
```

This actual local-systemd test uses the synthetic token for authorization, checks the two effective process UIDs, socket ownership/mode and distinct network namespace, and executes an access-only probe via the actual MCP tool. Its 20 boolean checks cover credential environment/path, transport procfs memory/environment/fd readability, listener inheritance, no supplementary groups/caps, no new privileges, seccomp/debug denial, denied new Unix socket creation and privileged IPC paths, and a disposable workspace-owned fixture. It does not read or disclose transport process contents, connect to privileged service sockets, or start a host service from the command. Any failure is a **NO-GO**: keep the tunnel closed and stop all three Bootstrap units.

6. Only after PASS, terminate the synthetic fixture, rotate the token to an independently generated real transport credential via a protected owner-side enrollment, restart only the split Bootstrap contour and verify localhost HTTP health (unauthenticated 401 and authenticated harmless command) without showing values. Run the same effective identity/boundary checks after any unit/drop-in change. Tunnel publication and ChatGPT connection are separate owner-authorized steps, with a distinct Control endpoint and no reuse of Gold's tunnel or credentials. The executor baseline has no outbound networking; owner SSH/STDIO handles Git while a narrow egress profile awaits separate qualification.

## Rollback

Stop transport, executor, and socket; restore only the prior saved Bootstrap runtime/unit/drop-ins/credential from the private backup; daemon-reload. **Leave the old vulnerable HTTP endpoint stopped and public routing closed.** Do not restart it merely to restore availability. Dedicated users/workspace are retained rather than removed blindly. Inspect and rectify the isolated candidate failure; no unrelated runtime changes. Defects that block effective qualification must be reported instead of weakening security directives to force a pass.
