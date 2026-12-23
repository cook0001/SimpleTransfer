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
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import test from 'node:test';
import { generateSelfSignedCert, loadOrCreateLocalCert } from '../lib/tls.js';

test('generateSelfSignedCert creates valid X.509 v3 cert with SANs and works in HTTPS handshake', async () => {
  const generated = generateSelfSignedCert({
    dnsNames: ['localhost'],
    ipAddresses: ['127.0.0.1', '192.168.1.42'],
  });

  const x509 = new crypto.X509Certificate(generated.cert);
  assert.equal(x509.fingerprint256, generated.fingerprint256);
  assert.ok(x509.subjectAltName.includes('DNS:localhost'));
  assert.ok(x509.subjectAltName.includes('IP Address:127.0.0.1'));
  assert.ok(x509.subjectAltName.includes('IP Address:192.168.1.42'));

  const validityDays = (Date.parse(x509.validTo) - Date.parse(x509.validFrom)) / (24 * 60 * 60 * 1000);
  assert.ok(validityDays > 360 && validityDays <= 366);

  const server = https.createServer({ key: generated.key, cert: generated.cert }, (_req, res) => {
    res.end('ok');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const peerFingerprint = await new Promise((resolve, reject) => {
      const socket = tls.connect(
        { host: '127.0.0.1', port, rejectUnauthorized: false },
        () => {
          const peerCert = socket.getPeerCertificate();
          socket.end();
          resolve(peerCert.fingerprint256);
        }
      );
      socket.on('error', reject);
    });
    assert.equal(peerFingerprint, generated.fingerprint256);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('loadOrCreateLocalCert caches cert and regenerates when LAN IPs change', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpletransfer-tls-'));
  try {
    const first = loadOrCreateLocalCert(tmpDir, ['192.168.1.10']);
    const second = loadOrCreateLocalCert(tmpDir, ['192.168.1.10']);
    assert.equal(first.fingerprint256, second.fingerprint256);

    const third = loadOrCreateLocalCert(tmpDir, ['192.168.1.10', '10.0.0.5']);
    assert.notEqual(first.fingerprint256, third.fingerprint256);
    const x509 = new crypto.X509Certificate(third.cert);
    assert.ok(x509.subjectAltName.includes('IP Address:10.0.0.5'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
