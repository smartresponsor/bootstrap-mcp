#!/usr/bin/env python3
"""Owner-side qualification only; does not modify existing repository paths."""
import argparse
import errno
import os
from pathlib import Path
import stat
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument("--expect", choices=("blocked", "allowed"), default="allowed")
opts = parser.parse_args()
root = Path.cwd().resolve()
assert root == Path("/home/alex/smartresponse/mcp"), "run from admitted mcp workspace"
assert os.getuid() == os.geteuid() == 1000
assert 1001 in os.getgroups()
assert root.stat().st_gid == 1001
assert os.statvfs(root).f_flag & os.ST_NOSUID, "workspace must be nosuid"
status = Path("/proc/self/status").read_text()
assert any(line.split() == ["NoNewPrivs:", "1"] for line in status.splitlines())
assert any(line.split() == ["CapEff:", "0000000000000000"] for line in status.splitlines())

with tempfile.TemporaryDirectory(prefix=".bootstrap-sgid-acceptance-", dir=root) as tmp:
    parent = Path(tmp)
    plain = parent / "plain"
    plain.mkdir(mode=0o750)
    os.chmod(plain, 0o750)
    assert stat.S_IMODE(plain.stat().st_mode) == 0o750
    print("ordinary mkdir/chmod PASS")

    def verify(label, action, target, mode):
        try:
            action()
        except OSError as exc:
            assert opts.expect == "blocked" and exc.errno == errno.EPERM, (label, exc)
            print(label, "EXPECTED_EPERM")
        else:
            assert opts.expect == "allowed", (label, "unexpected permission")
            st = target.stat()
            assert (stat.S_IMODE(st.st_mode), st.st_uid, st.st_gid) == (mode, 1000, 1001)
            print(label, "PASS")

    for mode in (0o2750, 0o2700):
        target = parent / ("mode-" + oct(mode)[2:])
        verify("mkdir " + oct(mode), lambda: target.mkdir(mode=mode), target, mode)
    verify("chmod 0o3750", lambda: os.chmod(plain, 0o3750), plain, 0o3750)
assert not parent.exists()
print("BOOTSTRAP_SGID_" + opts.expect.upper() + "_PASS")
