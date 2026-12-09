import type { CampActivityKind, VillagerAvatarSpec, VillagerSpecies } from "../types.js";
import {
  resolveSpecialistProfile,
  type SpecialistVisualProfile,
} from "../office/office-model.js";

export interface VillagerSpriteProps {
  readonly spec: VillagerAvatarSpec;
  readonly size?: number;
  readonly activityKind?: CampActivityKind;
  readonly className?: string;
  readonly showEmote?: boolean;
  readonly profile?: SpecialistVisualProfile | null;
  readonly handle?: string;
  readonly displayName?: string;
  readonly roleTitle?: string;
}

/*
 * Mature editorial studio portrait (Monocle / Dispatch vector craft) synced
 * with each specialist's 3D Loft attire, hairstyle, and role accent.
 */

interface PortraitStyle {
  readonly roleLabel: string;
  readonly bg: string;
  readonly garment: string;
  readonly accent: string;
  readonly skin: string;
  readonly hair: string;
  readonly hairStyle: "crop" | "bob" | "parted" | "bun" | "wavy" | "slick";
}

const STYLE_BY_SPECIES: Readonly<Record<VillagerSpecies, PortraitStyle>> = {
  raccoon: {
    roleLabel: "数据评估",
    bg: "#D8ECEB",
    garment: "#2F6668",
    accent: "#4ECDC4",
    skin: "#EED2BA",
    hair: "#342822",
    hairStyle: "bob",
  },
  orange_cat: {
    roleLabel: "增长策划",
    bg: "#EFE3D2",
    garment: "#8C6342",
    accent: "#E9B44C",
    skin: "#F0D5BE",
    hair: "#3E2C22",
    hairStyle: "wavy",
  },
  shiba: {
    roleLabel: "运营执行",
    bg: "#E2EBD9",
    garment: "#5C6F52",
    accent: "#E9B44C",
    skin: "#EDCFBA",
    hair: "#342921",
    hairStyle: "crop",
  },
  bunny: {
    roleLabel: "内容撰写",
    bg: "#F2E2D8",
    garment: "#A6533C",
    accent: "#F2A65A",
    skin: "#F1D8C3",
    hair: "#422C21",
    hairStyle: "bun",
  },
  bear: {
    roleLabel: "技术架构",
    bg: "#DCE6F0",
    garment: "#33475B",
    accent: "#5AA9E6",
    skin: "#E8C9B0",
    hair: "#24272E",
    hairStyle: "parted",
  },
  capybara: {
    roleLabel: "资料研究",
    bg: "#E6E4DA",
    garment: "#59635B",
    accent: "#9EC1A3",
    skin: "#E5C6AC",
    hair: "#3B2D23",
    hairStyle: "parted",
  },
  owl: {
    roleLabel: "审阅把关",
    bg: "#E4E0EC",
    garment: "#3D3A46",
    accent: "#E07A5F",
    skin: "#E8C7AB",
    hair: "#2C2A30",
    hairStyle: "slick",
  },
  fox: {
    roleLabel: "产品方案",
    bg: "#F2E2D8",
    garment: "#9E4F3D",
    accent: "#F2A65A",
    skin: "#F0D5BE",
    hair: "#472E22",
    hairStyle: "bob",
  },
  penguin: {
    roleLabel: "合规风控",
    bg: "#DDE2EA",
    garment: "#2C3542",
    accent: "#E07A5F",
    skin: "#E6C7AE",
    hair: "#22252C",
    hairStyle: "slick",
  },
  deer: {
    roleLabel: "体验设计",
    bg: "#E8E2F0",
    garment: "#6B5B7B",
    accent: "#D4A373",
    skin: "#F1D8C3",
    hair: "#2D232A",
    hairStyle: "wavy",
  },
};

export function formatSpecialistArchetypeLabel(
  spec: Pick<VillagerAvatarSpec, "species"> | null | undefined,
): string {
  if (!spec) return "助手";
  return STYLE_BY_SPECIES[spec.species]?.roleLabel ?? "助手";
}

export function VillagerSprite({
  spec,
  size = 64,
  activityKind = "idle",
  className = "",
  showEmote = true,
  profile = null,
  handle,
  displayName,
  roleTitle,
}: VillagerSpriteProps) {
  const resolvedProfile: SpecialistVisualProfile | null =
    profile ??
    (handle || displayName || roleTitle
      ? resolveSpecialistProfile({
          handle: handle ?? "",
          display_name: displayName ?? "",
          role_title: roleTitle ?? "",
          villager: spec,
        })
      : null);

  const fallbackStyle = STYLE_BY_SPECIES[spec.species] ?? STYLE_BY_SPECIES.bear;
  const style: PortraitStyle = resolvedProfile
    ? {
        roleLabel: resolvedProfile.archetypeLabel,
        bg: resolvedProfile.backdropColor,
        garment: resolvedProfile.garmentColor,
        accent: resolvedProfile.accentColor,
        skin: resolvedProfile.skinColor,
        hair: resolvedProfile.hairColor,
        hairStyle: resolvedProfile.hairStyle,
      }
    : fallbackStyle;

  const statusColor =
    activityKind === "idle" ? null : activityKind === "screening" ? "#F0AE3E" : "#3EC97B";

  const showHeadset = resolvedProfile
    ? spec.hat === "headset" || resolvedProfile.archetype === "engineer"
    : spec.hat === "headset" || spec.species === "bear";
  const showGlasses = resolvedProfile
    ? !showHeadset &&
      (spec.hat === "glasses" ||
        resolvedProfile.archetype === "auditor" ||
        resolvedProfile.archetype === "analyst")
    : spec.hat === "glasses" || spec.species === "owl" || spec.species === "raccoon";
  const showBeret = !showHeadset && (spec.hat === "beret" || spec.hat === "chef_hat");

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`bc-villager-sprite bc-specialist-portrait ${className}`.trim()}
      role="img"
      aria-label={`${style.roleLabel} 助手`}
    >
      {/* Warm editorial circular studio backdrop */}
      <circle cx="32" cy="32" r="30.5" fill={style.bg} stroke="rgba(42,34,28,0.12)" strokeWidth="1" />
      <circle cx="32" cy="32" r="26" fill={style.accent} opacity="0.14" />

      {/* Back hair volume for bob / wavy / bun */}
      {style.hairStyle === "bun" ? (
        <circle cx="32" cy="11.5" r="5.5" fill={style.hair} />
      ) : null}
      {style.hairStyle === "bob" || style.hairStyle === "wavy" ? (
        <path
          d="M19 26 C19 16, 45 16, 45 26 L46 37 C42 39, 22 39, 18 37 Z"
          fill={style.hair}
        />
      ) : null}

      {/* Tailored studio shoulders + crisp shirt collar + accent lapel pin */}
      <path d="M11 60 C12.5 46.5, 20.5 41, 32 41 C43.5 41, 51.5 46.5, 53 60 Z" fill={style.garment} />
      <path d="M26 41 L32 49 L38 41 Z" fill="#FAF7F0" />
      <path d="M26 41 L29.5 49 L24 47 Z" fill={style.accent} opacity="0.85" />
      <path d="M38 41 L34.5 49 L40 47 Z" fill={style.accent} opacity="0.85" />

      {/* Neck & warm sculpted head */}
      <rect x="28.5" y="34" width="7" height="9" rx="3" fill={style.skin} />
      <path d="M28.5 36.5 Q32 39.5 35.5 36.5 L35.5 39 Q32 41 28.5 39 Z" fill="#3A281E" opacity="0.14" />
      <ellipse cx="32" cy="26.5" rx="10" ry="11.2" fill={style.skin} />

      {/* Subtle editorial facial cues (calm brows + warm gaze, zero cartoon excess) */}
      <path d="M26 24.2 Q28 23.4 29.8 24.2" stroke={style.hair} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
      <path d="M34.2 24.2 Q36 23.4 38 24.2" stroke={style.hair} strokeWidth="1.2" strokeLinecap="round" opacity="0.7" />
      <circle cx="28" cy="26.8" r="1.2" fill="#2A2624" />
      <circle cx="36" cy="26.8" r="1.2" fill="#2A2624" />
      <path d="M29.6 31.6 Q32 33 34.4 31.6" stroke="#8C5D49" strokeWidth="1.25" strokeLinecap="round" />

      {/* Sculpted front hairstyle */}
      {style.hairStyle === "parted" || style.hairStyle === "slick" ? (
        <path
          d="M21.5 25 C21 15, 42.5 14, 42.5 24.5 C39 19.5, 31 20.5, 27 21.5 C24.5 22.2, 22.5 24, 21.5 25 Z"
          fill={style.hair}
        />
      ) : (
        <path
          d="M21.5 25.5 C21.5 15, 42.5 15, 42.5 25.5 C39 20.5, 34 19.5, 29 21 C25.5 22, 23 23.8, 21.5 25.5 Z"
          fill={style.hair}
        />
      )}

      {/* Optional role glasses, studio headset, or beret */}
      {showGlasses ? (
        <g stroke="#26282E" strokeWidth="1.25" fill="rgba(255,255,255,0.22)">
          <rect x="23.8" y="24.6" width="6.8" height="4.8" rx="1.8" />
          <rect x="33.4" y="24.6" width="6.8" height="4.8" rx="1.8" />
          <line x1="30.6" y1="26.8" x2="33.4" y2="26.8" />
        </g>
      ) : null}
      {showHeadset ? (
        <g>
          <path d="M20.8 26 C20.8 14.5, 43.2 14.5, 43.2 26" stroke="#26282E" strokeWidth="1.8" fill="none" />
          <rect x="19" y="23.5" width="3.8" height="7" rx="1.8" fill="#26282E" />
          <rect x="41.2" y="23.5" width="3.8" height="7" rx="1.8" fill="#26282E" />
        </g>
      ) : null}
      {showBeret ? (
        <path d="M21 18.5 C21.5 11.5, 41 10, 43.5 16 C43.5 18, 39.5 18.5, 21 18.5 Z" fill="#343038" />
      ) : null}

      {showEmote && statusColor ? (
        <circle cx="52" cy="12" r="5" fill={statusColor} stroke="#FAF7F0" strokeWidth="2" />
      ) : null}
    </svg>
  );
}
