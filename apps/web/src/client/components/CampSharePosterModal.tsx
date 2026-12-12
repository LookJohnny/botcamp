import { Check, Copy, Download, Link2, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type {
  ActorView,
  SocialPostCategory,
  SocialPostView,
  VillagerAvatarSpec,
} from "../types.js";
import {
  VillagerSprite,
  formatSpecialistArchetypeLabel,
} from "./VillagerSprite.js";

export interface CampSharePosterModalProps {
  readonly open: boolean;
  readonly post?: SocialPostView | null | undefined;
  readonly hostActor?: ActorView | null | undefined;
  readonly guardianVillager?: VillagerAvatarSpec | null | undefined;
  readonly guardianName?: string | undefined;
  readonly intakePublicPath?: string | null | undefined;
  readonly onClose: () => void;
  readonly onToast?: ((msg: string) => void) | undefined;
}

const DEFAULT_CAMP_MASCOT: VillagerAvatarSpec = {
  species: "orange_cat",
  species_label_zh: "工作室接待专家",
  hat: "straw_hat",
  outfit: "apron",
  prop: "teacup",
  primary_color: "#f59e42",
  outfit_color: "#5fa378",
  personality_zh: "专业细致",
  catchphrase: "随时为你安排对接～",
  custom_prompt: "戴细框眼镜穿深灰外套的工作室接待专家",
};

const CATEGORY_LABEL_MAP: Readonly<Record<SocialPostCategory, string>> = {
  general: "伙伴动态",
  hiring: "🍲 招工找人",
  service: "🤝 服务合作",
  rental: "🏠 租房闲置",
  marketplace: "🛍️ 闲置好物",
  event: "⛺ 同城搭子",
  tech: "🛠️ 技术协作",
};

function normalizeSimplifiedChineseCopy(raw: string): string {
  return raw
    .replace(/內容撰寫/gu, "内容撰写")
    .replace(/內容/gu, "内容")
    .replace(/撰寫/gu, "撰写");
}

function sanitizePosterText(raw: string): string {
  return normalizeSimplifiedChineseCopy(raw)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*`_[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildPassCode(postId: string): string {
  const clean = postId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return `BC-${(clean.slice(-6) || "STUDIO").padStart(6, "0")}`;
}

function extractIntakeSlugFromPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const qIndex = trimmed.indexOf("?");
  const query =
    qIndex >= 0
      ? trimmed.slice(qIndex + 1)
      : trimmed.includes("intake=")
        ? trimmed
        : "";
  if (!query) return null;
  const slug = new URLSearchParams(query).get("intake");
  return slug && slug.trim() ? slug.trim() : null;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): readonly string[] {
  const clean = text.trim();
  if (!clean) return [];
  const chars = Array.from(clean);
  const lines: string[] = [];
  let current = "";

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] ?? "";
    const candidate = current + ch;
    if (ctx.measureText(candidate).width > maxWidth && current.length > 0) {
      if (lines.length === maxLines - 1) {
        let trimmed = current;
        while (
          trimmed.length > 1 &&
          ctx.measureText(`${trimmed}…`).width > maxWidth
        ) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(`${trimmed}…`);
        return lines;
      }
      lines.push(current);
      current = ch === " " ? "" : ch;
    } else {
      current = candidate;
    }
  }

  if (current.length > 0 && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function drawCampfireEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale = 1,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Soft golden halo
  const glow = ctx.createRadialGradient(0, -2, 2, 0, -2, 22);
  glow.addColorStop(0, "rgba(255, 210, 92, 0.55)");
  glow.addColorStop(1, "rgba(255, 210, 92, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, -2, 22, 0, Math.PI * 2);
  ctx.fill();

  // Crossed cozy oak logs
  ctx.strokeStyle = "#6c4324";
  ctx.lineWidth = 4.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-12, 11);
  ctx.lineTo(12, 5);
  ctx.moveTo(-12, 5);
  ctx.lineTo(12, 11);
  ctx.stroke();

  // Outer flame
  ctx.fillStyle = "#f27f3d";
  ctx.beginPath();
  ctx.moveTo(0, -16);
  ctx.bezierCurveTo(10, -7, 13, 4, 0, 8);
  ctx.bezierCurveTo(-13, 4, -10, -7, 0, -16);
  ctx.closePath();
  ctx.fill();

  // Inner bright golden flame
  ctx.fillStyle = "#ffd966";
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.bezierCurveTo(6, -3, 7, 4, 0, 7);
  ctx.bezierCurveTo(-7, 4, -6, -3, 0, -9);
  ctx.closePath();
  ctx.fill();

  // Ivory flame core
  ctx.fillStyle = "#fff9dc";
  ctx.beginPath();
  ctx.arc(0, 2, 3, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawCanvasMascotBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spec: VillagerAvatarSpec,
): void {
  ctx.save();
  ctx.translate(cx, cy);

  // Sunlit cream-and-sage studio medallion
  const halo = ctx.createLinearGradient(-84, -84, 84, 84);
  halo.addColorStop(0, "#fffef6");
  halo.addColorStop(0.58, "#f1f9eb");
  halo.addColorStop(1, "#dff2da");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, 86, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#8bc499";
  ctx.lineWidth = 3.5;
  ctx.stroke();

  // Decorative inner dashed stitching ring
  ctx.save();
  ctx.setLineDash([5, 6]);
  ctx.strokeStyle = "rgba(96, 158, 112, 0.45)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(0, 0, 78, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  const fur = spec.primary_color || "#f59e42";
  const outfit = spec.outfit_color || "#5fa378";
  const outline = "#4a3121";

  // Ground shadow
  ctx.fillStyle = "rgba(62, 43, 28, 0.14)";
  ctx.beginPath();
  ctx.ellipse(0, 56, 36, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  // Ears according to species
  ctx.lineWidth = 3;
  ctx.strokeStyle = outline;
  ctx.fillStyle = fur;
  if (spec.species === "bunny") {
    for (const dir of [-1, 1]) {
      ctx.save();
      ctx.translate(dir * 18, -42);
      ctx.rotate(dir * 0.16);
      ctx.beginPath();
      ctx.ellipse(0, 0, 10, 24, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ffb8c8";
      ctx.beginPath();
      ctx.ellipse(0, 2, 5, 15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fur;
      ctx.restore();
    }
  } else if (
    spec.species === "bear" ||
    spec.species === "capybara" ||
    spec.species === "penguin"
  ) {
    if (spec.species !== "penguin") {
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(dir * 30, -34, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#f2d8b8";
        ctx.beginPath();
        ctx.arc(dir * 30, -34, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = fur;
      }
    }
  } else {
    // Pointy cozy ears (cat / shiba / fox / raccoon / owl / deer)
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(dir * 14, -34);
      ctx.quadraticCurveTo(dir * 34, -52, dir * 38, -22);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#ffbfd0";
      ctx.beginPath();
      ctx.moveTo(dir * 18, -32);
      ctx.quadraticCurveTo(dir * 31, -43, dir * 33, -24);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = fur;
    }
  }

  // Chibi body & outfit
  ctx.fillStyle = outfit;
  roundRectPath(ctx, -28, 12, 56, 42, 20);
  ctx.fill();
  ctx.stroke();

  // Cream collar / apron bib
  ctx.fillStyle = "#fff9ec";
  ctx.beginPath();
  ctx.moveTo(-14, 16);
  ctx.lineTo(14, 16);
  ctx.lineTo(10, 44);
  ctx.lineTo(-10, 44);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(74, 49, 33, 0.35)";
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Plush chibi head
  ctx.fillStyle = fur;
  ctx.strokeStyle = outline;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(0, -10, 39, 33, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Soft sunlit highlight on forehead
  ctx.fillStyle = "rgba(255, 250, 236, 0.36)";
  ctx.beginPath();
  ctx.ellipse(-12, -26, 16, 8, -0.22, 0, Math.PI * 2);
  ctx.fill();

  // Cream snout pad
  ctx.fillStyle = "#fff6e7";
  ctx.beginPath();
  ctx.ellipse(0, 1, 16, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Rosy airbrushed cheeks
  ctx.fillStyle = "rgba(255, 126, 152, 0.44)";
  ctx.beginPath();
  ctx.ellipse(-22, 0, 8, 5, 0, 0, Math.PI * 2);
  ctx.ellipse(22, 0, 8, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Glossy chibi eyes
  for (const dir of [-1, 1]) {
    ctx.fillStyle = "#26160d";
    ctx.beginPath();
    ctx.ellipse(dir * 14, -10, 5.2, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(dir * 14 - 1.7, -12.3, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Nose & happy smile
  ctx.fillStyle = outline;
  ctx.beginPath();
  ctx.ellipse(0, -3, 3.2, 2.2, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = outline;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(-4.2, 1.5, 4.2, 0.1 * Math.PI, 0.88 * Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(4.2, 1.5, 4.2, 0.12 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();

  // Cozy straw/camp hat ribbon accent on top
  if (spec.hat !== "none") {
    ctx.fillStyle =
      spec.hat === "chef_hat"
        ? "#fffdf8"
        : spec.hat === "beret"
          ? "#e36d88"
          : spec.hat === "explorer_cap" || spec.hat === "leaf_crown"
            ? "#5ca87a"
            : "#f2ca69";
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.ellipse(0, -40, 23, 8, -0.06, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -44, 14, Math.PI, 0);
    ctx.fill();
    ctx.stroke();
  }

  // Little sparkle stars around medallion
  ctx.fillStyle = "#f2b84b";
  for (const [sx, sy, sr] of [
    [-68, -44, 4.5],
    [68, -36, 5.2],
    [62, 46, 3.8],
  ] as const) {
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

// ─── Clean-Room ISO/IEC 18004 Byte-Mode QR Code Matrix Generator (Versions 2–9, L/M) ───

export type QrErrorCorrectionLevel = "L" | "M";

export interface IsoQrCodeMatrix {
  readonly version: number;
  readonly ecLevel: QrErrorCorrectionLevel;
  readonly maskPattern: 0;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

interface IsoQrVersionSpec {
  readonly version: number;
  readonly ecLevel: QrErrorCorrectionLevel;
  readonly totalDataCodewords: number;
  readonly ecCodewordsPerBlock: number;
  readonly group1Blocks: number;
  readonly group1DataCodewords: number;
  readonly group2Blocks: number;
  readonly group2DataCodewords: number;
}

const ISO_QR_VERSION_SPECS: readonly IsoQrVersionSpec[] = Object.freeze([
  // Preferred Version 2–6 (EC Level M first for 15% error resilience)
  { version: 2, ecLevel: "M", totalDataCodewords: 28, ecCodewordsPerBlock: 16, group1Blocks: 1, group1DataCodewords: 28, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 3, ecLevel: "M", totalDataCodewords: 44, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 44, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 4, ecLevel: "M", totalDataCodewords: 64, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 32, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 5, ecLevel: "M", totalDataCodewords: 86, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 43, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 6, ecLevel: "M", totalDataCodewords: 108, ecCodewordsPerBlock: 16, group1Blocks: 4, group1DataCodewords: 27, group2Blocks: 0, group2DataCodewords: 0 },
  // Version 2–6 (EC Level L for longer URLs up to 134 bytes within V6)
  { version: 2, ecLevel: "L", totalDataCodewords: 34, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCodewords: 34, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 3, ecLevel: "L", totalDataCodewords: 55, ecCodewordsPerBlock: 15, group1Blocks: 1, group1DataCodewords: 55, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 4, ecLevel: "L", totalDataCodewords: 80, ecCodewordsPerBlock: 20, group1Blocks: 1, group1DataCodewords: 80, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 5, ecLevel: "L", totalDataCodewords: 108, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCodewords: 108, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 6, ecLevel: "L", totalDataCodewords: 136, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 0, group2DataCodewords: 0 },
  // Extended fallback Version 7–16 (with BCH(18,6) Version Info and 16-bit Byte-mode length header for V10+, lossless up to 586 UTF-8 bytes)
  { version: 7, ecLevel: "M", totalDataCodewords: 124, ecCodewordsPerBlock: 18, group1Blocks: 4, group1DataCodewords: 31, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 7, ecLevel: "L", totalDataCodewords: 156, ecCodewordsPerBlock: 20, group1Blocks: 2, group1DataCodewords: 78, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 8, ecLevel: "M", totalDataCodewords: 154, ecCodewordsPerBlock: 22, group1Blocks: 2, group1DataCodewords: 38, group2Blocks: 2, group2DataCodewords: 39 },
  { version: 8, ecLevel: "L", totalDataCodewords: 194, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 97, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 9, ecLevel: "M", totalDataCodewords: 182, ecCodewordsPerBlock: 22, group1Blocks: 3, group1DataCodewords: 36, group2Blocks: 2, group2DataCodewords: 37 },
  { version: 9, ecLevel: "L", totalDataCodewords: 232, ecCodewordsPerBlock: 30, group1Blocks: 2, group1DataCodewords: 116, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 10, ecLevel: "L", totalDataCodewords: 274, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCodewords: 68, group2Blocks: 2, group2DataCodewords: 69 },
  { version: 11, ecLevel: "L", totalDataCodewords: 324, ecCodewordsPerBlock: 20, group1Blocks: 4, group1DataCodewords: 81, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 12, ecLevel: "L", totalDataCodewords: 370, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCodewords: 92, group2Blocks: 2, group2DataCodewords: 93 },
  { version: 13, ecLevel: "L", totalDataCodewords: 428, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCodewords: 107, group2Blocks: 0, group2DataCodewords: 0 },
  { version: 14, ecLevel: "L", totalDataCodewords: 461, ecCodewordsPerBlock: 30, group1Blocks: 3, group1DataCodewords: 115, group2Blocks: 1, group2DataCodewords: 116 },
  { version: 15, ecLevel: "L", totalDataCodewords: 523, ecCodewordsPerBlock: 22, group1Blocks: 5, group1DataCodewords: 87, group2Blocks: 1, group2DataCodewords: 88 },
  { version: 16, ecLevel: "L", totalDataCodewords: 589, ecCodewordsPerBlock: 24, group1Blocks: 5, group1DataCodewords: 98, group2Blocks: 1, group2DataCodewords: 99 },
]);

const QR_ALIGNMENT_CENTERS: Readonly<Record<number, readonly number[]>> =
  Object.freeze({
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
    11: [6, 30, 54],
    12: [6, 32, 58],
    13: [6, 34, 62],
    14: [6, 26, 46, 66],
    15: [6, 26, 48, 70],
    16: [6, 26, 50, 74],
  });

const GF256_TABLES = (() => {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    exp[i] = exp[i - 255] ?? 0;
  }
  return { exp, log };
})();

function gf256Mul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  const logA = GF256_TABLES.log[a] ?? 0;
  const logB = GF256_TABLES.log[b] ?? 0;
  return GF256_TABLES.exp[logA + logB] ?? 0;
}

function buildReedSolomonGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const root = GF256_TABLES.exp[i] ?? 1;
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j += 1) {
      const coeff = poly[j] ?? 0;
      next[j] = (next[j] ?? 0) ^ coeff;
      next[j + 1] = (next[j + 1] ?? 0) ^ gf256Mul(coeff, root);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomonRemainder(
  dataBlock: Uint8Array,
  ecDegree: number,
): Uint8Array {
  const gen = buildReedSolomonGenerator(ecDegree);
  const rem = new Uint8Array(ecDegree);
  for (let i = 0; i < dataBlock.length; i += 1) {
    const factor = (dataBlock[i] ?? 0) ^ (rem[0] ?? 0);
    for (let j = 0; j < ecDegree - 1; j += 1) {
      rem[j] = rem[j + 1] ?? 0;
    }
    rem[ecDegree - 1] = 0;
    for (let j = 0; j < ecDegree; j += 1) {
      rem[j] = (rem[j] ?? 0) ^ gf256Mul(gen[j + 1] ?? 0, factor);
    }
  }
  return rem;
}

function computeQrFormatBchBits(
  ecLevel: QrErrorCorrectionLevel,
  maskPattern: number,
): number {
  // ISO/IEC 18004 Table 12: Level L = 01 (1), Level M = 00 (0)
  const ecIndicator = ecLevel === "L" ? 0b01 : 0b00;
  const data5 = ((ecIndicator & 0b11) << 3) | (maskPattern & 0b111);
  let rem = data5 << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return (((data5 << 10) | (rem & 0x3ff)) ^ 0x5412) & 0x7fff;
}

function computeQrVersionBchBits(version: number): number {
  let rem = version << 12;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x1f25 << (bit - 12);
    }
  }
  return ((version << 12) | (rem & 0xfff)) & 0x3ffff;
}

export const MAX_ISO_QR_UTF8_BYTES = 586;

/**
 * Encodes an arbitrary UTF-8 string (such as the gatekeeper direct link) into a standard
 * ISO/IEC 18004 Byte-mode QR Code matrix (Version 2–6 preferred, extended up to Version 16 / 586 bytes,
 * GF(256) Reed-Solomon L/M, 3× 7×7 Finder Patterns, Timing Patterns, Alignment Patterns, Mask 0, BCH Format/Version Info).
 * Never silently truncates payloads: throws `RangeError` if `rawPayload` exceeds `MAX_ISO_QR_UTF8_BYTES`.
 */
export function encodeIso18004QrMatrix(rawPayload: string): IsoQrCodeMatrix {
  const cleanPayload = rawPayload.trim() || "BotCamp";
  const payloadBytes = new TextEncoder().encode(cleanPayload);

  // Byte mode uses 4-bit mode (0100) + 8-bit count in V1–V9 (12 bits) or 16-bit count in V10–V26 (20 bits)
  const spec = ISO_QR_VERSION_SPECS.find((candidate) => {
    const headerBits = candidate.version >= 10 ? 20 : 12;
    return payloadBytes.length * 8 + headerBits <= candidate.totalDataCodewords * 8;
  });

  if (!spec) {
    throw new RangeError(
      `QR payload (${String(payloadBytes.length)} UTF-8 bytes) exceeds maximum supported ISO/IEC 18004 capacity (${String(MAX_ISO_QR_UTF8_BYTES)} bytes).`,
    );
  }

  // 1. Build Byte-mode data bitstream
  const totalDataBits = spec.totalDataCodewords * 8;
  const countBitWidth = spec.version >= 10 ? 16 : 8;
  const bits: number[] = [];
  const pushBits = (val: number, width: number): void => {
    for (let i = width - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Mode indicator: Byte mode
  pushBits(payloadBytes.length, countBitWidth); // Character count indicator (8 bits for V1–V9, 16 bits for V10–V26)
  for (let i = 0; i < payloadBytes.length; i += 1) {
    pushBits(payloadBytes[i] ?? 0, 8);
  }

  // Terminator (up to 4 zero bits) + byte alignment
  const terminatorLen = Math.min(4, Math.max(0, totalDataBits - bits.length));
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataCodewords = new Uint8Array(spec.totalDataCodewords);
  const encodedByteCount = Math.min(
    spec.totalDataCodewords,
    Math.floor(bits.length / 8),
  );
  for (let i = 0; i < encodedByteCount; i += 1) {
    let byteVal = 0;
    for (let b = 0; b < 8; b += 1) {
      byteVal = (byteVal << 1) | (bits[i * 8 + b] ?? 0);
    }
    dataCodewords[i] = byteVal;
  }
  const padBytes = [0xec, 0x11] as const;
  for (let i = encodedByteCount; i < spec.totalDataCodewords; i += 1) {
    dataCodewords[i] = padBytes[(i - encodedByteCount) % 2] ?? 0xec;
  }

  // 2. Split into RS blocks, compute GF(256) EC codewords, and interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let readOffset = 0;
  for (let b = 0; b < spec.group1Blocks; b += 1) {
    const slice = dataCodewords.slice(
      readOffset,
      readOffset + spec.group1DataCodewords,
    );
    readOffset += spec.group1DataCodewords;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonRemainder(slice, spec.ecCodewordsPerBlock));
  }
  for (let b = 0; b < spec.group2Blocks; b += 1) {
    const slice = dataCodewords.slice(
      readOffset,
      readOffset + spec.group2DataCodewords,
    );
    readOffset += spec.group2DataCodewords;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonRemainder(slice, spec.ecCodewordsPerBlock));
  }

  const interleaved: number[] = [];
  const maxBlockDataLen = Math.max(
    spec.group1DataCodewords,
    spec.group2DataCodewords,
  );
  for (let col = 0; col < maxBlockDataLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) {
        interleaved.push(block[col] ?? 0);
      }
    }
  }
  for (let col = 0; col < spec.ecCodewordsPerBlock; col += 1) {
    for (const ecBlock of ecBlocks) {
      interleaved.push(ecBlock[col] ?? 0);
    }
  }

  // 3. Allocate matrix & place function patterns
  const size = 17 + 4 * spec.version;
  const grid: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false),
  );

  const setFunctionCell = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) {
      return;
    }
    const gridRow = grid[r];
    const fnRow = isFunction[r];
    if (gridRow && fnRow) {
      gridRow[c] = dark;
      fnRow[c] = true;
    }
  };

  // 3a. Three 7×7 Finder Patterns + 1-module white separators
  for (const [topR, leftC] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ] as const) {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isDark =
          inFinder &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunctionCell(topR + dr, leftC + dc, isDark);
      }
    }
  }

  // 3b. 5×5 Alignment Patterns
  const alignCenters = QR_ALIGNMENT_CENTERS[spec.version] ?? [];
  for (const cy of alignCenters) {
    for (const cx of alignCenters) {
      const overlapsFinder =
        (cy === 6 && cx === 6) ||
        (cy === 6 && cx === size - 7) ||
        (cy === size - 7 && cx === 6);
      if (overlapsFinder) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const chebyshev = Math.max(Math.abs(dy), Math.abs(dx));
          setFunctionCell(cy + dy, cx + dx, chebyshev === 2 || chebyshev === 0);
        }
      }
    }
  }

  // 3c. Horizontal & Vertical Timing Patterns (row 6, col 6)
  for (let i = 8; i <= size - 9; i += 1) {
    const dark = i % 2 === 0;
    if (!(isFunction[6]?.[i] ?? false)) {
      setFunctionCell(6, i, dark);
    }
    if (!(isFunction[i]?.[6] ?? false)) {
      setFunctionCell(i, 6, dark);
    }
  }

  // 3d. Dark module + Format Information BCH(15,5) for Mask 0
  setFunctionCell(size - 8, 8, true);
  const formatBits = computeQrFormatBchBits(spec.ecLevel, 0);
  const formatBit = (idx: number): boolean => ((formatBits >>> idx) & 1) !== 0;

  // Copy 1 around Top-Left finder
  for (let i = 0; i <= 5; i += 1) {
    setFunctionCell(i, 8, formatBit(i));
  }
  setFunctionCell(7, 8, formatBit(6));
  setFunctionCell(8, 8, formatBit(7));
  setFunctionCell(8, 7, formatBit(8));
  for (let i = 9; i <= 14; i += 1) {
    setFunctionCell(8, 14 - i, formatBit(i));
  }

  // Copy 2 across Top-Right & Bottom-Left finders
  for (let i = 0; i <= 7; i += 1) {
    setFunctionCell(8, size - 1 - i, formatBit(i));
  }
  for (let i = 8; i <= 14; i += 1) {
    setFunctionCell(size - 15 + i, 8, formatBit(i));
  }

  // 3e. Version Information BCH(18,6) if version >= 7
  if (spec.version >= 7) {
    const verBits = computeQrVersionBchBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunctionCell(a, b, bit);
      setFunctionCell(b, a, bit);
    }
  }

  // 4. Zigzag data + EC codeword placement with Mask 0 ((row + col) % 2 === 0)
  let bitCursor = 0;
  const totalStreamBits = interleaved.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let pairOffset = 0; pairOffset < 2; pairOffset += 1) {
        const col = right - pairOffset;
        if (isFunction[row]?.[col] ?? false) {
          continue;
        }
        let dark = false;
        if (bitCursor < totalStreamBits) {
          const byteVal = interleaved[bitCursor >>> 3] ?? 0;
          dark = ((byteVal >>> (7 - (bitCursor & 7))) & 1) !== 0;
          bitCursor += 1;
        }
        // Apply ISO/IEC 18004 Mask Pattern 0: (row + col) mod 2 === 0
        if ((row + col) % 2 === 0) {
          dark = !dark;
        }
        const gridRow = grid[row];
        if (gridRow) {
          gridRow[col] = dark;
        }
      }
    }
    upward = !upward;
  }

  return Object.freeze({
    version: spec.version,
    ecLevel: spec.ecLevel,
    maskPattern: 0 as const,
    size,
    modules: Object.freeze(grid.map((row) => Object.freeze([...row]))),
  });
}

export function buildQrSvgPathData(
  qr: IsoQrCodeMatrix,
  quietZoneModules = 4,
): { readonly viewBoxSize: number; readonly pathD: string } {
  const q = Math.max(2, Math.round(quietZoneModules));
  const viewBoxSize = qr.size + q * 2;
  const segments: string[] = [];
  for (let r = 0; r < qr.size; r += 1) {
    const row = qr.modules[r];
    if (!row) continue;
    for (let c = 0; c < qr.size; c += 1) {
      if (row[c]) {
        segments.push(`M${String(c + q)} ${String(r + q)}h1v1h-1z`);
      }
    }
  }
  return Object.freeze({
    viewBoxSize,
    pathD: segments.join(""),
  });
}

function drawIsoQrCodeBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  qrPayload: string,
): void {
  const qr = encodeIso18004QrMatrix(qrPayload);
  const quietZone = 4;
  const totalModules = qr.size + quietZone * 2;
  const cell = size / totalModules;

  ctx.save();
  roundRectPath(ctx, x, y, size, size, 10);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#c9b389";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.fillStyle = "#14261c";
  for (let r = 0; r < qr.size; r += 1) {
    const row = qr.modules[r];
    if (!row) continue;
    const py0 = Math.round(y + (r + quietZone) * cell);
    const py1 = Math.round(y + (r + quietZone + 1) * cell);
    const h = Math.max(1, py1 - py0);
    for (let c = 0; c < qr.size; c += 1) {
      if (!row[c]) continue;
      const px0 = Math.round(x + (c + quietZone) * cell);
      const px1 = Math.round(x + (c + quietZone + 1) * cell);
      const w = Math.max(1, px1 - px0);
      ctx.fillRect(px0, py0, w, h);
    }
  }
  ctx.restore();
}

function renderPosterToCanvas(params: {
  readonly hostName: string;
  readonly hostHandle: string;
  readonly guardianName: string;
  readonly villager: VillagerAvatarSpec;
  readonly postTitle: string;
  readonly postSummary: string;
  readonly tags: readonly string[];
  readonly passCode: string;
  readonly qrPayload: string;
  readonly isScreening: boolean;
  readonly isZeroLoginIntake?: boolean;
  readonly inquiryCount: number;
  readonly matchedCount: number;
}): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 960;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return canvas;
  }

  const fontStack =
    '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

  // 1. Warm illustrated sage-to-cream outer background
  const outerGrad = ctx.createLinearGradient(0, 0, 720, 960);
  outerGrad.addColorStop(0, "#e5f2e1");
  outerGrad.addColorStop(0.52, "#f6efe0");
  outerGrad.addColorStop(1, "#e9f3e4");
  ctx.fillStyle = outerGrad;
  ctx.fillRect(0, 0, 720, 960);

  // Subtle decorative dots
  ctx.fillStyle = "rgba(92, 152, 108, 0.12)";
  for (let gy = 22; gy < 960; gy += 36) {
    for (let gx = 22; gx < 720; gx += 36) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 2. Main rounded cream parchment card
  ctx.save();
  ctx.shadowColor = "rgba(62, 46, 24, 0.16)";
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  roundRectPath(ctx, 34, 34, 652, 892, 34);
  const cardGrad = ctx.createLinearGradient(34, 34, 686, 926);
  cardGrad.addColorStop(0, "#fffef9");
  cardGrad.addColorStop(0.62, "#fcf6e8");
  cardGrad.addColorStop(1, "#f2f8ec");
  ctx.fillStyle = cardGrad;
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, 34, 34, 652, 892, 34);
  ctx.strokeStyle = "#d5ba88";
  ctx.lineWidth = 4;
  ctx.stroke();

  // Inner subtle frame
  roundRectPath(ctx, 48, 48, 624, 864, 26);
  ctx.strokeStyle = "rgba(196, 170, 120, 0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 3. Top Header Crest + Host Pill
  drawCampfireEmblem(ctx, 94, 96, 1.05);

  ctx.fillStyle = "#3a2718";
  ctx.font = `800 24px ${fontStack}`;
  ctx.textBaseline = "middle";
  ctx.fillText("BotCamp · 智能体工作室", 124, 91);

  ctx.fillStyle = "#7a6148";
  ctx.font = `600 13px ${fontStack}`;
  ctx.fillText("STUDIO INVITATION CARD", 124, 114);

  // Host handle pill on top right
  const hostBadgeLabel = `主理人 @${params.hostHandle}`;
  ctx.font = `700 15px ${fontStack}`;
  const badgeW = Math.min(230, ctx.measureText(hostBadgeLabel).width + 30);
  roundRectPath(ctx, 646 - badgeW, 78, badgeW, 38, 19);
  ctx.fillStyle = "#eef7ea";
  ctx.fill();
  ctx.strokeStyle = "#8bc499";
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fillStyle = "#2b6e42";
  ctx.textAlign = "center";
  ctx.fillText(hostBadgeLabel, 646 - badgeW / 2, 98);
  ctx.textAlign = "left";

  // 4. Mascot Centerpiece Badge
  drawCanvasMascotBadge(ctx, 360, 246, params.villager);

  // Speech bubble below mascot
  roundRectPath(ctx, 108, 352, 504, 82, 22);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#d9c296";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Speech bubble pointer triangle
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(346, 353);
  ctx.lineTo(360, 337);
  ctx.lineTo(374, 353);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#d9c296";
  ctx.beginPath();
  ctx.moveTo(346, 352);
  ctx.lineTo(360, 337);
  ctx.lineTo(374, 352);
  ctx.stroke();

  ctx.fillStyle = "#3a2718";
  ctx.font = `700 19px ${fontStack}`;
  ctx.textAlign = "center";
  ctx.fillText("“欢迎来到我的工作室，先和我聊聊需求吧！”", 360, 383);

  ctx.fillStyle = "#3b7a4f";
  ctx.font = `600 14px ${fontStack}`;
  ctx.fillText(
    `—— 工作室接待专家「${normalizeSimplifiedChineseCopy(params.guardianName)}」 · ${normalizeSimplifiedChineseCopy(formatSpecialistArchetypeLabel(params.villager))}`,
    360,
    413,
  );
  ctx.textAlign = "left";

  // 5. Post Title, Summary & Tags Box
  roundRectPath(ctx, 72, 456, 576, 266, 22);
  ctx.fillStyle = "rgba(255, 253, 247, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "#e0cda8";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Status ribbon inside post box
  const ribbonText = params.isScreening
    ? `工作室初筛接待在线 · 已接待 ${String(params.inquiryCount)} 人 · 高匹配 ${String(params.matchedCount)} 人`
    : "BotCamp · 智能体工作室招募与协作";
  ctx.font = `700 14px ${fontStack}`;
  const ribbonW = Math.min(532, ctx.measureText(ribbonText).width + 26);
  roundRectPath(ctx, 94, 476, ribbonW, 30, 15);
  ctx.fillStyle = "#eaf7ec";
  ctx.fill();
  ctx.fillStyle = "#24683b";
  ctx.fillText(ribbonText, 107, 492);

  // Wrapped Post Title
  ctx.fillStyle = "#2f1f12";
  ctx.font = `800 26px ${fontStack}`;
  const titleLines = wrapTextLines(ctx, params.postTitle, 532, 2);
  let cursorY = 536;
  for (const line of titleLines) {
    ctx.fillText(line, 94, cursorY);
    cursorY += 36;
  }

  // Wrapped Summary (skip when empty / deduplicated against title)
  if (params.postSummary.trim().length > 0) {
    ctx.fillStyle = "#5c4632";
    ctx.font = `500 17px ${fontStack}`;
    const summaryLines = wrapTextLines(ctx, params.postSummary, 532, 3);
    cursorY += 4;
    for (const line of summaryLines) {
      ctx.fillText(line, 94, cursorY);
      cursorY += 27;
    }
  }

  // Tag pills at bottom of inset box
  let tagX = 94;
  const tagY = 676;
  ctx.font = `600 14px ${fontStack}`;
  for (const tag of params.tags.slice(0, 4)) {
    const label = tag.startsWith("#") ? tag : `#${tag}`;
    const pillW = ctx.measureText(label).width + 22;
    if (tagX + pillW > 626) break;
    roundRectPath(ctx, tagX, tagY, pillW, 28, 14);
    ctx.fillStyle = "#f4ebda";
    ctx.fill();
    ctx.strokeStyle = "#dcc69d";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#6c4e29";
    ctx.fillText(label, tagX + 11, tagY + 15);
    tagX += pillW + 8;
  }

  // 6. Perforated Ticket Stub Divider + Notches
  ctx.save();
  ctx.setLineDash([8, 7]);
  ctx.strokeStyle = "#cfb585";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(62, 756);
  ctx.lineTo(658, 756);
  ctx.stroke();
  ctx.restore();

  // Left & right ticket semicircle notches
  for (const nx of [34, 686]) {
    ctx.fillStyle = "#efeede";
    ctx.beginPath();
    ctx.arc(nx, 756, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#d5ba88";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.arc(
      nx,
      756,
      16,
      nx === 34 ? -Math.PI / 2 : Math.PI / 2,
      nx === 34 ? Math.PI / 2 : (Math.PI * 3) / 2,
    );
    ctx.stroke();
  }

  // 7. Ticket Stub Footer
  ctx.fillStyle = "#8a6d49";
  ctx.font = `700 13px ${fontStack}`;
  ctx.fillText(`STUDIO PASS · ${params.passCode}`, 76, 792, 444);

  ctx.fillStyle = "#3a2718";
  ctx.font = `800 20px ${fontStack}`;
  ctx.fillText(`${params.hostName} (@${params.hostHandle})`, 76, 824, 444);

  ctx.fillStyle = "#2b6e42";
  ctx.font = `700 16px ${fontStack}`;
  ctx.fillText("BotCamp · 以人为主的 AI 工作室协作平台", 76, 858, 444);

  ctx.fillStyle = "#7a644c";
  ctx.font = `500 13px ${fontStack}`;
  ctx.fillText(
    params.isZeroLoginIntake
      ? "微信长按识别右侧二维码，免注册即由 AI 商务助理先行对接"
      : "微信长按识别右侧二维码，直达主理人智能体工作室沟通需求",
    76,
    886,
    444,
  );

  drawIsoQrCodeBox(ctx, 534, 772, 122, params.qrPayload);

  return canvas;
}

export function CampSharePosterModal({
  open,
  post = null,
  hostActor = null,
  guardianVillager = null,
  guardianName,
  intakePublicPath = null,
  onClose,
  onToast,
}: CampSharePosterModalProps) {
  const [copied, setCopied] = useState(false);
  const [copiedDirectUrl, setCopiedDirectUrl] = useState(false);
  const [resolvedOverviewLink, setResolvedOverviewLink] = useState<{
    readonly hostActorId: string;
    readonly publicPath: string;
  } | null>(null);
  const [verifiedPropOwner, setVerifiedPropOwner] = useState<{
    readonly path: string;
    readonly ownerHandleLower: string;
  } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      setCopiedDirectUrl(false);
      setResolvedOverviewLink(null);
      setVerifiedPropOwner(null);
      setFeedback(null);
      return;
    }
    const previousActive =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialogEl = dialogRef.current;
    const focusables = dialogEl
      ? Array.from(
          dialogEl.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        )
      : [];
    (focusables[0] ?? dialogEl)?.focus();

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const items = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first && last) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last && first) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousActive?.focus?.();
    };
  }, [open, onClose]);

  const effectiveHost = hostActor ?? post?.author ?? null;
  const effectiveHostId = effectiveHost?.actor_id ?? "";

  useEffect(() => {
    if (!open || !effectiveHostId) {
      return;
    }
    let cancelled = false;
    const trimmedPropPath = intakePublicPath?.trim() || "";
    const propSlug = extractIntakeSlugFromPath(trimmedPropPath);

    if (propSlug) {
      platformApi
        .getPublicIntakeLanding(propSlug)
        .then((landing) => {
          if (!cancelled) {
            setVerifiedPropOwner({
              path: trimmedPropPath,
              ownerHandleLower: landing.host.handle.toLowerCase(),
            });
          }
        })
        .catch(() => {
          // Ignore network/404 during ownership check
        });
    }

    platformApi
      .getIntakeLinksOverview()
      .then((res) => {
        if (
          !cancelled &&
          res.active_link &&
          res.active_link.status === "active"
        ) {
          setResolvedOverviewLink({
            hostActorId: res.active_link.host_actor_id,
            publicPath: res.active_link.public_path,
          });
        }
      })
      .catch(() => {
        // Ignore when unauthenticated
      });

    return () => {
      cancelled = true;
    };
  }, [open, intakePublicPath, effectiveHostId]);

  if (!open || !effectiveHost) {
    return null;
  }

  const hostName = normalizeSimplifiedChineseCopy(effectiveHost.display_name);
  const hostHandle = effectiveHost.handle;
  const effectiveBot =
    post?.screening?.bot ?? (post?.author.kind === "bot" ? post.author : null);
  const rawCandidateGuardian = normalizeSimplifiedChineseCopy(
    guardianName?.trim() || effectiveBot?.display_name || "",
  );
  const isGenericDocBot =
    effectiveBot?.handle === "doc_helper" ||
    effectiveBot?.handle === "data_helper" ||
    effectiveBot?.handle === "guide" ||
    rawCandidateGuardian === "文档助手" ||
    rawCandidateGuardian === "数据助手";
  const effectiveGuardianName =
    (!isGenericDocBot && rawCandidateGuardian) ||
    (post?.screening?.enabled || effectiveHost.gatekeeper?.enabled
      ? "默认接待小助理"
      : "工作室小助理");
  const effectiveVillager =
    guardianVillager ??
    post?.screening?.bot?.villager ??
    post?.author.villager ??
    effectiveHost.villager ??
    DEFAULT_CAMP_MASCOT;
  const archetypeLabel = normalizeSimplifiedChineseCopy(
    formatSpecialistArchetypeLabel(effectiveVillager),
  );

  const rawTitle = normalizeSimplifiedChineseCopy((post?.title ?? "").trim());
  const cleanBodyText = post ? sanitizePosterText(post.body) : "";
  const strippedRawTitle = rawTitle.replace(/(?:\.\.\.|…)+$/u, "").trim();
  const normCompare = (value: string): string =>
    value
      .replace(/[\s,，.。!！?？:：;；\-—()（）【】[\]「」『』"'“”‘’·・]+/gu, "")
      .toLowerCase();
  const normTitle = normCompare(strippedRawTitle);
  const normBody = normCompare(cleanBodyText);
  const titleRepeatsBody = Boolean(
    normTitle &&
      normBody &&
      (normBody.startsWith(normTitle) || normTitle.startsWith(normBody)),
  );
  const postTitle = post
    ? (titleRepeatsBody && cleanBodyText.length > 0 && cleanBodyText.length <= 96
        ? cleanBodyText
        : rawTitle) ||
      sanitizePosterText(post.screening?.goal ?? "") ||
      `${hostName} 的 BotCamp 工作室招募邀请`
    : `${hostName} 的 BotCamp 智能体工作室`;
  const candidateSummary = post
    ? sanitizePosterText(
        post.screening?.goal?.trim() && !titleRepeatsBody
          ? `${post.screening.goal.trim()} · ${post.body}`
          : post.body,
      ).slice(0, 140)
    : (
        sanitizePosterText(effectiveHost.bio || "") ||
        "以人为主 · AI 专家团队在线协作与需求初筛接待，欢迎直达工作室沟通合作需求。"
      ).slice(0, 140);
  const normSummary = normCompare(candidateSummary);
  const postSummary =
    titleRepeatsBody ||
    (normTitle &&
      normSummary &&
      (normSummary === normTitle || normTitle.startsWith(normSummary)))
      ? ""
      : candidateSummary;
  const passCode = buildPassCode(post ? post.post_id : hostHandle);
  const looksLikeActualHiring = post
    ? /(?:招聘|招人|招工|急聘|诚聘|全职|兼职|月薪|年薪|岗位)/u.test(
        `${post.title} ${post.body}`,
      )
    : false;
  const categoryLabel = post?.post_category
    ? post.post_category === "hiring" && !looksLikeActualHiring
      ? "🤝 合作对接"
      : CATEGORY_LABEL_MAP[post.post_category]
    : null;
  const rawPreviewTags = post
    ? [
        ...(post.screening?.enabled ? ["AI 伙伴初筛"] : []),
        ...(post.circle ? [post.circle.title] : []),
        ...(categoryLabel && post.post_category !== "general"
          ? [categoryLabel]
          : []),
        ...post.tags.slice(0, 3),
      ]
    : [
        "智能体工作室",
        archetypeLabel,
        effectiveHost.gatekeeper?.enabled ? "AI 伙伴初筛" : "在线协作对接",
      ];
  const seenPreviewTagSet = new Set<string>();
  const previewTags = rawPreviewTags
    .map((t) => normalizeSimplifiedChineseCopy(t.trim()))
    .filter((t) => {
      const key = t.replace(/^#+/, "").toLowerCase();
      if (!key || seenPreviewTagSet.has(key)) return false;
      seenPreviewTagSet.add(key);
      return true;
    })
    .slice(0, 4);

  const basePathname =
    typeof window !== "undefined" && window.location?.pathname
      ? window.location.pathname
      : "/";
  const cleanBasePrefix =
    basePathname === "/" ? "" : basePathname.replace(/\/+$/u, "");
  const trimmedPropIntakePath = intakePublicPath?.trim() || "";
  const propSlug = extractIntakeSlugFromPath(trimmedPropIntakePath);
  const propBelongsToDifferentSignedInOwner = Boolean(
    trimmedPropIntakePath &&
      resolvedOverviewLink &&
      resolvedOverviewLink.publicPath === trimmedPropIntakePath &&
      resolvedOverviewLink.hostActorId !== effectiveHost.actor_id,
  );
  const propVerifiedForCurrentHost =
    verifiedPropOwner && verifiedPropOwner.path === trimmedPropIntakePath
      ? verifiedPropOwner.ownerHandleLower === hostHandle.toLowerCase()
      : (resolvedOverviewLink !== null &&
          resolvedOverviewLink.publicPath.trim() === trimmedPropIntakePath &&
          resolvedOverviewLink.hostActorId === effectiveHost.actor_id) ||
        Boolean(
          propSlug &&
            hostHandle &&
            propSlug.toLowerCase() === hostHandle.toLowerCase(),
        );
  const safePropIntakePath =
    trimmedPropIntakePath &&
    !propBelongsToDifferentSignedInOwner &&
    propVerifiedForCurrentHost
      ? trimmedPropIntakePath
      : "";
  const safeResolvedIntakePath =
    resolvedOverviewLink &&
    resolvedOverviewLink.hostActorId === effectiveHost.actor_id
      ? resolvedOverviewLink.publicPath.trim()
      : "";

  const rawCandidateIntakePath =
    safePropIntakePath ||
    safeResolvedIntakePath ||
    (hostHandle ? `${cleanBasePrefix}/?intake=${encodeURIComponent(hostHandle)}` : "");
  const normalizedIntakePath = rawCandidateIntakePath
    ? rawCandidateIntakePath.startsWith("/")
      ? rawCandidateIntakePath
      : rawCandidateIntakePath.startsWith("?")
        ? `${cleanBasePrefix}/${rawCandidateIntakePath}`
        : `/${rawCandidateIntakePath}`
    : "";

  const shareParams = new URLSearchParams();
  if (post?.circle) {
    shareParams.set("circle", post.circle.circle_id);
  }
  if (post) {
    shareParams.set("post", post.post_id);
  }
  if (hostHandle) {
    shareParams.set("host", hostHandle);
  }
  const shareQuery = shareParams.toString();
  const legacyInternalUrl =
    typeof window !== "undefined" && window.location?.origin
      ? `${window.location.origin}${basePathname}${shareQuery ? `?${shareQuery}` : ""}`
      : "";
  const shareUrl = normalizedIntakePath
    ? typeof window !== "undefined" && window.location?.origin
      ? `${window.location.origin}${normalizedIntakePath}`
      : normalizedIntakePath
    : legacyInternalUrl;

  const isLoopbackShareOrigin =
    typeof window !== "undefined" &&
    Boolean(window.location?.hostname) &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "[::1]");

  const inviteText = normalizedIntakePath
    ? `【BotCamp 商务接待邀请】${hostName} 派了接待专家「${effectiveGuardianName}」在线接待：${postTitle}（免注册点开即由 AI 商务助理先行对接）—— 点击直达：${shareUrl || `通行口令 ${passCode}`}`
    : `【BotCamp 工作室邀请】${hostName} 派了接待专家「${effectiveGuardianName}」在线接待：${postTitle} —— 欢迎点击链接直接咨询：${shareUrl || `通行口令 ${passCode}`}`;

  const copyStringToClipboard = async (value: string): Promise<boolean> => {
    let ok = false;
    try {
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(value);
        ok = true;
      }
    } catch {
      ok = false;
    }

    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.setAttribute("readonly", "true");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    return ok;
  };

  const handleCopyDirectUrl = async (): Promise<void> => {
    if (!shareUrl) return;
    const ok = await copyStringToClipboard(shareUrl);
    setCopiedDirectUrl(true);
    const msg = ok
      ? "🔗 已复制免注册 AI 商务门神直达外链！"
      : "🔗 已准备好免注册外链，可直接分享给外部客户！";
    setFeedback(msg);
    onToast?.(msg);
    window.setTimeout(() => setCopiedDirectUrl(false), 2200);
  };

  const handleCopyInvite = async (): Promise<void> => {
    const ok = await copyStringToClipboard(inviteText);

    setCopied(true);
    const msg = ok
      ? "📋 已复制免注册微信/社群邀请口令！"
      : "📋 已准备好邀请口令，可直接分享给好友！";
    setFeedback(msg);
    onToast?.(msg);
    window.setTimeout(() => setCopied(false), 2200);
  };

  const qrPayload = shareUrl || normalizedIntakePath || passCode;
  const qrRenderState = (() => {
    try {
      const matrix = encodeIso18004QrMatrix(qrPayload);
      return {
        ok: true as const,
        matrix,
        svg: buildQrSvgPathData(matrix, 4),
        errorMessage: null,
      };
    } catch (err) {
      return {
        ok: false as const,
        matrix: null,
        svg: null,
        errorMessage:
          err instanceof Error
            ? err.message
            : "当前链接长度超出二维码容量上限，请直接复制外链分享",
      };
    }
  })();

  const handleDownloadPoster = (): void => {
    if (downloading) return;
    if (!qrRenderState.ok) {
      const overMsg =
        "当前分享链接超出二维码编码容量上限，为避免截断链接，请直接点击右侧复制邀请口令或免登录外链";
      setFeedback(overMsg);
      onToast?.(overMsg);
      return;
    }
    setDownloading(true);
    try {
      const canvas = renderPosterToCanvas({
        hostName,
        hostHandle,
        guardianName: effectiveGuardianName,
        villager: effectiveVillager,
        postTitle,
        postSummary,
        tags: previewTags,
        passCode,
        qrPayload,
        isScreening: Boolean(
          post?.screening?.enabled || effectiveHost.gatekeeper?.enabled,
        ),
        isZeroLoginIntake: Boolean(normalizedIntakePath),
        inquiryCount: post?.screening?.inquiry_count ?? 0,
        matchedCount: post?.screening?.matched_count ?? 0,
      });

      const triggerDownload = (href: string, revokeAfter: boolean): void => {
        const link = document.createElement("a");
        link.download = "botcamp-invite-card.png";
        link.href = href;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        if (revokeAfter) {
          window.setTimeout(() => URL.revokeObjectURL(href), 1500);
        }
        const msg = "已生成并下载高清工作室邀请海报（720×960 PNG）！";
        setFeedback(msg);
        onToast?.(msg);
        setDownloading(false);
      };

      if (typeof canvas.toBlob === "function") {
        canvas.toBlob((blob) => {
          if (blob) {
            const url = URL.createObjectURL(blob);
            triggerDownload(url, true);
          } else {
            triggerDownload(canvas.toDataURL("image/png"), false);
          }
        }, "image/png");
      } else {
        triggerDownload(canvas.toDataURL("image/png"), false);
      }
    } catch {
      setDownloading(false);
      const errMsg = "生成海报图片时遇到小状况，请重试或直接复制邀请口令";
      setFeedback(errMsg);
      onToast?.(errMsg);
    }
  };

  return (
    <div
      className="bc-modal-backdrop"
      data-testid="camp-share-poster-modal"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bc-modal bc-camp-share-poster-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="camp-share-poster-heading"
        style={{
          maxWidth: 488,
          maxHeight: "calc(100dvh - 24px)",
          overflowY: "auto",
          padding: 15,
          gap: 10,
          background: "var(--bg-surface)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div>
              <div
                id="camp-share-poster-heading"
                style={{ fontSize: "15px", fontWeight: 800 }}
              >
                BotCamp 智能体工作室邀请海报
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                可直接保存 720×960 高清卡片或复制口令发微信群 / 朋友圈
              </div>
            </div>
          </div>
          <button
            type="button"
            className="bc-hover-btn"
            onClick={onClose}
            title="关闭弹窗"
            aria-label="关闭弹窗"
          >
            <X size={18} />
          </button>
        </div>

        {/* Illustrated Cream Parchment Poster Preview */}
        <div
          className="bc-camp-share-poster-card"
          style={{
            position: "relative",
            borderRadius: 20,
            padding: "13px 16px 12px",
            background:
              "linear-gradient(165deg, #fffef8 0%, #fbf3df 56%, #ecf7e9 100%)",
            border: "2px solid #d5ba88",
            boxShadow: "0 12px 26px rgba(45, 34, 18, 0.2)",
            color: "#3a2718",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            gap: 9,
            flexShrink: 0,
          }}
        >
          {/* Top Campfire Crest + Host Badge */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "4px 11px",
                borderRadius: 99,
                background:
                  "linear-gradient(135deg, #ffe7a6 0%, #f7cb6a 100%)",
                border: "1.5px solid #d9a441",
                color: "#4d2f0c",
                fontSize: "12.5px",
                fontWeight: 800,
                boxShadow: "0 2px 6px rgba(186, 134, 42, 0.2)",
              }}
            >
              <span>BotCamp · 智能体工作室</span>
            </span>

            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                padding: "3px 10px",
                borderRadius: 99,
                background: "#eef7ea",
                border: "1.5px solid #8bc499",
                color: "#25663b",
                fontSize: "11.5px",
                fontWeight: 700,
              }}
            >
              <span>主理人</span>
              <span>@{hostHandle}</span>
            </span>
          </div>

          {/* Centerpiece Plush Villager & Speech Bubble */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
              paddingTop: 2,
            }}
          >
            <div
              className="bc-camp-share-poster-mascot-ring"
              style={{
                width: 96,
                height: 96,
                borderRadius: "50%",
                background:
                  "radial-gradient(circle at 38% 28%, #ffffff 0%, #f1f9eb 62%, #d8efd2 100%)",
                border: "2px solid #8bc499",
                boxShadow: "0 6px 16px rgba(72, 122, 82, 0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                position: "relative",
              }}
            >
              <VillagerSprite
                spec={effectiveVillager}
                size={80}
                activityKind="celebrating"
              />
            </div>

            <div
              style={{
                position: "relative",
                background: "#ffffff",
                border: "1.5px solid #d9c296",
                borderRadius: 16,
                padding: "8px 14px",
                textAlign: "center",
                maxWidth: "96%",
                boxShadow: "0 4px 12px rgba(90, 68, 36, 0.08)",
              }}
            >
              <div
                style={{
                  fontSize: "13px",
                  fontWeight: 700,
                  color: "#3a2718",
                  lineHeight: 1.4,
                }}
              >
                “欢迎来到我的工作室，先和我聊聊需求吧！”
              </div>
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 600,
                  color: "#2e7346",
                  marginTop: 2,
                }}
              >
                —— 工作室接待专家「{effectiveGuardianName}」 ·{" "}
                {archetypeLabel}
              </div>
            </div>
          </div>

          {/* Post Title, Summary & Screening Tags */}
          <div
            style={{
              borderRadius: 14,
              padding: "11px 13px",
              background: "rgba(255, 254, 248, 0.9)",
              border: "1.5px solid #e2cfa9",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div
              style={{
                fontSize: "15px",
                fontWeight: 800,
                color: "#2f1f12",
                lineHeight: 1.35,
              }}
            >
              {postTitle}
            </div>
            {postSummary ? (
              <div
                style={{
                  fontSize: "12.5px",
                  color: "#5c4632",
                  lineHeight: 1.5,
                }}
              >
                {postSummary}
              </div>
            ) : null}
            {previewTags.length > 0 ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                {previewTags.map((tag) => (
                  <span
                    key={tag}
                    className="bc-poster-tag-pill"
                    style={{
                      fontSize: "11px",
                      fontWeight: 700,
                      padding: "2px 9px",
                      borderRadius: 99,
                      background: "#eef8ec",
                      border: "1px solid #a9d5b2",
                      color: "#1e5b32",
                      whiteSpace: "normal",
                      overflowWrap: "anywhere",
                      maxWidth: "100%",
                    }}
                  >
                    {tag.startsWith("#") ? tag : `#${tag}`}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          {/* Simulated Camp Pass Ticket Stub */}
          <div
            style={{
              position: "relative",
              marginTop: 2,
              paddingTop: 11,
              borderTop: "2px dashed #d3b98a",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ minWidth: 0, flex: 1 }}>
              <div
                style={{
                  fontSize: "10.5px",
                  fontWeight: 800,
                  letterSpacing: "0.06em",
                  color: "#654d2f",
                }}
              >
                STUDIO PASS · {passCode}
              </div>
              <div
                style={{
                  fontSize: "13px",
                  fontWeight: 800,
                  color: "#3a2718",
                  marginTop: 1,
                }}
              >
                {hostName} 的专属工作室
              </div>
              <div
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  color: "#2b6e42",
                  marginTop: 2,
                }}
              >
                BotCamp · 以人为主的 AI 工作室协作平台
              </div>
            </div>

            {/* Pure inline ISO/IEC 18004 scannable SVG QR code (zero external URLs, zero truncation) */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 3,
                flexShrink: 0,
              }}
            >
              {qrRenderState.ok && qrRenderState.matrix && qrRenderState.svg ? (
                <>
                  <svg
                    width="76"
                    height="76"
                    viewBox={`0 0 ${String(qrRenderState.svg.viewBoxSize)} ${String(qrRenderState.svg.viewBoxSize)}`}
                    shapeRendering="crispEdges"
                    role="img"
                    aria-label="微信扫码直达工作室二维码"
                    data-testid="camp-share-poster-qr-svg"
                    data-qr-version={String(qrRenderState.matrix.version)}
                    data-qr-ec-level={qrRenderState.matrix.ecLevel}
                    style={{
                      flexShrink: 0,
                      borderRadius: 8,
                      border: "1.5px solid #cbb388",
                      background: "#ffffff",
                    }}
                  >
                    <rect
                      x="0"
                      y="0"
                      width={qrRenderState.svg.viewBoxSize}
                      height={qrRenderState.svg.viewBoxSize}
                      fill="#ffffff"
                    />
                    <path d={qrRenderState.svg.pathD} fill="#14261c" />
                  </svg>
                  <span
                    style={{
                      fontSize: "9.5px",
                      fontWeight: 700,
                      color: "#5c4632",
                      lineHeight: 1.2,
                    }}
                  >
                    微信长按扫码
                  </span>
                </>
              ) : (
                <div
                  role="alert"
                  data-testid="camp-share-poster-qr-overcapacity"
                  style={{
                    width: 84,
                    padding: "6px 5px",
                    borderRadius: 8,
                    border: "1.5px solid #d97706",
                    background: "#fffbeb",
                    color: "#92400e",
                    fontSize: "10px",
                    fontWeight: 700,
                    textAlign: "center",
                    lineHeight: 1.3,
                  }}
                >
                  链接过长未截断，请直接复制外链
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Zero-Login External Gatekeeper Direct Link Bar */}
        {normalizedIntakePath && shareUrl ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              padding: "8px 11px",
              borderRadius: 10,
              background: "rgba(16, 185, 129, 0.08)",
              border: "1px solid rgba(16, 185, 129, 0.28)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: "11.5px",
                  fontWeight: 700,
                  color: "var(--accent-green)",
                }}
              >
                <Link2 size={13} />
                <span>免注册点开即由 AI 商务助理先行对接</span>
              </span>
              <button
                type="button"
                className="bc-btn sm"
                data-testid="copy-camp-direct-intake-url-btn"
                onClick={() => void handleCopyDirectUrl()}
              >
                {copiedDirectUrl ? <Check size={13} /> : <Copy size={13} />}
                <span>{copiedDirectUrl ? "已复制外链" : "仅复制免登录外链"}</span>
              </button>
            </div>
            <div
              style={{
                fontFamily:
                  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                fontSize: "11.5px",
                color: "var(--text-primary)",
                overflowWrap: "anywhere",
                wordBreak: "break-all",
              }}
            >
              {shareUrl}
            </div>
            {isLoopbackShareOrigin ? (
              <div
                style={{
                  fontSize: "11px",
                  color: "var(--accent-amber)",
                  lineHeight: 1.4,
                }}
              >
                当前为本机地址，适合本机验证；连接云端同步域名后即可直接发给外部微信/邮件客户
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Shareable Invite Text Snippet Preview */}
        <div
          className="bc-share-invite-url-box"
          data-testid="camp-share-invite-url-box"
          style={{
            padding: "8px 11px",
            borderRadius: 10,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            fontSize: "12px",
            color: "var(--text-secondary)",
            lineHeight: 1.45,
            overflowWrap: "anywhere",
            wordBreak: "break-all",
          }}
        >
          {inviteText}
        </div>

        {feedback ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: "12.5px",
              fontWeight: 700,
              color: "var(--accent-green)",
              padding: "6px 10px",
              borderRadius: 10,
              background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.3)",
            }}
          >
            <Sparkles size={14} />
            <span>{feedback}</span>
          </div>
        ) : null}

        {/* Export & Copy Action Buttons */}
        <div
          className="bc-camp-share-poster-actions"
          style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
        >
          <button
            type="button"
            className="bc-btn"
            data-testid="download-camp-poster-btn"
            disabled={downloading}
            style={{
              flex: 1,
              background: "linear-gradient(135deg, #1f6f43 0%, #155732 100%)",
              borderColor: "#14532d",
              color: "#ffffff",
            }}
            onClick={handleDownloadPoster}
          >
            <Download size={15} />
            <span>
              {downloading ? "生成海报中..." : "下载高清邀请海报 PNG"}
            </span>
          </button>

          <button
            type="button"
            className="bc-btn primary"
            data-testid="copy-camp-invite-btn"
            style={{
              flex: 1,
              background: "#1d4ed8",
              borderColor: "#1e40af",
              color: "#ffffff",
            }}
            onClick={() => void handleCopyInvite()}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
            <span>
              {copied ? "已复制邀请口令" : "复制微信/社群邀请口令"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
