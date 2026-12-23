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
