import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  getPartFilePath,
  isPathInsideDir,
  resolveUniqueTargetPath,
  sanitizeFilename,
} from '../lib/files.js';

test('sanitizeFilename neutralizes traversal, dotfiles, control chars, and Windows reserved names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('..\\..\\Windows\\System32\\cmd.exe'), 'cmd.exe');
  assert.equal(sanitizeFilename('..'), 'unnamed-file');
  assert.equal(sanitizeFilename('.'), 'unnamed-file');
  assert.equal(sanitizeFilename('.bashrc'), 'bashrc');
  assert.equal(sanitizeFilename('...hidden.txt'), 'hidden.txt');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFilename('nul'), '_nul');
  assert.equal(sanitizeFilename('bad\x00name<script>.png'), 'badname_script_.png');

  const veryLong = `${'a'.repeat(300)}.tar.gz`;
  const sanitized = sanitizeFilename(veryLong);
  assert.ok(sanitized.length <= 200);
  assert.ok(sanitized.endsWith('.gz'));
});

test('resolveUniqueTargetPath creates non-colliding paths inside downloadDir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletransfer-files-'));
  try {
    const p1 = resolveUniqueTargetPath(dir, '../report.pdf');
    assert.equal(p1, path.join(dir, 'report.pdf'));
    assert.ok(isPathInsideDir(dir, p1));
    fs.writeFileSync(p1, '1');

    const p2 = resolveUniqueTargetPath(dir, 'report.pdf');
    assert.equal(p2, path.join(dir, 'report (1).pdf'));
    fs.writeFileSync(p2, '2');

    const p3 = resolveUniqueTargetPath(dir, 'report.pdf');
    assert.equal(p3, path.join(dir, 'report (2).pdf'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getPartFilePath validates fileId strictly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletransfer-part-'));
  try {
    const valid = getPartFilePath(dir, '0123456789abcdef');
    assert.ok(isPathInsideDir(dir, valid));
    assert.throws(() => getPartFilePath(dir, '../escape'));
    assert.throws(() => getPartFilePath(dir, 'short'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
