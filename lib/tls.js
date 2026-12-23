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

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

function encodeLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), encodeLength(buf.length), buf]);
}

function derSequence(items) {
  return derTag(0x30, items);
}

function derSet(items) {
  return derTag(0x31, items);
}

function derInteger(buf) {
  let bytes = Buffer.isBuffer(buf) ? buf : Buffer.from([buf]);
  // Strip redundant leading zero bytes while preserving positive sign bit
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  bytes = bytes.subarray(start);
  if (bytes[0] & 0x80) {
    bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  }
  return derTag(0x02, bytes);
}

function derBitString(buf, unusedBits = 0) {
  return derTag(0x03, [Buffer.from([unusedBits]), buf]);
}

function derOctetString(buf) {
  return derTag(0x04, buf);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const encoded = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      encoded.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...encoded);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8String(str) {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const yy = pad(date.getUTCFullYear() % 100);
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function encodeIpBytes(ip) {
  if (net.isIPv4(ip)) {
    return Buffer.from(ip.split('.').map(Number));
  }
  if (net.isIPv6(ip)) {
    const clean = ip.split('%')[0];
    const [left, right] = clean.split('::');
    const leftParts = left ? left.split(':').filter(Boolean) : [];
    const rightParts = right ? right.split(':').filter(Boolean) : [];
    const missing = 8 - (leftParts.length + rightParts.length);
    const full = [...leftParts, ...Array(Math.max(0, missing)).fill('0'), ...rightParts];
    const buf = Buffer.alloc(16);
    for (let i = 0; i < 8; i++) {
      buf.writeUInt16BE(parseInt(full[i] || '0', 16), i * 2);
    }
    return buf;
  }
  return null;
}

function buildSanExtension(dnsNames, ipAddresses) {
  const generalNames = [];
  for (const name of dnsNames) {
    generalNames.push(derTag(0x82, Buffer.from(name, 'ascii')));
  }
  for (const ip of ipAddresses) {
    const raw = encodeIpBytes(ip);
    if (raw) {
      generalNames.push(derTag(0x87, raw));
    }
  }
  const sanValue = derSequence(generalNames);
  return derSequence([derOid('2.5.29.17'), derOctetString(sanValue)]);
}

function buildExtension(oid, critical, valueDer) {
  const items = [derOid(oid)];
  if (critical) items.push(derTag(0x01, Buffer.from([0xff])));
  items.push(derOctetString(valueDer));
  return derSequence(items);
}

function toPem(der, label) {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * Generates an ECDSA P-256 self-signed X.509 v3 certificate covering localhost and LAN IPs.
 * Validity is capped at 365 days to stay within Apple/Chrome leaf-certificate limits.
 */
export function generateSelfSignedCert({
  commonName = 'SimpleTransfer Local',
  dnsNames = ['localhost'],
  ipAddresses = ['127.0.0.1', '::1'],
  validityDays = 365,
} = {}) {
  const uniqueDns = [...new Set(dnsNames.filter((d) => typeof d === 'string' && /^[a-zA-Z0-9.-]+$/.test(d)))];
  const uniqueIps = [...new Set(ipAddresses.filter((ip) => net.isIP(ip) !== 0))];

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });

  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const sigAlg = derSequence([derOid('1.2.840.10045.4.3.2')]); // ecdsa-with-SHA256
  const name = derSequence([
    derSet([derSequence([derOid('2.5.4.3'), derUtf8String(commonName)])]),
  ]);

  const now = Date.now();
  const notBefore = new Date(now - 5 * 60 * 1000);
  const notAfter = new Date(now + validityDays * 24 * 60 * 60 * 1000);
  const validity = derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]);

  const basicConstraints = buildExtension('2.5.29.19', true, derSequence([]));
  const keyUsage = buildExtension('2.5.29.15', true, derBitString(Buffer.from([0xa0]), 5));
  const extKeyUsage = buildExtension('2.5.29.37', false, derSequence([derOid('1.3.6.1.5.5.7.3.1')]));
  const sanExt = buildSanExtension(uniqueDns, uniqueIps);

  const extensions = derTag(0xa3, derSequence([basicConstraints, keyUsage, extKeyUsage, sanExt]));

  const tbsCertificate = derSequence([
    derTag(0xa0, derInteger(2)), // v3
    derInteger(serial),
    sigAlg,
    name,
    validity,
    name,
    spkiDer,
    extensions,
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([tbsCertificate, sigAlg, derBitString(signature, 0)]);
  const certPem = toPem(certDer, 'CERTIFICATE');
  const x509 = new crypto.X509Certificate(certPem);

  return {
    key: keyPem,
    cert: certPem,
    fingerprint256: x509.fingerprint256,
    validTo: x509.validTo,
  };
}

/**
 * Loads a cached TLS certificate from certDir if still valid (> 30 days) and covering
 * all required IP addresses; otherwise generates and persists a fresh one.
 */
export function loadOrCreateLocalCert(certDir, ipAddresses = []) {
  const requiredIps = [...new Set(['127.0.0.1', '::1', ...ipAddresses.filter((ip) => net.isIP(ip) !== 0)])];
  const keyPath = certDir ? path.join(certDir, 'local-key.pem') : null;
  const certPath = certDir ? path.join(certDir, 'local-cert.pem') : null;

  if (keyPath && certPath && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    try {
      const key = fs.readFileSync(keyPath, 'utf8');
      const cert = fs.readFileSync(certPath, 'utf8');
      const x509 = new crypto.X509Certificate(cert);
      const msRemaining = Date.parse(x509.validTo) - Date.now();
      const sanEntries = (x509.subjectAltName || '').split(',').map((s) => s.trim());
      const sanIpHex = new Set(
        sanEntries
          .filter((entry) => entry.startsWith('IP Address:'))
          .map((entry) => encodeIpBytes(entry.slice('IP Address:'.length)))
          .filter(Boolean)
          .map((buf) => buf.toString('hex'))
      );
      const coversAllIps = requiredIps.every((ip) => {
        const encoded = encodeIpBytes(ip);
        return encoded && sanIpHex.has(encoded.toString('hex'));
      });

      if (msRemaining > 30 * 24 * 60 * 60 * 1000 && coversAllIps) {
        return {
          key,
          cert,
          fingerprint256: x509.fingerprint256,
          validTo: x509.validTo,
        };
      }
    } catch {
      // Regenerate below if cached cert is unreadable or corrupt
    }
  }

  const generated = generateSelfSignedCert({
    dnsNames: ['localhost'],
    ipAddresses: requiredIps,
  });

  if (certDir && keyPath && certPath) {
    fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyPath, generated.key, { mode: 0o600 });
    fs.writeFileSync(certPath, generated.cert, { mode: 0o644 });
  }

  return generated;
}
