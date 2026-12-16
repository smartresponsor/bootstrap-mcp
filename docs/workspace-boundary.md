# SmartResponse workspace boundary — single engineering owner

Canonical engineering owner: alex (User=alex, Group=alex).
Canonical workspace: /home/alex/smartresponse.
Service state: /var/lib/aeqh-native, separate from engineering source.

Bootstrap, Console MCP, Repo Facade and engineering runners share the canonical
engineering identity. Bootstrap has no alternate Linux service user, no dynamic
UID, no inter-user ACL architecture and no Git ownership exceptions. Access is
defined by the workspace and operating-system sandbox, not by per-repository
allowlists or multiple owners.

The source unit exposes the whole workspace at its original absolute path so
Git worktree pointers remain valid. Preserve ProtectHome=tmpfs, the single
workspace bind and writable path, ProtectSystem=strict, NoNewPrivileges and
empty capability sets. Do not expose the rest of alex's home directory.

## Operator preflight and migration (source-only; not yet executed)

- Capture the installed unit, drop-ins, service and transport health, effective
  identity, workspace owner/mounts and existing state layout. Back up the
  service configuration and state securely. Do not print credentials.
- Verify alex and its primary group, non-root UID, exact canonical workspace
  path, and ownership of canonical repositories and linked Git worktrees.
  Report any noncanonical ownership as a defect. Do not mask it with
  safe.directory overrides, new users, cross-user ACLs, chmod 777 or blanket
  recursive ownership changes.
- Stop only Bootstrap during migration. Inspect the previous DynamicUser state
  (including any /var/lib/private/aeqh-native layout). Migrate only verified
  Bootstrap state to alex ownership as necessary, preserving rollback evidence.
  Do not create a native-bootstrap user or group. Do not change ownership of
  the entire engineering workspace as part of this service migration.
- The prior source proposal for a permanent separate account and ACLs was
  superseded before runtime deployment. If independent preflight discovers
  any such artifacts actually installed, report them and remove only
  verified obsolete Bootstrap-specific artifacts through an approved cleanup.
  Never delete an unrelated account, ACL, or service dependency.
- Keep the child HOME separate from alex's real home. Do not copy personal
  SSH keys, signing keys, tokens, or global Git config into service state.
  Remote Git authentication and commit signing must use an independently
  approved mechanism; they are not supplied by this ownership correction.
  For owner-approved SSH agent integration, an administrator may expose only
  the existing owner agent socket at a verified path, set SSH_AUTH_SOCK in the
  service environment, and keep the child HOME separate. The execution
  environment forwards only this explicitly configured variable, not the
  caller environment or private key files. Keep host-key verification enabled.
  Verify agent identity, Git read/write authorization and signing independently.
  Do not expose the full home, assume an agent socket path, or enable a new
  credential without owner approval. If no authorized agent is available, Git
  publication remains blocked.
- Inventory nested mounts, external dependency targets and symlinks. Reject
  unexpected host mounts; do not expand the sandbox to satisfy tests.
- Verify systemd unit syntax and the effective host namespace. Preserve
  transport authentication, port, tunnel, lifetime and cleanup behavior.

## Runtime qualification gate

Use the actual MCP execution endpoint, not just SSH, to verify:

- UID and GID match alex; UID is not zero. New disposable workspace fixtures
  have canonical ownership and are usable by existing engineering tools.
- Canonical cwd, existing nested repositories, real linked worktrees, local
  git status/rev-parse and disposable repository creation/read/write/delete.
  No per-repository exceptions and no modification of existing tracked files.
- Other home data is inaccessible; outside-workspace writes are denied except
  explicitly permitted service state/private temporary paths. Verify actual
  execution containment, including absolute paths, symlinks and subprocesses.
- No elevation, no ambient capabilities, no host service modification, valid
  transport authentication and rollback readiness.

**Open security gate:** A shared UID is an ownership decision, not an isolation
mechanism. ProtectSystem=strict does not block all host reads. Inline commands
currently share the MCP server UID and namespace. Same-UID host processes,
IPC, procfs, transport credentials and child process confinement require
explicit verification and an effective execution boundary. Do not claim
these are isolated merely because the unit is non-root or ProtectHome is set.
Do not inspect or disclose token values; use access-only checks or harmless
canaries. If isolation is not demonstrated, mark BLOCKED and do not accept
the candidate for runtime activation.

Rollback: restore the previous installed unit/drop-ins and verified previous
state layout and ownership, reload systemd, start only the previous Bootstrap
service, and verify transport/execution health. No Console MCP or unrelated
production service activation is authorized here.

See [GitHub credential and signing admission](github-credential-admission.md) for the separate owner-side admission and native qualification gate.
