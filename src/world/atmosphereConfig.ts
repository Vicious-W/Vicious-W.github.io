// Atmospheric layer configuration and URL preset definitions for Star System A Gas Giant.
// World units: 1.0 = 1 kilometer. Y = altitude above inter-deck datum.

import { Vec3 } from '../core/math';

export interface LayerPreset {
  name: string;
  label: string;
  pos: Vec3;
  yaw: number;      // Craft heading in radians (0 = -Z)
  pitch: number;    // Initial view pitch in radians
  throttle: number; // Initial throttle [0..1]
  autoNav: boolean;
}

export const PLANET_RADIUS_KM = 620.0;

// Landmark storm & vortex world coordinates (km).
export const LANDMARKS = {
  // Colossal supercell storm front directly ahead from start.
  supercellCenter: [0.0, 8.2, -32.0] as Vec3,
  // First mysterious signal source deep inside Layer 1 storm canyon.
  signal1Pos: [4.5, 6.4, -56.0] as Vec3,
  // Massive cyclonic vortex bridging Layer 1 ceiling and Layer 2 cloud ocean.
  vortexCenter: [18.0, 2.5, -86.0] as Vec3,
  // Deeper Layer 2 / Layer 3 abyssal signal anchor.
  signal2Pos: [-12.0, -3.2, -118.0] as Vec3,
};

export const PRESETS: Record<string, LayerPreset> = {
  // Default start: Layer 0 outer starry rim overlooking the colossal ringed gas giant.
  orbit: {
    name: 'orbit',
    label: 'Layer 0 · Outer Rim',
    pos: [0.0, 15.8, 18.0],
    yaw: 0.0,
    pitch: -0.22,
    throttle: 0.42,
    autoNav: true,
  },
  // Descending right toward the towering 20km cumulonimbus anvil wall.
  approach: {
    name: 'approach',
    label: 'Layer 0→1 · Storm Wall Approach',
    pos: [1.2, 11.4, -10.0],
    yaw: -0.05,
    pitch: -0.14,
    throttle: 0.55,
    autoNav: true,
  },
  // Deep inside Layer 1 ammonia-ice supercell storm canyon.
  storm: {
    name: 'storm',
    label: 'Layer 1 · Supercell Storm Core',
    pos: [3.2, 7.6, -42.0],
    yaw: -0.08,
    pitch: 0.02,
    throttle: 0.52,
    autoNav: true,
  },
  // Layer 2: Beneath the upper storm ceiling, staring right across the inter-deck void at the giant rotating mega-vortex!
  void: {
    name: 'void',
    label: 'Layer 2 · Inter-Deck Cloud Ocean',
    pos: [5.0, 2.8, -64.0],
    yaw: 0.48,
    pitch: -0.04,
    throttle: 0.42,
    autoNav: true,
  },
  // Layer 3: Deep abyssal pressure depths lit from below by alien cyan/indigo discharges.
  abyss: {
    name: 'abyss',
    label: 'Layer 3 · Deep Abyss',
    pos: [-6.0, -2.6, -102.0],
    yaw: 0.14,
    pitch: -0.08,
    throttle: 0.4,
    autoNav: true,
  },
};

export function getLayerName(altKm: number): string {
  if (altKm >= 11.8) return 'Layer 0 · Exosphere Rim';
  if (altKm >= 4.5) return 'Layer 1 · Ammonia Supercell Deck';
  if (altKm >= 0.4) return 'Layer 2 · Inter-Deck Cloud Ocean';
  return 'Layer 3 · Abyssal Pressure Depths';
}

// Compute approximate local atmospheric density [0..1] on CPU for flight turbulence,
// near-field mist advection, and lighting reactivity.
export function estimateCloudDensityCPU(pos: Vec3, time: number): number {
  const alt = pos[1];
  // Cirrus veil around 12 km
  const cirrus = Math.exp(-Math.pow((alt - 12.1) / 0.8, 2)) * 0.25;
  // Main Layer 1 supercell deck [4.6 .. 11.2 km]
  let deck1 = 0;
  if (alt > 4.2 && alt < 11.5) {
    const t = (alt - 4.4) / 6.8;
    const prof = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI);
    const wave =
      0.5 +
      0.28 * Math.sin(pos[0] * 0.09 + time * 0.02) * Math.cos(pos[2] * 0.075 - time * 0.015) +
      0.22 * Math.sin((pos[0] + pos[2]) * 0.16 + alt * 0.35);
    deck1 = Math.max(0, Math.min(1, prof * (wave + 0.18)));
  }
  // Vortex column density in Layer 2 void
  const dx = pos[0] - LANDMARKS.vortexCenter[0];
  const dz = pos[2] - LANDMARKS.vortexCenter[2];
  const rVortex = Math.hypot(dx, dz);
  const vortex = alt > -3.0 && alt < 5.5 ? Math.exp(-Math.pow((rVortex - 5.5) / 5.5, 2)) * 0.55 : 0;

  // Layer 2/3 lower ocean (< 0.8 km)
  let lower = 0;
  if (alt < 0.8) {
    lower = Math.min(1, (0.8 - alt) * 0.45) * (0.55 + 0.35 * Math.sin(pos[0] * 0.07 + pos[2] * 0.06));
  }

  return Math.min(1, Math.max(cirrus, deck1, vortex, lower));
}
