import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function blend(dst, r, g, b, a) {
  if (a <= 0) return dst;
  const alpha = Math.min(1, a);
  return [
    dst[0] * (1 - alpha) + r * alpha,
    dst[1] * (1 - alpha) + g * alpha,
    dst[2] * (1 - alpha) + b * alpha,
    Math.min(1, dst[3] + alpha * (1 - dst[3])),
  ];
}

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const aa = 1.6 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Normalized coordinates [-1, 1]
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;

      // Outer squircle background
      const dBox = sdRoundedBox(nx, ny, 0.88, 0.88, 0.34);
      const mask = 1 - smoothstep(-aa, aa, dBox);
      if (mask <= 0.001) continue;

      // Subtle vertical cockpit gradient (#131A26 -> #0B0E14)
      const grad = (ny + 1) * 0.5;
      let col = [
        19 * (1 - grad) + 10 * grad,
        26 * (1 - grad) + 14 * grad,
        38 * (1 - grad) + 21 * grad,
        mask,
      ];

      // Subtle top-left radial sky sheen
      const sheenDist = Math.hypot(nx + 0.35, ny + 0.45);
      const sheen = Math.max(0, 1 - sheenDist / 1.25) * 0.14;
      col = blend(col, 56, 189, 248, sheen * mask);

      // Hairline rim border
      const dBorder = Math.abs(dBox + 0.025) - 0.018;
      const borderAlpha = (1 - smoothstep(-aa, aa, dBorder)) * 0.85;
      col = blend(col, 42, 56, 82, borderAlpha * mask);

      // Inner orbital arc (top-right to bottom-right precision arc)
      const arcR = 0.54;
      const distCenter = Math.hypot(nx, ny);
      const angle = Math.atan2(ny, nx); // -PI..PI
      // Arc spanning -135 deg to +45 deg
      if (angle > -2.4 && angle < 0.85) {
        const dArc = Math.abs(distCenter - arcR) - 0.032;
        const arcAlpha = (1 - smoothstep(-aa, aa, dArc)) * 0.32;
        col = blend(col, 56, 189, 248, arcAlpha * mask);
      }

      // Precision terminal prompt chevron '>'
      const d1 = sdSegment(nx, ny, -0.44, -0.26, -0.10, 0.0) - 0.068;
      const d2 = sdSegment(nx, ny, -0.10, 0.0, -0.44, 0.26) - 0.068;
      const dChevron = Math.min(d1, d2);
      const chevAlpha = 1 - smoothstep(-aa, aa, dChevron);
      col = blend(col, 56, 189, 248, chevAlpha * mask);

      // Terminal cursor bar '_'
      const dBar = sdSegment(nx, ny, 0.06, 0.26, 0.46, 0.26) - 0.065;
      const barAlpha = 1 - smoothstep(-aa, aa, dBar);
      col = blend(col, 230, 237, 247, barAlpha * mask);

      // Telemetry emerald signal dot (top-right)
      const dDot = Math.hypot(nx - 0.43, ny + 0.37) - 0.085;
      const dotGlow = Math.max(0, 1 - Math.max(0, dDot) / 0.22) * 0.35;
      col = blend(col, 16, 185, 129, dotGlow * mask);
      const dotAlpha = 1 - smoothstep(-aa, aa, dDot);
      col = blend(col, 16, 185, 129, dotAlpha * mask);

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(Math.max(0, Math.min(255, col[0])));
      buf[idx + 1] = Math.round(Math.max(0, Math.min(255, col[1])));
      buf[idx + 2] = Math.round(Math.max(0, Math.min(255, col[2])));
      buf[idx + 3] = Math.round(Math.max(0, Math.min(255, col[3] * 255)));
    }
  }
  return buf;
}

function buildIco(entries) {
  // entries: [{ size, png }]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICON
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const p = i * 16;
    dir[p] = size >= 256 ? 0 : size;
    dir[p + 1] = size >= 256 ? 0 : size;
    dir[p + 2] = 0;
    dir[p + 3] = 0;
    dir.writeUInt16LE(1, p + 4);
    dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(png.length, p + 8);
    dir.writeUInt32LE(offset, p + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function buildIcns(entries) {
  // entries: [{ type: 'ic07'|'ic08'|'ic09', png }]
  const chunks = entries.map(({ type, png }) => {
    const hdr = Buffer.alloc(8);
    hdr.write(type, 0, 4, "ascii");
    hdr.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([hdr, png]);
  });
  const totalLen = 8 + chunks.reduce((s, c) => s + c.length, 0);
  const root = Buffer.alloc(8);
  root.write("icns", 0, 4, "ascii");
  root.writeUInt32BE(totalLen, 4);
  return Buffer.concat([root, ...chunks]);
}

const root = process.cwd();
const tauriIconsDir = path.join(root, "src-tauri", "icons");
const ohosAppMedia = path.join(root, "harmonyos", "AppScope", "resources", "base", "media");
const ohosEntryMedia = path.join(root, "harmonyos", "entry", "src", "main", "resources", "base", "media");
const publicDir = path.join(root, "public");

for (const d of [tauriIconsDir, ohosAppMedia, ohosEntryMedia, publicDir]) {
  fs.mkdirSync(d, { recursive: true });
}

const png16 = encodePng(16, 16, renderIconRgba(16));
const png32 = encodePng(32, 32, renderIconRgba(32));
const png48 = encodePng(48, 48, renderIconRgba(48));
const png128 = encodePng(128, 128, renderIconRgba(128));
const png256 = encodePng(256, 256, renderIconRgba(256));
const png512 = encodePng(512, 512, renderIconRgba(512));

fs.writeFileSync(path.join(tauriIconsDir, "32x32.png"), png32);
fs.writeFileSync(path.join(tauriIconsDir, "128x128.png"), png128);
fs.writeFileSync(path.join(tauriIconsDir, "128x128@2x.png"), png256);
fs.writeFileSync(path.join(tauriIconsDir, "icon.png"), png512);
fs.writeFileSync(
  path.join(tauriIconsDir, "icon.ico"),
  buildIco([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
    { size: 48, png: png48 },
    { size: 128, png: png128 },
    { size: 256, png: png256 },
  ])
);
fs.writeFileSync(
  path.join(tauriIconsDir, "icon.icns"),
  buildIcns([
    { type: "ic07", png: png128 },
    { type: "ic08", png: png256 },
    { type: "ic09", png: png512 },
  ])
);

// HarmonyOS icons
fs.writeFileSync(path.join(ohosAppMedia, "app_icon.png"), png256);
fs.writeFileSync(path.join(ohosEntryMedia, "icon.png"), png256);

// Browser favicon SVG
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#0B0E14" stroke="#2A3852" stroke-width="2"/>
  <path d="M22 15A18 18 0 0 1 50 32" stroke="#38BDF8" stroke-opacity="0.35" stroke-width="2.5" stroke-linecap="round"/>
  <path d="M18 23L29 32L18 41" stroke="#38BDF8" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M33 41H46" stroke="#E6EDF7" stroke-width="4.5" stroke-linecap="round"/>
  <circle cx="46" cy="20" r="3.5" fill="#10B981"/>
</svg>
`;
fs.writeFileSync(path.join(publicDir, "favicon.svg"), faviconSvg);

console.log("Generated ArcShell icons for Tauri (Windows/macOS/Linux), HarmonyOS PC, and Web.");
