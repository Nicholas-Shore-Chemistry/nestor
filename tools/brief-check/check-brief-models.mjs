#!/usr/bin/env node
// Checks the `Models:` header of NestOr briefs (orchestration/BRIEF-*.md) against the seat rule of
// docs/writing-briefs.md ("Models and effort"): an Opus implementation seat needs its reason in brackets, either a
// security part or `complex: <what makes it hard>`; Opus review seats need none; no effort high set up front.
//
// Two uses:
//   node check-brief-models.mjs <brief.md>...      CLI: prints findings, exit 1 on any
//   as a Claude Code PostToolUse hook (Write|Edit|MultiEdit|Bash), JSON on stdin: checks the brief the tool wrote
//   (Bash: briefs named in the command, or changed in the last 120 s), exit 2 with findings on stderr, so the
//   agent sees them and fixes the brief.
import fs from 'node:fs';
import path from 'node:path';

const SECURITY = /secur|auth|login|credential|secret|token|identit|role|access|permission|gate|lock|csp|migration|injection|sandbox|privacy/i;
const COMPLEX = /\bcomplex:\s*[^\s)]/i;
const REVIEW = /\breview/i;
const BRIEF = /(^|\/)orchestration\/BRIEF-[^/]*\.md$/;
const HEADER_END = /^(Grunt|Reads|Project root|Tracker|Pathway|Minors|Closing):|^#|^\s*$/;

// Split on ';' and '. ' outside brackets.
function seats(text) {
  const out = []; let depth = 0, cur = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === ';' || (c === '.' && /\s/.test(text[i + 1] || ' ')))) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const outside = (s) => s.replace(/\([^)]*\)/g, '');
const inside = (s) => (s.match(/\(([^)]*)\)/g) || []).join(' ');

export function check(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const start = lines.findIndex((l) => l.startsWith('Models:'));
  if (start < 0) return [`${file}: no "Models:" header`];
  let text = lines[start].slice('Models:'.length);
  for (let i = start + 1; i < lines.length && !HEADER_END.test(lines[i]); i++) text += ' ' + lines[i];
  const found = [];
  for (const s of seats(text)) {
    const o = outside(s);
    if (/\beffort high\b/i.test(o)) found.push(`effort high set up front: "${s}". Use medium; NestOr escalates at fix round 3.`);
    const why = inside(s);
    if (/\bopus\b/i.test(o) && !REVIEW.test(o) && !SECURITY.test(why) && !COMPLEX.test(why))
      found.push(`Opus without a reason in brackets: "${s}". Use Sonnet (an Opus review may catch the hard parts), or name the security part, or write "(complex: <what makes it hard>)".`);
  }
  return found.map((f) => `${path.basename(file)}: ${f}`);
}

function hook(input) {
  const ti = input.tool_input || {};
  const cwd = input.cwd || process.cwd();
  let files = [];
  if (ti.file_path) files = [ti.file_path];
  else if (typeof ti.command === 'string' && /BRIEF-/.test(ti.command)) {
    const named = ti.command.match(/[\w./~-]*BRIEF-[\w.-]*\.md/g) || [];
    files = named.map((f) => path.resolve(cwd, f));
    const dir = path.join(cwd, 'orchestration');
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (/^BRIEF-.*\.md$/.test(f) && Date.now() - fs.statSync(p).mtimeMs < 120000) files.push(p);
    }
  }
  const slash = (f) => f.replace(/\\/g, '/'); // Windows paths
  files = [...new Set(files)].filter((f) => BRIEF.test(slash(f)) && !/\/archive\//.test(slash(f)) && fs.existsSync(f));
  const found = files.flatMap(check);
  if (found.length) {
    process.stderr.write(`Brief model rule (writing-briefs.md, "Models and effort"): Opus builds only for security-relevant or complex work, reason in brackets; no up-front effort high.\n${found.join('\n')}\nFix the Models: line now.\n`);
    process.exit(2);
  }
}

if (process.argv.length > 2) {
  const found = process.argv.slice(2).flatMap(check);
  if (found.length) { console.log(found.join('\n')); process.exit(1); }
  console.log('OK');
} else {
  let raw = '';
  process.stdin.on('data', (d) => (raw += d));
  process.stdin.on('end', () => { try { hook(JSON.parse(raw)); } catch { /* never block on a parse error */ } });
}
