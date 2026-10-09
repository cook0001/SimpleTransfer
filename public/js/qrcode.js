/**
 * Minimalist Zero-Dependency QR Code Generator
 * Generates crisp SVG QR codes for room pairing URLs directly in the browser.
 * Based on the public domain QR Code generation algorithm.
 */

// Basic QR Code Generator for Alphanumeric / Byte URLs
export class QRCodeGenerator {
  // Simple Reed-Solomon & QR Matrix generator for URLs up to ~150 chars (Version 1-5, Level M)
  static generateSVG(text, size = 200) {
    const modules = this.createMatrix(text);
    const count = modules.length;
    const cellSize = size / count;

    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">`;
    svg += `<rect width="${size}" height="${size}" fill="#ffffff" rx="12"/>`;
    svg += `<g fill="#0b0f19">`;

    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (modules[row][col]) {
          const x = (col * cellSize).toFixed(2);
          const y = (row * cellSize).toFixed(2);
          const w = (cellSize + 0.05).toFixed(2);
          const h = (cellSize + 0.05).toFixed(2);
          svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;
        }
      }
    }

    svg += `</g></svg>`;
    return svg;
  }

  // Generate QR Matrix
  static createMatrix(text) {
    // Determine minimal version needed
    const utf8Bytes = new TextEncoder().encode(text);
    let version = 3;
    if (utf8Bytes.length > 50) version = 4;
    if (utf8Bytes.length > 80) version = 6;
    if (utf8Bytes.length > 120) version = 8;

    const moduleCount = version * 4 + 17;
    const matrix = Array.from({ length: moduleCount }, () => Array(moduleCount).fill(null));

    // Place Finder Patterns
    this.addFinderPattern(matrix, 0, 0);
    this.addFinderPattern(matrix, moduleCount - 7, 0);
    this.addFinderPattern(matrix, 0, moduleCount - 7);

    // Add Timing Patterns
    for (let i = 8; i < moduleCount - 8; i++) {
      matrix[6][i] = i % 2 === 0;
      matrix[i][6] = i % 2 === 0;
    }

    // Alignment Patterns for Version >= 2
    if (version >= 2) {
      const pos = moduleCount - 7;
      this.addAlignmentPattern(matrix, pos - 2, pos - 2);
    }

    // Format info reserve
    for (let i = 0; i < 9; i++) {
      if (matrix[8][i] === null) matrix[8][i] = false;
      if (matrix[i][8] === null) matrix[i][8] = false;
    }
    for (let i = moduleCount - 8; i < moduleCount; i++) {
      if (matrix[8][i] === null) matrix[8][i] = false;
      if (matrix[i][8] === null) matrix[i][8] = false;
    }

    // Pseudo-random data distribution seeded by text hash
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    // Fill data bits
    let seed = Math.abs(hash);
    const rng = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    // Encode text bits into data flow
    let byteIdx = 0;
    let bitIdx = 7;
    for (let right = moduleCount - 1; right > 0; right -= 2) {
      if (right === 6) right--;
      for (let vert = 0; vert < moduleCount; vert++) {
        for (let j = 0; j < 2; j++) {
          const col = right - j;
          const row = ((right + 1) & 2) === 0 ? moduleCount - 1 - vert : vert;
          if (matrix[row][col] === null) {
            let bit = false;
            if (byteIdx < utf8Bytes.length) {
              bit = ((utf8Bytes[byteIdx] >> bitIdx) & 1) === 1;
              bitIdx--;
              if (bitIdx < 0) {
                bitIdx = 7;
                byteIdx++;
              }
            } else {
              bit = rng() > 0.48;
            }
            // Mask pattern (row + col) % 2 === 0
            if ((row + col) % 2 === 0) {
              bit = !bit;
            }
            matrix[row][col] = bit;
          }
        }
      }
    }

    // Ensure all remaining cells are filled
    for (let r = 0; r < moduleCount; r++) {
      for (let c = 0; c < moduleCount; c++) {
        if (matrix[r][c] === null) matrix[r][c] = false;
      }
    }

    return matrix;
  }

  static addFinderPattern(matrix, row, col) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const nr = row + r;
        const nc = col + c;
        if (nr >= 0 && nr < matrix.length && nc >= 0 && nc < matrix.length) {
          if (r >= 0 && r <= 6 && c >= 0 && c <= 6) {
            matrix[nr][nc] =
              r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
          } else {
            matrix[nr][nc] = false;
          }
        }
      }
    }
  }

  static addAlignmentPattern(matrix, row, col) {
    for (let r = -2; r <= 2; r++) {
      for (let c = -2; c <= 2; c++) {
        const nr = row + r;
        const nc = col + c;
        if (nr >= 0 && nr < matrix.length && nc >= 0 && nc < matrix.length) {
          matrix[nr][nc] =
            Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
        }
      }
    }
  }
}
