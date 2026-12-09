import * as THREE from "three";
import type { OfficeAmbience } from "./office-model.js";

/*
 * Procedural studio textures baked once on mount (zero per-frame uploads,
 * zero external URLs). Gives the loft warm oak parquet, wall wainscoting,
 * layered city skylines, live-looking monitors, feathered sun shafts, and
 * warm lamp glow pools without any runtime PointLight or shadowMap cost.
 */

export interface OfficeTexturePack {
  readonly floor: THREE.CanvasTexture;
  readonly wallBack: THREE.CanvasTexture;
  readonly wallLeft: THREE.CanvasTexture;
  readonly kanban: THREE.CanvasTexture;
  readonly skyline: Readonly<Record<OfficeAmbience, THREE.CanvasTexture>>;
  readonly screen: {
    readonly idle: THREE.CanvasTexture;
    readonly working: THREE.CanvasTexture;
    readonly needs_you: THREE.CanvasTexture;
  };
  readonly softShadow: THREE.CanvasTexture;
  readonly lampGlow: THREE.CanvasTexture;
  readonly sunShaft: THREE.CanvasTexture;
  dispose(): void;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  return [canvas, ctx];
}

function toTex(canvas: HTMLCanvasElement, srgb: boolean = true): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface CachedCanvasBank {
  readonly floor: HTMLCanvasElement;
  readonly wallBack: HTMLCanvasElement;
  readonly wallLeft: HTMLCanvasElement;
  readonly kanban: HTMLCanvasElement;
  readonly skyline: Readonly<Record<OfficeAmbience, HTMLCanvasElement>>;
  readonly screen: {
    readonly idle: HTMLCanvasElement;
    readonly working: HTMLCanvasElement;
    readonly needs_you: HTMLCanvasElement;
  };
  readonly softShadow: HTMLCanvasElement;
  readonly lampGlow: HTMLCanvasElement;
  readonly sunShaft: HTMLCanvasElement;
}

let cachedCanvasBank: CachedCanvasBank | null = null;

function paintParquetFloorCanvas(): HTMLCanvasElement {
  const W = 1024;
  const H = 640;
  const [canvas, ctx] = makeCanvas(W, H);
  const rand = seeded(4207);

  // Base warm honey-oak wood planks
  const tones = ["#C7A47D", "#BC9770", "#CCA983", "#B58F68", "#C29D76", "#AE8964"];
  const plankH = 26;
  const plankW = 112;
  for (let row = 0; row * plankH < H + plankH; row += 1) {
    const offset = (row % 3) * 38;
    for (let x = -plankW; x < W + plankW; x += plankW) {
      const tone = tones[Math.floor(rand() * tones.length)] ?? "#C29D76";
      ctx.fillStyle = tone;
      ctx.fillRect(x + offset, row * plankH, plankW, plankH);

      // Subtle wood grain streaks
      ctx.strokeStyle = "rgba(82, 54, 30, 0.08)";
      ctx.lineWidth = 1;
      for (let g = 0; g < 3; g += 1) {
        const gy = row * plankH + 5 + g * 7 + (rand() - 0.5) * 2;
        ctx.beginPath();
        ctx.moveTo(x + offset + 4, gy);
        ctx.lineTo(x + offset + plankW - 4, gy + (rand() - 0.5) * 1.5);
        ctx.stroke();
      }
      // Crisp plank seam
      ctx.strokeStyle = "rgba(68, 45, 25, 0.16)";
      ctx.strokeRect(x + offset + 0.5, row * plankH + 0.5, plankW - 1, plankH - 1);
    }
  }

  // Left architectural stone/terrazzo gallery strip (espresso bar + inbox zone)
  const stripW = 148;
  ctx.fillStyle = "#D8D2C6";
  ctx.fillRect(0, 0, stripW, H);
  for (let i = 0; i < 420; i += 1) {
    const tx = rand() * stripW;
    const ty = rand() * H;
    const r = 1.2 + rand() * 2.8;
    ctx.fillStyle =
      i % 3 === 0
        ? "rgba(138, 122, 102, 0.34)"
        : i % 3 === 1
          ? "rgba(86, 82, 78, 0.25)"
          : "rgba(196, 152, 114, 0.35)";
    ctx.beginPath();
    ctx.arc(tx, ty, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Brass inlay divider bar between terrazzo and parquet
  ctx.fillStyle = "#B69158";
  ctx.fillRect(stripW - 3, 0, 4, H);

  // Central woven oatmeal-terracotta studio rug under the main desks
  const rugX = 212;
  const rugY = 175;
  const rugW = 556;
  const rugH = 382;
  ctx.fillStyle = "rgba(54, 36, 22, 0.14)";
  ctx.fillRect(rugX + 4, rugY + 5, rugW, rugH);
  ctx.fillStyle = "#DDD4C4";
  ctx.fillRect(rugX, rugY, rugW, rugH);
  // Subtle woven lines
  ctx.strokeStyle = "rgba(128, 108, 86, 0.12)";
  ctx.lineWidth = 1;
  for (let y = rugY + 6; y < rugY + rugH - 4; y += 5) {
    ctx.beginPath();
    ctx.moveTo(rugX + 4, y);
    ctx.lineTo(rugX + rugW - 4, y);
    ctx.stroke();
  }
  // Geometric architectural rug border
  ctx.strokeStyle = "#A96348";
  ctx.lineWidth = 4;
  ctx.strokeRect(rugX + 14, rugY + 14, rugW - 28, rugH - 28);
  ctx.strokeStyle = "rgba(74, 62, 52, 0.22)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(rugX + 24, rugY + 24, rugW - 48, rugH - 48);

  // Executive warm rug pad under your review desk (front right)
  ctx.fillStyle = "#3E4A47";
  ctx.fillRect(796, 424, 198, 166);
  ctx.strokeStyle = "#C4A064";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(806, 434, 178, 146);

  // Baked architectural wall-junction ambient occlusion (top & left edges)
  const topAO = ctx.createLinearGradient(0, 0, 0, 74);
  topAO.addColorStop(0, "rgba(32, 22, 14, 0.34)");
  topAO.addColorStop(1, "rgba(32, 22, 14, 0)");
  ctx.fillStyle = topAO;
  ctx.fillRect(0, 0, W, 74);

  const leftAO = ctx.createLinearGradient(0, 0, 74, 0);
  leftAO.addColorStop(0, "rgba(32, 22, 14, 0.30)");
  leftAO.addColorStop(1, "rgba(32, 22, 14, 0)");
  ctx.fillStyle = leftAO;
  ctx.fillRect(0, 0, 74, H);

  return canvas;
}

function paintLoftWallCanvas(withBrickBand: boolean): HTMLCanvasElement {
  const W = 512;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  const rand = seeded(withBrickBand ? 901 : 313);

  // Upper warm architectural plaster
  const plaster = ctx.createLinearGradient(0, 0, 0, H);
  plaster.addColorStop(0, "#EFE9DF");
  plaster.addColorStop(0.65, "#E6DFD2");
  plaster.addColorStop(1, "#DDD4C5");
  ctx.fillStyle = plaster;
  ctx.fillRect(0, 0, W, H);

  // Soft plaster micro-texture
  for (let i = 0; i < 650; i += 1) {
    ctx.fillStyle =
      i % 2 === 0 ? "rgba(255, 252, 246, 0.18)" : "rgba(120, 102, 84, 0.06)";
    ctx.fillRect(rand() * W, rand() * H, 3 + rand() * 8, 1.5);
  }

  if (withBrickBand) {
    // Lower warm loft brick dado (New York / Tokyo creative studio character)
    const dadoTop = 166;
    ctx.fillStyle = "#C8BEB0";
    ctx.fillRect(0, dadoTop, W, H - dadoTop);
    const brickH = 14;
    const brickW = 34;
    const bricks = ["#B36F56", "#A7654E", "#BE7B60", "#9E5E49", "#B8745A"];
    for (let r = 0; dadoTop + r * brickH < H - 14; r += 1) {
      const off = (r % 2) * (brickW / 2);
      for (let x = -brickW; x < W + brickW; x += brickW) {
        ctx.fillStyle = bricks[Math.floor(rand() * bricks.length)] ?? "#B36F56";
        ctx.fillRect(x + off + 1.5, dadoTop + r * brickH + 1.5, brickW - 3, brickH - 3);
      }
    }
    // Walnut chair rail capping the brick
    ctx.fillStyle = "#6E4D36";
    ctx.fillRect(0, dadoTop - 5, W, 6);
  } else {
    // Fluted vertical warm oak paneling on lower dado
    const dadoTop = 168;
    ctx.fillStyle = "#8C684C";
    ctx.fillRect(0, dadoTop, W, H - dadoTop);
    for (let x = 0; x < W; x += 10) {
      ctx.fillStyle = "rgba(255, 234, 206, 0.14)";
      ctx.fillRect(x, dadoTop, 4, H - dadoTop);
      ctx.fillStyle = "rgba(42, 26, 14, 0.18)";
      ctx.fillRect(x + 8, dadoTop, 2, H - dadoTop);
    }
    ctx.fillStyle = "#5F432E";
    ctx.fillRect(0, dadoTop - 5, W, 6);
  }

  // Dark steel baseboard & soft floor bounce AO
  ctx.fillStyle = "#2E2B29";
  ctx.fillRect(0, H - 14, W, 14);
  const ao = ctx.createLinearGradient(0, H - 44, 0, H);
  ao.addColorStop(0, "rgba(26, 18, 12, 0)");
  ao.addColorStop(1, "rgba(26, 18, 12, 0.28)");
  ctx.fillStyle = ao;
  ctx.fillRect(0, H - 44, W, 44);

  return canvas;
}

function paintSkylineCanvas(ambience: OfficeAmbience): HTMLCanvasElement {
  const W = 512;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  const rand = seeded(ambience === "morning" ? 101 : ambience === "dusk" ? 202 : 303);

  const sky = ctx.createLinearGradient(0, 0, 0, H);
  if (ambience === "morning") {
    sky.addColorStop(0, "#76A8D2");
    sky.addColorStop(0.55, "#BED9EC");
    sky.addColorStop(1, "#F6DFC0");
  } else if (ambience === "dusk") {
    sky.addColorStop(0, "#2B3252");
    sky.addColorStop(0.42, "#7C526B");
    sky.addColorStop(0.75, "#D97F54");
    sky.addColorStop(1, "#F7C37B");
  } else {
    sky.addColorStop(0, "#0E1529");
    sky.addColorStop(0.55, "#1A2542");
    sky.addColorStop(1, "#2E3B5E");
  }
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  // Sun / Moon glow
  if (ambience === "dusk") {
    const sun = ctx.createRadialGradient(340, 178, 8, 340, 178, 130);
    sun.addColorStop(0, "rgba(255, 240, 195, 0.92)");
    sun.addColorStop(0.35, "rgba(255, 174, 102, 0.45)");
    sun.addColorStop(1, "rgba(255, 140, 80, 0)");
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, W, H);
  } else if (ambience === "night") {
    const moon = ctx.createRadialGradient(128, 60, 4, 128, 60, 58);
    moon.addColorStop(0, "rgba(232, 242, 255, 0.92)");
    moon.addColorStop(0.3, "rgba(182, 206, 245, 0.25)");
    moon.addColorStop(1, "rgba(182, 206, 245, 0)");
    ctx.fillStyle = moon;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "rgba(240, 246, 255, 0.75)";
    for (let i = 0; i < 45; i += 1) {
      ctx.fillRect(rand() * W, rand() * 115, 1.5, 1.5);
    }
  } else {
    // Wispy morning clouds
    ctx.fillStyle = "rgba(255, 252, 246, 0.55)";
    for (let i = 0; i < 6; i += 1) {
      const cx = 40 + i * 86;
      const cy = 44 + (i % 3) * 24;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 46, 10, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Two parallax architectural city tower layers
  const farColor =
    ambience === "morning" ? "#9EB4C7" : ambience === "dusk" ? "#4F3F57" : "#162038";
  const nearColor =
    ambience === "morning" ? "#7C93A8" : ambience === "dusk" ? "#31283B" : "#101729";

  const drawLayer = (color: string, baseY: number, minH: number, maxH: number, litChance: number) => {
    let x = -8;
    while (x < W + 20) {
      const bw = 24 + Math.floor(rand() * 34);
      const bh = minH + Math.floor(rand() * (maxH - minH));
      const by = baseY - bh;
      ctx.fillStyle = color;
      ctx.fillRect(x, by, bw, bh + 40);
      // Spire or stepped penthouse
      if (rand() > 0.62) {
        ctx.fillRect(x + bw * 0.22, by - 10, bw * 0.56, 10);
      }
      // Subtle lit skyscraper windows
      if (litChance > 0) {
        for (let wy = by + 8; wy < baseY - 6; wy += 9) {
          for (let wx = x + 5; wx < x + bw - 6; wx += 7) {
            if (rand() < litChance) {
              ctx.fillStyle =
                ambience === "night"
                  ? rand() > 0.25
                    ? "rgba(255, 214, 138, 0.85)"
                    : "rgba(130, 212, 245, 0.7)"
                  : "rgba(255, 224, 155, 0.72)";
              ctx.fillRect(wx, wy, 4, 4);
            }
          }
        }
      }
      x += bw - 2 + Math.floor(rand() * 8);
    }
  };

  drawLayer(farColor, H, 76, 155, ambience === "morning" ? 0 : 0.16);
  drawLayer(nearColor, H, 54, 132, ambience === "morning" ? 0.06 : ambience === "dusk" ? 0.34 : 0.45);

  return canvas;
}

function paintKanbanBoardCanvas(): HTMLCanvasElement {
  const W = 512;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);

  // Dark walnut frame + warm charcoal slate surface
  ctx.fillStyle = "#5A3F2B";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#262B32";
  ctx.fillRect(10, 10, W - 20, H - 20);

  // 4 studio workflow columns
  const cols = [
    { label: "收件", color: "#D9B98B", cards: 3 },
    { label: "进行中", color: "#5CC689", cards: 2 },
    { label: "审阅", color: "#F0B44C", cards: 2 },
    { label: "归档", color: "#7CB2E8", cards: 4 },
  ];
  const colW = (W - 44) / 4;
  cols.forEach((col, ci) => {
    const cx = 22 + ci * colW;
    ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
    ctx.fillRect(cx + 4, 22, colW - 8, H - 44);
    ctx.fillStyle = col.color;
    ctx.fillRect(cx + 10, 30, colW - 20, 6);
    for (let k = 0; k < col.cards; k += 1) {
      const cy = 48 + k * 42;
      ctx.fillStyle = "#F7F3EA";
      ctx.fillRect(cx + 12, cy, colW - 24, 32);
      ctx.fillStyle = col.color;
      ctx.fillRect(cx + 12, cy, 4, 32);
      ctx.fillStyle = "rgba(38, 43, 50, 0.42)";
      ctx.fillRect(cx + 22, cy + 9, colW - 46, 4);
      ctx.fillStyle = "rgba(38, 43, 50, 0.22)";
      ctx.fillRect(cx + 22, cy + 18, colW - 58, 3);
    }
  });

  return canvas;
}

function paintScreenCanvas(mode: "idle" | "working" | "needs_you"): HTMLCanvasElement {
  const W = 256;
  const H = 160;
  const [canvas, ctx] = makeCanvas(W, H);

  ctx.fillStyle = mode === "idle" ? "#1E252D" : mode === "working" ? "#152524" : "#2B2217";
  ctx.fillRect(0, 0, W, H);

  // Top window chrome bar
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.fillRect(0, 0, W, 18);
  const accent = mode === "idle" ? "#7E8E9E" : mode === "working" ? "#4CD98B" : "#F5B841";
  ctx.fillStyle = accent;
  ctx.fillRect(10, 6, 36, 6);

  // Sidebar + content blocks
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(8, 26, 44, H - 34);

  if (mode === "working") {
    const widths = [148, 118, 166, 94, 152, 130];
    widths.forEach((lw, i) => {
      ctx.fillStyle = i % 2 === 0 ? "#4CD98B" : "#7EC8F2";
      ctx.fillRect(64, 32 + i * 16, lw, 6);
    });
    // Live progress bar at bottom
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(64, 134, 174, 10);
    ctx.fillStyle = "#4CD98B";
    ctx.fillRect(64, 134, 122, 10);
  } else if (mode === "needs_you") {
    ctx.fillStyle = "rgba(245, 184, 65, 0.24)";
    ctx.fillRect(64, 30, 174, 42);
    ctx.fillStyle = "#F7C45A";
    ctx.fillRect(74, 42, 110, 8);
    ctx.fillStyle = "#F4E9D4";
    ctx.fillRect(74, 56, 140, 5);
    for (let i = 0; i < 3; i += 1) {
      ctx.fillStyle = "rgba(244, 233, 212, 0.42)";
      ctx.fillRect(64, 86 + i * 16, 160 - i * 24, 6);
    }
  } else {
    // Calm studio standby lines
    for (let i = 0; i < 4; i += 1) {
      ctx.fillStyle = "rgba(182, 198, 214, 0.26)";
      ctx.fillRect(64, 38 + i * 20, 132 - (i % 2) * 32, 6);
    }
  }

  return canvas;
}

function paintRadialCanvas(
  size: number,
  innerRgba: string,
  midRgba: string,
  outerRgba: string,
): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size, size);
  const r = size / 2;
  const g = ctx.createRadialGradient(r, r, 0, r, r, r);
  g.addColorStop(0, innerRgba);
  g.addColorStop(0.5, midRgba);
  g.addColorStop(1, outerRgba);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

function paintSunShaftCanvas(): HTMLCanvasElement {
  const W = 256;
  const H = 256;
  const [canvas, ctx] = makeCanvas(W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "rgba(255, 238, 198, 0.58)");
  g.addColorStop(0.55, "rgba(255, 224, 168, 0.24)");
  g.addColorStop(1, "rgba(255, 220, 160, 0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(W - 22, 0);
  ctx.lineTo(W - 4, H);
  ctx.lineTo(4, H);
  ctx.closePath();
  ctx.fill();
  return canvas;
}

function getOrPaintCanvasBank(): CachedCanvasBank {
  if (cachedCanvasBank) return cachedCanvasBank;
  cachedCanvasBank = {
    floor: paintParquetFloorCanvas(),
    wallBack: paintLoftWallCanvas(true),
    wallLeft: paintLoftWallCanvas(false),
    kanban: paintKanbanBoardCanvas(),
    skyline: {
      morning: paintSkylineCanvas("morning"),
      dusk: paintSkylineCanvas("dusk"),
      night: paintSkylineCanvas("night"),
    },
    screen: {
      idle: paintScreenCanvas("idle"),
      working: paintScreenCanvas("working"),
      needs_you: paintScreenCanvas("needs_you"),
    },
    softShadow: paintRadialCanvas(
      128,
      "rgba(24, 16, 10, 0.44)",
      "rgba(24, 16, 10, 0.18)",
      "rgba(24, 16, 10, 0)",
    ),
    lampGlow: paintRadialCanvas(
      128,
      "rgba(255, 214, 134, 0.65)",
      "rgba(255, 182, 92, 0.22)",
      "rgba(255, 160, 60, 0)",
    ),
    sunShaft: paintSunShaftCanvas(),
  };
  return cachedCanvasBank;
}

export function createOfficeTextures(): OfficeTexturePack {
  const bank = getOrPaintCanvasBank();
  const floor = toTex(bank.floor);
  const wallBack = toTex(bank.wallBack);
  const wallLeft = toTex(bank.wallLeft);
  const kanban = toTex(bank.kanban);
  const skyline: Record<OfficeAmbience, THREE.CanvasTexture> = {
    morning: toTex(bank.skyline.morning),
    dusk: toTex(bank.skyline.dusk),
    night: toTex(bank.skyline.night),
  };
  const screen = {
    idle: toTex(bank.screen.idle),
    working: toTex(bank.screen.working),
    needs_you: toTex(bank.screen.needs_you),
  };
  const softShadow = toTex(bank.softShadow, false);
  const lampGlow = toTex(bank.lampGlow, false);
  const sunShaft = toTex(bank.sunShaft, false);

  return {
    floor,
    wallBack,
    wallLeft,
    kanban,
    skyline,
    screen,
    softShadow,
    lampGlow,
    sunShaft,
    dispose() {
      floor.dispose();
      wallBack.dispose();
      wallLeft.dispose();
      kanban.dispose();
      skyline.morning.dispose();
      skyline.dusk.dispose();
      skyline.night.dispose();
      screen.idle.dispose();
      screen.working.dispose();
      screen.needs_you.dispose();
      softShadow.dispose();
      lampGlow.dispose();
      sunShaft.dispose();
    },
  };
}
