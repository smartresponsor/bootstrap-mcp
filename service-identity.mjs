import { userInfo } from "node:os";
import { lstatSync, readFileSync } from "node:fs";

export const SOCKET_PATH = "/run/aeqh-bootstrap-executor.sock";

// This check is intentionally not configurable by HTTP callers or by a
// workspace-owned environment file. The service units establish two distinct
// static, non-administrator accounts; both must have only their primary group.
export function requireServiceIdentity(username) {
  const u = userInfo();
  if (typeof process.getuid !== "function" || u.uid === 0 ||
      u.username !== username || u.uid !== process.getuid() ||
      u.gid !== process.getgid() || process.geteuid() !== u.uid ||
      process.getegid() !== u.gid ||
      process.getgroups().some(gid => gid !== u.gid)) {
    throw Error("Dedicated non-administrator service identity required");
  }
  return u;
}

export function requireTransportSocket() {
  const socket = lstatSync(SOCKET_PATH);
  if (!socket.isSocket() || socket.uid !== process.getuid() ||
      socket.gid !== process.getgid() || (socket.mode & 0o7777) !== 0o600) {
    throw Error("Private transport-owned executor socket required");
  }
}

// systemd passes its listener to the executor, not a credential. On Linux,
// libuv marks the inherited fd close-on-exec when opening it. Check that
// property before admitting commands, so a future Node change fails closed.
export function requireInheritedListener() {
  if (process.env.LISTEN_PID !== String(process.pid) ||
      process.env.LISTEN_FDS !== "1" || process.env.LISTEN_FDNAMES !== "execution") {
    throw Error("Exactly one systemd execution listener required");
  }
  delete process.env.LISTEN_PID;
  delete process.env.LISTEN_FDS;
  delete process.env.LISTEN_FDNAMES;
  return 3;
}

export function requireCloseOnExec(fd) {
  const flagText = readFileSync(`/proc/self/fdinfo/${fd}`, "utf8").match(/^flags:\s+([0-7]+)$/m)?.[1];
  if (!flagText || !(parseInt(flagText, 8) & 0o2000000)) {
    throw Error("Execution listener must be close-on-exec");
  }
}
