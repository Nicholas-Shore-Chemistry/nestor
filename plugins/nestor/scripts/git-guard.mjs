// git-guard.mjs: PreToolUse hook on Bash (plugins/nestor/hooks/hooks.json, matcher `Bash`), for every agent and the
// main session alike. Denies blanket staging, which can commit secrets, credentials or stray files to a remote repo:
// `git add` (or `git stage`) with `-A`/`--all`, `-u`/`--update`, `-f`/`--force`, `--no-ignore-removal`, or a
// whole-tree pathspec (`.`, `./`, `*`, `:/`, `:(top)`), and `git commit` with `-a`/`--all`. Staging and committing by
// name passes. Git's global options (`-C <dir>`, `-c k=v`, `--git-dir`, ...) and `VAR=value` prefixes are skipped,
// and every part of a compound command (`&&`, `||`, `;`, `|`, `&`, subshells) is checked on its own.
// Fails open: on an internal error or input it can't read it gives no decision and the normal permission flow applies.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Shell words of `command`, with operators as separate `{ op }` entries; quotes removed, no expansion. */
function words(command) {
  const out = [];
  let cur = null;
  const push = () => {
    if (cur !== null) out.push(cur);
    cur = null;
  };
  const s = String(command ?? '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      const end = s.indexOf(ch, i + 1);
      const stop = end === -1 ? s.length : end;
      cur = (cur ?? '') + s.slice(i + 1, stop);
      i = stop;
    } else if (ch === '\\' && i + 1 < s.length) {
      cur = (cur ?? '') + s[++i];
    } else if (/\s/.test(ch) && ch !== '\n') {
      push();
    } else if ('\n;&|()`'.includes(ch) || (ch === '$' && s[i + 1] === '(')) {
      push();
      out.push({ op: ch });
      if (ch === '$') i++;
    } else {
      cur = (cur ?? '') + ch;
    }
  }
  push();
  return out;
}

/** Simple commands of `command`: arrays of plain words. */
function simpleCommands(command) {
  const cmds = [[]];
  for (const w of words(command)) {
    if (typeof w === 'string') cmds[cmds.length - 1].push(w);
    else if (cmds[cmds.length - 1].length) cmds.push([]);
  }
  return cmds.filter((c) => c.length);
}

const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
const WHOLE_TREE = new Set(['.', './', '*', ':', ':/', ':/*', ':(top)', ':(top).', ':(top)*']);
const ADD_LONG = new Set(['--all', '--update', '--force', '--no-ignore-removal']);
const COMMIT_SHORT_VALUE = new Set(['m', 'F', 'C', 'c', 't', 'S']);
const COMMIT_LONG_VALUE = new Set([
  '--message', '--file', '--template', '--author', '--date', '--reuse-message', '--reedit-message', '--fixup',
  '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
]);

function checkAdd(args) {
  let paths = false;
  for (const a of args) {
    if (!paths && a === '--') paths = true;
    else if (!paths && a.startsWith('--')) {
      if (ADD_LONG.has(a.split('=')[0])) return `git add ${a}`;
    } else if (!paths && /^-[A-Za-z]+$/.test(a)) {
      if (/[Auf]/.test(a)) return `git add ${a}`;
    } else if (WHOLE_TREE.has(a)) return `git add ${a}`;
  }
  return null;
}

function checkCommit(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return null;
    if (a.startsWith('--')) {
      if (a === '--all') return 'git commit --all';
      if (COMMIT_LONG_VALUE.has(a)) i++;
    } else if (/^-[^-]/.test(a)) {
      for (let k = 1; k < a.length; k++) {
        if (a[k] === 'a') return `git commit ${a}`;
        if (COMMIT_SHORT_VALUE.has(a[k])) {
          if (k === a.length - 1 && a[k] !== 'S') i++;
          break;
        }
      }
    }
  }
  return null;
}

/** The first blanket staging found in a Bash command line, as a short label, or null. */
export function blanketStaging(command) {
  for (const cmd of simpleCommands(command)) {
    let i = 0;
    while (i < cmd.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(cmd[i])) i++;
    if (path.basename(cmd[i] ?? '') !== 'git') continue;
    i++;
    while (i < cmd.length && cmd[i].startsWith('-')) i += GLOBAL_WITH_VALUE.has(cmd[i]) ? 2 : 1;
    const sub = cmd[i];
    const args = cmd.slice(i + 1);
    const hit = sub === 'add' || sub === 'stage' ? checkAdd(args) : sub === 'commit' ? checkCommit(args) : null;
    if (hit) return hit;
  }
  return null;
}

const deny = (reason) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
});

/** Returns the hook output object, or null to let the call pass untouched. */
export function decide(input) {
  if (input?.tool_name !== 'Bash') return null;
  const hit = blanketStaging(input.tool_input?.command);
  if (!hit) return null;
  return deny(
    `NestOr git guard: \`${hit}\` stages files wholesale and can commit secrets or stray files. Stage your own ` +
      'files by name instead (`git add <path> ...`, then `git commit -m ...`), after their writes have returned.',
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    let out = null;
    try {
      out = decide(JSON.parse(raw || '{}'));
    } catch {
      out = null;
    }
    if (out) process.stdout.write(JSON.stringify(out));
  });
  process.stdin.on('error', () => {});
}
