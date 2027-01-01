import { requireServiceIdentity, requireInheritedListener, requireCloseOnExec } from "./service-identity.mjs";
import { createExecutor } from "./execution-service.mjs";
import { createExecutionIpc } from "./execution-ipc.mjs";

requireServiceIdentity("aeqh-executor");
if (process.env.CREDENTIALS_DIRECTORY || process.env.SSH_AUTH_SOCK) {
  throw Error("Executor may not receive service credentials or an SSH agent");
}
const fd = requireInheritedListener();
const execute = createExecutor();
let ready = false;
const server = createExecutionIpc((args, signal) => {
  if (!ready) throw Error("Executor listener not qualified");
  return execute(args, signal);
});
server.listen({fd}, () => {
  requireCloseOnExec(fd);
  ready = true;
});
process.on("SIGTERM", () => { ready = false; server.close(); });
