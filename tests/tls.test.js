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
