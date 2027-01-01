import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const transport = read("native-bootstrap.service");
const executor = read("native-bootstrap-executor.service");
const socket = read("native-bootstrap-executor.socket");
const entry = read("native-server.mjs");
const executorSource = read("native-executor.mjs");
const workspace = "/srv/aeqh-workspace";
const directives = (unit,name) => unit.split("\n").filter(line=>line.startsWith(name+"=")).map(line=>line.slice(name.length+1));

test("only the HTTP identity owns the transport credential and IPC path", () => {
  assert.deepEqual(directives(transport,"User"),["aeqh-transport"]);
  assert.deepEqual(directives(transport,"Group"),["aeqh-transport"]);
  assert.deepEqual(directives(transport,"LoadCredential"),["bootstrap-token:/etc/aeqh-native/bootstrap-token"]);
  assert.deepEqual(directives(transport,"BindPaths"),[]);
  assert.deepEqual(directives(transport,"ReadWritePaths"),[]);
  assert.deepEqual(directives(transport,"ProtectHome"),["yes"]);
  assert.match(socket,/^ListenStream=\/run\/aeqh-bootstrap-executor\.sock$/m);
  assert.match(socket,/^SocketUser=aeqh-transport$/m);
  assert.match(socket,/^SocketGroup=aeqh-transport$/m);
  assert.match(socket,/^SocketMode=0600$/m);
  assert.match(socket,/^Accept=no$/m);
  assert.match(socket,/^FileDescriptorName=execution$/m);
  assert.match(socket,/^Service=native-bootstrap-executor\.service$/m);
  assert.match(transport,/^Requires=native-bootstrap-executor\.socket$/m);
  const httpBranch = entry.split('=== "--http"')[1];
  assert.match(httpBranch,/requireServiceIdentity\("aeqh-transport"\)/);
  assert.match(httpBranch,/executeOverIpc\(SOCKET_PATH,args,signal\)/);
  assert.doesNotMatch(httpBranch,/createExecutor|child_process|ExecutionPool/);
});

test("HTTP command executor identity, workspace and state are separate", () => {
  assert.deepEqual(directives(executor,"User"),["aeqh-executor"]);
  assert.deepEqual(directives(executor,"Group"),["aeqh-executor"]);
  assert.deepEqual(directives(executor,"LoadCredential"),[]);
  assert.deepEqual(directives(executor,"BindPaths"),[workspace]);
  assert.deepEqual(directives(executor,"ReadWritePaths"),[workspace]);
  assert.ok(directives(executor,"Environment").includes("AEQH_WORKSPACE="+workspace));
  assert.ok(directives(executor,"Environment").includes("AEQH_EXEC_HOME=/var/lib/aeqh-native-executor"));
  assert.deepEqual(directives(executor,"WorkingDirectory"),["/var/lib/aeqh-native-executor"]);
  assert.ok(directives(executor,"ExecStartPre").includes("/usr/bin/test -O "+workspace));
  assert.deepEqual(directives(executor,"ProtectHome"),["tmpfs"]);
  assert.match(executorSource,/requireServiceIdentity\("aeqh-executor"\)/);
  assert.match(executorSource,/process\.env\.CREDENTIALS_DIRECTORY \|\| process\.env\.SSH_AUTH_SOCK/);
  assert.match(executorSource,/requireInheritedListener\(\)/);
  assert.match(executorSource,/requireCloseOnExec\(fd\)/);
  assert.match(executorSource,/listen\(\{fd\}/);
});

test("default executor cannot create Unix sockets, access host /run or use host network", () => {
  assert.deepEqual(directives(executor,"TemporaryFileSystem"),["/run:ro"]);
  assert.deepEqual(directives(executor,"RestrictAddressFamilies"),["AF_INET AF_INET6"]);
  assert.deepEqual(directives(executor,"PrivateNetwork"),["yes"]);
  assert.match(executor,/^InaccessiblePaths=.*\/etc\/aeqh-native/m);
  assert.match(executor,/^InaccessiblePaths=.*\/var\/snap\/lxd/m);
  assert.match(executor,/^SystemCallFilter=.*@debug.*process_vm_readv.*process_vm_writev/m);
  assert.match(executor,/^PartOf=native-bootstrap\.service$/m);
  assert.match(socket,/^PartOf=native-bootstrap\.service$/m);
  for (const unit of [transport,executor]) {
    assert.deepEqual(directives(unit,"DynamicUser"),["no"]);
    assert.deepEqual(directives(unit,"ProtectSystem"),["strict"]);
    assert.deepEqual(directives(unit,"NoNewPrivileges"),["yes"]);
    assert.deepEqual(directives(unit,"CapabilityBoundingSet"),[""]);
    assert.deepEqual(directives(unit,"AmbientCapabilities"),[""]);
    assert.deepEqual(directives(unit,"ProtectProc"),["invisible"]);
    assert.deepEqual(directives(unit,"PrivateIPC"),["yes"]);
    assert.deepEqual(directives(unit,"PrivateDevices"),["yes"]);
    assert.deepEqual(directives(unit,"RestrictNamespaces"),["yes"]);
    assert.deepEqual(directives(unit,"RuntimeMaxSec"),["24h"]);
  }
});

test("no global Git ownership trust or caller-controlled child environment", () => {
  const src=read("execution-service.mjs");
  assert.doesNotMatch(src,/GIT_CONFIG_(COUNT|KEY_|VALUE_)|safe\.directory/);
  assert.match(src,/allowLocalAgent = false/);
  assert.match(src,/allowLocalAgent && process\.env\.SSH_AUTH_SOCK/);
});
