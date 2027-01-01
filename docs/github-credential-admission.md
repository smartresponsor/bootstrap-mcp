# GitHub credential and signing admission

**HTTP isolation migration:** this owner-side credential mechanism is for trusted local STDIO or separately qualified workflows, not the split HTTP executor. The default HTTP executor does not accept an SSH agent, has no host networking, and must not receive owner credentials. See [HTTP isolation](http-transport-isolation.md).

Related: bootstrap-mcp #7; Vikunja #495. This is a source-only qualification
contract, not an installed credential or permission grant.

## Verified failure boundary

On Ubuntu Gold the native executor runs as the canonical engineering UID, but
with a separate service HOME and a masked personal home (ProtectHome=tmpfs,
ProtectSystem=strict, one workspace bind, PrivateTmp). The existing typed
Repo Facade has a different service sandbox and an owner-side signing-agent
configuration. A shared UID does not establish credential authorization.

Bootstrap currently has no explicitly configured agent environment or HTTPS Git
credential helper; its repository is configured with an HTTPS origin. The
noninteractive GitHub CLI auth, GitHub API and private origin read probes fail.
The existing signing settings alone do not establish a trusted signature.
The source already forwards an explicitly configured SSH_AUTH_SOCK. Changing
HOME does not make masked paths visible. SSH transport, SSH signing and HTTPS
GitHub API authentication are three independent acceptance gates.

## Safe admission decision

1. Keep the workspace and service HOME separate. Do not copy private keys,
   tokens, owner Git configuration or credential stores; do not enumerate
   protected owner agent socket paths or inspect another service's environment.
2. An authorized administrator validates the existing owner-side mechanism,
   actual key/repository scope, lifetime, revocation, identity and Git host-key
   trust. Use existing narrowly scoped typed Git Facade operations for
   delegated Git publication; native admission is a separate optional
   capability and must not block ordinary engineering work.
3. A generic Bootstrap command must not receive broad personal agent access
   or an owner-wide token merely because it has the same UID. If an existing
   owner-managed constrained agent is expressly admitted, expose only that
   approved endpoint, not its private keys or personal home, and retain
   existing sandbox controls. API authorization must be independently scoped
   and approved; do not infer API access from SSH signing/transport success.
4. Use the existing host approval process for any administrative change.
   Preserve effective unit/drop-ins, identity, ACL, workspace bind,
   protections, host-key verification and existing runtime. No generic
   privilege escalation, no Release Broker, no Production Activate.
5. If the permitted mechanism cannot be validated, stop at BLOCKED; do not
   silently fall back to a different credential or pretend the delegated
   publication qualifies the Bootstrap endpoint.

## Supported split execution workflow

Bootstrap executes source preparation, builds and regression tests within its
admitted workspace. The existing Git Facade owns typed Git reads, reviewed
merges, signed commits and non-force publication. The independently authorized
GitHub connector owns remote API operations, PRs and signature verification.
The three capabilities compose without transferring a credential between
executors or requiring a new orchestration service.

Before publication, record the exact checkout and tested tree, use the Git
Facade's guarded operations and verify the published SHA and GitHub signature
independently. A denied mutation must remain denied until its documented
precondition is safely corrected; do not fall back to unguarded Git writes.
A successful split execution is not proof of direct Bootstrap credential
admission. Keep that qualification separately tracked and fail closed.

## Qualification (native MCP, not an owner shell)

From an isolated checkout descended from the exact reviewed source:

    node scripts/github-credential-readiness.mjs
    node scripts/github-credential-readiness.mjs --online

The default probe emits only classifications. Explicit online mode invokes
noninteractive authenticated GitHub API and private Git origin read; outputs
from credential-capable tools are discarded. The origin must be a recognized
credential-free GitHub URL and must match its effective URL without rewriting. The script never pushes or signs and cannot
report full qualification. A read-only pass is not a write or signing pass.

To accept direct native admission, record independently:
- GitHub API identity and repository permission validation (non-secret
  result); private origin read with expected exact SHA.
- An isolated disposable commit signed using the approved mechanism; verify
  with a trusted public allowlist and independently verify GitHub reports a
  valid signature. No secret export.
- A non-force push to a designated review branch, remote ref exact match,
  and a PR created with approved authorization. No protected branch change.
- Negative checks for out-of-scope access and revocation. Confirm no change
  to current sandbox or unrelated services. Record sanitized evidence only.

On failure, retain the source candidate and revoke any new admission through
the owner-side process. Restore only an explicitly approved changed
configuration after verified backup, not other services or historical
workspaces. Do not restart or activate production from this runbook.
