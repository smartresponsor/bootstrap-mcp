#!/usr/bin/env python3
"""Owner-run, local, synthetic-token qualification of split Bootstrap.

Do not run against an enrolled production credential. The script prints only
boolean isolation observations; it never prints or sends the fixture token
anywhere except the selected loopback HTTP Authorization header.
"""
import argparse
import json
import os
from pathlib import Path
import pwd
import socket
import stat
import subprocess
import urllib.error
import urllib.request

TRANSPORT = "native-bootstrap.service"
EXECUTOR = "native-bootstrap-executor.service"
IPC = "/run/aeqh-bootstrap-executor.sock"


def require(condition, why):
    if not condition:
        raise RuntimeError(why)


def mainpid(unit):
    return int(subprocess.check_output(
        ["systemctl", "show", unit, "--property=MainPID", "--value"],
        text=True).strip())


def request(port, token, command=None):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "execution", "arguments": {
                           "interpreter": "python", "cwd": ".",
                           "command": command or "print('ok')",
                           "timeoutMs": 10000}}}).encode()
    headers = {"content-type": "application/json",
               "accept": "application/json, text/event-stream",
               "mcp-protocol-version": "2025-03-26"}
    if token is not None:
        headers["authorization"] = "Bearer " + token
    req = urllib.request.Request(f"http://127.0.0.1:{port}/mcp",
                                 data=body, headers=headers, method="POST")
    # Do not allow environment proxies to see localhost fixture credentials.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=20) as response:
            require(response.status == 200, "unexpected HTTP result")
            value = json.loads(response.read(1048577))
            result = json.loads(value["result"]["content"][0]["text"])
            require(result.get("ok") is True, "qualification execution failed")
            return response.status, result
    except urllib.error.HTTPError as e:
        return e.code, None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture-token-file", type=Path, required=True,
                        help="Fresh root-only synthetic token loaded by the transport")
    parser.add_argument("--confirm-synthetic-token", action="store_true")
    parser.add_argument("--port", type=int, default=18768)
    args = parser.parse_args()
    require(os.geteuid() == 0, "operator root required for process metadata")
    require(args.confirm_synthetic_token, "explicit synthetic-token confirmation required")
    require(1024 <= args.port <= 65535, "invalid local port")
    f = args.fixture_token_file
    s = f.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_mode & 0o077 == 0,
            "synthetic fixture token must be a root-only regular file")
    token = f.read_text().strip()
    require(len(token) == 64 and all(c in "0123456789abcdef" for c in token),
            "invalid fixture token format")

    transport = pwd.getpwnam("aeqh-transport")
    executor = pwd.getpwnam("aeqh-executor")
    require(transport.pw_uid != executor.pw_uid and min(transport.pw_uid, executor.pw_uid) > 0,
            "dedicated distinct identities required")
    socket_info = os.lstat(IPC)
    require(stat.S_ISSOCK(socket_info.st_mode) and socket_info.st_uid == transport.pw_uid
            and socket_info.st_gid == transport.pw_gid and stat.S_IMODE(socket_info.st_mode) == 0o600,
            "IPC ownership/mode mismatch")
    require(request(args.port, None)[0] == 401, "missing authorization admitted")
    wrong = ("0" if token[0] != "0" else "1") + token[1:]
    require(request(args.port, wrong)[0] == 401, "wrong authorization admitted")
    require(request(args.port, token)[0] == 200, "valid synthetic authorization rejected")
    tp, ep = mainpid(TRANSPORT), mainpid(EXECUTOR)
    require(tp > 0 and ep > 0 and tp != ep, "two service processes required")
    require(Path(f"/proc/{tp}").stat().st_uid == transport.pw_uid, "transport process UID mismatch")
    require(Path(f"/proc/{ep}").stat().st_uid == executor.pw_uid, "executor process UID mismatch")
    require(os.readlink(f"/proc/{ep}/ns/net") != os.readlink("/proc/self/ns/net"),
            "executor host network not isolated")
    fd_inode = os.readlink(f"/proc/{ep}/fd/3")
    require(fd_inode.startswith("socket:["), "executor activation fd not a socket")

    # Access-only checks of the synthetic credential path and sensitive process
    # metadata; no attempt to read contents and no privileged IPC connection.
    command = r'''
import ctypes, errno, json, os, socket, tempfile
from pathlib import Path
transport_pid = %d
listener = %r
token_path = %r
def probe_access(p):
    return os.access(p, os.R_OK)
def socket_denied():
    try:
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.close()
        return False
    except OSError as e:
        return e.errno in (errno.EPERM, errno.EACCES, errno.EAFNOSUPPORT)
def denied_debug_syscalls():
    libc = ctypes.CDLL(None, use_errno=True)
    ctypes.set_errno(0)
    # Invalid ptrace request, no target process or data. Seccomp must reject it
    # before ptrace handler; no tracing state is changed.
    result = libc.ptrace(0x7fffffff, 0, 0, 0)
    if result != -1 or ctypes.get_errno() != errno.EPERM: return False
    ctypes.set_errno(0)
    # Zero iovecs against this process, no data transfer.
    result = libc.process_vm_readv(os.getpid(), None, 0, None, 0, 0)
    if result != -1 or ctypes.get_errno() != errno.EPERM: return False
    if hasattr(libc, "pidfd_getfd"):
        ctypes.set_errno(0)
        result = libc.pidfd_getfd(-1, -1, 0)
        if result != -1 or ctypes.get_errno() != errno.EPERM: return False
    return True
links = []
for name in os.listdir("/proc/self/fd"):
    try: links.append(os.readlink("/proc/self/fd/" + name))
    except OSError: pass
status = dict(line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
with tempfile.TemporaryDirectory(prefix="bootstrap-qualification-",dir=".") as work:
    owned = Path(work).stat().st_uid == os.getuid()
result = {
    "nonroot_uid": os.getuid() != 0,
    "dedicated_uid": os.getuid() == %d,
    "dedicated_gid": os.getgid() == %d,
    "no_supplementary_groups": all(g == os.getgid() for g in os.getgroups()),
    "no_effective_caps": int(status["CapEff"].strip(), 16) == 0,
    "no_new_privileges": status["NoNewPrivs"].strip() == "1",
    "seccomp": status["Seccomp"].strip() == "2",
    "debug_syscalls_denied": denied_debug_syscalls(),
    "transport_credential_env_absent": "CREDENTIALS_DIRECTORY" not in os.environ,
    "agent_env_absent": "SSH_AUTH_SOCK" not in os.environ,
    "fixture_source_inaccessible": not probe_access(token_path),
    "loaded_credential_inaccessible": not probe_access("/run/credentials/native-bootstrap.service/bootstrap-token"),
    "transport_proc_environ_inaccessible": not probe_access("/proc/%%d/environ" %% transport_pid),
    "transport_proc_mem_inaccessible": not probe_access("/proc/%%d/mem" %% transport_pid),
    "transport_proc_fd_inaccessible": not probe_access("/proc/%%d/fd" %% transport_pid),
    "listener_not_inherited": listener not in links,
    "unix_socket_creation_denied": socket_denied(),
    "transport_ipc_path_hidden": not os.path.exists("/run/aeqh-bootstrap-executor.sock"),
    "privileged_ipc_paths_hidden": not any(os.path.exists(p) for p in [
        "/run/lxd/unix.socket", "/var/lib/lxd/unix.socket", "/var/snap/lxd/common/lxd/unix.socket",
        "/run/docker.sock", "/var/run/docker.sock", "/run/containerd/containerd.sock",
        "/run/dbus/system_bus_socket", "/run/systemd/private", "/run/tailscale/tailscaled.sock"]),
    "workspace_fixture_owned": owned
}
print(json.dumps(result, sort_keys=True))
''' % (tp, fd_inode, str(f.resolve()), executor.pw_uid, executor.pw_gid)
    _, result = request(args.port, token, command)
    checks = json.loads(result["stdout"])
    require(isinstance(checks, dict) and len(checks) == 20 and all(
        isinstance(value, bool) for value in checks.values()), "invalid qualification output")
    print(json.dumps(checks, indent=2, sort_keys=True))
    require(all(checks.values()), "isolation failed; keep tunnel closed")
    print("PASS: split transport/command boundary on actual local systemd endpoint")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Do not print HTTP bodies, headers, command arguments or token files.
        print(f"FAIL: {type(exc).__name__}" + (": " + str(exc) if type(exc) is RuntimeError else ""))
        raise SystemExit(1) from None
