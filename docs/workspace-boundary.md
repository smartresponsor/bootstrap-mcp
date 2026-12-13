# SmartResponse workspace boundary (deployment candidate)

Canonical source: /home/alex/smartresponse. Service state: /var/lib/aeqh-native.
The source unit admits the whole workspace at its original absolute path so
absolute Git worktree pointers remain valid; no repository list is used.

## Operator preflight and migration (not executed by this commit)

- Capture installed unit, drop-ins, active service/transport, resolved workspace
  path, UID/GID, ACLs, mount inventory, Git and systemd versions. Back up the
  service definition, state ownership and ACL metadata securely. Do not print
  credentials or change unrelated services.
- Confirm the canonical root resolves to exactly the stated path. Inventory
  nested mounts, symlinks and external dependency targets; reject unexpected
  host mounts and do not add outside paths merely to make a test pass.
- The existing DynamicUser identity must become a dedicated stable non-root
  account named native-bootstrap, with its own group and no login or sudo.
  Stop only Bootstrap when migrating; inspect any old /var/lib/private state
  and migrate only its service-owned data deliberately, without recursively
  changing ownership of the engineering checkout. Validate rollback.
- Establish named ACLs for native-bootstrap and alex on the admitted tree,
  including inherited directory defaults. Inspect effective masks and existing
  ACLs before applying a reviewed change. Preserve original owners, modes,
  executable bits and existing principals; do not chmod 777 or chown -R.
  Do not follow symlinks or cross unexpected filesystem boundaries. New
  files created with explicitly restrictive modes can suppress inherited
  access; verify producer umasks and the actual creation paths. Shared write
  permission means Bootstrap is trusted to modify engineering code.
- Confirm Git supports the scoped safe.directory subtree syntax and verify
  local Git inspection on alex-owned checkouts and actual linked worktrees.
  The opt-in child environment limits the Git trust exception to the exact
  root and its subtree. Do not set safe.directory=* or copy alex's SSH keys,
  token, signing key, or entire home. Remote authenticated Git and signing
  require separately approved credentials; this change does not supply them.
- Validate unit syntax and the actual mount namespace on the Ubuntu host.
  Keep ProtectHome=tmpfs with exactly one workspace bind; keep strict system
  protection and non-root execution. Do not use ProtectHome=no.
- Source changes are not runtime changes. The existing HTTP transport,
  authentication, lifetime and tunnel configuration remain unchanged.

## Qualification gate (before accepting the new runtime)

From the actual MCP execution endpoint (not an SSH shell), verify nonzero UID,
canonical pwd, read-only discovery across nested existing repositories, local
git status / rev-parse including real worktrees, and creation/read/write/delete
in one disposable directory under the root. Verify an alex-created test
fixture is writable by Bootstrap and a Bootstrap-created fixture is writable
by alex, including nested directories. Do not modify existing tracked files.

Verify parent traversal and external symlinks cannot be used to access private
home data; verify writes to external host directories are denied. Inspect the
actual namespace, not merely resolveInside() results. Check the service still
has no sudo, no ambient capabilities, and no ability to alter the system unit.
Check transport authentication and rollback readiness.

**Known open security gate:** ProtectSystem=strict is a host write restriction,
not a complete read sandbox. Current inline commands share the server UID
and namespace; application path checks are not child process confinement.
In particular, do not assume the loaded HTTP token is hidden from a child.
Before production acceptance, demonstrate credential isolation and required
external-read isolation using a child execution boundary; if not demonstrated,
mark BLOCKED and do not activate this candidate. Do not inspect or disclose
the token value in a test. Use a harmless canary or access-only checks.

Rollback: restore the previous installed unit and drop-ins, previous state
layout/ownership and recorded ACLs, reload systemd, start only the prior
Bootstrap service and confirm its original transport and execution health.
No Console MCP or other production runtime activation is authorized here.
