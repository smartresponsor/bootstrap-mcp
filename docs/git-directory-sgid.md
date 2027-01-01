# Canonical Git directory SGID compatibility

**HTTP isolation migration:** This is a historical owner-reviewed optional profile, not part of the new default split service. Apply only to the dedicated executor unit after separate runtime qualification and approval; never apply an old override to the credential-bearing HTTP transport. The previous GOLD identity and paths are historical and do not qualify Control.

Console #578 / #641. The installed Ubuntu native-bootstrap service is an existing nonroot executor under alex (UID 1000), shared group smartresponse (GID 1001). The workspace bind mount is rw,nosuid. NoNewPrivileges=yes, CapabilityBoundingSet empty, ProtectSystem=strict, ProtectHome=tmpfs, explicit workspace BindPaths/ReadWritePaths, PrivateTmp/PrivateDevices and existing kernel protections remain unchanged.

## Evidence (2026-12-14)
Production read-only systemctl inspection: RestrictSUIDSGID=yes. Disposable Python probe execution e3a8c22b-5e22-4c02-80d8-bcc3e1bafe38: mkdir 0750 succeeded; mkdir 2750 returned EPERM; chmod 0750 succeeded; chmod 2750 returned EPERM. Temporary probe cleaned up. This explains the canonical directory-mode conflict; not Unix ownership or a read-only workspace.

## Candidate policy
The optional drop-in at ops/systemd/native-bootstrap-executor.service.d/91-git-directory-sgid.conf changes only RestrictSUIDSGID for this service. It is not a directory-only syscall filter: it also removes this particular restriction on set-ID file mode bits. Administrative review must explicitly accept that scope; retain nosuid on the writable workspace, NoNewPrivileges, empty effective capabilities, nonroot execution, and existing read-only filesystem boundaries. Do not loosen global seccomp, grant capabilities, change mount flags, use sudo through MCP, or install this drop-in from an active Bootstrap request.

An authorized host administrator must verify effective settings, install the exact candidate drop-in (preserving other overrides), daemon-reload and restart only native-bootstrap.service after draining active work. Verify tunnel connectivity and run the acceptance script through the restarted connector from mcp, using --expect allowed. Baseline can be reproduced with --expect blocked. Verify all previously configured protections, service UID, nosuid, negative path admission, and existing execution lifecycle tests. If acceptance fails, remove only this new drop-in, daemon-reload, and restart the Bootstrap service via the same administrator. No production Console change or Release Broker involvement.

This is a reviewed configuration candidate, not evidence of deployment or a full filesystem confinement proof. Physical materialization remains a separate step.
