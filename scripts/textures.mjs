import { PNG } from 'pngjs';

// Deterministic PRNG + value/FBM noise helpers
function hash2(x, y, seed = 1337) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function tileableValueNoise(u, v, periodX, periodY, seed) {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smoothstep(x - x0);
  const fy = smoothstep(y - y0);
  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const ix1 = (ix0 + 1) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const iy1 = (iy0 + 1) % periodY;

  const a = hash2(ix0, iy0, seed);
  const b = hash2(ix1, iy0, seed);
  const c = hash2(ix0, iy1, seed);
  const d = hash2(ix1, iy1, seed);

  const ab = a + (b - a) * fx;
  const cd = c + (d - c) * fx;
  return ab + (cd - ab) * fy;
}

function fbmTileable(u, v, baseX, baseY, octaves = 5, seed = 101) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = baseX;
  let py = baseY;
  for (let i = 0; i < octaves; i++) {
    sum += tileableValueNoise(u, v, px, py, seed + i * 79) * amp;
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return sum / norm;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function encodePNG(width, height, rgba) {
  const png = new PNG({ width, height });
  png.data = Buffer.from(rgba);
  return PNG.sync.write(png, { colorType: 6, deflateLevel: 7 });
}

function createCanvas(w, h, r = 0, g = 0, b = 0, a = 255) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return { w, h, data };
}

function setPixel(c, x, y, r, g, b, a = 255) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= c.w || iy < 0 || iy >= c.h) return;
  const idx = (iy * c.w + ix) * 4;
  if (a >= 255) {
    c.data[idx] = clampByte(r);
    c.data[idx + 1] = clampByte(g);
    c.data[idx + 2] = clampByte(b);
    c.data[idx + 3] = 255;
  } else {
    const alpha = a / 255;
    c.data[idx] = clampByte(c.data[idx] * (1 - alpha) + r * alpha);
    c.data[idx + 1] = clampByte(c.data[idx + 1] * (1 - alpha) + g * alpha);
    c.data[idx + 2] = clampByte(c.data[idx + 2] * (1 - alpha) + b * alpha);
    c.data[idx + 3] = 255;
  }
}

function fillRect(c, x, y, rw, rh, r, g, b, a = 255) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(c.w, Math.ceil(x + rw));
  const y1 = Math.min(c.h, Math.ceil(y + rh));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      setPixel(c, px, py, r, g, b, a);
    }
  }
}

function strokeRect(c, x, y, rw, rh, t, r, g, b, a = 255) {
  fillRect(c, x, y, rw, t, r, g, b, a);
  fillRect(c, x, y + rh - t, rw, t, r, g, b, a);
  fillRect(c, x, y, t, rh, r, g, b, a);
  fillRect(c, x + rw - t, y, t, rh, r, g, b, a);
}

function fillCircle(c, cx, cy, rad, r, g, b, a = 255) {
  const x0 = Math.max(0, Math.floor(cx - rad));
  const y0 = Math.max(0, Math.floor(cy - rad));
  const x1 = Math.min(c.w - 1, Math.ceil(cx + rad));
  const y1 = Math.min(c.h - 1, Math.ceil(cy + rad));
  const r2 = rad * rad;
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const dx = px - cx;
      const dy = py - cy;
      if (dx * dx + dy * dy <= r2) {
        setPixel(c, px, py, r, g, b, a);
      }
    }
  }
}

function drawLine(c, x0, y0, x1, y1, thickness, r, g, b, a = 255) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    if (thickness <= 1) {
      setPixel(c, x, y, r, g, b, a);
    } else {
      fillCircle(c, x, y, thickness * 0.5, r, g, b, a);
    }
  }
}

// Clean 5x7 crisp bitmap font for silkscreen / laser-etched labels
const FONT_5X7 = {
  'A': ['01110','10001','10001','11111','10001','10001','10001'],
  'B': ['11110','10001','10001','11110','10001','10001','11110'],
  'C': ['01111','10000','10000','10000','10000','10000','01111'],
  'D': ['11110','10001','10001','10001','10001','10001','11110'],
  'E': ['11111','10000','10000','11110','10000','10000','11111'],
  'F': ['11111','10000','10000','11110','10000','10000','10000'],
  'G': ['01111','10000','10000','10111','10001','10001','01111'],
  'H': ['10001','10001','10001','11111','10001','10001','10001'],
  'I': ['01110','00100','00100','00100','00100','00100','01110'],
  'J': ['00111','00010','00010','00010','10010','10010','01100'],
  'K': ['10001','10010','10100','11000','10100','10010','10001'],
  'L': ['10000','10000','10000','10000','10000','10000','11111'],
  'M': ['10001','11011','10101','10101','10001','10001','10001'],
  'N': ['10001','11001','10101','10011','10001','10001','10001'],
  'O': ['01110','10001','10001','10001','10001','10001','01110'],
  'P': ['11110','10001','10001','11110','10000','10000','10000'],
  'Q': ['01110','10001','10001','10001','10101','10010','01101'],
  'R': ['11110','10001','10001','11110','10100','10010','10001'],
  'S': ['01111','10000','10000','01110','00001','00001','11110'],
  'T': ['11111','00100','00100','00100','00100','00100','00100'],
  'U': ['10001','10001','10001','10001','10001','10001','01110'],
  'V': ['10001','10001','10001','10001','10001','01010','00100'],
  'W': ['10001','10001','10001','10101','10101','11011','10001'],
  'X': ['10001','10001','01010','00100','01010','10001','10001'],
  'Y': ['10001','10001','01010','00100','00100','00100','00100'],
  'Z': ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10011','10101','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00110','01000','10000','11111'],
  '3': ['11110','00001','00001','01110','00001','00001','11110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['01110','10000','11110','10001','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100'],
  '-': ['00000','00000','00000','11111','00000','00000','00000'],
  '+': ['00000','00100','00100','11111','00100','00100','00000'],
  '.': ['00000','00000','00000','00000','00000','01100','01100'],
  ':': ['00000','01100','01100','00000','01100','01100','00000'],
  '|': ['00100','00100','00100','00100','00100','00100','00100'],
  '/': ['00001','00010','00010','00100','01000','01000','10000'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000'],
};

function drawText(c, text, x, y, scale, r, g, b, a = 255, letterSpacing = 1) {
  const upper = text.toUpperCase();
  let cursorX = x;
  for (let i = 0; i < upper.length; i++) {
    const ch = FONT_5X7[upper[i]] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (ch[row][col] === '1') {
          fillRect(c, cursorX + col * scale, y + row * scale, scale, scale, r, g, b, a);
        }
      }
    }
    cursorX += (5 + letterSpacing) * scale;
  }
}

function measureText(text, scale, letterSpacing = 1) {
  return text.length * (5 + letterSpacing) * scale - letterSpacing * scale;
}

function drawTextCentered(c, text, cx, y, scale, r, g, b, a = 255, letterSpacing = 1) {
  const tw = measureText(text, scale, letterSpacing);
  drawText(c, text, Math.round(cx - tw / 2), y, scale, r, g, b, a, letterSpacing);
}

// Convert a float heightmap [0..1] (w * h) into a tangent-space normal map PNG
function heightToNormalPNG(w, h, heightMap, strength = 2.0) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ym = (y - 1 + h) % h;
    const yp = (y + 1) % h;
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w;
      const xp = (x + 1) % w;
      const dx = (heightMap[y * w + xp] - heightMap[y * w + xm]) * strength;
      const dy = (heightMap[yp * w + x] - heightMap[ym * w + x]) * strength;
      let nx = -dx;
      let ny = dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;
      const idx = (y * w + x) * 4;
      rgba[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      rgba[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      rgba[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      rgba[idx + 3] = 255;
    }
  }
  return encodePNG(w, h, rgba);
}

// Build glTF MetallicRoughness texture: G = roughness [0..1], B = metallic [0..1]
function buildMRPNG(w, h, roughnessMap, metallicMap) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = clampByte(roughnessMap[i] * 255);
    rgba[i * 4 + 2] = clampByte(metallicMap[i] * 255);
    rgba[i * 4 + 3] = 255;
  }
  return encodePNG(w, h, rgba);
}

export function generateAllTextures() {
  const textures = {};

  // 1. 3D-Printed PETG/ASA Olive Green (fine horizontal layer lines + subtle matte grain)
  {
    const w = 256, h = 256;
    const albedo = createCanvas(w, h);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const v = y / h;
      // 64 crisp FDM horizontal print layers per tile
      const layerPhase = (y * 64 / h) * Math.PI * 2;
      const layerWave = Math.sin(layerPhase) * 0.5 + 0.5;
      const layerJitter = (hash2(0, Math.floor(y * 64 / h), 42) - 0.5) * 0.14;

      for (let x = 0; x < w; x++) {
        const u = x / w;
        const micro = fbmTileable(u, v, 16, 16, 3, 211);
        const hVal = 0.5 + (layerWave - 0.5) * 0.55 + layerJitter + (micro - 0.5) * 0.22;
        const idx = y * w + x;
        height[idx] = hVal;
        rough[idx] = Math.min(0.88, Math.max(0.45, 0.64 - layerWave * 0.08 + (micro - 0.5) * 0.14));
        metal[idx] = 0.02;

        // Tactical olive green matte PETG (#4B5A38 base)
        const shade = 0.92 + (layerWave - 0.5) * 0.06 + (micro - 0.5) * 0.07;
        setPixel(albedo, x, y, 75 * shade, 91 * shade, 56 * shade);
      }
    }
    textures.petg_albedo = encodePNG(w, h, albedo.data);
    textures.petg_normal = heightToNormalPNG(w, h, height, 1.35);
    textures.petg_mr = buildMRPNG(w, h, rough, metal);
  }

  // 2. Front Lid Branding Plate (Matte dark anodized aluminum + crisp off-white & calm sage #5BA37A laser markings)
  {
    const w = 512, h = 256;
    const c = createCanvas(w, h, 24, 30, 26);
    for (let y = 0; y < h; y++) {
      const rowNoise = (hash2(0, y, 91) - 0.5) * 6;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        c.data[idx] = clampByte(24 + rowNoise);
        c.data[idx + 1] = clampByte(30 + rowNoise);
        c.data[idx + 2] = clampByte(26 + rowNoise);
      }
    }
    strokeRect(c, 12, 12, w - 24, h - 24, 2, 91, 163, 122, 220);
    strokeRect(c, 20, 20, w - 40, h - 40, 1, 56, 78, 66, 170);

    // Subtle geometric forest-shield emblem
    const ecx = w / 2, ecy = 68;
    fillCircle(c, ecx, ecy, 23, 32, 44, 38);
    for (let rad = 22; rad >= 14; rad -= 4) {
      for (let deg = -140; deg <= -40; deg += 2) {
        const a = (deg * Math.PI) / 180;
        fillCircle(c, ecx + Math.cos(a) * rad, ecy + Math.sin(a) * rad, 1.2, 116, 184, 146);
      }
    }
    drawLine(c, ecx, ecy + 12, ecx, ecy - 10, 2.5, 224, 234, 228);
    drawLine(c, ecx, ecy + 4, ecx - 8, ecy - 4, 2.2, 116, 184, 146);
    drawLine(c, ecx, ecy + 4, ecx + 8, ecy - 4, 2.2, 116, 184, 146);
    drawLine(c, ecx, ecy - 3, ecx - 5, ecy - 9, 1.8, 116, 184, 146);
    drawLine(c, ecx, ecy - 3, ecx + 5, ecy - 9, 1.8, 116, 184, 146);

    drawTextCentered(c, 'ARBORA-GUARD', w / 2, 112, 5, 230, 236, 232, 255, 2);
    fillRect(c, 92, 158, w - 184, 2, 91, 163, 122, 210);
    drawTextCentered(c, 'EDGE-AI FOREST SENTINEL', w / 2, 172, 2, 174, 198, 184, 255, 2);
    drawTextCentered(c, 'IP65 | LORA 433MHZ | TRI-MODAL', w / 2, 202, 2, 138, 158, 148, 255, 1);

    textures.lid_badge_albedo = encodePNG(w, h, c.data);
  }

  // 3. Tree Bark PBR (1024x1024 crisp organic bark ridges, deep fissures & natural lichen/moss)
  {
    const w = 1024, h = 1024;
    const albedo = createCanvas(w, h);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const v = y / h;
      for (let x = 0; x < w; x++) {
        const u = x / w;
        // Domain-warped fibrous vertical bark plates
        const warpX = (fbmTileable(u, v, 6, 4, 3, 71) - 0.5) * 0.055;
        const uW = (u + warpX + 1) % 1;

        const plate = fbmTileable(uW, v, 28, 6, 5, 303);
        const fiber = fbmTileable(uW, v, 96, 18, 4, 509);
        const grain = tileableValueNoise(uW, v, 256, 64, 991);

        // Sharp plateau ridges separated by deep dark bark cracks
        const raw = plate * 0.65 + fiber * 0.25 + grain * 0.10;
        const crack = Math.max(0, Math.min(1, (raw - 0.30) * 2.4));
        const plateTop = smoothstep(crack);
        const cragDetail = plateTop * (0.78 + fiber * 0.22) + (grain - 0.5) * 0.08;

        // Subtle organic forest moss & pale lichen speckles tucked near fissures
        const mossCluster = fbmTileable(u, v, 8, 8, 4, 881);
        const mossSpeckle = fbmTileable(u, v, 48, 48, 3, 643);
        const mossMask =
          Math.max(0, Math.min(1, (mossCluster - 0.58) * 4.8)) *
          Math.max(0, Math.min(1, (mossSpeckle - 0.34) * 2.8)) *
          (0.45 + (1 - plateTop) * 0.55);

        const idx = y * w + x;
        height[idx] = Math.max(0, Math.min(1, cragDetail * 0.9 + mossMask * 0.08));
        rough[idx] = Math.min(0.98, Math.max(0.72, 0.95 - plateTop * 0.07 - mossMask * 0.09));
        metal[idx] = 0.0;

        // Deep realistic tropical bark palette (dark umber fissures + weathered grey-brown ridges)
        let r = 24 + plateTop * 68 + (fiber - 0.5) * 26 + (grain - 0.5) * 14;
        let g = 18 + plateTop * 52 + (fiber - 0.5) * 20 + (grain - 0.5) * 11;
        let b = 14 + plateTop * 38 + (fiber - 0.5) * 15 + (grain - 0.5) * 8;

        // Subtle natural dark olive-forest moss (not neon!)
        if (mossMask > 0.01) {
          const mr = 42 + mossSpeckle * 30;
          const mg = 64 + mossSpeckle * 42;
          const mb = 28 + mossSpeckle * 18;
          r = r * (1 - mossMask) + mr * mossMask;
          g = g * (1 - mossMask) + mg * mossMask;
          b = b * (1 - mossMask) + mb * mossMask;
        }
        setPixel(albedo, x, y, r, g, b);
      }
    }
    textures.bark_albedo = encodePNG(w, h, albedo.data);
    textures.bark_normal = heightToNormalPNG(w, h, height, 4.2);
    textures.bark_mr = buildMRPNG(w, h, rough, metal);
  }

  // 4. Tree Cut Cross-Section Rings (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x / w - 0.5) * 2;
        const dy = (y / h - 0.5) * 2;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const ang = Math.atan2(dy, dx);
        const wobble = Math.sin(ang * 5) * 0.025 + Math.cos(ang * 3 + 1) * 0.02;
        const ring = Math.sin((dist + wobble) * 72) * 0.5 + 0.5;
        const heart = dist < 0.55 ? 0.82 : 1.0;
        const barkEdge = dist > 0.9 ? 0.42 : 1.0;
        const shade = (0.72 + ring * 0.28) * heart * barkEdge;
        setPixel(c, x, y, 134 * shade, 96 * shade, 62 * shade);
      }
    }
    textures.wood_rings_albedo = encodePNG(w, h, c.data);
  }

  // 5. Monocrystalline Solar Panel 6V 3W (512x512: 4x3 cells, octagonal chamfer gaps, busbars & fingers)
  {
    const w = 512, h = 512;
    const albedo = createCanvas(w, h, 218, 226, 232); // crisp silver-white EVA backsheet
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);
    rough.fill(0.24);
    metal.fill(0.15);

    const cols = 4, rows = 3;
    const padOuter = 14;
    const gap = 5;
    const cellW = (w - padOuter * 2 - gap * (cols - 1)) / cols;
    const cellH = (h - padOuter * 2 - gap * (rows - 1)) / rows;
    const chamfer = 12;

    for (let rIdx = 0; rIdx < rows; rIdx++) {
      for (let cIdx = 0; cIdx < cols; cIdx++) {
        const x0 = padOuter + cIdx * (cellW + gap);
        const y0 = padOuter + rIdx * (cellH + gap);
        const cellTone = (hash2(cIdx, rIdx, 55) - 0.5) * 10;

        for (let py = Math.floor(y0); py < Math.ceil(y0 + cellH); py++) {
          for (let px = Math.floor(x0); px < Math.ceil(x0 + cellW); px++) {
            const lx = px - x0;
            const ly = py - y0;
            // Octagonal monocrystalline corner chamfers
            if (
              lx + ly < chamfer ||
              (cellW - lx) + ly < chamfer ||
              lx + (cellH - ly) < chamfer ||
              (cellW - lx) + (cellH - ly) < chamfer
            ) {
              continue;
            }
            const idx = py * w + px;
            // Subtle silicon crystal sheen variation
            const wave = Math.sin(lx * 0.08 + cIdx) * 3 + Math.cos(ly * 0.06 + rIdx) * 3;
            let cr = 14 + cellTone * 0.4 + wave * 0.4;
            let cg = 29 + cellTone * 0.6 + wave * 0.6;
            let cb = 68 + cellTone + wave;
            let rm = 0.12;
            let mm = 0.28;
            let hv = 0.45;

            // Fine horizontal silver collector fingers every 5 px
            if (Math.floor(ly) % 5 === 0) {
              cr = cr * 0.55 + 150 * 0.45;
              cg = cg * 0.55 + 165 * 0.45;
              cb = cb * 0.55 + 185 * 0.45;
              mm = 0.65;
              hv = 0.55;
            }
            // Two crisp vertical silver busbars per cell
            const bus1 = Math.abs(lx - cellW * 0.28);
            const bus2 = Math.abs(lx - cellW * 0.72);
            if (bus1 < 1.8 || bus2 < 1.8) {
              cr = 198; cg = 208; cb = 218;
              rm = 0.22;
              mm = 0.92;
              hv = 0.72;
            }

            setPixel(albedo, px, py, cr, cg, cb);
            rough[idx] = rm;
            metal[idx] = mm;
            height[idx] = hv;
          }
        }
      }
    }
    textures.solar_albedo = encodePNG(w, h, albedo.data);
    textures.solar_normal = heightToNormalPNG(w, h, height, 1.0);
    textures.solar_mr = buildMRPNG(w, h, rough, metal);
  }

  // 6. Woven Black Nylon Ratchet Strap (256x256 herringbone twill webbing + stitched reinforcement seams)
  {
    const w = 256, h = 256;
    const albedo = createCanvas(w, h);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const stitchDash = (y % 18) < 10;
      for (let x = 0; x < w; x++) {
        // Heavy-duty woven ballistic ribs + diagonal herringbone twill
        const rib = Math.sin((x / w) * Math.PI * 36) * 0.5 + 0.5;
        const twill = Math.sin(((x + (x % 16 < 8 ? y : -y)) / 10) * Math.PI) * 0.5 + 0.5;
        const edge = (x < 14 || x > w - 14) ? 1.0 : 0.0;
        // Double-row reinforcement stitching near left & right borders
        const inStitchTrack = (x >= 22 && x <= 26) || (x >= w - 27 && x <= w - 23);
        const isStitch = inStitchTrack && stitchDash;

        const hVal = isStitch ? 0.96 : (rib * 0.52 + twill * 0.36 + edge * 0.12);
        const idx = y * w + x;
        height[idx] = hVal;
        rough[idx] = isStitch ? 0.65 : (0.84 - hVal * 0.12);
        metal[idx] = 0.02;

        if (isStitch) {
          setPixel(albedo, x, y, 76, 84, 78);
        } else {
          const base = 22 + hVal * 17 + (edge ? 3 : 0);
          setPixel(albedo, x, y, base, base + 1, base);
        }
      }
    }
    textures.strap_albedo = encodePNG(w, h, albedo.data);
    textures.strap_normal = heightToNormalPNG(w, h, height, 2.5);
    textures.strap_mr = buildMRPNG(w, h, rough, metal);
  }

  // 7. Brushed 6061 Aluminum Vibration Coupling Plate (256x256)
  {
    const w = 256, h = 256;
    const albedo = createCanvas(w, h);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const streak = (hash2(1, y, 777) - 0.5) * 0.25;
      for (let x = 0; x < w; x++) {
        const fine = fbmTileable(x / w, y / h, 4, 64, 3, 613);
        const hVal = 0.5 + streak + (fine - 0.5) * 0.35;
        const idx = y * w + x;
        height[idx] = hVal;
        rough[idx] = 0.24 + fine * 0.16;
        metal[idx] = 0.92;
        const v = 192 + (hVal - 0.5) * 34;
        setPixel(albedo, x, y, v, v + 3, v + 7);
      }
    }
    textures.aluminum_albedo = encodePNG(w, h, albedo.data);
    textures.aluminum_normal = heightToNormalPNG(w, h, height, 0.9);
    textures.aluminum_mr = buildMRPNG(w, h, rough, metal);
  }

  // 8. ESP32-S3 Main Green PCB Texture (512x512: green solder mask, gold pads, copper traces, silkscreen)
  {
    const w = 512, h = 512;
    const c = createCanvas(w, h, 18, 86, 44);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);
    rough.fill(0.38);
    metal.fill(0.08);

    // Subtle fiberglass weave & trace lines
    for (let y = 0; y < h; y += 8) {
      fillRect(c, 0, y, w, 1, 16, 78, 40, 90);
    }
    // Copper traces under solder mask (brighter emerald green lines)
    for (let i = 0; i < 16; i++) {
      const y = 70 + i * 24;
      drawLine(c, 42, y, 135, y, 3, 28, 122, 62);
      drawLine(c, 135, y, 165, y - 14, 3, 28, 122, 62);
      drawLine(c, 345, y - 10, 380, y, 3, 28, 122, 62);
      drawLine(c, 380, y, 470, y, 3, 28, 122, 62);
    }
    // Perimeter silkscreen outline
    strokeRect(c, 14, 14, w - 28, h - 28, 3, 232, 240, 232, 210);
    // Gold mounting hole rings in corners
    for (const [cx, cy] of [[32, 32], [w - 32, 32], [32, h - 32], [w - 32, h - 32]]) {
      fillCircle(c, cx, cy, 14, 214, 174, 68);
      fillCircle(c, cx, cy, 7, 15, 20, 18);
    }
    // Gold pin pad rows left & right
    for (let i = 0; i < 16; i++) {
      const py = 74 + i * 23;
      fillCircle(c, 38, py, 6, 218, 180, 72);
      fillCircle(c, 38, py, 2.5, 30, 30, 30);
      fillCircle(c, w - 38, py, 6, 218, 180, 72);
      fillCircle(c, w - 38, py, 2.5, 30, 30, 30);
    }
    // Silkscreen texts positioned cleanly in uncluttered green solder-mask zones
    drawTextCentered(c, 'ARBORA-GUARD', w / 2, 294, 3, 236, 242, 238, 245, 1);
    drawTextCentered(c, 'ESP32-S3 N16R8', w / 2, 326, 3, 224, 236, 228, 245, 1);
    drawTextCentered(c, 'EDGE-AI MCU V2.1', w / 2, 362, 2, 214, 226, 218, 230, 1);
    drawTextCentered(c, 'I2S | I2C | SPI', w / 2, 466, 2, 214, 226, 218, 225, 1);

    textures.esp32_pcb_albedo = encodePNG(w, h, c.data);
    textures.esp32_pcb_mr = buildMRPNG(w, h, rough, metal);
  }

  // 9. ESP32-S3-WROOM-1 Metal RF Shield Label (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 188, 193, 198);
    for (let y = 0; y < h; y++) {
      const n = (hash2(2, y, 404) - 0.5) * 14;
      for (let x = 0; x < w; x++) {
        setPixel(c, x, y, 186 + n, 190 + n, 194 + n);
      }
    }
    strokeRect(c, 10, 10, w - 20, h - 20, 2, 130, 134, 138);
    // Stylized wireless emblem
    fillCircle(c, w / 2, 64, 22, 66, 70, 76);
    fillCircle(c, w / 2, 64, 15, 186, 190, 194);
    fillCircle(c, w / 2, 64, 8, 66, 70, 76);
    drawTextCentered(c, 'ESP32-S3', w / 2, 112, 4, 48, 52, 58, 255, 1);
    drawTextCentered(c, 'WROOM-1', w / 2, 152, 3, 56, 60, 66, 255, 1);
    drawTextCentered(c, 'N16R8  AI-SIMD', w / 2, 194, 2, 68, 72, 78, 255, 1);
    textures.esp32_shield_albedo = encodePNG(w, h, c.data);
  }

  // 10. LoRa SX1278 Metal RF Shield (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 190, 194, 198);
    for (let y = 0; y < h; y++) {
      const n = (hash2(7, y, 808) - 0.5) * 12;
      for (let x = 0; x < w; x++) {
        setPixel(c, x, y, 190 + n, 194 + n, 198 + n);
      }
    }
    strokeRect(c, 12, 12, w - 24, h - 24, 3, 120, 124, 128);
    drawTextCentered(c, 'LORA', w / 2, 50, 5, 42, 46, 52, 255, 2);
    drawTextCentered(c, 'SX1278', w / 2, 108, 4, 46, 50, 56, 255, 1);
    drawTextCentered(c, '433 MHZ', w / 2, 158, 3, 58, 64, 70, 255, 1);
    drawTextCentered(c, 'RA-02 SPI', w / 2, 198, 2, 76, 80, 86, 255, 1);
    textures.lora_shield_albedo = encodePNG(w, h, c.data);
  }

  // 11. 18650 Blue Li-Ion Cell PVC Wrap (512x256 wrapped cylindrically)
  {
    const w = 512, h = 256;
    const c = createCanvas(w, h, 26, 106, 214);
    // Subtle vertical gradient/sheen band
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = Math.sin((x / w) * Math.PI * 2) * 8;
        setPixel(c, x, y, 25 + s * 0.4, 105 + s * 0.8, 214 + s);
      }
    }
    // White top & bottom polarity ring bands
    fillRect(c, 0, 8, w, 12, 232, 238, 245);
    fillRect(c, 0, h - 18, w, 8, 18, 68, 152);
    // Technical specs printed on front-facing half of cylinder (x ~ 110..400)
    fillRect(c, 70, 54, 372, 148, 20, 88, 184);
    strokeRect(c, 74, 58, 364, 140, 3, 230, 240, 252);
    drawTextCentered(c, '+  INR18650 LI-ION  -', w / 2, 76, 3, 242, 248, 255, 255, 1);
    drawTextCentered(c, '3.7V  2500MAH  9.25WH', w / 2, 118, 2, 212, 234, 255, 255, 1);
    drawTextCentered(c, 'ARBORA-GUARD OFF-GRID', w / 2, 154, 2, 174, 224, 255, 255, 1);
    textures.battery_albedo = encodePNG(w, h, c.data);
  }

  // 12. MPU6050 Royal-Blue PCB Texture (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 18, 72, 168);
    strokeRect(c, 8, 8, w - 16, h - 16, 3, 225, 235, 248);
    // Axis arrows silkscreen
    drawLine(c, 42, 196, 98, 196, 4, 240, 244, 250);
    drawLine(c, 42, 196, 42, 140, 4, 240, 244, 250);
    drawText(c, 'X', 104, 188, 3, 240, 244, 250);
    drawText(c, 'Y', 34, 112, 3, 240, 244, 250);
    drawTextCentered(c, 'GY-521', w / 2, 26, 3, 238, 245, 255);
    drawTextCentered(c, 'MPU6050', w / 2, 214, 3, 238, 245, 255);
    textures.mpu_pcb_albedo = encodePNG(w, h, c.data);
  }

  // 13. BME280 Purple Breakout PCB (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 96, 42, 134);
    strokeRect(c, 10, 10, w - 20, h - 20, 3, 236, 228, 248);
    drawTextCentered(c, 'BME280', w / 2, 28, 4, 245, 240, 255);
    drawTextCentered(c, 'I2C VPD', w / 2, 206, 3, 230, 220, 248);
    textures.bme_pcb_albedo = encodePNG(w, h, c.data);
  }

  // 14. Stainless Steel Fine Mesh for Gas Sensor (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 38, 42, 46);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const wx = Math.sin((x / 8) * Math.PI) ** 2;
        const wy = Math.sin((y / 8) * Math.PI) ** 2;
        const wire = Math.max(wx, wy);
        const idx = y * w + x;
        height[idx] = wire;
        rough[idx] = 0.25 + (1 - wire) * 0.55;
        metal[idx] = wire > 0.45 ? 0.92 : 0.1;
        const shade = 34 + wire * 168;
        setPixel(c, x, y, shade, shade + 2, shade + 6);
      }
    }
    textures.gas_mesh_albedo = encodePNG(w, h, c.data);
    textures.gas_mesh_normal = heightToNormalPNG(w, h, height, 2.2);
    textures.gas_mesh_mr = buildMRPNG(w, h, rough, metal);
  }

  // 15. Porous White ePTFE Waterproof Acoustic Membrane (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h);
    const height = new Float32Array(w * h);
    const rough = new Float32Array(w * h);
    const metal = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = fbmTileable(x / w, y / h, 24, 24, 4, 919);
        const idx = y * w + x;
        height[idx] = n;
        rough[idx] = 0.86;
        metal[idx] = 0.0;
        const v = 236 + (n - 0.5) * 20;
        setPixel(c, x, y, v, v - 1, v - 5);
      }
    }
    textures.eptfe_albedo = encodePNG(w, h, c.data);
    textures.eptfe_normal = heightToNormalPNG(w, h, height, 1.4);
    textures.eptfe_mr = buildMRPNG(w, h, rough, metal);
  }

  // 16. MOSFET IRLZ44N Laser-Etched Face (256x256)
  {
    const w = 256, h = 256;
    const c = createCanvas(w, h, 30, 32, 36);
    drawTextCentered(c, 'IRLZ44N', w / 2, 72, 4, 212, 218, 224);
    drawTextCentered(c, 'I R  55V', w / 2, 126, 3, 168, 174, 180);
    drawTextCentered(c, 'PWR GATE', w / 2, 172, 2, 148, 154, 162);
    textures.mosfet_albedo = encodePNG(w, h, c.data);
  }

  return textures;
}
