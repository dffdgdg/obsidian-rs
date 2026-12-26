/* Offline SVG QR Code Generator (ISO/IEC 18004, Byte Mode, ECC Level L, Versions 1..15) */
window.ObsQR = (() => {
  // GF(256) tables with primitive polynomial 0x11D
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(deg) {
    let poly = [1];
    for (let i = 0; i < deg; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef === 0) continue;
      for (let j = 0; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j], coef);
      }
    }
    return buf.slice(data.length);
  }

  // ISO/IEC 18004 ECC Level L specs for versions 1..15:
  // [ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  const ECC_L = [
    null,
    [7, 1, 19, 0, 0],     // V1: 19 data
    [10, 1, 34, 0, 0],    // V2: 34
    [15, 1, 55, 0, 0],    // V3: 55
    [20, 1, 80, 0, 0],    // V4: 80
    [26, 1, 108, 0, 0],   // V5: 108
    [18, 2, 68, 0, 0],    // V6: 136
    [20, 2, 78, 0, 0],    // V7: 156
    [24, 2, 97, 0, 0],    // V8: 194
    [30, 2, 116, 0, 0],   // V9: 232
    [18, 2, 68, 2, 69],   // V10: 274
    [20, 4, 81, 0, 0],    // V11: 324
    [24, 2, 92, 2, 93],   // V12: 370
    [26, 4, 107, 0, 0],   // V13: 428
    [30, 3, 115, 1, 116], // V14: 461
    [22, 5, 87, 1, 88]    // V15: 523
  ];

  const ALIGN_POS = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70]
  ];

  function totalDataBytes(ver) {
    const [, g1b, g1d, g2b, g2d] = ECC_L[ver];
    return g1b * g1d + g2b * g2d;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 15; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const capBits = totalDataBytes(v) * 8;
      if (4 + countBits + byteLen * 8 <= capBits) return v;
    }
    return -1;
  }

  function pushBits(bits, val, len) {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  }

  function encodeCodewords(bytes, ver) {
    const dataCap = totalDataBytes(ver);
    const bits = [];
    // Byte mode indicator 0100
    pushBits(bits, 0b0100, 4);
    pushBits(bits, bytes.length, ver <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(bits, b, 8);
    // Terminator (up to 4 zero bits)
    const maxBits = dataCap * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);
    const data = new Uint8Array(dataCap);
    for (let i = 0; i < bits.length / 8; i++) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
      data[i] = byte;
    }
    let idx = bits.length / 8;
    const pads = [0xec, 0x11];
    let p = 0;
    while (idx < dataCap) {
      data[idx++] = pads[p];
      p ^= 1;
    }

    const [ecLen, g1b, g1d, g2b, g2d] = ECC_L[ver];
    const dataBlocks = [];
    const ecBlocks = [];
    let off = 0;
    for (let i = 0; i < g1b; i++) {
      const blk = data.slice(off, off + g1d);
      off += g1d;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecLen));
    }
    for (let i = 0; i < g2b; i++) {
      const blk = data.slice(off, off + g2d);
      off += g2d;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecLen));
    }

    const out = [];
    const maxDataLen = Math.max(g1d, g2d);
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
    }
    for (let i = 0; i < ecLen; i++) {
      for (const blk of ecBlocks) out.push(blk[i]);
    }
    return out;
  }

  function bchFormat(ecBits, mask) {
    const data = ((ecBits & 3) << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if ((rem >>> (i + 10)) & 1) rem ^= 0x537 << i;
    }
    return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
  }

  function bchVersion(ver) {
    let rem = ver << 12;
    for (let i = 5; i >= 0; i--) {
      if ((rem >>> (i + 12)) & 1) rem ^= 0x1f25 << i;
    }
    return (ver << 12) | (rem & 0xfff);
  }

  function buildBaseMatrix(ver) {
    const size = 17 + ver * 4;
    const mat = Array.from({ length: size }, () => new Int8Array(size)); // 0=empty, 1=dark, -1=light
    const reserved = Array.from({ length: size }, () => new Uint8Array(size));

    const setMod = (r, c, dark) => {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      mat[r][c] = dark ? 1 : -1;
      reserved[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const isDark =
            inOuter &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setMod(r, c, isDark);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Alignment patterns
    const pos = ALIGN_POS[ver];
    for (const r of pos) {
      for (const c of pos) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(r + dr, c + dc, dark);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      const dark = i % 2 === 0;
      if (!reserved[6][i]) setMod(6, i, dark);
      if (!reserved[i][6]) setMod(i, 6, dark);
    }

    // Dark module
    setMod(size - 8, 8, true);

    // Reserve format info strips
    for (let i = 0; i <= 8; i++) {
      if (!reserved[8][i]) { reserved[8][i] = 1; mat[8][i] = -1; }
      if (!reserved[i][8]) { reserved[i][8] = 1; mat[i][8] = -1; }
    }
    for (let i = 0; i < 8; i++) {
      if (!reserved[8][size - 1 - i]) { reserved[8][size - 1 - i] = 1; mat[8][size - 1 - i] = -1; }
    }
    for (let i = 0; i < 7; i++) {
      if (!reserved[size - 1 - i][8]) { reserved[size - 1 - i][8] = 1; mat[size - 1 - i][8] = -1; }
    }

    // Version info for V >= 7
    if (ver >= 7) {
      const vBits = bchVersion(ver);
      for (let i = 0; i < 18; i++) {
        const dark = ((vBits >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setMod(a, b, dark);
        setMod(b, a, dark);
      }
    }

    return { size, mat, reserved };
  }

  function placeData(mat, reserved, size, codewords) {
    const bits = [];
    for (const cw of codewords) pushBits(bits, cw, 8);
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let lr = 0; lr < 2; lr++) {
          const c = right - lr;
          if (reserved[r][c]) continue;
          const bit = bitIdx < bits.length ? bits[bitIdx++] : 0;
          mat[r][c] = bit ? 1 : -1;
        }
      }
      upward = !upward;
    }
  }

  function maskBit(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function writeFormat(mat, size, mask) {
    const fmt = bchFormat(0b01, mask); // EC Level L = 01
    // Copy 1: bit 14 at (8, 0) down to bit 0 at (0, 8)
    for (let i = 0; i <= 5; i++) mat[8][i] = ((fmt >>> (14 - i)) & 1) ? 1 : -1;
    mat[8][7] = ((fmt >>> 8) & 1) ? 1 : -1;
    mat[8][8] = ((fmt >>> 7) & 1) ? 1 : -1;
    mat[7][8] = ((fmt >>> 6) & 1) ? 1 : -1;
    for (let i = 9; i <= 14; i++) mat[14 - i][8] = ((fmt >>> (14 - i)) & 1) ? 1 : -1;

    // Copy 2: vertical bottom-left (bit 14 at (size-1, 8)..bit 8 at (size-7, 8))
    //         horizontal top-right (bit 7 at (8, size-8)..bit 0 at (8, size-1))
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = ((fmt >>> (14 - i)) & 1) ? 1 : -1;
    for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = ((fmt >>> (7 - i)) & 1) ? 1 : -1;
  }

  function penaltyScore(mat, size) {
    let score = 0;
    // N1: 5+ consecutive same-color modules in row/col
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mat[r][c] === mat[r][c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mat[r][c] === mat[r - 1][c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    // N2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
      }
    }
    // N4: dark ratio deviation
    let dark = 0;
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (mat[r][c] === 1) dark++;
    const pct = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encodeMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const ver = pickVersion(bytes.length);
    if (ver < 0) return null;
    const codewords = encodeCodewords(bytes, ver);
    const { size, mat, reserved } = buildBaseMatrix(ver);
    placeData(mat, reserved, size, codewords);

    let bestMask = 0;
    let bestScore = Infinity;
    let bestMat = null;
    for (let m = 0; m < 8; m++) {
      const clone = mat.map((row) => new Int8Array(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!reserved[r][c] && maskBit(m, r, c)) clone[r][c] = -clone[r][c];
        }
      }
      writeFormat(clone, size, m);
      const sc = penaltyScore(clone, size);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = m;
        bestMat = clone;
      }
    }
    return { version: ver, size, mask: bestMask, matrix: bestMat };
  }

  function toSvg(text, { pixelSize = 188, margin = 4 } = {}) {
    const res = encodeMatrix(text);
    if (!res) return '';
    const { size, matrix } = res;
    const vb = size + margin * 2;
    const paths = [];
    for (let r = 0; r < size; r++) {
      let c = 0;
      while (c < size) {
        if (matrix[r][c] === 1) {
          let w = 1;
          while (c + w < size && matrix[r][c + w] === 1) w++;
          paths.push(`M${c + margin},${r + margin}h${w}v1h-${w}z`);
          c += w;
        } else {
          c++;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="QR код"><rect width="${vb}" height="${vb}" fill="#ffffff"/><path d="${paths.join('')}" fill="#111827"/></svg>`;
  }

  return { encodeMatrix, toSvg, _internal: { rsRemainder, encodeCodewords, bchFormat, bchVersion, ECC_L } };
})();
