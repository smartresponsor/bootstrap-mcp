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
test("use the canonical engineering owner and keep host protections", () => {
  assert.deepEqual(directives("DynamicUser"), ["no"]);
  assert.deepEqual(directives("User"), ["alex"]);
  assert.deepEqual(directives("Group"), ["alex"]);
  assert.deepEqual(directives("ProtectHome"), ["tmpfs"]);
  assert.deepEqual(directives("ProtectSystem"), ["strict"]);
  assert.deepEqual(directives("NoNewPrivileges"), ["yes"]);
  assert.deepEqual(directives("CapabilityBoundingSet"), [""]);
  assert.deepEqual(directives("AmbientCapabilities"), [""]);
  assert.deepEqual(directives("RuntimeMaxSec"), ["24h"]);
});
test("one engineering owner needs no Git ownership exception", () => {
  assert.ok(!directives("Environment").some(value => value.startsWith("AEQH_GIT_TRUST_WORKSPACE=")));
  assert.doesNotMatch(source, /GIT_CONFIG_(COUNT|KEY_|VALUE_)/);
  assert.doesNotMatch(source, /safe\.directory/);
  assert.doesNotMatch(unit, /^(User|Group)=native-bootstrap$/m);
});
