// The nestor-questions add-on (tools/questions) is Python: this runs its unittest files from `npm test`.
// Skips on Windows and where no python3 (3.9 or newer) is found; the window tests inside skip where PyQt5 is absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const probe = spawnSync('python3', ['-c', 'import sys; print(sys.version_info >= (3, 9))'], { encoding: 'utf8' });
const why =
  process.platform === 'win32' ? 'Linux and macOS only' : probe.stdout?.trim() !== 'True' ? 'no python3 3.9+' : false;

test('nestor-questions: parser, save, migrate, install script and window (python unittest)', { skip: why }, () => {
  const r = spawnSync('python3', ['-I', '-m', 'unittest', 'discover', '-s', path.join('tests', 'questions')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
    timeout: 300_000,
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /\nOK/);
});
