// Real Jupiter-scale planetary configuration for Star System A's colossal gas giant!
// World units: 1.0 = 1 kilometer.
// True Jupiter mean radius: R = 70,000 km (Jupiter actual: 69,911 km).
// Planet center sits at (0, -70000, 0). Atmospheric interior spans +108 km down to -130 km (238 km depth).

import { Vec3 } from '../core/math';
import { ExplorationEventId, JovianLayerId } from './shipState';

export interface LayerPreset {
  name: string;
  label: string;
  pos: Vec3;
  yaw: number;      // Craft heading (0 = -Z)
  pitch: number;    // Initial gaze pitch (radians)
  throttle: number; // Initial throttle [0..1]
  autoNav: boolean;
}

export const PLANET_RADIUS_KM = 70000.0;
export const PLANET_CLOUD_TOP_R = PLANET_RADIUS_KM + 90.0;
export const PLANET_ATMO_OUTER_R = PLANET_RADIUS_KM + 1650.0;
export const PLANET_CENTER: Vec3 = [0.0, -PLANET_RADIUS_KM, 0.0];

// Planetary spin axis & equatorial ring plane normal (normalized).
// Sleek Saturnian/Jovian tilt visible as a grand ellipse from 230,000 km AND arching overhead on entry!
const RX = 0.28;
const RY = 0.24;
const RZ = 0.929;
const RL = Math.hypot(RX, RY, RZ);
export const PLANET_RING_NORMAL: Vec3 = [RX / RL, RY / RL, RZ / RL];

// Exact IEEE-754 float64 spherical altitude & ray-sphere constant helpers (zero precision loss at 70,000 km!).
export function getSphericalAltKm(p: Vec3): number {
  const dx = p[0];
  const dy = p[1] + PLANET_RADIUS_KM;
  const dz = p[2];
  const distToCenter = Math.hypot(dx, dy, dz);
  return distToCenter - PLANET_RADIUS_KM;
}

export function getPlanetRelInfo(p: Vec3): {
  oc: Vec3;
  distToCenter: number;
  altKm: number;
  cCloudTop: number;
  cAtmoOuter: number;
  cVolCeiling: number;
} {
  const dx = p[0];
  const dy = p[1] + PLANET_RADIUS_KM;
  const dz = p[2];
  const dist = Math.hypot(dx, dy, dz);
  const altKm = dist - PLANET_RADIUS_KM;
  // Exact float64 (dist - R) * (dist + R) eliminates float32 catastrophic cancellation!
  const cCloudTop = (dist - PLANET_CLOUD_TOP_R) * (dist + PLANET_CLOUD_TOP_R);
  const cAtmoOuter = (dist - PLANET_ATMO_OUTER_R) * (dist + PLANET_ATMO_OUTER_R);
  const volCeilR = PLANET_RADIUS_KM + 108.0;
  const cVolCeiling = (dist - volCeilR) * (dist + volCeilR);
  return {
    oc: [dx, dy, dz],
    distToCenter: dist,
    altKm,
    cCloudTop,
    cAtmoOuter,
    cVolCeiling,
  };
}

// Diverse landmark Jovian storm systems & M4/M5 narrative anchors inside the dive region (km).
export const LANDMARKS = {
  // Colossal 210km-wide ammonia/rust supercell massif & winding canyon ahead of entry
  supercellCenter: [0.0, 66.0, -95.0] as Vec3,
  // Fast tight secondary ammonia whirlwind spinning swiftly off the port canyon flank!
  fastVortexCenter: [-52.0, 48.0, -135.0] as Vec3,
  // M4 Signal #1: Li Jun's frosted Pod-02 relay canister tumbling inside Layer 1 storm canyon
  signal1Pos: [18.0, 52.0, -165.0] as Vec3,
  // Colossal 115km-wide slow-rotating rusty-indigo Jovian Mega-Cyclone bridging Layer 1 -> Layer 2!
  vortexCenter: [76.0, 4.0, -295.0] as Vec3,
  // M5 Colossal Matte-Obsidian Cigar Monolith hovering dead motionless inside the Mega-Cyclone eye
  cigarMonolithPos: [74.0, 6.0, -292.0] as Vec3,
  // Counter-rotating distant dark-violet twin storm wall across the western chasm horizon
  twinStormCenter: [-105.0, -4.0, -270.0] as Vec3,
  // M5 Signal #2: Li Jun's intact empty spherical Pod-02 hovering silently in a Layer 2/3 calm wind-gap
  emptyPodPos: [-14.0, -18.0, -298.0] as Vec3,
  // Alias for Signal #2 anchor
  signal2Pos: [-14.0, -18.0, -298.0] as Vec3,
  // M5 Signal #3: Ultimate Deep Abyssal Origin inside an impossible Anomalous Calm Pocket (-43,500 km, Metallic H)
  abyssOriginPos: [-45.0, -43500.0, -440.0] as Vec3,
};

export const PRESETS: Record<string, LayerPreset> = {
  // Default opening: 230,600 km out in silent starry deep space!
  // Real 70,000 km Jupiter + full ring ellipse sits majestically framed with deep space on all 4 sides (~27 deg disc),
  // then swells relentlessly over ~85s until it swallows the entire universe!
  deep: {
    name: 'deep',
    label: 'Layer 0 · Deep Space Approach',
    pos: [0.0, 215000.0, 96000.0],
    yaw: 0.0,
    pitch: -1.25, // Cleanly frames the entire 70,000 km ringed giant centered in deep starry void
    throttle: 0.62,
    autoNav: true,
  },
  // Mid-approach: 26,000 km out — planet now spans ~94 deg, Great Crimson Storm, Pearl Ovals & bands fill the sky!
  loom: {
    name: 'loom',
    label: 'Layer 0 · Planetary Loom',
    pos: [0.0, 25500.0, 11800.0],
    yaw: 0.0,
    pitch: -1.10,
    throttle: 0.56,
    autoNav: true,
  },
  // Low orbital skim: 3,100 km out — horizon spans 146 deg edge-to-edge, colossal swirling storm belts directly below!
  horizon: {
    name: 'horizon',
    label: 'Layer 0 · Orbital Skim',
    pos: [0.0, 3050.0, 1450.0],
    yaw: 0.0,
    pitch: -0.72,
    throttle: 0.52,
    autoNav: true,
  },
  // Upper stratospheric entry: 150 km above datum, piercing glowing night limb into 440km volumetric storm ocean!
  entry: {
    name: 'entry',
    label: 'Layer 0→1 · Atmospheric Entry',
    pos: [0.0, 152.0, 130.0],
    yaw: 0.0,
    pitch: -0.24,
    throttle: 0.50,
    autoNav: true,
  },
  // Deep inside Layer 1 Ammonia/Rust Supercell Deck (+34 .. +94 km, 60km thick!)
  storm: {
    name: 'storm',
    label: 'Layer 1 · Jovian Supercell Belt',
    pos: [8.0, 62.0, -110.0],
    yaw: -0.06,
    pitch: -0.02,
    throttle: 0.48,
    autoNav: true,
  },
  // Layer 2: Great 64km-tall Inter-Deck Chasm facing the 115km Jovian Mega-Cyclone & counter-rotating twin storms!
  chasm: {
    name: 'chasm',
    label: 'Layer 2 · Great Inter-Deck Chasm',
    pos: [8.0, 10.0, -185.0],
    yaw: 0.48,
    pitch: -0.05,
    throttle: 0.45,
    autoNav: true,
  },
  // Layer 3: Crushing Deep Water-Storm & High-Pressure Abyss (-130 .. -30 km)
  abyss: {
    name: 'abyss',
    label: 'Layer 3 · Deep Water-Storm Abyss',
    pos: [-22.0, -48.0, -340.0],
    yaw: 0.14,
    pitch: -0.07,
    throttle: 0.42,
    autoNav: true,
  },
  // Deep Metallic Hydrogen Transition & Pressure Warning Zone (~46,500 km deep -> ~2.25 Mbar crimson shield warning!)
  pressure: {
    name: 'pressure',
    label: 'Layer 4 · Pressure Warning Zone',
    pos: [-40.0, -46500.0, -420.0],
    yaw: 0.10,
    pitch: -0.06,
    throttle: 0.12,
    autoNav: false,
  },
  // Core Boundary Critical Crush Zone (~56,500 km deep -> ~3.7 Mbar -> shatters & implodes in ~5.5s!)
  core: {
    name: 'core',
    label: 'Layer 4 · Core Boundary (Critical)',
    pos: [-45.0, -56500.0, -450.0],
    yaw: 0.08,
    pitch: -0.10,
    throttle: 0.08,
    autoNav: false,
  },
};

export function resolvePreset(name: string): LayerPreset | undefined {
  const key = name.toLowerCase();
  if (PRESETS[key]) return PRESETS[key];
  if (key === 'orbit') return PRESETS.deep;
  if (key === 'approach') return PRESETS.entry;
  if (key === 'void') return PRESETS.chasm;
  return undefined;
}

// M4 + M5 Direct QA & Showcase Presets (?event=orb|beacon|leviathan|cigar|triangle|pod|blackout|origin)
export const EVENT_PRESETS: Record<ExplorationEventId, LayerPreset> = {
  // M4: Zero-Echo Luminous Sphere pacing ~38m outside forward-right glass dome in Layer 1 supercell -> vertical plunge
  orb: {
    name: 'event_orb',
    label: 'M4 · Zero-Echo Luminous Sphere',
    pos: [10.0, 64.0, -120.0],
    yaw: -0.08,
    pitch: -0.02,
    throttle: 0.42,
    autoNav: true,
  },
  // M4: Signal #1 — Li Jun's frosted Pod-02 relay canister hovering ~50m directly ahead in storm canyon
  beacon: {
    name: 'event_beacon',
    label: 'M4 · Signal #1 (Li Jun Relay)',
    pos: [18.0, 52.008, -164.948],
    yaw: 0.0,
    pitch: -0.10,
    throttle: 0.0,
    autoNav: false,
  },
  // M5: Colossal Atmospheric Leviathan silhouette drifting ~32 km ahead across Layer 2/3 chasm fog
  leviathan: {
    name: 'event_leviathan',
    label: 'M5 · Atmospheric Leviathan',
    pos: [0.0, 4.0, -210.0],
    yaw: -0.16,
    pitch: -0.08,
    throttle: 0.08,
    autoNav: false,
  },
  // M5: Immense 2.4 km Matte-Obsidian Cigar Monolith motionless in Layer 2 Mega-Cyclone eye
  cigar: {
    name: 'event_cigar',
    label: 'M5 · Cyclone Cigar Monolith',
    pos: [71.0, 6.3, -288.6],
    yaw: 0.72,
    pitch: -0.05,
    throttle: 0.0,
    autoNav: false,
  },
  // M5: Silent Matte-Black Equilateral Triangle UAP gliding effortlessly past Layer 2/3 clouds
  triangle: {
    name: 'event_triangle',
    label: 'M5 · Matte-Black UAP Triangle',
    pos: [-28.0, -10.0, -252.0],
    yaw: 0.14,
    pitch: -0.02,
    throttle: 0.05,
    autoNav: false,
  },
  // M5: Signal #2 — Li Jun's intact empty identical Pod-02 hovering ~15m ahead in serene wind gap
  pod: {
    name: 'event_pod',
    label: 'M5 · Signal #2 (Empty Pod-02)',
    pos: [-14.0, -17.997, -297.985],
    yaw: 0.0,
    pitch: -0.12,
    throttle: 0.0,
    autoNav: false,
  },
  // M5: Direct Lightning Strike -> Gravity Core Blackout -> 2.53g Uncompensated Free-Fall -> Core Reboot
  blackout: {
    name: 'event_blackout',
    label: 'M5 · Lightning Core Blackout',
    pos: [-22.0, -52.0, -345.0],
    yaw: 0.10,
    pitch: -0.06,
    throttle: 0.36,
    autoNav: true,
  },
  // M5: Signal #3 — Ultimate Deep Abyssal Origin + Silent UAP Escort Formation inside -43,500 km Calm Pocket!
  origin: {
    name: 'event_origin',
    label: 'M5 · Abyssal Signal Origin',
    pos: [-45.0, -43499.65, -436.6],
    yaw: 0.0,
    pitch: -0.06,
    throttle: 0.0,
    autoNav: false,
  },
};

export function resolveEventPreset(name: string): { id: ExplorationEventId; preset: LayerPreset } | undefined {
  const key = name.toLowerCase();
  if (key in EVENT_PRESETS) {
    const id = key as ExplorationEventId;
    return { id, preset: EVENT_PRESETS[id] };
  }
  if (key === 'uap') return { id: 'orb', preset: EVENT_PRESETS.orb };
  if (key === 'relay') return { id: 'beacon', preset: EVENT_PRESETS.beacon };
  if (key === 'emptypod' || key === 'pod02') return { id: 'pod', preset: EVENT_PRESETS.pod };
  if (key === 'source' || key === 'abyss_origin') return { id: 'origin', preset: EVENT_PRESETS.origin };
  return undefined;
}

export function getJovianLayerId(altKm: number): JovianLayerId {
  if (altKm >= 96.0) return 'exosphere';
  if (altKm >= 34.0) return 'ammonia';
  if (altKm >= -28.0) return 'nh4sh';
  if (altKm >= -140.0) return 'water';
  if (altKm >= -12000.0) return 'supercritical';
  if (altKm >= -48000.0) return 'metallic';
  return 'core_edge';
}

export function getLayerName(altKm: number): string {
  if (altKm >= 4000.0) return 'Layer 0 · Deep Space Approach';
  if (altKm >= 300.0) return 'Layer 0 · Low Orbital Descent';
  if (altKm >= 96.0) return 'Layer 0 · Exosphere & Entry Limb';
  if (altKm >= 34.0) return 'Layer 1 · Ammonia-Ice Supercell Deck';
  if (altKm >= -28.0) return 'Layer 2 · NH4SH Inter-Deck Chasm';
  if (altKm >= -140.0) return 'Layer 3 · Deep Water-Storm Abyss';
  if (altKm >= -12000.0) return 'Layer 4 · Supercritical Hydrogen Ocean';
  if (altKm >= -48000.0) return 'Layer 4 · Metallic Hydrogen Dynamo';
  return 'Layer 4 · Planetary Core Boundary';
}

export function estimateCloudDensityCPU(pos: Vec3, time: number): number {
  const alt = getSphericalAltKm(pos);
  if (alt > 106.0) return 0;

  const cirrus = Math.exp(-Math.pow((alt - 97.0) / 5.5, 2)) * 0.22;

  let deck1 = 0;
  if (alt > 32.0 && alt < 95.0) {
    const t = (alt - 33.0) / 61.0;
    const prof = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI);
    const wave =
      0.5 +
      0.28 * Math.sin(pos[0] * 0.018 + time * 0.012) * Math.cos(pos[2] * 0.016 - time * 0.01) +
      0.22 * Math.sin((pos[0] + pos[2]) * 0.032 + alt * 0.06);
    deck1 = Math.max(0, Math.min(1, prof * (wave + 0.16)));
  }

  const dx = pos[0] - LANDMARKS.vortexCenter[0];
  const dz = pos[2] - LANDMARKS.vortexCenter[2];
  const rVortex = Math.hypot(dx, dz);
  const vortex = alt > -32.0 && alt < 38.0 ? Math.exp(-Math.pow((rVortex - 32.0) / 22.0, 2)) * 0.58 : 0;

  let lower = 0;
  if (alt < -24.0) {
    lower = Math.min(1, (-24.0 - alt) * 0.05) * (0.5 + 0.35 * Math.sin(pos[0] * 0.015 + pos[2] * 0.014));
  }

  return Math.min(1, Math.max(cirrus, deck1, vortex, lower));
}
