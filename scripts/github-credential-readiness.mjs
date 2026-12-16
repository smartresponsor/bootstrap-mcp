import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const configKeys = [
  'credential.helper', 'user.signingkey', 'gpg.format', 'gpg.ssh.program',
  'gpg.ssh.allowedSignersFile', 'commit.gpgsign', 'core.sshCommand'
];

export function classifyOrigin(url) {
  const safe = url.trim();
  if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(safe)) return 'HTTPS';
  if (/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(safe)) return 'SSH';
  return 'UNSUPPORTED';
}

// Only known commands are invoked. Never emit stdout/stderr, config values,
// environment values, credential paths, tokens, SSH key data or agent identities.
function run(command, args, { capture = false } = {}) {
  try {
    const child = spawnSync(command, args, {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
      stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'],
      maxBuffer: 64 * 1024
    });
    return { ok: child.status === 0, stdout: capture ? (child.stdout ?? '') : '' };
  } catch { return { ok: false, stdout: '' }; }
}

export function readiness({ online = false, execute = run, env = process.env } = {}) {
  const config = Object.fromEntries(configKeys.map(key =>
    [key, execute('git', ['config', '--get', key]).ok ? 'CONFIGURED' : 'UNSET']));
  const origin = execute('git', ['config', '--get', 'remote.origin.url'], { capture: true });
  const effective = execute('git', ['remote', 'get-url', 'origin'], { capture: true });
  const transport = origin.ok && effective.ok &&
    origin.stdout.trim() === effective.stdout.trim() ? classifyOrigin(origin.stdout) : 'UNSUPPORTED';
  const check = (command, args) => execute(command, args).ok ? 'PASS' : 'FAIL';
  const result = {
    sshAgent: env.SSH_AUTH_SOCK ? 'CONFIGURED' : 'UNSET',
    xdgConfigHome: env.XDG_CONFIG_HOME ? 'CONFIGURED' : 'UNSET',
    config, transport,
    githubAuth: 'NOT_RUN', githubApi: 'NOT_RUN', gitRead: 'NOT_RUN',
    signing: 'NOT_QUALIFIED', push: 'NOT_QUALIFIED', admission: 'NOT_QUALIFIED'
  };
  if (online) {
    result.githubAuth = check('gh', ['auth', 'status', '--hostname', 'github.com']);
    result.githubApi = check('gh', ['api', '--hostname', 'github.com', 'user', '--silent']);
    // Probe only a recognized, credential-free GitHub origin. No remote
    // rewrites, force-push, custom SSH flags, or credential-store reads.
    result.gitRead = transport === 'UNSUPPORTED'
      ? 'NOT_RUN_UNSUPPORTED_ORIGIN'
      : check('git', ['-c', 'credential.interactive=never', 'ls-remote', '--exit-code', 'origin', 'HEAD']);
    result.admission = [result.githubAuth, result.githubApi, result.gitRead].every(x => x === 'PASS')
      ? 'READ_ONLY_PASS_NOT_QUALIFIED' : 'BLOCKED';
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--online')) {
    console.error('Usage: node scripts/github-credential-readiness.mjs [--online]');
    process.exitCode = 64;
  } else {
    const result = readiness({ online: args.length === 1 });
    console.log(JSON.stringify(result));
    if (result.admission === 'BLOCKED') process.exitCode = 2;
  }
}
