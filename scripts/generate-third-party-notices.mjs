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
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_PATH = path.join(ROOT, 'THIRD-PARTY-NOTICES.txt');
const PKG_JSON = path.join(ROOT, 'package.json');
const LOCK_JSON = path.join(ROOT, 'package-lock.json');
const CARGO_LOCK = path.join(ROOT, 'src-tauri', 'Cargo.lock');

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function findLicenseFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const lic = [];
  const notices = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const up = e.name.toUpperCase();
    if (/^(LICENSE|LICENCE|COPYING|UNLICENSE)(\.|$)/.test(up)) {
      lic.push(path.join(dir, e.name));
    } else if (/^NOTICE(\.|$)/.test(up)) {
      notices.push(path.join(dir, e.name));
    }
  }
  return [...lic.sort(), ...notices.sort()];
}

function collectNpmPackages() {
  const results = [];
  if (!fs.existsSync(LOCK_JSON)) return results;
  const lock = JSON.parse(fs.readFileSync(LOCK_JSON, 'utf8'));
  const pkgs = lock.packages || {};
  const seen = new Set();

  for (const [pkgPath, meta] of Object.entries(pkgs)) {
    if (!pkgPath || pkgPath === '') continue;
    if (meta.dev === true || meta.devOptional === true) continue;
    const absDir = path.join(ROOT, pkgPath);
    const pjPath = path.join(absDir, 'package.json');
    let name = meta.name || pkgPath.replace(/^.*node_modules\//, '');
    let version = meta.version || 'unknown';
    let license = meta.license || 'UNKNOWN';
    let author = '';
    if (fs.existsSync(pjPath)) {
      try {
        const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
        name = pj.name || name;
        version = pj.version || version;
        if (typeof pj.license === 'string') license = pj.license;
        else if (pj.license && typeof pj.license.type === 'string') license = pj.license.type;
        if (typeof pj.author === 'string') author = pj.author;
        else if (pj.author && pj.author.name) author = pj.author.name;
      } catch {
        // fallback to lock metadata
      }
    }
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const texts = [];
    for (const lf of findLicenseFiles(absDir)) {
      try {
        const t = normalizeText(fs.readFileSync(lf, 'utf8'));
        if (t && !t.includes('/Users/') && !t.includes('/home/')) {
          texts.push({ file: path.basename(lf), text: t });
        }
      } catch {
        // ignore unreadable files
      }
    }
    results.push({ ecosystem: 'npm', name, version, license, author, texts });
  }
  return results.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function collectCargoCrates() {
  const results = [];
  if (!fs.existsSync(CARGO_LOCK)) return results;
  const raw = fs.readFileSync(CARGO_LOCK, 'utf8');
  const blocks = raw.split(/\[\[package\]\]/).slice(1);
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
  const regRoot = path.join(cargoHome, 'registry', 'src');
  const regDirs = fs.existsSync(regRoot)
    ? fs.readdirSync(regRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(regRoot, d.name))
    : [];

  const seen = new Set();
  for (const blk of blocks) {
    const nameM = blk.match(/^name\s*=\s*"([^"]+)"/m);
    const verM = blk.match(/^version\s*=\s*"([^"]+)"/m);
    const srcM = blk.match(/^source\s*=\s*"([^"]+)"/m);
    if (!nameM || !verM || !srcM) continue; // skip local workspace crate
    const name = nameM[1];
    const version = verM[1];
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let crateDir = null;
    for (const rd of regDirs) {
      const cand = path.join(rd, `${name}-${version}`);
      if (fs.existsSync(cand)) {
        crateDir = cand;
        break;
      }
    }

    let license = 'See crate license';
    const texts = [];
    if (crateDir) {
      const ctPath = path.join(crateDir, 'Cargo.toml');
      if (fs.existsSync(ctPath)) {
        const ct = fs.readFileSync(ctPath, 'utf8');
        const lm = ct.match(/^license\s*=\s*"([^"]+)"/m);
        if (lm) license = lm[1];
      }
      for (const lf of findLicenseFiles(crateDir)) {
        try {
          const t = normalizeText(fs.readFileSync(lf, 'utf8'));
          if (t && !t.includes('/Users/') && !t.includes('/home/')) {
            texts.push({ file: path.basename(lf), text: t });
          }
        } catch {
          // ignore
        }
      }
    }
    results.push({ ecosystem: 'cargo', name, version, license, author: '', texts });
  }
  return results.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function main() {
  const pj = fs.existsSync(PKG_JSON) ? JSON.parse(fs.readFileSync(PKG_JSON, 'utf8')) : {};
  const appTitle = process.env.NOTICES_APP_NAME || pj.productName || pj.name || path.basename(ROOT);
  const appLicense = process.env.NOTICES_APP_LICENSE || pj.license || 'See LICENSE';

  const npmPkgs = collectNpmPackages();
  const cargoPkgs = collectCargoCrates();
  const all = [...npmPkgs, ...cargoPkgs];

  // Deduplicate identical verbatim license/notice texts while mapping every package that uses each text
  const textGroups = new Map();
  for (const item of all) {
    const label = `${item.ecosystem}:${item.name}@${item.version} (${item.license})`;
    for (const { file, text } of item.texts) {
      const norm = text.replace(/[ \t]+$/gm, '');
      const key = `${file}::${norm}`;
      if (!textGroups.has(key)) {
        textGroups.set(key, { file, text: norm, packages: [] });
      }
      textGroups.get(key).packages.push(label);
    }
  }

  const lines = [];
  lines.push(`${appTitle} — Third-Party Open-Source Software Notices`);
  lines.push('Copyright (c) 2026 Daniel Cook (cook0001), d/b/a PatchCraft. All Rights Reserved.');
  lines.push(`Application License: ${appLicense} (see LICENSE).`);
  lines.push('');
  lines.push('This distribution incorporates the third-party open-source packages listed below,');
  lines.push('each governed by its own license terms. Verbatim license and NOTICE texts follow');
  lines.push('the component inventory.');
  lines.push('');
  lines.push('================================================================================');
  lines.push(`COMPONENT INVENTORY (${npmPkgs.length} npm runtime packages, ${cargoPkgs.length} Rust crates)`);
  lines.push('================================================================================');
  lines.push('');

  if (npmPkgs.length > 0) {
    lines.push('--- JavaScript / TypeScript Runtime Dependencies (npm) ---');
    for (const p of npmPkgs) {
      const auth = p.author ? ` — ${p.author}` : '';
      lines.push(`- ${p.name}@${p.version} [${p.license}]${auth}`);
    }
    lines.push('');
  }

  if (cargoPkgs.length > 0) {
    lines.push('--- Rust / Tauri Native Crates (Cargo) ---');
    for (const p of cargoPkgs) {
      lines.push(`- ${p.name}@${p.version} [${p.license}]`);
    }
    lines.push('');
  }

  lines.push('================================================================================');
  lines.push(`VERBATIM THIRD-PARTY LICENSE & NOTICE TEXTS (${textGroups.size} unique texts)`);
  lines.push('================================================================================');

  let idx = 1;
  for (const group of textGroups.values()) {
    lines.push('');
    lines.push('--------------------------------------------------------------------------------');
    lines.push(`[${idx}] ${group.file} — Applies to (${group.packages.length}):`);
    for (const pkg of group.packages) {
      lines.push(`    * ${pkg}`);
    }
    lines.push('--------------------------------------------------------------------------------');
    lines.push('');
    lines.push(group.text);
    idx += 1;
  }

  const finalText = lines.join('\n') + '\n';
  fs.writeFileSync(OUT_PATH, finalText, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, OUT_PATH)}: ${npmPkgs.length} npm, ${cargoPkgs.length} cargo, ${textGroups.size} unique license texts (${finalText.length} bytes)`);
}

main();
