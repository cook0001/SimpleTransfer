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

import qrcode from '/vendor/qrcode.mjs';

export function buildQrMatrix(text, errorCorrectionLevel = 'M') {
  const qr = qrcode(0, errorCorrectionLevel);
  qr.addData(String(text), 'Byte');
  qr.make();

  const count = qr.getModuleCount();
  const matrix = Array.from({ length: count }, (_, row) =>
    Array.from({ length: count }, (_, col) => qr.isDark(row, col))
  );
  return matrix;
}

export function renderQrToSvgElement(text, size = 220, errorCorrectionLevel = 'M') {
  const matrix = buildQrMatrix(text, errorCorrectionLevel);
  const count = matrix.length;
  const quietZone = 4;
  const totalModules = count + quietZone * 2;

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('xmlns', ns);
  svg.setAttribute('viewBox', `0 0 ${totalModules} ${totalModules}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Room pairing QR code');

  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(totalModules));
  bg.setAttribute('height', String(totalModules));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  let pathData = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (matrix[row][col]) {
        pathData += `M${col + quietZone},${row + quietZone}h1v1h-1z`;
      }
    }
  }

  const modules = document.createElementNS(ns, 'path');
  modules.setAttribute('d', pathData);
  modules.setAttribute('fill', '#111318');
  svg.appendChild(modules);

  return svg;
}
