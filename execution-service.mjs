import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { ExecutionPool, executionScope, integerSetting } from "./execution-pool.mjs";
import { executionInput } from "./execution-input.mjs";

const interpreters = {
  bash: ["/usr/bin/bash", [], ".sh"],
  python: ["/usr/bin/python3", ["-I", "-B"], ".py"],
  powershell: ["/usr/bin/pwsh", ["-NoProfile", "-NonInteractive", "-File"], ".ps1"]
};
const inlineInterpreters = {
  bash: ["/usr/bin/bash", ["--noprofile", "--norc", "-c"]],
  python: ["/usr/bin/python3", ["-I", "-B", "-c"]],
  powershell: ["/usr/bin/pwsh", ["-NoProfile", "-NonInteractive", "-Command"]]
};

export function createExecutor({ workspace = process.env.AEQH_WORKSPACE,
  execHome = process.env.AEQH_EXEC_HOME, allowLocalAgent = false } = {}) {
  if (process.getuid?.() === 0) throw Error("Native engineering worker must not run as root");
  if (!workspace) throw Error("Dedicated workspace required");
  const root = realpathSync(workspace);
  if (!statSync(root).isDirectory() || root === "/") throw Error("Dedicated workspace required");
  const pool = new ExecutionPool({
    concurrency: integerSetting("AEQH_MAX_CONCURRENCY", 4, 1, 16),
    queueLimit: integerSetting("AEQH_MAX_QUEUE", 16, 0, 128)
  });
  function resolveInside(relative, type) {
    if (path.isAbsolute(relative)) throw Error("Relative path required");
    const resolved = realpathSync(path.resolve(root, relative));
    if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Error("Outside admitted workspace");
    const s = statSync(resolved);
    if (type === "file" ? !s.isFile() : !s.isDirectory()) throw Error("Invalid path type");
    return resolved;
  }
  return async function execute(raw, signal) {
    const parsed = executionInput.safeParse(raw);
    if (!parsed.success) return {ok:false,status:"INVALID_INPUT",error:"Invalid execution arguments"};
    const { interpreter, scriptPath, command, cwd, args, timeoutMs } = parsed.data;
    let script, directory;
    if ((scriptPath === undefined) === (command === undefined) || (command !== undefined && args.length)) {
      return {ok:false,status:"INVALID_INPUT",error:"Supply exactly one of scriptPath or command; args are for scriptPath only"};
    }
    if (cwd === undefined || cwd.trim() === "") {
      return {ok:false,status:"CWD_REQUIRED",error:'Specify a workspace-relative cwd. Use "." only for intentionally workspace-wide execution.'};
    }
    try {
      directory = resolveInside(cwd, "directory");
      if (scriptPath !== undefined) {
        script = resolveInside(scriptPath, "file");
        if (!script.endsWith(interpreters[interpreter][2])) throw Error("Interpreter and extension mismatch");
      }
    } catch(e) { return {ok:false,status:"PATH_REJECTED",error:e.message}; }
    const [exe,prefix] = command === undefined ? interpreters[interpreter] : inlineInterpreters[interpreter];
    return pool.run({
      exe, argv: command === undefined ? [...prefix,script,...args] : [...prefix,command],
      directory, scope: executionScope(root, directory), timeoutMs,
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        HOME: execHome ?? root,
        LANG: "C.UTF-8",
        ...(allowLocalAgent && process.env.SSH_AUTH_SOCK ? {SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK} : {})
      }
    }, signal);
  };
}
