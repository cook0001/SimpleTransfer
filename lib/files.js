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
