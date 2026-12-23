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

import fs from 'node:fs';
import path from 'node:path';

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Strips path separators, traversal segments, control bytes, leading dots,
 * and reserved characters so incoming peer filenames cannot escape downloadDir.
 */
export function sanitizeFilename(rawName) {
  if (typeof rawName !== 'string') return 'unnamed-file';

  // Split on both POSIX and Windows separators regardless of host OS
  const leaf = rawName.split(/[\\/]/).pop() || '';
  let cleaned = leaf
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'unnamed-file';
  }

  const ext = path.extname(cleaned);
  let stem = ext ? cleaned.slice(0, -ext.length) : cleaned;
  if (!stem) {
    stem = 'unnamed-file';
  }
  if (RESERVED_WINDOWS_NAMES.test(stem)) {
    stem = `_${stem}`;
  }

  const maxStemLen = Math.max(1, 200 - ext.length);
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen);
  }

  return `${stem}${ext}`;
}

export function isPathInsideDir(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedBase, resolvedCandidate);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function resolveUniqueTargetPath(downloadDir, rawName) {
  fs.mkdirSync(downloadDir, { recursive: true });
  const safeName = sanitizeFilename(rawName);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;

  let candidate = path.resolve(downloadDir, safeName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.resolve(downloadDir, `${stem} (${counter})${ext}`);
    counter += 1;
  }

  if (!isPathInsideDir(downloadDir, candidate)) {
    throw new Error('Resolved file path escapes download directory');
  }
  return candidate;
}

export function getPartFilePath(downloadDir, fileId) {
  if (typeof fileId !== 'string' || !/^[a-f0-9]{16}$/.test(fileId)) {
    throw new Error('Invalid fileId');
  }
  fs.mkdirSync(downloadDir, { recursive: true });
  const partPath = path.resolve(downloadDir, `.simpletransfer-${fileId}.part`);
  if (!isPathInsideDir(downloadDir, partPath)) {
    throw new Error('Part file path escapes download directory');
  }
  return partPath;
}
