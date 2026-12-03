// Lightweight 100% offline QR Code SVG generator (Byte mode, ECC Level L, Versions 1-6)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0;
}

function rsPoly(deg) {
  let p = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(p.length + 1).fill(0);
    for (let j = 0; j < p.length; j++) {
      next[j] ^= p[j];
      next[j + 1] ^= gfMul(p[j], GF_EXP[i]);
    }
    p = next;
  }
  return p;
}

function rsEncode(data, ecLen) {
  const gen = rsPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// [version, dataCodewords, ecCodewords, alignmentCenters]
const VERSIONS = [
  [1, 19, 7, []],
  [2, 34, 10, [6, 18]],
  [3, 55, 15, [6, 22]],
  [4, 80, 20, [6, 26]],
  [5, 108, 26, [6, 30]],
  [6, 136, 18, [6, 34]] // v6 uses 2 blocks of (68, 18)
];

function buildQRMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let verInfo = VERSIONS.find((v) => bytes.length + 3 <= v[1]);
  if (!verInfo) verInfo = VERSIONS[VERSIONS.length - 1];
  const [ver, totalData, ecPerBlock, align] = verInfo;
  const size = ver * 4 + 17;

  // Encode byte stream
  const bits = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, totalData * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (data.length < totalData) data.push(padBytes[pi++ % 2]);

  // Error correction blocks
  let codewords = [];
  if (ver === 6) {
    const b1 = data.slice(0, 68), b2 = data.slice(68, 136);
    const e1 = rsEncode(b1, ecPerBlock), e2 = rsEncode(b2, ecPerBlock);
    for (let i = 0; i < 68; i++) { codewords.push(b1[i], b2[i]); }
    for (let i = 0; i < ecPerBlock; i++) { codewords.push(e1[i], e2[i]); }
  } else {
    const ec = rsEncode(data, ecPerBlock);
    codewords = [...data, ...ec];
  }

  const m = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setMod = (r, c, v, isRes = true) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      m[r][c] = v ? 1 : 0;
      if (isRes) reserved[r][c] = 1;
    }
  };

  const placeFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setMod(r0 + r, c0 + c, inOuter && (onBorder || inCore));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setMod(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Timing & dark module
  for (let i = 8; i < size - 8; i++) {
    setMod(6, i, i % 2 === 0);
    setMod(i, 6, i % 2 === 0);
  }
  setMod(size - 8, 8, 1);

  // Reserve format info
  for (let i = 0; i < 9; i++) {
    reserved[8][i] = 1; reserved[i][8] = 1;
  }
  for (let i = size - 8; i < size; i++) {
    reserved[8][i] = 1; reserved[i][8] = 1;
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const cwBits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) cwBits.push((cw >> i) & 1);
  let bi = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const bit = bi < cwBits.length ? cwBits[bi++] : 0;
          const masked = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
          m[r][c] = masked;
        }
      }
    }
    up = !up;
  }

  // Format info for ECC Level L (01) + Mask 0 (000) -> 15-bit code: 111011111000100
  const fmt = 0b111011111000100;
  const fbit = (i) => (fmt >> (14 - i)) & 1;
  const coords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  const coords2 = [[size-1,8],[size-2,8],[size-3,8],[size-4,8],[size-5,8],[size-6,8],[size-7,8],[8,size-8],[8,size-7],[8,size-6],[8,size-5],[8,size-4],[8,size-3],[8,size-2],[8,size-1]];
  for (let i = 0; i < 15; i++) {
    m[coords1[i][0]][coords1[i][1]] = fbit(i);
    m[coords2[i][0]][coords2[i][1]] = fbit(i);
  }
  return m;
}

export function renderQrSVG(text, px = 210) {
  const m = buildQRMatrix(text);
  const n = m.length;
  const quiet = 3;
  const total = n + quiet * 2;
  let rects = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c] === 1) {
        rects += `<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${total} ${total}" style="border-radius:12px;background:#fff;border:1px solid var(--border);">
    <rect width="${total}" height="${total}" fill="#ffffff"/>
    <g fill="#0f172a">${rects}</g>
  </svg>`;
}

export function renderQrCardPng({ title = 'Scan & Pay', subtitle = '', amountText = '', upiId = '', upiUri = '' }) {
  const m = buildQRMatrix(upiUri || upiId || 'reelxmoney');
  const n = m.length;
  const W = 640;
  const H = 820;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Clean branded card background
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(1, '#0f766e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Inner white card
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(42, 42, W - 84, H - 84, 28);
  ctx.fill();

  // Header brand
  ctx.fillStyle = '#0f766e';
  ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('reelxmoney', W / 2, 102);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 30px system-ui, -apple-system, sans-serif';
  ctx.fillText(title.slice(0, 28), W / 2, 146);

  if (amountText) {
    ctx.fillStyle = '#059669';
    ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
    ctx.fillText(amountText, W / 2, 200);
  }

  // Draw QR matrix crisply
  const qrBox = 380;
  const quiet = 3;
  const cell = Math.floor(qrBox / (n + quiet * 2));
  const actual = cell * (n + quiet * 2);
  const ox = Math.floor((W - actual) / 2);
  const oy = amountText ? 225 : 190;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ox, oy, actual, actual);
  ctx.fillStyle = '#0f172a';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c] === 1) {
        ctx.fillRect(ox + (c + quiet) * cell, oy + (r + quiet) * cell, cell, cell);
      }
    }
  }

  // Footer UPI ID & subtitle
  const fy = oy + actual + 42;
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(upiId, W / 2, fy);

  if (subtitle) {
    ctx.fillStyle = '#64748b';
    ctx.font = '20px system-ui, -apple-system, sans-serif';
    ctx.fillText(subtitle.slice(0, 44), W / 2, fy + 34);
  }

  ctx.fillStyle = '#94a3b8';
  ctx.font = '18px system-ui, -apple-system, sans-serif';
  ctx.fillText('Scan with GPay · PhonePe · Paytm · Any UPI App', W / 2, H - 68);

  return canvas.toDataURL('image/png');
}

export async function shareQrCard({ title, subtitle, amountText, upiId, upiUri, shareText }) {
  const dataUrl = renderQrCardPng({ title, subtitle, amountText, upiId, upiUri });
  const text = shareText || `Pay ${amountText || ''} to ${upiId} via UPI (${upiUri})`;

  // 1. Native Android APK Share Sheet (shows ALL installed apps)
  if (window.ReelxAndroid?.shareImage) {
    window.ReelxAndroid.shareImage(dataUrl.split(',')[1], text);
    return 'android-share';
  }

  // 2. Web Share API with PNG File (Mobile Chrome / Safari)
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const file = new File([blob], 'reelxmoney-pay-qr.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ title: title || 'Pay via UPI', text, files: [file] });
      return 'web-share-file';
    }
    if (navigator.share) {
      await navigator.share({ title: title || 'Pay via UPI', text });
      return 'web-share-text';
    }
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
  }

  // 3. Desktop Fallback: download PNG image
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = 'reelxmoney-pay-qr.png';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 300);
  return 'downloaded';
}
