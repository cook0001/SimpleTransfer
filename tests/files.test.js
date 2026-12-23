// SPDX-License-Identifier: CPAL-1.0
// Copyright (c) 2026 Daniel Cook (cook0001), d/b/a PatchCraft. All Rights Reserved.
//
// The contents of this file are subject to the Common Public Attribution License
// Version 1.0 (the "License"); you may not use this file except in compliance
// with the License. You may obtain a copy of the License at
// https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla
// Public License Version 1.1 but Sections 14 and 15 have been added to cover use
// of software over a computer network and provide for limited attribution for
// the Original Developer. In addition, Exhibit A has been modified to be
// consistent with Exhibit B.
//
// Software distributed under the License is distributed on an "AS IS" basis,
// WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for
// the specific language governing rights and limitations under the License.
//
// The Original Code is SimpleTransfer.
// The Initial Developer of the Original Code is Daniel Cook (cook0001).
// Commercial dual-licensing is available at https://patchcraft.dev/licensing/.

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
