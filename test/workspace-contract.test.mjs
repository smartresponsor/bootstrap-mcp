import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const unit = readFileSync(new URL("../native-bootstrap.service", import.meta.url), "utf8");
const source = readFileSync(new URL("../native-server.mjs", import.meta.url), "utf8");
const directives = name => unit.split("\n").filter(line => line.startsWith(name + "=")).map(line => line.slice(name.length + 1));
const workspace = "/home/alex/smartresponse";

test("admit exactly one canonical workspace while keeping state separate", () => {
  assert.deepEqual(directives("BindPaths"), [workspace]);
  assert.deepEqual(directives("ReadWritePaths"), [workspace]);
  assert.ok(directives("Environment").includes("AEQH_WORKSPACE=" + workspace));
  assert.ok(directives("Environment").includes("AEQH_EXEC_HOME=/var/lib/aeqh-native"));
  assert.deepEqual(directives("WorkingDirectory"), ["/var/lib/aeqh-native"]);
});
test("keep dedicated stable non-root identity and host protections", () => {
  assert.deepEqual(directives("DynamicUser"), ["no"]);
  assert.deepEqual(directives("User"), ["native-bootstrap"]);
  assert.deepEqual(directives("Group"), ["native-bootstrap"]);
  assert.deepEqual(directives("ProtectHome"), ["tmpfs"]);
  assert.deepEqual(directives("ProtectSystem"), ["strict"]);
  assert.deepEqual(directives("NoNewPrivileges"), ["yes"]);
  assert.deepEqual(directives("CapabilityBoundingSet"), [""]);
  assert.deepEqual(directives("AmbientCapabilities"), [""]);
  assert.deepEqual(directives("RuntimeMaxSec"), ["24h"]);
});
test("Git trust is opt-in and scoped; runtime qualification remains required", () => {
  assert.ok(directives("Environment").includes("AEQH_GIT_TRUST_WORKSPACE=1"));
  assert.match(source, /if \(root !== "\/home\/alex\/smartresponse"\)/);
  assert.match(source, /GIT_CONFIG_VALUE_2: root \+ "\/\*"/);
  assert.doesNotMatch(source, /GIT_CONFIG_VALUE_\d+: "\*"/);
});
