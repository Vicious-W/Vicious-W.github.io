// Theoretical Jovian interior pressure/temperature state machine & Active Gravity Pressure Shield.
// Models continuous depth physics from +250,000 km deep-space vacuum down through ammonia,
// NH4SH, deep water-ice storms (passing Galileo's 22.7 bar mark at -65 km), supercritical
// fluid hydrogen, liquid metallic hydrogen, and the planetary core crush boundary.

import { clamp, damp, lerp, smoothstep } from '../core/math';
import { PressureTelemetry } from './shipState';

export const PRESSURE_WARNING_ALT_KM = -41000.0;
export const PRESSURE_WARNING_BAR = 1_800_000.0; // 1.8 Mbar shield nominal ceiling
export const PRESSURE_CRUSH_ALT_KM = -53000.0;
export const SHIELD_CRUSH_LOAD = 1.42;

// Ambient pressure at -53,000 km under the theoretical curve (exact match to core-boundary polynomial).
const CRUSH_REF_PRESSURE_BAR = 2_400_000.0 + 1_150_000.0 * (5.0 / 12.0) + 1_050_000.0 * (25.0 / 144.0);
// Exact convex exponent aligning 1.80 Mbar nominal gravity-shield ceiling with -41,000 km.
const METALLIC_PRESSURE_EXP =
  Math.log((PRESSURE_WARNING_BAR - 450000.0) / (2_400_000.0 - 450000.0)) /
  Math.log((41000.0 - 12000.0) / (48000.0 - 12000.0));

export interface JovianAmbientState {
  pressureBar: number;
  temperatureK: number;
}

/**
 * Computes continuous theoretical Jovian pressure (bar) and temperature (K)
 * across the entire radial span from deep space (+250,000 km) to the core edge (< -48,000 km).
 */
export function computeJovianAmbient(altKm: number): JovianAmbientState {
  // Clamp extreme coordinates safely inside the planetary radius (R = 70,000 km).
  const a = clamp(altKm, -69500.0, 400000.0);

  // 1. Exosphere & Deep Space (> +96 km): vacuum down to 0.3 bar, ~110..120 K.
  if (a > 96.0) {
    if (a >= 1650.0) {
      return { pressureBar: 0.0, temperatureK: 110.0 };
    }
    const vacuumCut = smoothstep(1650.0, 420.0, a);
    const pressureBar = 0.3 * Math.exp(-(a - 96.0) / 28.0) * vacuumCut;
    const temperatureK = lerp(120.0, 110.0, smoothstep(96.0, 175.0, a));
    return { pressureBar, temperatureK };
  }

  // 2. Ammonia-Ice Supercells (+34 .. +96 km): 0.3 .. 2.2 bar, 120 .. 180 K.
  if (a >= 34.0) {
    const t = (96.0 - a) / (96.0 - 34.0);
    const pressureBar = 0.3 * Math.pow(2.2 / 0.3, t);
    const temperatureK = lerp(120.0, 180.0, t);
    return { pressureBar, temperatureK };
  }

  // 3. NH4SH Inter-Deck Chasm (-28 .. +34 km): 2.2 .. 8.5 bar, 180 .. 260 K.
  if (a >= -28.0) {
    const t = (34.0 - a) / (34.0 - -28.0);
    const pressureBar = 2.2 * Math.pow(8.5 / 2.2, t);
    const temperatureK = lerp(180.0, 260.0, t);
    return { pressureBar, temperatureK };
  }

  // 4. Deep Water-Ice Storms (-140 .. -28 km): 8.5 .. 65 bar, 260 .. 420 K.
  // Passes Galileo probe's historic 22.7 bar loss-of-signal mark right at -65 km.
  if (a >= -65.0) {
    const t = (-28.0 - a) / (-28.0 - -65.0);
    const pressureBar = 8.5 * Math.pow(22.7 / 8.5, t);
    const temperatureK = lerp(260.0, 328.0, t);
    return { pressureBar, temperatureK };
  }
  if (a >= -140.0) {
    const t = (-65.0 - a) / (-65.0 - -140.0);
    const pressureBar = 22.7 * Math.pow(65.0 / 22.7, t);
    const temperatureK = lerp(328.0, 420.0, t);
    return { pressureBar, temperatureK };
  }

  // 5. Supercritical Fluid Hydrogen Ocean (-12,000 .. -140 km): 65 bar -> 450,000 bar (0.45 Mbar), 420 K -> 4,200 K.
  // Log-depth polytropic progression keeps intermediate depths (e.g. -1,000 km -> ~3.2 kbar) physically grounded.
  if (a >= -12000.0) {
    const depth = -a;
    const u = Math.log(depth / 140.0) / Math.log(12000.0 / 140.0);
    const pressureBar = 65.0 * Math.pow(450000.0 / 65.0, u);
    const temperatureK = 420.0 * Math.pow(4200.0 / 420.0, u);
    return { pressureBar, temperatureK };
  }

  // 6. Liquid Metallic Hydrogen Transition (-48,000 .. -12,000 km): 0.45 Mbar -> 2.4 Mbar, 4,200 K -> 10,500 K.
  // Convex exponent aligns the 1.80 Mbar nominal gravity-shield ceiling cleanly with -41,000 km.
  if (a >= -48000.0) {
    const t = (-12000.0 - a) / (48000.0 - 12000.0);
    const pressureBar = 450000.0 + (2400000.0 - 450000.0) * Math.pow(t, METALLIC_PRESSURE_EXP);
    const temperatureK = lerp(4200.0, 10500.0, Math.pow(t, 1.08));
    return { pressureBar, temperatureK };
  }

  // 7. Planetary Core Boundary (< -48,000 km): 2.4 Mbar -> 4.5+ Mbar, 10,500 K -> 15,000+ K.
  const s = (-48000.0 - a) / 12000.0;
  const pressureBar = 2_400_000.0 + 1_150_000.0 * s + 1_050_000.0 * s * s;
  const temperatureK = 10500.0 + 4500.0 * Math.min(1.65, s);
  return { pressureBar, temperatureK };
}

function computeRawShieldLoad(pressureBar: number): number {
  if (pressureBar <= 1e-7) return 0.0;

  if (pressureBar <= PRESSURE_WARNING_BAR) {
    // Smooth climb 0.0 -> ~0.98..1.00 across nominal envelope up to 1.8 Mbar (-41,000 km).
    const pRatio = pressureBar / PRESSURE_WARNING_BAR;
    const logEngagement = 0.075 * clamp(Math.log10(1.0 + pressureBar) / 6.2553, 0.0, 1.0);
    const bulkLoad = 0.925 * Math.pow(pRatio, 0.72);
    return clamp(logEngagement + bulkLoad, 0.0, 1.0);
  }

  // Pressure Warning Zone (> 1.8 Mbar / < -41,000 km) through Critical Crush Depth (-53,000 km -> ~1.42) and beyond.
  const excess = (pressureBar - PRESSURE_WARNING_BAR) / (CRUSH_REF_PRESSURE_BAR - PRESSURE_WARNING_BAR);
  const shaped = excess <= 1.0 ? Math.pow(excess, 0.74) : 1.0 + (excess - 1.0) * 0.74;
  return clamp(1.0 + 0.42 * shaped, 1.0, 2.5);
}

export class PressureSystem {
  private pressureBar = 0.0;
  private temperatureK = 110.0;
  private shieldLoad = 0.0;
  private warningLevel = 0.0;
  private integrity = 1.0;
  private imploded = false;
  private implosionTimer = 0.0;

  private calmPocketActive = false;
  private calmPocketBlend = 0.0;
  private initialized = false;

  reset(): void {
    this.pressureBar = 0.0;
    this.temperatureK = 110.0;
    this.shieldLoad = 0.0;
    this.warningLevel = 0.0;
    this.integrity = 1.0;
    this.imploded = false;
    this.implosionTimer = 0.0;
    this.calmPocketActive = false;
    this.calmPocketBlend = 0.0;
    this.initialized = false;
  }

  /**
   * Toggles an M5 "Intrusion of the Real" anomalous calm pocket where conventional
   * Jovian pressure curves fail and gravity-shield strain drops eerily to near-zero.
   */
  setAnomalousCalmPocket(active: boolean): void {
    this.calmPocketActive = active;
  }

  getTelemetry(): PressureTelemetry {
    return {
      pressureBar: this.pressureBar,
      temperatureK: this.temperatureK,
      shieldLoad: this.shieldLoad,
      warningLevel: this.warningLevel,
      integrity: this.integrity,
      imploded: this.imploded,
      implosionTimer: this.implosionTimer,
      inCalmAnomalyPocket: this.calmPocketActive,
    };
  }

  update(dt: number, altKm: number): PressureTelemetry {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0.016, 0.0, 0.1);
    const safeAlt = Number.isFinite(altKm) ? altKm : 0.0;

    const ambient = computeJovianAmbient(safeAlt);

    // Smoothly transition anomalous calm pocket attenuation.
    const pocketTarget = this.calmPocketActive ? 1.0 : 0.0;
    if (!this.initialized) {
      this.calmPocketBlend = pocketTarget;
    } else {
      const pocketLambda = this.calmPocketActive ? 1.65 : 1.35;
      this.calmPocketBlend = damp(this.calmPocketBlend, pocketTarget, pocketLambda, safeDt);
    }

    // Inside an anomalous calm pocket, local pressure collapses impossibly toward calm mid-cloud levels.
    let effectivePressure = ambient.pressureBar;
    let effectiveTemp = ambient.temperatureK;
    if (this.calmPocketBlend > 1e-4 && ambient.pressureBar > 2.5) {
      const logAmbient = Math.log(ambient.pressureBar);
      const logCalm = Math.log(2.4);
      effectivePressure = Math.exp(lerp(logAmbient, logCalm, this.calmPocketBlend));
      effectiveTemp = lerp(ambient.temperatureK, 215.0, this.calmPocketBlend * 0.85);
    }

    const rawShieldLoad = computeRawShieldLoad(ambient.pressureBar);
    const targetShieldLoad = lerp(rawShieldLoad, Math.min(rawShieldLoad, 0.06), this.calmPocketBlend);

    const rawWarning = clamp((targetShieldLoad - 1.0) / (SHIELD_CRUSH_LOAD - 1.0), 0.0, 1.0);
    const targetWarning = rawWarning * (1.0 - smoothstep(0.05, 0.65, this.calmPocketBlend));

    if (!this.initialized) {
      this.pressureBar = effectivePressure;
      this.temperatureK = effectiveTemp;
      this.shieldLoad = targetShieldLoad;
      this.warningLevel = targetWarning;
      this.initialized = true;
    } else {
      this.pressureBar = effectivePressure;
      this.temperatureK = effectiveTemp;
      this.shieldLoad = damp(this.shieldLoad, targetShieldLoad, 5.2, safeDt);
      this.warningLevel = damp(this.warningLevel, targetWarning, 4.8, safeDt);
    }

    if (this.imploded) {
      this.integrity = 0.0;
      this.implosionTimer += safeDt;
    } else {
      // Past critical crush threshold (~-53,000 km / shieldLoad > 1.42), hull integrity drains in ~5.5s.
      const crushExcess = this.shieldLoad - SHIELD_CRUSH_LOAD;
      const inCrushZone = crushExcess > 0.0 && this.calmPocketBlend < 0.5;

      if (inCrushZone) {
        // At -56,500 km (core preset, shieldLoad ~1.58), drainRate ~= 0.182/s (~5.5 seconds to implosion).
        const drainRate = 0.146 + crushExcess * 0.22;
        this.integrity = clamp(this.integrity - drainRate * safeDt, 0.0, 1.0);
        if (this.integrity <= 0.0) {
          this.integrity = 0.0;
          this.imploded = true;
          this.implosionTimer = 0.0;
        }
      } else if (this.shieldLoad < 1.0 && this.integrity < 1.0) {
        // Ascending back above warning depth (or entering a calm anomaly pocket) lets the gravity shell stabilize slowly.
        this.integrity = clamp(this.integrity + 0.065 * safeDt, 0.0, 1.0);
      }
    }

    return this.getTelemetry();
  }
}
