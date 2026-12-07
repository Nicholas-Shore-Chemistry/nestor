import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'nestor', 'scripts', 'check-brief-models.mjs');

function brief(models) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-check-'));
  fs.mkdirSync(path.join(dir, 'orchestration'));
  const file = path.join(dir, 'orchestration', 'BRIEF-T1-test.md');
  fs.writeFileSync(file, `# Brief T1\n\nPathway: slow\n${models}\nGrunt: off\n\n## Goal\n\nx\n`);
  return { dir, file };
}

const cli = (file) => spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
const hook = (input) => spawnSync(process.execPath, [script], { input: JSON.stringify(input), encoding: 'utf8' });

test('Sonnet seats at medium pass', () => {
  const { file } = brief('Models: T1 Sonnet, effort medium; T2 Sonnet, effort low. One review, Sonnet, effort medium.');
  const r = cli(file);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /OK/);
});

test('Opus with a security reason in brackets passes', () => {
  const { file } = brief('Models: T1 Opus, effort medium (session token handling); T2 Sonnet, effort medium.');
  assert.equal(cli(file).status, 0);
});

test('Opus without a security reason fails', () => {
  const { file } = brief('Models: T1 Opus, effort medium (three screens must agree); T2 Sonnet, effort medium.');
  const r = cli(file);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Opus without a reason/);
});

test('Opus with a complex: reason passes, an empty one fails', () => {
  assert.equal(cli(brief('Models: T1 Opus, effort medium (complex: incremental layout must stay linear).').file).status, 0);
  assert.equal(cli(brief('Models: T1 Opus, effort medium (complex:).').file).status, 1);
});

test('an Opus review seat needs no reason, but not at effort high', () => {
  assert.equal(cli(brief('Models: T1 Sonnet, effort medium. One review, Opus, effort medium.').file).status, 0);
  assert.equal(cli(brief('Models: T1 Sonnet, effort medium. One review, Opus, effort high.').file).status, 1);
});

test('effort high up front fails, also on a continuation line', () => {
  const { file } = brief('Models: T1 Sonnet, effort medium;\n  T2 Sonnet, effort high.');
  const r = cli(file);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /effort high set up front/);
});

test('effort high inside brackets is not a seat', () => {
  const { file } = brief('Models: T1 Sonnet, effort medium (high only at fix round 3, never effort high up front).');
  assert.equal(cli(file).status, 0);
});

test('missing Models line is reported', () => {
  const { file } = brief('Grunt: on');
  assert.match(cli(file).stdout, /no "Models:" header/);
});

test('hook: Write of a bad brief exits 2 with findings on stderr', () => {
  const { dir, file } = brief('Models: T1 Opus, effort high.');
  const r = hook({ tool_name: 'Write', cwd: dir, tool_input: { file_path: file } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Fix the Models: line now/);
  assert.match(r.stderr, /effort high/);
  assert.match(r.stderr, /Opus without a reason/);
});

test('hook: Bash that names a brief is checked', () => {
  const { dir } = brief('Models: T1 Opus, effort medium.');
  const r = hook({ tool_name: 'Bash', cwd: dir, tool_input: { command: 'sed -n 1,5p orchestration/BRIEF-T1-test.md' } });
  assert.equal(r.status, 2);
});

test('hook: other files, archived briefs and bad input pass', () => {
  const { dir } = brief('Models: T1 Opus, effort high.');
  const other = path.join(dir, 'notes.md');
  fs.writeFileSync(other, 'Models: T1 Opus, effort high.\n');
  assert.equal(hook({ tool_name: 'Write', cwd: dir, tool_input: { file_path: other } }).status, 0);
  fs.mkdirSync(path.join(dir, 'orchestration', 'archive'));
  const arch = path.join(dir, 'orchestration', 'archive', 'BRIEF-old.md');
  fs.writeFileSync(arch, 'Models: T1 Opus, effort high.\n');
  assert.equal(hook({ tool_name: 'Write', cwd: dir, tool_input: { file_path: arch } }).status, 0);
  const r = spawnSync(process.execPath, [script], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});
