// True Jupiter-scale atmospheric configuration for Star System A's colossal gas giant.
// World units: 1.0 = 1 kilometer. Planet center sits at (0, -PLANET_RADIUS_KM, 0).
// Atmospheric depth spans +108 km (exosphere cirrus) down to -130 km (crushing abyss) = 238 km vertical scale!

import { Vec3 } from '../core/math';

export interface LayerPreset {
  name: string;
  label: string;
  pos: Vec3;
  yaw: number;      // Craft heading (0 = -Z)
  pitch: number;    // Initial gaze pitch (radians)
  throttle: number; // Initial throttle [0..1]
  autoNav: boolean;
}

export const PLANET_RADIUS_KM = 6000.0;
export const PLANET_CENTER: Vec3 = [0.0, -PLANET_RADIUS_KM, 0.0];

// Planetary spin axis & equatorial ring plane normal (normalized).
// Sleek 26-deg dramatic Saturnian ring ellipse from deep space AND sweeping overhead arch at entry!
const RX = 0.28;
const RY = 0.24;
const RZ = 0.929;
const RL = Math.hypot(RX, RY, RZ);
export const PLANET_RING_NORMAL: Vec3 = [RX / RL, RY / RL, RZ / RL];

// Exact cancellation-free spherical altitude (km above datum PLANET_RADIUS_KM) from 0.001m to 50,000km!
export function getSphericalAltKm(p: Vec3): number {
  const dx = p[0];
  const dy = p[1] + PLANET_RADIUS_KM;
  const dz = p[2];
  const distToCenter = Math.hypot(dx, dy, dz);
  const dotP = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  return (dotP + 2.0 * PLANET_RADIUS_KM * p[1]) / (distToCenter + PLANET_RADIUS_KM);
}

// Landmark Jovian storm & cyclone coordinates (km).
export const LANDMARKS = {
  // Colossal 180km-wide supercell massif & canyon corridor ahead of entry
  supercellCenter: [0.0, 66.0, -95.0] as Vec3,
  // First mysterious signal source deep inside Layer 1 storm canyon
  signal1Pos: [18.0, 52.0, -165.0] as Vec3,
  // Colossal 110km-wide Jovian rotating mega-cyclone bridging Layer 1 (+38km) down to Layer 2 (-30km)!
  vortexCenter: [72.0, 4.0, -295.0] as Vec3,
  // Deep Layer 3 abyssal signal anchor
  signal2Pos: [-45.0, -56.0, -420.0] as Vec3,
};

export const PRESETS: Record<string, LayerPreset> = {
  // Default opening: Deep space 8,650 km out — ENTIRE brooding dark ringed gas giant framed cleanly in stars!
  deep: {
    name: 'deep',
    label: 'Layer 0 · Deep Space Approach',
    pos: [0.0, 8100.0, 3600.0],
    yaw: 0.0,
    pitch: -1.30, // Cleanly frames the entire planet sphere + sweeping rings in pitch-black starry void
    throttle: 0.58,
    autoNav: true,
  },
  // Peak megalophobia approach: 1,450 km out — planet now spans >125 deg, swallowing the universe!
  loom: {
    name: 'loom',
    label: 'Layer 0 · Planetary Loom',
    pos: [0.0, 1380.0, 680.0],
    yaw: 0.0,
    pitch: -0.78,
    throttle: 0.52,
    autoNav: true,
  },
  // Upper stratospheric entry: 150 km above datum, skimming glowing limb & rings over 400km storm sea!
  entry: {
    name: 'entry',
    label: 'Layer 0→1 · Atmospheric Entry',
    pos: [0.0, 142.0, 120.0],
    yaw: 0.0,
    pitch: -0.24,
    throttle: 0.50,
    autoNav: true,
  },
  // Deep inside Layer 1 Ammonia Supercell Deck (+34 .. +94 km, 60km thick!)
  storm: {
    name: 'storm',
    label: 'Layer 1 · Jovian Ammonia Supercell',
    pos: [8.0, 62.0, -110.0],
    yaw: -0.06,
    pitch: -0.02,
    throttle: 0.48,
    autoNav: true,
  },
  // Layer 2: Great 64km-tall Inter-Deck Chasm facing the 110km-wide rotating Jovian Mega-Cyclone!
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
    label: 'Layer 3 · Deep Pressure Abyss',
    pos: [-22.0, -48.0, -340.0],
    yaw: 0.14,
    pitch: -0.07,
    throttle: 0.42,
    autoNav: true,
  },
};

// Backwards-compatible aliases for convenient URL testing
export function resolvePreset(name: string): LayerPreset | undefined {
  const key = name.toLowerCase();
  if (PRESETS[key]) return PRESETS[key];
  if (key === 'orbit') return PRESETS.deep;
  if (key === 'approach') return PRESETS.entry;
  if (key === 'void') return PRESETS.chasm;
  return undefined;
}

export function getLayerName(altKm: number): string {
  if (altKm >= 400.0) return 'Layer 0 · Deep Space Approach';
  if (altKm >= 96.0) return 'Layer 0 · Exosphere & Entry Limb';
  if (altKm >= 34.0) return 'Layer 1 · Ammonia Supercell Deck';
  if (altKm >= -28.0) return 'Layer 2 · Great Inter-Deck Chasm';
  return 'Layer 3 · Abyssal Pressure Depths';
}

// Approximate local cloud density [0..1] on CPU for turbulence & near-field mist advection.
export function estimateCloudDensityCPU(pos: Vec3, time: number): number {
  const alt = getSphericalAltKm(pos);
  if (alt > 106.0) return 0;

  // High cirrus veil (+90..+106 km)
  const cirrus = Math.exp(-Math.pow((alt - 97.0) / 5.5, 2)) * 0.22;

  // Layer 1 Ammonia Supercell Deck (+34..+94 km)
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

  // Mid-chasm drifting shelves & 110km mega-cyclone wall (-28..+36 km)
  const dx = pos[0] - LANDMARKS.vortexCenter[0];
  const dz = pos[2] - LANDMARKS.vortexCenter[2];
  const rVortex = Math.hypot(dx, dz);
  const vortex = alt > -32.0 && alt < 38.0 ? Math.exp(-Math.pow((rVortex - 32.0) / 22.0, 2)) * 0.58 : 0;

  // Layer 3 deep ocean & abyss (< -26 km)
  let lower = 0;
  if (alt < -24.0) {
    lower = Math.min(1, (-24.0 - alt) * 0.05) * (0.5 + 0.35 * Math.sin(pos[0] * 0.015 + pos[2] * 0.014));
  }

  return Math.min(1, Math.max(cirrus, deck1, vortex, lower));
}
