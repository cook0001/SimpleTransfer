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
