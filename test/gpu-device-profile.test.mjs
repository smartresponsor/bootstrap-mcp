import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const unit = readFileSync(new URL("../native-bootstrap-executor.service", import.meta.url), "utf8");
const profile = readFileSync(new URL("../ops/systemd/native-bootstrap-executor.service.d/92-computing-gpu.conf", import.meta.url), "utf8");
test("ordinary CPU Bootstrap retains private devices", () => {
  assert.match(unit, /^PrivateDevices=yes$/m);
  assert.doesNotMatch(unit, /^DeviceAllow=|\/dev\/nvidia/m);
});
test("optional profile only admits three exact compute nodes", () => {
  const directives = profile.split("\n").filter(x => x && !x.startsWith("#") && x !== "[Service]");
  assert.deepEqual(directives, [
    "PrivateDevices=yes", "DevicePolicy=closed",
    "BindPaths=/dev/nvidia0 /dev/nvidiactl /dev/nvidia-uvm",
    "DeviceAllow=/dev/nvidia0 rw",
    "DeviceAllow=/dev/nvidiactl rw",
    "DeviceAllow=/dev/nvidia-uvm rw",
  ]);
});
