import * as THREE from "three";
import {
  sameHandle,
  type DeskArchetype,
  type DeskStatus,
  type HairStyle,
  type OfficeAmbience,
  type RelayLink,
} from "./office-model.js";

/*
 * Living Loft Studio Scene (renderer-free, headless-testable in Node):
 * Combines Small Spaces architectural craft, News Tower pneumatic relay tubes,
 * and Little Big Workshop living studio ecology — strictly using OrthographicCamera
 * and pre-baked CanvasTextures with zero dynamic point lights or real-time shadows.
 */

// ─── Layout (world units = meters) ─────────────────────────────────────────

export const FLOOR_W = 18.4;
export const FLOOR_D = 12.2;
const WALL_H = 3.55;
const BACK_Z = -FLOOR_D / 2;
const LEFT_X = -FLOOR_W / 2;

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

export interface OfficeLayout {
  readonly inbox: Vec2;
  readonly coffee: Vec2;
  readonly review: Vec2;
  readonly archive: Vec2;
  readonly meeting: Vec2;
  readonly desks: readonly Vec2[];
}

export function computeOfficeLayout(deskCount: number): OfficeLayout {
  const n = Math.max(1, Math.min(8, Math.floor(deskCount)));
  const desks: Vec2[] = [];
  const spacing = 3.0;
  const shiftX = -0.35;
  if (n <= 4) {
    const startX = -((n - 1) * spacing) / 2 + shiftX;
    for (let i = 0; i < n; i += 1) {
      desks.push({ x: startX + i * spacing, z: 0.9 });
    }
  } else {
    const backCount = Math.ceil(n / 2);
    const frontCount = n - backCount;
    const backStart = -((backCount - 1) * spacing) / 2 + shiftX;
    const frontStart = -((frontCount - 1) * spacing) / 2 + shiftX;
    for (let i = 0; i < backCount; i += 1) {
      desks.push({ x: backStart + i * spacing, z: -1.65 });
    }
    for (let i = 0; i < frontCount; i += 1) {
      desks.push({ x: frontStart + i * spacing, z: 3.35 });
    }
  }
  return {
    inbox: { x: -7.75, z: 3.1 },
    coffee: { x: -7.95, z: -0.35 },
    review: { x: 7.25, z: 3.55 },
    archive: { x: 7.25, z: -4.85 },
    meeting: { x: -6.35, z: -4.25 },
    desks,
  };
}

// ─── Optional texture pack (injected by browser renderer, omitted in Node) ─

export interface SceneTextures {
  readonly floor: THREE.Texture;
  readonly wallBack: THREE.Texture;
  readonly wallLeft: THREE.Texture;
  readonly kanban: THREE.Texture;
  readonly skyline: Readonly<Record<OfficeAmbience, THREE.Texture>>;
  readonly screen: {
    readonly idle: THREE.Texture;
    readonly working: THREE.Texture;
    readonly needs_you: THREE.Texture;
  };
  readonly softShadow: THREE.Texture;
  readonly lampGlow: THREE.Texture;
  readonly sunShaft: THREE.Texture;
}

// ─── Palette & Ambience presets ────────────────────────────────────────────

const C = {
  slabDark: "#382A20",
  slabEdge: "#CBBCA8",
  floorFallback: "#C5A078",
  wallFallback: "#E9E2D6",
  walnut: "#6E4D36",
  walnutDark: "#4B3323",
  oak: "#B78F64",
  brass: "#C8A055",
  steel: "#26282E",
  chair: "#363A42",
  leather: "#A45B42",
  paper: "#FAF7F0",
  folder: "#D8A657",
  glass: "#B8D6E4",
  tubeGlass: "#DCECF2",
  emeraldLamp: "#2B7A58",
  redStamp: "#C84B3B",
};

export const STATUS_SCREEN: Readonly<Record<DeskStatus, string>> = {
  idle: "#8795A2",
  working: "#3EC97B",
  needs_you: "#F0AE3E",
};

interface AmbiencePreset {
  readonly bg: string;
  readonly hemiSky: string;
  readonly hemiGround: string;
  readonly hemiIntensity: number;
  readonly keyColor: string;
  readonly keyIntensity: number;
  readonly fillColor: string;
  readonly fillIntensity: number;
  readonly sunOpacity: number;
  readonly sunColor: string;
  readonly lampOpacity: number;
}

const AMBIENCE_PRESETS: Readonly<Record<OfficeAmbience, AmbiencePreset>> = {
  morning: {
    bg: "#E6DFD3",
    hemiSky: "#FFFDF8",
    hemiGround: "#B59C82",
    hemiIntensity: 1.25,
    keyColor: "#FFF5DF",
    keyIntensity: 1.45,
    fillColor: "#D8E8F6",
    fillIntensity: 0.45,
    sunOpacity: 0.56,
    sunColor: "#FFF2CE",
    lampOpacity: 0.22,
  },
  dusk: {
    bg: "#262228",
    hemiSky: "#FFE5C8",
    hemiGround: "#6A5144",
    hemiIntensity: 1.05,
    keyColor: "#FFC588",
    keyIntensity: 1.38,
    fillColor: "#8FA8CC",
    fillIntensity: 0.48,
    sunOpacity: 0.68,
    sunColor: "#FFB668",
    lampOpacity: 0.72,
  },
  night: {
    bg: "#151923",
    hemiSky: "#9BB2D6",
    hemiGround: "#3C322E",
    hemiIntensity: 0.76,
    keyColor: "#9AB9EB",
    keyIntensity: 0.72,
    fillColor: "#F2B872",
    fillIntensity: 0.52,
    sunOpacity: 0.14,
    sunColor: "#9BBCE8",
    lampOpacity: 0.96,
  },
};

const BINDER_COLORS = [
  "#C8644B",
  "#3F7D7A",
  "#D49A4A",
  "#4D688A",
  "#6B7F58",
  "#8A5A72",
  "#B87D52",
  "#52647A",
] as const;

// ─── Helpers ───────────────────────────────────────────────────────────────

interface MatCache {
  readonly map: Map<string, THREE.Material>;
  readonly shared: Set<THREE.Material>;
}

function createMatCache(): MatCache {
  return { map: new Map(), shared: new Set() };
}

function registerShared<T extends THREE.Material>(cache: MatCache, key: string, mat: T): T {
  cache.map.set(key, mat);
  cache.shared.add(mat);
  return mat;
}

function lambert(cache: MatCache, hex: string): THREE.MeshLambertMaterial {
  const key = `l:${hex}`;
  const hit = cache.map.get(key);
  if (hit instanceof THREE.MeshLambertMaterial) return hit;
  return registerShared(cache, key, new THREE.MeshLambertMaterial({ color: new THREE.Color(hex) }));
}

function basic(cache: MatCache, hex: string): THREE.MeshBasicMaterial {
  const key = `b:${hex}`;
  const hit = cache.map.get(key);
  if (hit instanceof THREE.MeshBasicMaterial) return hit;
  return registerShared(cache, key, new THREE.MeshBasicMaterial({ color: new THREE.Color(hex) }));
}

function box(
  mat: THREE.Material,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  return mesh;
}

function makeContactShadow(
  cache: MatCache,
  rx: number,
  rz: number,
  tex: THREE.Texture | null,
  opacity = 0.42,
): THREE.Mesh {
  const key = `shadow:${tex ? "tex" : "flat"}:${opacity.toFixed(3)}`;
  let mat = cache.map.get(key);
  if (!(mat instanceof THREE.MeshBasicMaterial)) {
    mat = registerShared(
      cache,
      key,
      tex
        ? new THREE.MeshBasicMaterial({
            map: tex,
            transparent: true,
            opacity,
            depthWrite: false,
          })
        : new THREE.MeshBasicMaterial({
            color: new THREE.Color("#2D2118"),
            transparent: true,
            opacity: opacity * 0.32,
            depthWrite: false,
          }),
    );
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(rx * 2, rz * 2), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.008;
  return mesh;
}

function makeLampPool(
  radius: number,
  tex: THREE.Texture | null,
  lampMats: THREE.MeshBasicMaterial[],
  colorHex: string = "#FFCF7A",
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(colorHex),
    map: tex,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  lampMats.push(mat);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(radius * 2, radius * 2), mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

function hitBox(
  cache: MatCache,
  w: number,
  h: number,
  d: number,
  userData: Record<string, string>,
): THREE.Mesh {
  let mat = cache.map.get("hitbox");
  if (!(mat instanceof THREE.MeshBasicMaterial)) {
    mat = registerShared(cache, "hitbox", new THREE.MeshBasicMaterial({ visible: false }));
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.y = h / 2;
  Object.assign(mesh.userData, userData);
  return mesh;
}

function disposeSubtree(rootObj: THREE.Object3D, sharedMats: ReadonlySet<THREE.Material>): void {
  const disposedMats = new Set<THREE.Material>();
  rootObj.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && !sharedMats.has(m) && !disposedMats.has(m)) {
          m.dispose();
          disposedMats.add(m);
        }
      }
    }
  });
}

// ─── Stylized Architectural Characters ─────────────────────────────────────

export interface DeskAppearance {
  readonly archetype: DeskArchetype;
  readonly garmentColor: string;
  readonly accentColor: string;
  readonly skinColor: string;
  readonly hairColor: string;
  readonly hairStyle: HairStyle;
  readonly hat?: string;
}

const DEFAULT_APPEARANCE: DeskAppearance = {
  archetype: "coordinator",
  garmentColor: "#4E6375",
  accentColor: "#E9B44C",
  skinColor: "#EED2BA",
  hairColor: "#2C2522",
  hairStyle: "parted",
};

interface Figure {
  readonly root: THREE.Group;
  readonly torso: THREE.Group;
  readonly headGroup: THREE.Group;
  readonly armL: THREE.Group;
  readonly armR: THREE.Group;
}

function addHairAndAccents(
  cache: MatCache,
  headGroup: THREE.Group,
  app: DeskAppearance,
): void {
  const hairMat = lambert(cache, app.hairColor);
  // Base crown cap
  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(0.142, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat,
  );
  cap.position.y = 0.015;
  headGroup.add(cap);

  if (app.hairStyle === "bun") {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.068, 12, 10), hairMat);
    bun.position.set(0, 0.12, -0.11);
    headGroup.add(bun);
  } else if (app.hairStyle === "bob" || app.hairStyle === "wavy") {
    const backHair = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.148, 0.15, 12, 1, false, Math.PI * 0.6, Math.PI * 1.8), hairMat);
    backHair.position.set(0, -0.05, -0.015);
    headGroup.add(backHair);
  } else if (app.hairStyle === "parted" || app.hairStyle === "slick") {
    const sweep = box(hairMat, 0.24, 0.06, 0.2, 0.02, 0.11, 0.02);
    sweep.rotation.z = -0.12;
    headGroup.add(sweep);
  }

  // Optional headset / glasses cue
  if (app.hat === "headset" || app.archetype === "engineer") {
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.145, 0.014, 6, 14, Math.PI),
      lambert(cache, C.steel),
    );
    band.position.y = 0.02;
    headGroup.add(band);
    for (const s of [-1, 1] as const) {
      headGroup.add(box(lambert(cache, C.steel), 0.032, 0.075, 0.06, s * 0.145, 0, 0));
    }
  } else if (app.hat === "glasses" || app.archetype === "auditor" || app.archetype === "analyst") {
    const frameMat = lambert(cache, C.steel);
    headGroup.add(box(frameMat, 0.075, 0.045, 0.015, -0.048, -0.01, 0.128));
    headGroup.add(box(frameMat, 0.075, 0.045, 0.015, 0.048, -0.01, 0.128));
  }
}

function buildSeatedFigure(cache: MatCache, app: DeskAppearance): Figure {
  const garment = lambert(cache, app.garmentColor);
  const skin = lambert(cache, app.skinColor);
  const pants = lambert(cache, "#2E323A");
  const collar = lambert(cache, "#F5F2EB");

  const root = new THREE.Group();
  const torso = new THREE.Group();
  torso.position.y = 0.5;
  root.add(torso);

  // Tailored jacket torso + subtle collar
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.3, 4, 12), garment);
  body.position.y = 0.3;
  torso.add(body);
  const collarRing = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.06, 12), collar);
  collarRing.position.y = 0.49;
  torso.add(collarRing);

  // Head group (can turn toward hovered/selected user!)
  const headGroup = new THREE.Group();
  headGroup.position.y = 0.66;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.132, 16, 12), skin);
  headGroup.add(head);
  addHairAndAccents(cache, headGroup, app);
  torso.add(headGroup);

  const mkArm = (side: -1 | 1): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(side * 0.195, 0.44, 0);
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.24, 3, 8), garment);
    sleeve.position.y = -0.14;
    g.add(sleeve);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), skin);
    hand.position.y = -0.29;
    g.add(hand);
    g.rotation.x = -0.92;
    torso.add(g);
    return g;
  };
  const armL = mkArm(-1);
  const armR = mkArm(1);

  for (const side of [-1, 1] as const) {
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.28, 3, 8), pants);
    thigh.rotation.x = Math.PI / 2;
    thigh.position.set(side * 0.08, 0.49, -0.15);
    root.add(thigh);
  }
  return { root, torso, headGroup, armL, armR };
}

interface WalkerModel {
  readonly root: THREE.Group;
  readonly legL: THREE.Mesh;
  readonly legR: THREE.Mesh;
  readonly armL: THREE.Group;
  readonly armR: THREE.Group;
  readonly cup: THREE.Mesh;
  readonly folder: THREE.Mesh;
}

function buildStandingFigure(
  cache: MatCache,
  app: DeskAppearance,
  shadowTex: THREE.Texture | null,
): WalkerModel {
  const garment = lambert(cache, app.garmentColor);
  const skin = lambert(cache, app.skinColor);
  const pants = lambert(cache, "#2E323A");

  const root = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.36, 4, 12), garment);
  body.position.y = 1.04;
  root.add(body);

  const headGroup = new THREE.Group();
  headGroup.position.y = 1.44;
  headGroup.add(new THREE.Mesh(new THREE.SphereGeometry(0.132, 16, 12), skin));
  addHairAndAccents(cache, headGroup, app);
  root.add(headGroup);

  const legL = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.56, 3, 8), pants);
  legL.position.set(-0.08, 0.38, 0);
  root.add(legL);
  const legR = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.56, 3, 8), pants);
  legR.position.set(0.08, 0.38, 0);
  root.add(legR);

  const mkArm = (side: -1 | 1): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(side * 0.195, 1.2, 0);
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.044, 0.28, 3, 8), garment);
    sleeve.position.y = -0.16;
    g.add(sleeve);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.038, 8, 8), skin);
    hand.position.y = -0.32;
    g.add(hand);
    root.add(g);
    return g;
  };
  const armL = mkArm(-1);
  const armR = mkArm(1);

  const folder = new THREE.Mesh(
    new THREE.BoxGeometry(0.3, 0.04, 0.22),
    lambert(cache, C.folder),
  );
  folder.position.set(0, 0.96, 0.25);
  folder.rotation.x = -0.22;
  folder.visible = false;
  root.add(folder);

  const cup = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.036, 0.09, 10),
    lambert(cache, "#FAF7F0"),
  );
  cup.position.set(0.22, 0.96, 0.18);
  cup.visible = false;
  root.add(cup);

  root.add(makeContactShadow(cache, 0.34, 0.26, shadowTex, 0.36));
  return { root, legL, legR, armL, armR, cup, folder };
}

// ─── Role-Tailored Workstation Builder ─────────────────────────────────────

interface DeskObject {
  readonly handle: string;
  readonly group: THREE.Group;
  readonly screenMats: THREE.MeshBasicMaterial[];
  // Monitor status light strip on rear bezel + soft screen glow cast onto the desk
  readonly screenGlowMat: THREE.MeshBasicMaterial;
  readonly bezelBarMat: THREE.MeshBasicMaterial;
  readonly figure: Figure;
  readonly hit: THREE.Mesh;
  readonly ringMat: THREE.MeshBasicMaterial;
  readonly ring: THREE.Mesh;
  readonly lampPool: THREE.Mesh | null;
  readonly progressBar: THREE.Mesh;
  readonly appearance: DeskAppearance;
  status: DeskStatus;
  readonly phase: number;
  roaming: boolean;
}

function buildRoleDeskProps(
  cache: MatCache,
  group: THREE.Group,
  app: DeskAppearance,
  textures: SceneTextures | null,
  lampMats: THREE.MeshBasicMaterial[],
): {
  screenMats: THREE.MeshBasicMaterial[];
  screenGlowMat: THREE.MeshBasicMaterial;
  bezelBarMat: THREE.MeshBasicMaterial;
  lampPool: THREE.Mesh | null;
} {
  const steel = lambert(cache, C.steel);
  const brass = lambert(cache, C.brass);
  const screenMats: THREE.MeshBasicMaterial[] = [];
  let lampPool: THREE.Mesh | null = null;
  const bezelBarMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(STATUS_SCREEN.idle) });
  const screenGlowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color("#7EC8F2"),
    map: textures?.lampGlow ?? null,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const makeScreenMat = (): THREE.MeshBasicMaterial => {
    const m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(textures ? "#FFFFFF" : STATUS_SCREEN.idle),
      map: textures?.screen.idle ?? null,
    });
    screenMats.push(m);
    return m;
  };

  if (app.archetype === "engineer") {
    // Dual angled wide developer screens + matte desk pad + mini tower
    group.add(box(lambert(cache, "#252930"), 1.02, 0.008, 0.36, 0, 0.768, 0.08));
    for (const [ox, ry] of [
      [-0.35, 0.18],
      [0.35, -0.18],
    ] as const) {
      const mGroup = new THREE.Group();
      mGroup.position.set(ox, 0.76, -0.22);
      mGroup.rotation.y = ry;
      mGroup.add(box(steel, 0.05, 0.22, 0.05, 0, 0.11, 0));
      mGroup.add(box(steel, 0.62, 0.39, 0.032, 0, 0.38, 0));
      // Subtle top/rear architectural status LED bar visible from isometric 3/4 view
      mGroup.add(box(bezelBarMat, 0.56, 0.022, 0.042, 0, 0.58, 0));
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.57, 0.34), makeScreenMat());
      scr.position.set(0, 0.38, 0.02);
      mGroup.add(scr);
      group.add(mGroup);
    }
    group.add(box(lambert(cache, "#3D434D"), 0.18, 0.26, 0.24, -0.66, 0.89, -0.12));
  } else {
    // Single sleek studio display with glowing top status light bar
    group.add(box(steel, 0.06, 0.22, 0.06, 0, 0.87, -0.21));
    group.add(box(steel, 0.72, 0.44, 0.035, 0, 1.17, -0.23));
    group.add(box(bezelBarMat, 0.66, 0.024, 0.046, 0, 1.4, -0.23));
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.38), makeScreenMat());
    scr.position.set(0, 1.17, -0.208);
    group.add(scr);
  }

  // Soft monitor screen light cast forward onto desk surface
  const screenGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.72), screenGlowMat);
  screenGlow.rotation.x = -Math.PI / 2;
  screenGlow.position.set(0, 0.771, 0.06);
  group.add(screenGlow);

  // Distinct role props + warm desk lamps
  if (app.archetype === "analyst") {
    // Stacked colorful data binders + upright tablet
    group.add(box(lambert(cache, "#3F7D7A"), 0.24, 0.06, 0.18, -0.58, 0.79, -0.04));
    group.add(box(lambert(cache, "#D49A4A"), 0.22, 0.05, 0.17, -0.56, 0.845, -0.03));
    const tab = box(steel, 0.22, 0.28, 0.02, 0.56, 0.91, -0.14);
    tab.rotation.x = -0.24;
    tab.rotation.y = -0.28;
    group.add(tab);
  } else if (app.archetype === "writer") {
    // Brass architect lamp + open manuscript notebook + ceramic mug
    group.add(box(brass, 0.12, 0.02, 0.12, -0.6, 0.77, -0.18));
    group.add(box(brass, 0.02, 0.38, 0.02, -0.6, 0.96, -0.18));
    group.add(box(lambert(cache, "#E6A95C"), 0.18, 0.09, 0.12, -0.54, 1.15, -0.14));
    lampPool = makeLampPool(0.88, textures?.lampGlow ?? null, lampMats, "#FFD082");
    lampPool.position.set(-0.36, 0.772, -0.02);
    group.add(lampPool);
    group.add(box(lambert(cache, C.paper), 0.28, 0.012, 0.22, 0.52, 0.77, 0.08));
  } else if (app.archetype === "auditor") {
    // Emerald banker lamp + red stamp pad + bound compliance stack
    group.add(box(brass, 0.13, 0.025, 0.13, 0.58, 0.77, -0.18));
    group.add(box(brass, 0.024, 0.36, 0.024, 0.58, 0.95, -0.18));
    group.add(box(lambert(cache, C.emeraldLamp), 0.22, 0.09, 0.13, 0.54, 1.13, -0.14));
    lampPool = makeLampPool(0.85, textures?.lampGlow ?? null, lampMats, "#FFD88E");
    lampPool.position.set(0.38, 0.772, 0.0);
    group.add(lampPool);
    group.add(box(lambert(cache, C.redStamp), 0.12, 0.03, 0.09, -0.54, 0.78, 0.12));
    group.add(box(lambert(cache, "#3A3A44"), 0.24, 0.07, 0.19, -0.56, 0.8, -0.1));
  } else if (app.archetype === "designer") {
    // Tilted luminous drafting pad + color swatch stack
    const pad = box(lambert(cache, "#F8F5EE"), 0.38, 0.02, 0.28, -0.52, 0.8, 0.04);
    pad.rotation.x = 0.16;
    group.add(pad);
    for (let i = 0; i < 3; i += 1) {
      group.add(
        box(
          lambert(cache, BINDER_COLORS[i] ?? "#C8644B"),
          0.11,
          0.02,
          0.14,
          0.56 + i * 0.02,
          0.775 + i * 0.02,
          -0.06,
        ),
      );
    }
  } else {
    // Coordinator: desk calendar stand + warm mug + neat paper stack
    const cal = box(lambert(cache, C.paper), 0.22, 0.2, 0.04, 0.56, 0.86, -0.14);
    cal.rotation.x = -0.25;
    cal.rotation.y = -0.2;
    group.add(cal);
    group.add(box(lambert(cache, app.accentColor), 0.22, 0.045, 0.045, 0.56, 0.94, -0.12));
  }

  // Keyboard + coffee mug (everyone gets a tactile keyboard & warm ceramic mug!)
  group.add(box(lambert(cache, "#DDD7CC"), 0.42, 0.016, 0.13, 0, 0.775, 0.13));
  const mug = new THREE.Mesh(
    new THREE.CylinderGeometry(0.042, 0.036, 0.085, 10),
    lambert(cache, app.accentColor),
  );
  mug.position.set(app.archetype === "auditor" ? -0.34 : 0.48, 0.805, 0.16);
  group.add(mug);

  return { screenMats, screenGlowMat, bezelBarMat, lampPool };
}

function buildDesk(
  cache: MatCache,
  handle: string,
  phase: number,
  app: DeskAppearance,
  textures: SceneTextures | null,
  lampMats: THREE.MeshBasicMaterial[],
): DeskObject {
  const group = new THREE.Group();
  const walnut = lambert(cache, C.walnut);
  const walnutDark = lambert(cache, C.walnutDark);
  const steel = lambert(cache, C.steel);

  group.add(makeContactShadow(cache, 1.15, 0.82, textures?.softShadow ?? null, 0.4));

  // Crisp floor selection / hover / drop halo ring
  const ringMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(app.accentColor),
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.06, 1.18, 36), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(0, 0.015, 0.22);
  group.add(ring);

  // Desk top with beveled dark edge + steel architectural legs + side drawer pedestal
  group.add(box(walnut, 1.66, 0.06, 0.8, 0, 0.735, 0));
  group.add(box(walnutDark, 1.68, 0.016, 0.82, 0, 0.7, 0));
  for (const lx of [-0.76, 0.76]) {
    group.add(box(steel, 0.042, 0.7, 0.68, lx, 0.35, 0));
  }
  // Small under-desk oak drawer unit
  group.add(box(lambert(cache, C.oak), 0.38, 0.52, 0.56, 0.54, 0.27, 0));
  group.add(box(lambert(cache, C.brass), 0.12, 0.018, 0.02, 0.54, 0.42, 0.29));
  group.add(box(lambert(cache, C.brass), 0.12, 0.018, 0.02, 0.54, 0.22, 0.29));

  // Brass pneumatic port socket at the back-right corner of every desk
  const port = new THREE.Mesh(
    new THREE.CylinderGeometry(0.068, 0.08, 0.09, 12),
    lambert(cache, C.brass),
  );
  port.position.set(0.68, 0.805, -0.28);
  group.add(port);

  // Subtle floating status accent bar above monitor (visible when working)
  const progressBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.56, 0.035, 0.035),
    basic(cache, STATUS_SCREEN.working),
  );
  progressBar.position.set(0, 1.48, -0.22);
  progressBar.visible = false;
  group.add(progressBar);

  const { screenMats, screenGlowMat, bezelBarMat, lampPool } = buildRoleDeskProps(
    cache,
    group,
    app,
    textures,
    lampMats,
  );

  // Mid-century studio task chair
  const chairMat = lambert(cache, C.chair);
  const cushion = lambert(cache, app.garmentColor);
  group.add(box(cushion, 0.48, 0.07, 0.46, 0, 0.47, 0.64));
  group.add(box(chairMat, 0.46, 0.48, 0.055, 0, 0.77, 0.86));
  group.add(box(steel, 0.045, 0.44, 0.045, 0, 0.24, 0.64));
  group.add(box(steel, 0.46, 0.025, 0.04, 0, 0.025, 0.64));
  group.add(box(steel, 0.04, 0.025, 0.46, 0, 0.025, 0.64));

  const figure = buildSeatedFigure(cache, app);
  figure.root.position.set(0, 0, 0.65);
  figure.root.rotation.y = Math.PI; // facing monitor (-z)
  group.add(figure.root);

  const hit = hitBox(cache, 1.9, 1.85, 2.0, { kind: "desk", handle });
  hit.position.z = 0.22;
  group.add(hit);

  return {
    handle,
    group,
    screenMats,
    screenGlowMat,
    bezelBarMat,
    figure,
    hit,
    ringMat,
    ring,
    lampPool,
    progressBar,
    appearance: app,
    status: "idle",
    phase,
    roaming: false,
  };
}

// ─── Pneumatic Tube Relays & Flying Capsules (News Tower!) ─────────────────

interface PneumaticTube {
  readonly from: string;
  readonly to: string;
  readonly curve: THREE.CatmullRomCurve3;
  readonly beads: THREE.Mesh[];
}

interface PneumaticCapsule {
  readonly root: THREE.Group;
  readonly curve: THREE.CatmullRomCurve3;
  progress: number;
  readonly duration: number;
}

// ─── Living Office Ecology Agents (Little Big Workshop!) ───────────────────

interface RoamingAgent {
  readonly handle: string;
  readonly model: WalkerModel;
  readonly home: THREE.Vector3;
  readonly waypoint: THREE.Vector3;
  readonly destination: THREE.Vector3;
  readonly destKind: "coffee" | "kanban" | "window";
  phase: "to_dest" | "linger" | "returning";
  t: number;
  readonly walkDuration: number;
  readonly lingerDuration: number;
}

interface Courier {
  readonly root: THREE.Group;
  readonly model: WalkerModel;
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
  readonly mid: THREE.Vector3;
  progress: number;
  readonly duration: number;
}

// ─── Loft Room Architecture & Fixtures ─────────────────────────────────────

interface RoomRefs {
  readonly skylineMat: THREE.MeshBasicMaterial;
  readonly sunMats: THREE.MeshBasicMaterial[];
  readonly lampMats: THREE.MeshBasicMaterial[];
}

function buildLoftRoom(
  cache: MatCache,
  root: THREE.Group,
  textures: SceneTextures | null,
): RoomRefs {
  const lampMats: THREE.MeshBasicMaterial[] = [];
  const sunMats: THREE.MeshBasicMaterial[] = [];

  // Architectural layered diorama base slab (dark walnut plinth + warm concrete sub-slab)
  root.add(box(lambert(cache, C.slabDark), FLOOR_W + 0.36, 0.24, FLOOR_D + 0.36, 0, -0.34, 0));
  root.add(box(lambert(cache, C.slabEdge), FLOOR_W + 0.14, 0.22, FLOOR_D + 0.14, 0, -0.11, 0));

  const floorMat = textures
    ? new THREE.MeshLambertMaterial({ map: textures.floor })
    : lambert(cache, C.floorFallback);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, FLOOR_D), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.002;
  root.add(floor);

  const wallBackMat = textures
    ? new THREE.MeshLambertMaterial({ map: textures.wallBack })
    : lambert(cache, C.wallFallback);
  const wallLeftMat = textures
    ? new THREE.MeshLambertMaterial({ map: textures.wallLeft })
    : lambert(cache, C.wallFallback);
  const wallCapMat = lambert(cache, "#4A433C");
  const t = 0.24;

  // Back wall with wide panoramic studio loft window
  const winX0 = -2.2;
  const winX1 = 4.8;
  const sill = 0.86;
  const head = 3.05;
  const backLeftW = winX0 - LEFT_X;
  root.add(box(wallBackMat, backLeftW, WALL_H, t, LEFT_X + backLeftW / 2, WALL_H / 2, BACK_Z));
  const backRightW = FLOOR_W / 2 - winX1;
  root.add(box(wallBackMat, backRightW, WALL_H, t, winX1 + backRightW / 2, WALL_H / 2, BACK_Z));
  const winW = winX1 - winX0;
  const winCx = (winX0 + winX1) / 2;
  root.add(box(wallBackMat, winW, sill, t, winCx, sill / 2, BACK_Z));
  root.add(box(wallBackMat, winW, WALL_H - head, t, winCx, head + (WALL_H - head) / 2, BACK_Z));
  // Architectural top wall coping cap
  root.add(box(wallCapMat, FLOOR_W + t, 0.06, t + 0.04, 0, WALL_H + 0.03, BACK_Z));

  // Warm walnut window sill + industrial black steel mullions
  root.add(box(lambert(cache, C.walnut), winW + 0.16, 0.07, 0.34, winCx, sill + 0.02, BACK_Z + 0.04));
  const steel = lambert(cache, C.steel);
  root.add(box(steel, winW, 0.05, 0.08, winCx, head, BACK_Z));
  for (let i = 0; i <= 4; i += 1) {
    const mx = winX0 + (winW * i) / 4;
    root.add(box(steel, 0.055, head - sill, 0.08, mx, (sill + head) / 2, BACK_Z));
  }
  root.add(box(steel, winW, 0.035, 0.06, winCx, sill + (head - sill) * 0.65, BACK_Z));

  // Recessed city skyline backdrop visible right through the panoramic window!
  const skylineMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(textures ? "#FFFFFF" : "#D98E5C"),
    map: textures?.skyline.dusk ?? null,
  });
  const skyline = new THREE.Mesh(new THREE.PlaneGeometry(winW + 0.1, head - sill + 0.1), skylineMat);
  skyline.position.set(winCx, (sill + head) / 2, BACK_Z - 0.16);
  root.add(skyline);

  // Subtle exterior window box casing so the skyline looks recessed from every angle
  root.add(box(lambert(cache, "#2E2A2D"), winW + 0.24, head - sill + 0.24, 0.06, winCx, (sill + head) / 2, BACK_Z - 0.22));

  // Feathered diagonal sunlight shafts cast across the oak parquet floor
  for (let i = 0; i < 4; i += 1) {
    const sm = new THREE.MeshBasicMaterial({
      color: new THREE.Color("#FFB668"),
      map: textures?.sunShaft ?? null,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    sunMats.push(sm);
    const w = winW / 4 - 0.08;
    const patch = new THREE.Mesh(new THREE.PlaneGeometry(w, 3.6), sm);
    patch.rotation.x = -Math.PI / 2;
    patch.rotation.z = -0.14;
    patch.position.set(winX0 + w / 2 + 0.04 + i * (winW / 4) + 0.65, 0.012, BACK_Z + 2.05);
    root.add(patch);
  }

  // Left solid loft wall + top coping
  root.add(box(wallLeftMat, t, WALL_H, FLOOR_D, LEFT_X, WALL_H / 2, 0));
  root.add(box(wallCapMat, t + 0.04, 0.06, FLOOR_D + t, LEFT_X, WALL_H + 0.03, 0));

  // Framed Studio Kanban Wall Board on the left wall (above coffee/team axis)
  const kanbanMat = textures
    ? new THREE.MeshBasicMaterial({ map: textures.kanban })
    : lambert(cache, "#2D333C");
  const kanbanBoard = new THREE.Mesh(new THREE.PlaneGeometry(2.55, 1.3), kanbanMat);
  kanbanBoard.rotation.y = Math.PI / 2;
  kanbanBoard.position.set(LEFT_X + t / 2 + 0.03, 2.15, -0.35);
  root.add(kanbanBoard);
  // Warm brass gallery picture light bar above the Kanban board
  root.add(box(lambert(cache, C.brass), 0.14, 0.035, 1.4, LEFT_X + t / 2 + 0.12, 2.94, -0.35));

  // Sculptural indoor fiddle-leaf tree + warm architectural window bench & floor lamp nook
  const planter = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.19, 0.44, 14),
    lambert(cache, "#B66A4D"),
  );
  planter.position.set(winX1 + 0.45, 0.22, BACK_Z + 0.6);
  root.add(planter);
  root.add(box(lambert(cache, "#5A3D28"), 0.06, 0.65, 0.06, winX1 + 0.45, 0.68, BACK_Z + 0.6));
  const foliage = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.36, 1),
    lambert(cache, "#4B6948"),
  );
  foliage.position.set(winX1 + 0.45, 1.15, BACK_Z + 0.6);
  foliage.scale.set(0.95, 1.25, 0.95);
  root.add(foliage);

  // Mid-century leather window bench + warm brass arc floor lamp for strolling colleagues
  const benchShadow = makeContactShadow(cache, 1.05, 0.36, textures?.softShadow ?? null, 0.32);
  benchShadow.position.set(1.3, 0.008, BACK_Z + 0.62);
  root.add(benchShadow);
  root.add(box(lambert(cache, C.walnut), 1.85, 0.06, 0.5, 1.3, 0.42, BACK_Z + 0.62));
  root.add(box(lambert(cache, C.leather), 1.78, 0.09, 0.46, 1.3, 0.495, BACK_Z + 0.62));
  for (const bx of [0.55, 2.05]) {
    root.add(box(steel, 0.04, 0.4, 0.42, bx, 0.2, BACK_Z + 0.62));
  }
  const brass = lambert(cache, C.brass);
  root.add(new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.04, 14), brass).translateX(-0.2).translateY(0.02).translateZ(BACK_Z + 0.62));
  root.add(box(brass, 0.03, 1.72, 0.03, -0.2, 0.88, BACK_Z + 0.62));
  const floorShade = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.24, 0.24, 14), lambert(cache, "#F5E2BC"));
  floorShade.position.set(-0.2, 1.74, BACK_Z + 0.62);
  root.add(floorShade);
  const nookGlow = makeLampPool(1.15, textures?.lampGlow ?? null, lampMats, "#FFD382");
  nookGlow.position.set(-0.1, 0.015, BACK_Z + 0.85);
  root.add(nookGlow);

  return { skylineMat, sunMats, lampMats };
}

interface Fixtures {
  readonly inboxStack: THREE.Group;
  readonly reviewStack: THREE.Group;
  readonly reviewMarker: THREE.Mesh;
  readonly archiveBooks: THREE.Group;
  readonly meeting: THREE.Group;
  readonly coffeeSteam: THREE.Mesh[];
  readonly hits: THREE.Mesh[];
}

function buildFixtures(
  cache: MatCache,
  root: THREE.Group,
  layout: OfficeLayout,
  textures: SceneTextures | null,
  lampMats: THREE.MeshBasicMaterial[],
): Fixtures {
  const hits: THREE.Mesh[] = [];
  const steel = lambert(cache, C.steel);
  const brass = lambert(cache, C.brass);
  const walnut = lambert(cache, C.walnut);
  const oak = lambert(cache, C.oak);
  const shadowTex = textures?.softShadow ?? null;
  const glowTex = textures?.lampGlow ?? null;

  // 1) Inbox Reception Counter (front left)
  const inbox = new THREE.Group();
  inbox.position.set(layout.inbox.x, 0, layout.inbox.z);
  inbox.add(makeContactShadow(cache, 1.05, 0.62, shadowTex, 0.42));
  inbox.add(box(walnut, 1.55, 0.92, 0.68, 0, 0.46, 0));
  inbox.add(box(oak, 1.62, 0.06, 0.76, 0, 0.95, 0));
  inbox.add(box(brass, 0.68, 0.045, 0.46, -0.22, 1.0, 0));
  const inboxStack = new THREE.Group();
  inboxStack.position.set(-0.22, 1.025, 0);
  inbox.add(inboxStack);
  const inboxHit = hitBox(cache, 1.9, 1.6, 1.35, { kind: "inbox" });
  inbox.add(inboxHit);
  hits.push(inboxHit);
  root.add(inbox);

  // 2) Loft Espresso & Coffee Bar (mid left — destination for living idle team!)
  const coffee = new THREE.Group();
  coffee.position.set(layout.coffee.x, 0, layout.coffee.z);
  coffee.add(makeContactShadow(cache, 0.75, 1.3, shadowTex, 0.36));
  coffee.add(box(lambert(cache, "#363A40"), 0.72, 0.92, 2.2, 0, 0.46, 0));
  coffee.add(box(oak, 0.8, 0.06, 2.28, 0.02, 0.95, 0));
  // Matte black espresso machine with brass group head
  coffee.add(box(steel, 0.38, 0.42, 0.56, -0.05, 1.19, -0.35));
  coffee.add(box(brass, 0.08, 0.08, 0.32, 0.15, 1.16, -0.35));
  // Stack of warm white espresso cups
  for (let i = 0; i < 3; i += 1) {
    const cup = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.04, 0.08, 10),
      lambert(cache, "#FAF7F0"),
    );
    cup.position.set(0.08, 1.02, 0.35 + i * 0.2);
    coffee.add(cup);
  }
  const barGlow = makeLampPool(1.05, glowTex, lampMats, "#FFC875");
  barGlow.position.set(0.18, 0.99, 0);
  coffee.add(barGlow);
  // Subtle rising steam puffs above the espresso machine
  const coffeeSteam: THREE.Mesh[] = [];
  for (let i = 0; i < 2; i += 1) {
    const puff = new THREE.Mesh(
      new THREE.SphereGeometry(0.065, 8, 8),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color("#FFF7EB"),
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
      }),
    );
    puff.position.set(0.12, 1.46 + i * 0.16, -0.35 + (i === 0 ? -0.05 : 0.06));
    coffee.add(puff);
    coffeeSteam.push(puff);
  }
  root.add(coffee);

  // 3) Executive Review Desk ("你的审阅台", front right)
  const review = new THREE.Group();
  review.position.set(layout.review.x, 0, layout.review.z);
  review.add(makeContactShadow(cache, 1.4, 0.92, shadowTex, 0.46));
  review.add(box(walnut, 2.15, 0.075, 0.98, 0, 0.74, 0));
  review.add(box(lambert(cache, "#303638"), 0.92, 0.01, 0.56, -0.15, 0.785, 0.06)); // leather blotter
  for (const lx of [-0.98, 0.98]) {
    review.add(box(steel, 0.055, 0.72, 0.86, lx, 0.36, 0));
  }
  // Leather executive armchair
  review.add(box(lambert(cache, C.leather), 0.56, 0.08, 0.52, 0, 0.48, 0.78));
  review.add(box(lambert(cache, C.leather), 0.54, 0.6, 0.07, 0, 0.84, 1.02));
  review.add(box(steel, 0.05, 0.44, 0.05, 0, 0.24, 0.78));
  // Iconic emerald-glass & brass banker's lamp + warm golden light pool
  review.add(box(brass, 0.16, 0.03, 0.16, 0.82, 0.79, -0.26));
  review.add(box(brass, 0.028, 0.44, 0.028, 0.82, 1.02, -0.26));
  review.add(box(lambert(cache, C.emeraldLamp), 0.28, 0.11, 0.16, 0.74, 1.24, -0.24));
  const reviewLampPool = makeLampPool(1.25, glowTex, lampMats, "#FFD37C");
  reviewLampPool.position.set(0.32, 0.792, -0.05);
  review.add(reviewLampPool);
  // Chunky physical approval rubber-stamp block on desk corner (Papers, Please nod!)
  review.add(box(lambert(cache, C.redStamp), 0.14, 0.035, 0.11, 0.55, 0.795, 0.24));
  const stampHandle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.026, 0.038, 0.12, 10),
    lambert(cache, C.walnutDark),
  );
  stampHandle.position.set(0.55, 0.86, 0.24);
  review.add(stampHandle);

  const reviewStack = new THREE.Group();
  reviewStack.position.set(-0.22, 0.792, 0.04);
  review.add(reviewStack);

  const reviewMarker = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.11, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(STATUS_SCREEN.needs_you) }),
  );
  reviewMarker.position.set(-0.22, 1.5, 0.04);
  reviewMarker.visible = false;
  review.add(reviewMarker);

  const reviewHit = hitBox(cache, 2.6, 1.8, 2.0, { kind: "review" });
  reviewHit.position.z = 0.25;
  review.add(reviewHit);
  hits.push(reviewHit);
  root.add(review);

  // 4) Living Portfolio Bookshelf ("作品书架 / 档案柜", back right)
  const archive = new THREE.Group();
  archive.position.set(layout.archive.x, 0, layout.archive.z);
  archive.add(makeContactShadow(cache, 1.25, 0.52, shadowTex, 0.42));
  // Tall open architectural walnut shelving unit
  const shelfW = 2.05;
  const shelfH = 2.35;
  const shelfD = 0.56;
  archive.add(box(lambert(cache, C.walnutDark), shelfW, shelfH, 0.06, 0, shelfH / 2, -shelfD / 2));
  archive.add(box(walnut, 0.07, shelfH, shelfD, -shelfW / 2 + 0.035, shelfH / 2, 0));
  archive.add(box(walnut, 0.07, shelfH, shelfD, shelfW / 2 - 0.035, shelfH / 2, 0));
  for (let row = 0; row < 5; row += 1) {
    archive.add(box(oak, shelfW - 0.08, 0.045, shelfD, 0, 0.18 + row * 0.52, 0));
  }
  // Brass picture rail bar on top + warm gallery shelf strip
  archive.add(box(brass, shelfW - 0.16, 0.03, 0.04, 0, shelfH + 0.05, 0.18));
  archive.add(box(new THREE.MeshBasicMaterial({ color: new THREE.Color("#FFE09A") }), shelfW - 0.24, 0.018, 0.02, 0, shelfH - 0.1, 0.2));
  // Subtle curated studio design monographs on top shelf (real deliveries stack upward from shelf 1)
  for (let i = 0; i < 3; i += 1) {
    archive.add(box(lambert(cache, i === 1 ? "#C8A055" : "#4A4E57"), 0.12, 0.28 + i * 0.02, 0.28, 0.56 + i * 0.14, 1.9 + i * 0.01, 0.04));
  }
  const shelfGlow = makeLampPool(1.25, glowTex, lampMats, "#FFD188");
  shelfGlow.position.set(0, 0.02, 0.55);
  archive.add(shelfGlow);

  const archiveBooks = new THREE.Group();
  archive.add(archiveBooks);

  const archiveHit = hitBox(cache, 2.4, 2.6, 1.25, { kind: "archive" });
  archive.add(archiveHit);
  hits.push(archiveHit);
  root.add(archive);

  // 5) Glass Brainstorm Meeting Room (back left, unlocked with 2+ assistants)
  const meeting = new THREE.Group();
  meeting.position.set(layout.meeting.x, 0, layout.meeting.z);
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(3.8, 2.9),
    lambert(cache, "#CEC4B4"),
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = 0.008;
  meeting.add(rug);
  const glassMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(C.glass),
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const glassFront = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 2.55), glassMat);
  glassFront.position.set(0, 1.275, 1.45);
  meeting.add(glassFront);
  const glassSide = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 2.55), glassMat);
  glassSide.rotation.y = Math.PI / 2;
  glassSide.position.set(1.9, 1.275, 0);
  meeting.add(glassSide);
  // Industrial black-steel mullion frame
  meeting.add(box(steel, 3.84, 0.05, 0.05, 0, 2.55, 1.45));
  meeting.add(box(steel, 0.05, 0.05, 2.92, 1.9, 2.55, 0));
  meeting.add(box(steel, 0.05, 2.55, 0.05, 1.9, 1.275, 1.45));
  meeting.add(box(steel, 0.04, 2.55, 0.04, 0, 1.275, 1.45));

  meeting.add(makeContactShadow(cache, 1.0, 1.0, shadowTex, 0.34));
  const table = new THREE.Mesh(
    new THREE.CylinderGeometry(0.76, 0.76, 0.06, 28),
    lambert(cache, C.oak),
  );
  table.position.y = 0.74;
  meeting.add(table);
  meeting.add(box(steel, 0.07, 0.72, 0.07, 0, 0.36, 0));
  // Warm brass hanging pendant lamp + pendant glow over the meeting table
  meeting.add(box(steel, 0.025, 0.58, 0.025, 0, 2.26, 0));
  const pendant = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.18, 16), lambert(cache, C.brass));
  pendant.position.set(0, 1.96, 0);
  meeting.add(pendant);
  const meetGlow = makeLampPool(1.15, glowTex, lampMats, "#FFD38A");
  meetGlow.position.set(0, 0.78, 0);
  meeting.add(meetGlow);
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const stool = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.16, 0.46, 16),
      lambert(cache, i % 2 === 0 ? C.leather : C.chair),
    );
    stool.position.set(Math.cos(a) * 1.06, 0.23, Math.sin(a) * 1.06);
    meeting.add(stool);
  }
  const meetingHit = hitBox(cache, 3.9, 2.6, 3.0, { kind: "meeting" });
  meeting.add(meetingHit);
  hits.push(meetingHit);
  root.add(meeting);

  return { inboxStack, reviewStack, reviewMarker, archiveBooks, meeting, coffeeSteam, hits };
}

function fillStack(
  cache: MatCache,
  stack: THREE.Group,
  count: number,
  hex: string,
): void {
  while (stack.children.length > 0) {
    const child = stack.children[0];
    if (!child) break;
    stack.remove(child);
    if (child instanceof THREE.Mesh) child.geometry.dispose();
  }
  const n = Math.max(0, Math.min(7, count));
  for (let i = 0; i < n; i += 1) {
    const sheet = box(lambert(cache, hex), 0.38, 0.036, 0.27, 0, 0.02 + i * 0.042, 0);
    sheet.rotation.y = (i % 2 === 0 ? 1 : -1) * 0.055 * i;
    stack.add(sheet);
  }
}

/** Populates the 3D Portfolio Bookshelf with one real colored hardcover binder per shipped deliverable. */
function fillArchiveShelf(cache: MatCache, group: THREE.Group, shippedCount: number): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    if (!child) break;
    group.remove(child);
    if (child instanceof THREE.Mesh) child.geometry.dispose();
  }
  // Always keep 2 subtle studio reference guides + 1 colored hardcover binder per real accepted deliverable!
  const realCount = Math.max(0, Math.min(28, shippedCount));
  const perRow = 8;
  for (let i = 0; i < realCount; i += 1) {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    if (row >= 4) break;
    const x = -0.82 + col * 0.22;
    const y = 0.205 + row * 0.52;
    const h = 0.34 + ((i * 7) % 3) * 0.035;
    const color = BINDER_COLORS[i % BINDER_COLORS.length] ?? "#C8644B";
    const binder = box(lambert(cache, color), 0.14, h, 0.32, x, y + h / 2, 0.04);
    binder.rotation.z = i === realCount - 1 && col < perRow - 1 ? -0.14 : 0;
    group.add(binder);
    // Tiny brass spine label stripe
    group.add(box(lambert(cache, C.brass), 0.12, 0.045, 0.015, x, y + h * 0.72, 0.205));
  }
}

// ─── Public world API (renderer-free, testable in Node) ────────────────────

export type PickTarget =
  | { readonly kind: "desk"; readonly handle: string }
  | { readonly kind: "inbox" }
  | { readonly kind: "review" }
  | { readonly kind: "archive" }
  | { readonly kind: "meeting" };

export interface DeskView {
  readonly handle: string;
  readonly status: DeskStatus;
  readonly appearance?: DeskAppearance;
}

export interface OfficeWorldOptions {
  readonly textures?: SceneTextures | null;
  readonly livingEnabled?: boolean;
  readonly initialAmbience?: OfficeAmbience;
}

export interface OfficeWorld {
  readonly scene: THREE.Scene;
  readonly camera: THREE.OrthographicCamera;
  setDesks(desks: readonly DeskView[]): void;
  setRelays(links: readonly RelayLink[]): void;
  setCounts(counts: { readonly inbox: number; readonly review: number; readonly shipped?: number }): void;
  setMeetingRoomVisible(visible: boolean): void;
  setAmbience(ambience: OfficeAmbience): void;
  setHoveredTarget(target: PickTarget | null): void;
  focusTarget(key: string | null): void;
  setLivingEnabled(enabled: boolean): void;
  sendCourier(fromKey: string, toKey: string): void;
  sendPneumaticCapsule(fromHandle: string, toHandle: string): void;
  /** Advance animations; returns true while frames are needed. */
  tick(dt: number, timeSec: number): boolean;
  isAnimating(): boolean;
  /** True while camera zoom/pan is actively interpolating (so 2D overlays track smoothly). */
  isCameraMoving(): boolean;
  fit(viewW: number, viewH: number): void;
  pick(ndcX: number, ndcY: number): PickTarget | null;
  /** Screen-space anchors (px) keyed by "desk:<handle>", "deskfoot:<handle>", "inbox", "review", "archive", "meeting". */
  anchors(viewW: number, viewH: number): Map<string, { readonly x: number; readonly y: number }>;
  dispose(): void;
}

export function createOfficeWorld(options: OfficeWorldOptions = {}): OfficeWorld {
  const textures = options.textures ?? null;
  let livingEnabled = options.livingEnabled ?? false;
  const cache: MatCache = createMatCache();
  const scene = new THREE.Scene();

  const hemi = new THREE.HemisphereLight(new THREE.Color("#FFE5C8"), new THREE.Color("#6A5144"), 1.05);
  scene.add(hemi);
  const keyLight = new THREE.DirectionalLight(new THREE.Color("#FFC588"), 1.38);
  keyLight.position.set(-4.5, 10, -6.5);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(new THREE.Color("#8FA8CC"), 0.48);
  fillLight.position.set(9, 7, 10);
  scene.add(fillLight);

  const root = new THREE.Group();
  scene.add(root);
  const room = buildLoftRoom(cache, root, textures);

  let layout = computeOfficeLayout(1);
  const fixtures = buildFixtures(cache, root, layout, textures, room.lampMats);

  const deskGroup = new THREE.Group();
  root.add(deskGroup);
  const desks = new Map<string, DeskObject>();
  let deskOrder: string[] = [];

  const relayGroup = new THREE.Group();
  root.add(relayGroup);
  const tubeMat = registerShared(
    cache,
    "special:tube",
    new THREE.MeshLambertMaterial({
      color: new THREE.Color("#F3DBA8"),
      transparent: true,
      opacity: 0.64,
    }),
  );
  const tubeBeadMat = registerShared(
    cache,
    "special:tubeBead",
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#FFE082") }),
  );
  const tubes: PneumaticTube[] = [];
  const capsules: PneumaticCapsule[] = [];
  const couriers: Courier[] = [];
  const roamers: RoamingAgent[] = [];
  let nextRoamSpawnAt = 1.6;
  let roamCursor = 0;

  // Camera + smooth zoom/pan focus state
  const camera = new THREE.OrthographicCamera(-10, 10, 6, -6, 0.1, 200);
  const camDir = new THREE.Vector3(9.6, 11.4, 13.6).normalize();
  const baseTarget = new THREE.Vector3(0.0, 0.72, 0.25);
  const currentTarget = baseTarget.clone();
  const desiredTarget = baseTarget.clone();
  let currentZoom = 1;
  let desiredZoom = 1;
  let focusedKey: string | null = null;
  let hoveredTarget: PickTarget | null = null;
  let lastViewW = 1280;
  let lastViewH = 748;
  let cameraMoving = false;

  const updateCameraPose = (): void => {
    camera.position.copy(currentTarget).addScaledVector(camDir, 62);
    camera.lookAt(currentTarget);
    camera.zoom = currentZoom;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  };
  updateCameraPose();

  let currentAmbience: OfficeAmbience = options.initialAmbience ?? "dusk";

  const applyAmbience = (ambience: OfficeAmbience): void => {
    currentAmbience = ambience;
    const p = AMBIENCE_PRESETS[ambience];
    scene.background = new THREE.Color(p.bg);
    hemi.color.set(p.hemiSky);
    hemi.groundColor.set(p.hemiGround);
    hemi.intensity = p.hemiIntensity;
    keyLight.color.set(p.keyColor);
    keyLight.intensity = p.keyIntensity;
    fillLight.color.set(p.fillColor);
    fillLight.intensity = p.fillIntensity;
    if (textures) {
      room.skylineMat.map = textures.skyline[ambience];
      room.skylineMat.needsUpdate = true;
    } else {
      room.skylineMat.color.set(
        ambience === "morning" ? "#A9CBE3" : ambience === "dusk" ? "#D98E5C" : "#1C2947",
      );
    }
    for (const sm of room.sunMats) {
      sm.color.set(p.sunColor);
      sm.opacity = p.sunOpacity;
    }
    for (const lm of room.lampMats) {
      lm.opacity = p.lampOpacity;
    }
  };
  applyAmbience(options.initialAmbience ?? "dusk");

  const raycaster = new THREE.Raycaster();
  const tmp = new THREE.Vector3();
  const unitZ = new THREE.Vector3(0, 0, 1);
  const scratchPos = new THREE.Vector3();
  const scratchTan = new THREE.Vector3();
  const scratchA = new THREE.Vector3();
  const scratchB = new THREE.Vector3();
  const scratchAhead = new THREE.Vector3();
  const scratchNdc = new THREE.Vector2();

  const findDesk = (handle: string): DeskObject | undefined => desks.get(handle.toLowerCase());

  const anchorPoint = (key: string, out: THREE.Vector3): THREE.Vector3 | null => {
    if (key.startsWith("desk:")) {
      const d = findDesk(key.slice(5));
      if (!d) return null;
      return out.set(d.group.position.x, 1.88, d.group.position.z + 0.35);
    }
    if (key.startsWith("deskfoot:")) {
      const d = findDesk(key.slice(9));
      if (!d) return null;
      return out.set(d.group.position.x, 0.05, d.group.position.z + 1.32);
    }
    switch (key) {
      case "inbox":
        return out.set(layout.inbox.x + 0.1, 1.18, layout.inbox.z + 0.15);
      case "review":
        return out.set(layout.review.x, 1.62, layout.review.z);
      case "archive":
        return out.set(layout.archive.x, 2.55, layout.archive.z);
      case "meeting":
        return out.set(layout.meeting.x, 2.8, layout.meeting.z);
      default:
        return null;
    }
  };

  const floorPoint = (key: string): THREE.Vector3 | null => {
    if (key.startsWith("desk:")) {
      const d = findDesk(key.slice(5));
      return d ? new THREE.Vector3(d.group.position.x, 0, d.group.position.z + 1.2) : null;
    }
    switch (key) {
      case "inbox":
        return new THREE.Vector3(layout.inbox.x + 0.55, 0, layout.inbox.z + 0.72);
      case "review":
        return new THREE.Vector3(layout.review.x - 0.6, 0, layout.review.z - 0.85);
      case "archive":
        return new THREE.Vector3(layout.archive.x - 0.35, 0, layout.archive.z + 0.95);
      case "meeting":
        return new THREE.Vector3(layout.meeting.x + 0.65, 0, layout.meeting.z + 1.9);
      default:
        return null;
    }
  };

  const portPoint = (handle: string): THREE.Vector3 | null => {
    const d = findDesk(handle);
    if (!d) return null;
    return new THREE.Vector3(d.group.position.x + 0.68, 0.86, d.group.position.z - 0.28);
  };

  const buildTubeCurve = (fromHandle: string, toHandle: string): THREE.CatmullRomCurve3 | null => {
    const a = portPoint(fromHandle);
    const b = portPoint(toHandle);
    if (!a || !b) return null;
    const dist = a.distanceTo(b);
    const archH = Math.min(2.75, 1.95 + dist * 0.08);
    const p1 = new THREE.Vector3(a.x, archH - 0.18, a.z);
    const mid = a.clone().lerp(b, 0.5);
    mid.y = archH;
    const p3 = new THREE.Vector3(b.x, archH - 0.18, b.z);
    return new THREE.CatmullRomCurve3([a, p1, mid, p3, b]);
  };

  const rebuildRelays = (links: readonly RelayLink[]): void => {
    for (const child of [...relayGroup.children]) {
      relayGroup.remove(child);
      disposeSubtree(child, cache.shared);
    }
    tubes.length = 0;

    const brassMat = lambert(cache, C.brass);
    for (const link of links) {
      const curve = buildTubeCurve(link.from, link.to);
      if (!curve) continue;
      // Translucent warm brass-glass pneumatic tube arch
      const tubeMesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 28, 0.072, 10, false), tubeMat);
      relayGroup.add(tubeMesh);

      // Brass compression rings at 3 points along the arch
      for (const u of [0.16, 0.5, 0.84]) {
        const pt = curve.getPoint(u, scratchPos);
        const tangent = curve.getTangent(u, scratchTan);
        const collar = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.02, 6, 14), brassMat);
        collar.position.copy(pt);
        collar.quaternion.setFromUnitVectors(unitZ, tangent);
        relayGroup.add(collar);
      }

      // Flowing glowing amber capsules showing relay direction A -> B
      const beads: THREE.Mesh[] = [];
      for (let bi = 0; bi < 2; bi += 1) {
        const bead = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 8), tubeBeadMat);
        bead.position.copy(curve.getPoint(bi * 0.5, scratchPos));
        relayGroup.add(bead);
        beads.push(bead);
      }
      tubes.push({ from: link.from, to: link.to, curve, beads });
    }
  };

  const recallRoamer = (handle: string): void => {
    const idx = roamers.findIndex((r) => sameHandle(r.handle, handle));
    if (idx === -1) return;
    const r = roamers[idx];
    if (!r) return;
    root.remove(r.model.root);
    disposeSubtree(r.model.root, cache.shared);
    roamers.splice(idx, 1);
    const desk = findDesk(handle);
    if (desk) {
      desk.roaming = false;
      desk.figure.root.visible = true;
    }
  };

  const spawnRoamer = (): void => {
    if (!livingEnabled || roamers.length >= 2 || deskOrder.length === 0) return;
    const candidates = deskOrder
      .map((h) => findDesk(h))
      .filter((d): d is DeskObject =>
        Boolean(
          d &&
            d.status === "idle" &&
            !d.roaming &&
            (!focusedKey || !sameHandle(focusedKey, `desk:${d.handle}`)),
        ),
      );
    if (candidates.length === 0) return;
    const pick = candidates[roamCursor % candidates.length];
    roamCursor += 1;
    if (!pick) return;

    const home = new THREE.Vector3(pick.group.position.x, 0, pick.group.position.z + 1.15);
    const spotIdx = roamCursor % 3;
    const destKind: RoamingAgent["destKind"] =
      spotIdx === 0 ? "coffee" : spotIdx === 1 ? "kanban" : "window";
    const destination =
      destKind === "coffee"
        ? new THREE.Vector3(layout.coffee.x + 1.05, 0, layout.coffee.z + 0.15)
        : destKind === "kanban"
          ? new THREE.Vector3(LEFT_X + 1.65, 0, -1.0)
          : new THREE.Vector3(1.2, 0, BACK_Z + 1.65);

    const waypoint = new THREE.Vector3(
      (home.x + destination.x) * 0.5,
      0,
      Math.max(0.85, Math.min(home.z, destination.z) + 0.65),
    );
    const model = buildStandingFigure(cache, pick.appearance, textures?.softShadow ?? null);
    model.root.position.copy(home);
    root.add(model.root);
    pick.roaming = true;
    pick.figure.root.visible = false;

    const dist = home.distanceTo(waypoint) + waypoint.distanceTo(destination);
    roamers.push({
      handle: pick.handle,
      model,
      home,
      waypoint,
      destination,
      destKind,
      phase: "to_dest",
      t: 0,
      walkDuration: Math.max(2.2, dist / 1.9),
      lingerDuration: 4.5,
    });
  };

  let lastLinks: readonly RelayLink[] = [];

  const updateDeskRings = (): void => {
    for (const d of desks.values()) {
      const isFocused = focusedKey !== null && sameHandle(focusedKey, `desk:${d.handle}`);
      const isHovered =
        hoveredTarget?.kind === "desk" && sameHandle(hoveredTarget.handle, d.handle);
      if (isFocused) {
        d.ringMat.color.set(d.appearance.accentColor);
        d.ringMat.opacity = 0.85;
      } else if (isHovered) {
        d.ringMat.color.set("#FFF0C8");
        d.ringMat.opacity = 0.55;
      } else if (d.status === "needs_you") {
        d.ringMat.color.set(STATUS_SCREEN.needs_you);
        d.ringMat.opacity = 0.42;
      } else if (d.status === "working") {
        d.ringMat.color.set(STATUS_SCREEN.working);
        d.ringMat.opacity = 0.36;
      } else {
        d.ringMat.opacity = 0;
      }
    }
  };

  const world: OfficeWorld = {
    scene,
    camera,

    setDesks(views) {
      const handles = views.map((v) => v.handle);
      const lowerHandles = new Set(handles.map((h) => h.toLowerCase()));
      const layoutChanged =
        handles.length !== deskOrder.length ||
        handles.some((h, i) => !sameHandle(h, deskOrder[i] ?? ""));
      if (layoutChanged) {
        for (const [key, d] of [...desks.entries()]) {
          if (!lowerHandles.has(key)) {
            recallRoamer(d.handle);
            if (d.lampPool && d.lampPool.material instanceof THREE.MeshBasicMaterial) {
              const lampIdx = room.lampMats.indexOf(d.lampPool.material);
              if (lampIdx !== -1) room.lampMats.splice(lampIdx, 1);
            }
            deskGroup.remove(d.group);
            disposeSubtree(d.group, cache.shared);
            desks.delete(key);
          }
        }
        layout = computeOfficeLayout(handles.length);
        const lampOpacity = AMBIENCE_PRESETS[currentAmbience].lampOpacity;
        views.forEach((v, i) => {
          const key = v.handle.toLowerCase();
          let d = desks.get(key);
          if (!d) {
            d = buildDesk(
              cache,
              v.handle,
              i * 1.7,
              v.appearance ?? DEFAULT_APPEARANCE,
              textures,
              room.lampMats,
            );
            if (d.lampPool && d.lampPool.material instanceof THREE.MeshBasicMaterial) {
              d.lampPool.material.opacity = lampOpacity;
            }
            desks.set(key, d);
            deskGroup.add(d.group);
          }
          const slot = layout.desks[i];
          if (slot) d.group.position.set(slot.x, 0, slot.z);
        });
        deskOrder = handles;
        rebuildRelays(lastLinks);
      }

      for (const v of views) {
        const d = findDesk(v.handle);
        if (!d) continue;
        d.status = v.status;
        if (v.status !== "idle" && d.roaming) {
          recallRoamer(v.handle);
        }
        for (const sm of d.screenMats) {
          if (textures) {
            sm.map = textures.screen[v.status];
            sm.color.set("#FFFFFF");
            sm.needsUpdate = true;
          } else {
            sm.color.set(STATUS_SCREEN[v.status]);
          }
        }
        d.bezelBarMat.color.set(STATUS_SCREEN[v.status]);
        d.screenGlowMat.color.set(
          v.status === "working" ? "#4CE090" : v.status === "needs_you" ? "#FFBE4F" : "#89B0D4",
        );
        d.screenGlowMat.opacity = v.status === "idle" ? 0.15 : 0.42;
        d.progressBar.visible = v.status === "working";
        d.figure.armR.rotation.x = v.status === "needs_you" ? -2.65 : -0.92;
        d.figure.armR.rotation.z = v.status === "needs_you" ? -0.25 : 0;
        d.figure.torso.rotation.x = v.status === "idle" ? -0.08 : 0.08;
      }
      updateDeskRings();
    },

    setRelays(links) {
      lastLinks = [...links];
      rebuildRelays(lastLinks);
    },

    setCounts(counts) {
      fillStack(cache, fixtures.inboxStack, counts.inbox, C.paper);
      fillStack(cache, fixtures.reviewStack, counts.review, C.folder);
      fixtures.reviewMarker.visible = counts.review > 0;
      if (typeof counts.shipped === "number") {
        fillArchiveShelf(cache, fixtures.archiveBooks, counts.shipped);
      }
    },

    setMeetingRoomVisible(visible) {
      fixtures.meeting.visible = visible;
    },

    setAmbience(ambience) {
      applyAmbience(ambience);
    },

    setHoveredTarget(target) {
      hoveredTarget = target;
      updateDeskRings();
    },

    focusTarget(key) {
      focusedKey = key;
      if (!key) {
        desiredTarget.copy(baseTarget);
        desiredZoom = 1;
      } else if (key.startsWith("desk:")) {
        const handle = key.slice(5);
        recallRoamer(handle);
        const d = findDesk(handle);
        if (d) {
          desiredTarget.set(d.group.position.x, 0.95, d.group.position.z + 0.25);
          desiredZoom = 1.56;
        }
      } else if (key === "review") {
        desiredTarget.set(layout.review.x - 0.6, 0.85, layout.review.z);
        desiredZoom = 1.45;
      } else if (key === "archive") {
        desiredTarget.set(layout.archive.x - 0.5, 1.2, layout.archive.z + 0.5);
        desiredZoom = 1.45;
      } else if (key === "meeting") {
        desiredTarget.set(layout.meeting.x + 0.4, 0.95, layout.meeting.z + 0.2);
        desiredZoom = 1.42;
      }
      updateDeskRings();
    },

    setLivingEnabled(enabled) {
      livingEnabled = enabled;
      if (!enabled) {
        for (const r of [...roamers]) recallRoamer(r.handle);
      }
    },

    sendCourier(fromKey, toKey) {
      const from = floorPoint(fromKey);
      const to = floorPoint(toKey);
      if (!from || !to || couriers.length >= 4) return;
      const sourceDesk = fromKey.startsWith("desk:") ? findDesk(fromKey.slice(5)) : undefined;
      const model = buildStandingFigure(
        cache,
        sourceDesk?.appearance ?? DEFAULT_APPEARANCE,
        textures?.softShadow ?? null,
      );
      model.folder.visible = true;
      model.root.position.copy(from);
      root.add(model.root);
      const mid = from.clone().lerp(to, 0.5);
      mid.z = Math.max(from.z, to.z) + 0.85;
      const dist = from.distanceTo(mid) + mid.distanceTo(to);
      couriers.push({
        root: model.root,
        model,
        from,
        to,
        mid,
        progress: 0,
        duration: Math.max(1.5, dist / 2.4),
      });
    },

    sendPneumaticCapsule(fromHandle, toHandle) {
      const existing = tubes.find(
        (t) => sameHandle(t.from, fromHandle) && sameHandle(t.to, toHandle),
      );
      const curve = existing?.curve ?? buildTubeCurve(fromHandle, toHandle);
      if (!curve || capsules.length >= 6) return;
      const capGroup = new THREE.Group();
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.065, 0.16, 4, 8),
        basic(cache, "#FFE08A"),
      );
      body.rotation.x = Math.PI / 2;
      capGroup.add(body);
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.072, 0.072, 0.05, 10),
        lambert(cache, C.redStamp),
      );
      band.rotation.x = Math.PI / 2;
      capGroup.add(band);
      capGroup.position.copy(curve.getPoint(0, scratchPos));
      root.add(capGroup);
      capsules.push({ root: capGroup, curve, progress: 0, duration: 0.92 });
    },

    tick(dt, timeSec) {
      let moving = false;

      // 1) Smooth camera zoom & focus interpolation
      const targetDist = currentTarget.distanceTo(desiredTarget);
      const zoomDiff = Math.abs(currentZoom - desiredZoom);
      if (targetDist > 0.004 || zoomDiff > 0.002) {
        moving = true;
        cameraMoving = true;
        const alpha = Math.min(1, dt * 7.2);
        currentTarget.lerp(desiredTarget, alpha);
        currentZoom += (desiredZoom - currentZoom) * alpha;
        updateCameraPose();
      } else {
        cameraMoving = false;
      }

      // 2) Desk characters: working typing, hover look-up, breathing
      for (const d of desks.values()) {
        const hovered =
          hoveredTarget?.kind === "desk" && sameHandle(hoveredTarget.handle, d.handle);
        const focused = focusedKey !== null && sameHandle(focusedKey, `desk:${d.handle}`);
        const desiredHeadYaw = hovered || focused ? 0.55 : d.status === "idle" ? Math.sin(timeSec * 0.45 + d.phase) * 0.18 : 0;
        d.figure.headGroup.rotation.y += (desiredHeadYaw - d.figure.headGroup.rotation.y) * Math.min(1, dt * 6);

        if (d.status === "working") {
          moving = true;
          const t = timeSec * 10 + d.phase;
          d.figure.armL.rotation.x = -0.92 + Math.sin(t) * 0.1;
          d.figure.armR.rotation.x = -0.92 + Math.sin(t + 1.6) * 0.1;
          d.figure.headGroup.position.y = 0.66 + Math.sin(timeSec * 1.6 + d.phase) * 0.01;
          d.progressBar.scale.x = 0.35 + ((timeSec * 0.55 + d.phase * 0.1) % 0.65);
        } else if (livingEnabled && !d.roaming) {
          d.figure.torso.position.y = 0.5 + Math.sin(timeSec * 1.4 + d.phase) * 0.005;
        }
      }

      // 3) News Tower pneumatic tube beads + flying capsules
      for (let ti = 0; ti < tubes.length; ti += 1) {
        const tube = tubes[ti];
        if (!tube) continue;
        if (livingEnabled || capsules.length > 0) {
          moving = true;
          tube.beads.forEach((bead, bi) => {
            const u = (timeSec * 0.28 + bi * 0.5 + ti * 0.17) % 1;
            bead.position.copy(tube.curve.getPoint(u, scratchPos));
          });
        }
      }
      for (let i = capsules.length - 1; i >= 0; i -= 1) {
        const cap = capsules[i];
        if (!cap) continue;
        moving = true;
        cap.progress = Math.min(1, cap.progress + dt / cap.duration);
        const eased = cap.progress < 0.5
          ? 2 * cap.progress * cap.progress
          : 1 - Math.pow(-2 * cap.progress + 2, 2) / 2;
        cap.curve.getPoint(eased, scratchPos);
        cap.curve.getTangent(eased, scratchTan);
        cap.root.position.copy(scratchPos);
        cap.root.quaternion.setFromUnitVectors(unitZ, scratchTan);
        if (cap.progress >= 1) {
          root.remove(cap.root);
          disposeSubtree(cap.root, cache.shared);
          capsules.splice(i, 1);
        }
      }

      // 4) Couriers carrying real deliverables / revisions
      for (let i = couriers.length - 1; i >= 0; i -= 1) {
        const c = couriers[i];
        if (!c) continue;
        moving = true;
        c.progress = Math.min(1, c.progress + dt / c.duration);
        const p = c.progress;
        scratchA.lerpVectors(c.from, c.mid, p);
        scratchB.lerpVectors(c.mid, c.to, p);
        scratchPos.lerpVectors(scratchA, scratchB, p);
        const aheadP = Math.min(1, p + 0.02);
        scratchA.lerpVectors(c.from, c.mid, aheadP);
        scratchB.lerpVectors(c.mid, c.to, aheadP);
        scratchAhead.lerpVectors(scratchA, scratchB, aheadP);
        c.root.position.set(scratchPos.x, Math.abs(Math.sin(p * Math.PI * 10)) * 0.035, scratchPos.z);
        const swing = Math.sin(p * Math.PI * 10) * 0.35;
        c.model.legL.rotation.x = swing;
        c.model.legR.rotation.x = -swing;
        const dx = scratchAhead.x - scratchPos.x;
        const dz = scratchAhead.z - scratchPos.z;
        if (Math.abs(dx) + Math.abs(dz) > 1e-4) c.root.rotation.y = Math.atan2(dx, dz);
        if (p >= 1) {
          root.remove(c.root);
          disposeSubtree(c.root, cache.shared);
          couriers.splice(i, 1);
        }
      }

      // 5) Living office ecology (idle specialists visiting espresso bar / kanban / window)
      if (livingEnabled) {
        moving = true;
        if (timeSec >= nextRoamSpawnAt && roamers.length < 2) {
          spawnRoamer();
          nextRoamSpawnAt = timeSec + 5.5;
        }
        for (let i = roamers.length - 1; i >= 0; i -= 1) {
          const r = roamers[i];
          if (!r) continue;
          r.t += dt;
          if (r.phase === "to_dest" || r.phase === "returning") {
            const p = Math.min(1, r.t / r.walkDuration);
            const start = r.phase === "to_dest" ? r.home : r.destination;
            const end = r.phase === "to_dest" ? r.destination : r.home;
            scratchA.lerpVectors(start, r.waypoint, p);
            scratchB.lerpVectors(r.waypoint, end, p);
            scratchPos.lerpVectors(scratchA, scratchB, p);
            const aheadP = Math.min(1, p + 0.02);
            scratchA.lerpVectors(start, r.waypoint, aheadP);
            scratchB.lerpVectors(r.waypoint, end, aheadP);
            scratchAhead.lerpVectors(scratchA, scratchB, aheadP);
            r.model.root.position.set(scratchPos.x, Math.abs(Math.sin(timeSec * 8)) * 0.028, scratchPos.z);
            const swing = Math.sin(timeSec * 8) * 0.32;
            r.model.legL.rotation.x = swing;
            r.model.legR.rotation.x = -swing;
            r.model.armL.rotation.x = -swing * 0.6;
            r.model.armR.rotation.x = r.model.cup.visible ? -0.75 : swing * 0.6;
            const dx = scratchAhead.x - scratchPos.x;
            const dz = scratchAhead.z - scratchPos.z;
            if (Math.abs(dx) + Math.abs(dz) > 1e-4) {
              r.model.root.rotation.y = Math.atan2(dx, dz);
            }
            if (p >= 1) {
              if (r.phase === "to_dest") {
                r.phase = "linger";
                r.t = 0;
                r.model.legL.rotation.x = 0;
                r.model.legR.rotation.x = 0;
                if (r.destKind === "coffee") {
                  r.model.cup.visible = true;
                  r.model.root.rotation.y = -Math.PI / 2;
                } else if (r.destKind === "kanban") {
                  r.model.root.rotation.y = -Math.PI / 2;
                } else {
                  r.model.root.rotation.y = Math.PI;
                }
              } else {
                recallRoamer(r.handle);
              }
            }
          } else {
            // Linger peacefully (sip coffee / inspect kanban / view city)
            r.model.root.position.y = Math.sin(timeSec * 2 + i) * 0.008;
            if (r.t >= r.lingerDuration) {
              r.phase = "returning";
              r.t = 0;
            }
          }
        }
        // Gentle espresso bar steam rise
        fixtures.coffeeSteam.forEach((puff, idx) => {
          const cycle = (timeSec * 0.55 + idx * 0.5) % 1;
          puff.position.y = 1.42 + cycle * 0.38;
          const s = 0.65 + cycle * 0.7;
          puff.scale.set(s, s, s);
          const m = puff.material;
          if (m instanceof THREE.MeshBasicMaterial) {
            m.opacity = (1 - cycle) * 0.32;
          }
        });
      }

      // 6) Review desk marker
      if (fixtures.reviewMarker.visible) {
        moving = true;
        fixtures.reviewMarker.rotation.y = timeSec * 1.5;
        fixtures.reviewMarker.position.y = 1.48 + Math.sin(timeSec * 2.4) * 0.05;
      }

      return moving;
    },

    isAnimating() {
      if (
        livingEnabled ||
        cameraMoving ||
        couriers.length > 0 ||
        capsules.length > 0 ||
        fixtures.reviewMarker.visible
      ) {
        return true;
      }
      for (const d of desks.values()) if (d.status === "working") return true;
      return false;
    },

    isCameraMoving() {
      return cameraMoving;
    },

    fit(viewW, viewH) {
      lastViewW = Math.max(1, viewW);
      lastViewH = Math.max(1, viewH);
      const aspect = Math.max(0.2, lastViewW / lastViewH);
      // Compute fit at base camera pose so zoom stays centered cleanly
      const savedTarget = currentTarget.clone();
      const savedZoom = currentZoom;
      currentTarget.copy(baseTarget);
      currentZoom = 1;
      updateCameraPose();

      let maxX = 0;
      let maxY = 0;
      const hx = FLOOR_W / 2 + 0.25;
      const hz = FLOOR_D / 2 + 0.25;
      const framePts: readonly (readonly [number, number, number])[] = [
        [-hx, -0.45, -hz], [hx, -0.45, -hz], [-hx, -0.45, hz], [hx, -0.45, hz],
        [-hx, 0, -hz], [hx, 0, -hz], [-hx, 0, hz], [hx, 0, hz],
        [-hx, WALL_H, -hz], [hx, WALL_H, -hz], [-hx, WALL_H, hz],
      ];
      for (const [x, y, z] of framePts) {
        tmp.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
        maxX = Math.max(maxX, Math.abs(tmp.x));
        maxY = Math.max(maxY, Math.abs(tmp.y));
      }
      const halfH = Math.max(maxY, maxX / aspect) * 0.94;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.left = -halfH * aspect;
      camera.right = halfH * aspect;

      currentTarget.copy(savedTarget);
      currentZoom = savedZoom;
      updateCameraPose();
    },

    pick(ndcX, ndcY) {
      scratchNdc.set(ndcX, ndcY);
      raycaster.setFromCamera(scratchNdc, camera);
      const targets: THREE.Object3D[] = [];
      for (const d of desks.values()) targets.push(d.hit);
      for (const h of fixtures.hits) {
        if (h.userData.kind === "meeting" && !fixtures.meeting.visible) continue;
        targets.push(h);
      }
      scene.updateMatrixWorld(true);
      const hit = raycaster.intersectObjects(targets, false)[0];
      if (!hit) return null;
      const ud = hit.object.userData as { kind?: string; handle?: string };
      if (ud.kind === "desk" && typeof ud.handle === "string") return { kind: "desk", handle: ud.handle };
      if (ud.kind === "inbox" || ud.kind === "review" || ud.kind === "archive" || ud.kind === "meeting") {
        return { kind: ud.kind };
      }
      return null;
    },

    anchors(viewW, viewH) {
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      const out = new Map<string, { readonly x: number; readonly y: number }>();
      const keys = ["inbox", "review", "archive", "meeting"];
      for (const h of deskOrder) keys.push(`desk:${h}`, `deskfoot:${h}`);
      for (const key of keys) {
        const p = anchorPoint(key, tmp);
        if (!p) continue;
        p.project(camera);
        out.set(key, {
          x: Math.round((p.x * 0.5 + 0.5) * viewW),
          y: Math.round((-p.y * 0.5 + 0.5) * viewH),
        });
      }
      return out;
    },

    dispose() {
      disposeSubtree(scene, cache.shared);
      for (const m of cache.shared) m.dispose();
      cache.shared.clear();
      cache.map.clear();
      roamers.length = 0;
      couriers.length = 0;
      capsules.length = 0;
      tubes.length = 0;
      desks.clear();
      room.lampMats.length = 0;
      room.sunMats.length = 0;
    },
  };

  return world;
}
