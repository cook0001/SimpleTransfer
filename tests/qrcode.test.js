import assert from 'node:assert/strict';
import test from 'node:test';
import jsQR from 'jsqr';
import qrcode from 'qrcode-generator';

test('generated QR matrix decodes back to the exact pairing URL', () => {
  const testUrls = [
    'https://transfer.example.com/#room=482910',
    'https://192.168.1.42:3000/#room=918273&fp=AA%3ABB%3ACC%3ADD%3AEE%3AFF',
  ];

  for (const url of testUrls) {
    const qr = qrcode(0, 'M');
    qr.addData(url, 'Byte');
    qr.make();

    const count = qr.getModuleCount();
    const quiet = 4;
    const scale = 6;
    const total = (count + quiet * 2) * scale;
    const rgba = new Uint8ClampedArray(total * total * 4);
    rgba.fill(255);

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (!qr.isDark(r, c)) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const x = (c + quiet) * scale + dx;
            const y = (r + quiet) * scale + dy;
            const idx = (y * total + x) * 4;
            rgba[idx] = 0;
            rgba[idx + 1] = 0;
            rgba[idx + 2] = 0;
            rgba[idx + 3] = 255;
          }
        }
      }
    }

    const decoded = jsQR(rgba, total, total);
    assert.ok(decoded, `QR code failed to decode for ${url}`);
    assert.equal(decoded.data, url);
  }
});
