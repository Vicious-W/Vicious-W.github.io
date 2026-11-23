// Gravity craft 3D flight controller with altitude-adaptive Orbital-to-Abyss drive:
// - In deep space (alt = 7,780 km -> 200 km): exponential fractional looming velocity so the giant planet
//   swells steadily and relentlessly until it consumes the entire sky (~55-70 seconds at cruise!).
// - Inside the colossal 238 km Jovian atmosphere: smooth realistic atmospheric cruise (~200-550 m/s)
//   so crossing a 60 km supercell layer takes several unhurried, awe-inspiring minutes!
// - Decoupled 360-degree mouse-drag free look (stays where released; double-click / R recenters).

import {
  Vec3,
  buildCameraBasis,
  clamp,
  damp,
  dampAngle,
  normalize3,
  smoothstep,
  sub3,
  wrapAngle,
} from '../core/math';
import {
  LANDMARKS,
  LayerPreset,
  PRESETS,
  estimateCloudDensityCPU,
  getSphericalAltKm,
} from './atmosphereConfig';

// Seamless Auto-Nav trajectory from 7,780 km deep space -> cloud entry -> 60km supercell -> 64km chasm -> deep abyss!
const AUTO_ROUTE: Vec3[] = [
  [0.0, 7400.0, 3200.0],    // 0: Deep Space Approach (entire ringed giant visible)
  [0.0, 2200.0, 1020.0],    // 1: Rapidly swelling planet
  [0.0, 520.0, 290.0],      // 2: Planet swallows entire horizon
  [0.0, 142.0, 110.0],      // 3: Skimming upper glowing limb & rings
  [4.0, 86.0, -30.0],       // 4: Piercing upper cirrus & supercell anvil top
  [12.0, 60.0, -115.0],     // 5: Deep inside 60km Layer 1 ammonia supercell canyon
  [18.0, 44.0, -170.0],     // 6: Signal #1 deep inside storm core
  [12.0, 14.0, -210.0],     // 7: Breaking out into 64km-tall Layer 2 inter-deck chasm
  [26.0, 4.0, -265.0],      // 8: Sweeping past the 110km Jovian Mega-Cyclone
  [-18.0, -38.0, -335.0],   // 9: Diving into Layer 3 deep water-storm ocean
  [-45.0, -68.0, -430.0],   // 10: Crushing deep abyssal depths
];

export class FlightController {
  pos: Vec3 = [0, 7400, 3200];
  vel: Vec3 = [0, -100, -45];
  craftYaw = 0;
  craftRoll = 0;
  craftPitch = -1.16;

  // Decoupled 360-degree view orientation relative to craft heading
  lookYawOffset = 0;
  lookPitch = -1.16;
  private recentering = false;

  throttle = 0.58;
  autoNav = true;
  routeIndex = 1;
  elapsed = 0;

  // Dynamic physical state exposed to renderer & audio
  altKm = 7780;
  localCloudDensity = 0;
  turbulence = 0;
  beaconIntensity = 0;
  speedKmS = 0;

  private keys = new Set<string>();
  private dragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.bindEvents();
  }

  applyPreset(preset: LayerPreset): void {
    this.pos = [...preset.pos];
    this.altKm = getSphericalAltKm(this.pos);
    this.craftYaw = preset.yaw;
    this.lookYawOffset = 0;
    this.lookPitch = preset.pitch;
    this.throttle = preset.throttle;
    this.autoNav = preset.autoNav;
    this.craftRoll = 0;
    this.craftPitch = preset.pitch;
    this.recentering = false;

    this.routeIndex = this.findNextRouteIndex(this.pos);
    const spd = this.throttleToSpeed(this.throttle, this.altKm);
    if (this.autoNav && this.routeIndex < AUTO_ROUTE.length) {
      const dir = normalize3(sub3(AUTO_ROUTE[this.routeIndex], this.pos));
      this.vel = [dir[0] * spd, dir[1] * spd, dir[2] * spd];
    } else {
      const fwd: Vec3 = [Math.sin(this.craftYaw), 0, -Math.cos(this.craftYaw)];
      this.vel = [fwd[0] * spd, 0, fwd[2] * spd];
    }
  }

  jumpToTime(tSeconds: number): void {
    this.applyPreset(PRESETS.deep);
    const dt = 0.25;
    const steps = Math.min(5000, Math.max(0, Math.floor(tSeconds / dt)));
    for (let i = 0; i < steps; i++) {
      this.stepAutoNav(dt);
      this.elapsed += dt;
    }
    this.lookYawOffset = 0;
    this.lookPitch = clamp(this.craftPitch, -1.35, 0.35);
  }

  private findNextRouteIndex(p: Vec3): number {
    // Pick the first waypoint meaningfully below/ahead of current altitude
    const curAlt = getSphericalAltKm(p);
    for (let i = 1; i < AUTO_ROUTE.length; i++) {
      const wpAlt = getSphericalAltKm(AUTO_ROUTE[i]);
      if (wpAlt < curAlt - 12.0) {
        return i;
      }
    }
    return AUTO_ROUTE.length - 1;
  }

  // Altitude-adaptive gravity drive speed (km/s):
  // - In deep space (alt > 120 km): exponential approach proportional to altitude -> constant visual looming!
  // - Inside atmosphere (alt <= 100 km): grounded 0..0.95 km/s flight so 60km storm layers feel truly immense!
  private throttleToSpeed(t: number, altKm: number): number {
    const aboveAtmo = Math.max(0, altKm - 105.0);
    // Orbital transit boost ramps smoothly from 0 at atmospheric entry up to ~280 km/s at 8,000 km!
    const orbitalCruise = aboveAtmo * 0.048;
    const atmoMax = 0.92; // At 50% throttle -> ~460 m/s inside 60km-thick Jupiter decks!
    const maxForward = atmoMax + orbitalCruise;
    if (t >= 0) {
      return t * maxForward;
    }
    return t * (0.4 + orbitalCruise * 0.5);
  }

  private bindEvents(): void {
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.recentering = false;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.canvas.classList.add('dragging');
      this.canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;

      const sensitivity = 0.0032;
      this.lookYawOffset -= dx * sensitivity;
      this.lookPitch = clamp(this.lookPitch - dy * sensitivity, -1.53, 1.53);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      this.canvas.classList.remove('dragging');
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    };

    const onDblClick = () => {
      this.recentering = true;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      this.throttle = clamp(this.throttle - Math.sign(e.deltaY) * 0.06, -0.25, 1.0);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const code = e.code;
      this.keys.add(code);

      if (code === 'KeyG') {
        this.autoNav = !this.autoNav;
        if (this.autoNav) {
          this.routeIndex = this.findNextRouteIndex(this.pos);
        }
      } else if (code === 'KeyR') {
        this.recentering = true;
      } else if (code === 'KeyX' || code === 'Backspace') {
        this.throttle = 0;
      } else if (
        code === 'KeyA' ||
        code === 'KeyD' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space' ||
        code === 'ShiftLeft' ||
        code === 'ShiftRight' ||
        code === 'KeyQ' ||
        code === 'KeyE' ||
        code === 'KeyC'
      ) {
        this.autoNav = false;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    const onBlur = () => {
      this.keys.clear();
      this.dragging = false;
      this.canvas.classList.remove('dragging');
    };

    this.canvas.addEventListener('pointerdown', onPointerDown);
    this.canvas.addEventListener('pointermove', onPointerMove);
    this.canvas.addEventListener('pointerup', onPointerUp);
    this.canvas.addEventListener('pointercancel', onPointerUp);
    this.canvas.addEventListener('dblclick', onDblClick);
    this.canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
  }

  private stepAutoNav(dt: number): void {
    this.altKm = getSphericalAltKm(this.pos);

    let target: Vec3;
    if (this.routeIndex < AUTO_ROUTE.length) {
      target = AUTO_ROUTE[this.routeIndex];
      const d = Math.hypot(
        target[0] - this.pos[0],
        target[1] - this.pos[1],
        target[2] - this.pos[2]
      );
      const captureDist = this.altKm > 300 ? Math.max(45.0, this.altKm * 0.14) : 14.0;
      if (d < captureDist && this.routeIndex < AUTO_ROUTE.length - 1) {
        this.routeIndex++;
        target = AUTO_ROUTE[this.routeIndex];
      }
    } else {
      target = [
        this.pos[0] + Math.sin(this.elapsed * 0.02) * 45.0,
        Math.max(-115.0, this.pos[1] - 4.0),
        this.pos[2] - 80.0,
      ];
    }

    const toTarget = sub3(target, this.pos);
    const horizDist = Math.hypot(toTarget[0], toTarget[2]);
    if (horizDist > 1.0) {
      const desiredYaw = Math.atan2(toTarget[0], -toTarget[2]);
      const prevYaw = this.craftYaw;
      this.craftYaw = dampAngle(this.craftYaw, desiredYaw, 0.75, dt);
      const yawRate = wrapAngle(this.craftYaw - prevYaw) / Math.max(dt, 1e-4);
      this.craftRoll = damp(this.craftRoll, clamp(-yawRate * 0.28, -0.22, 0.22), 2.0, dt);
    } else {
      this.craftRoll = damp(this.craftRoll, 0, 2.0, dt);
    }

    const desiredPitch = Math.atan2(toTarget[1], Math.max(horizDist, 1.0));
    this.craftPitch = damp(this.craftPitch, clamp(desiredPitch, -1.28, 0.35), 0.9, dt);

    // During untouched Auto-Nav orbital descent, gently level gaze as you enter the atmosphere
    // ONLY if user hasn't rotated manually (smooth cinematic leveling from looking down at planet -> forward horizon!)
    if (!this.dragging && Math.abs(this.lookYawOffset) < 0.02 && this.altKm > 85.0) {
      const targetViewPitch = clamp(this.craftPitch * 0.85, -1.2, -0.14);
      this.lookPitch = damp(this.lookPitch, targetViewPitch, 0.45, dt);
    }

    const spd = this.throttleToSpeed(this.throttle, this.altKm);
    const dir = normalize3(toTarget);
    const desiredVel: Vec3 = [dir[0] * spd, dir[1] * spd, dir[2] * spd];

    this.vel[0] = damp(this.vel[0], desiredVel[0], 2.0, dt);
    this.vel[1] = damp(this.vel[1], desiredVel[1], 2.0, dt);
    this.vel[2] = damp(this.vel[2], desiredVel[2], 2.0, dt);

    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;
    this.altKm = getSphericalAltKm(this.pos);
  }

  update(dt: number, nearFlashStrength: number): void {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) {
      this.throttle = clamp(this.throttle + safeDt * 0.52, -0.25, 1.0);
    }
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) {
      this.throttle = clamp(this.throttle - safeDt * 0.52, -0.25, 1.0);
    }

    if (this.autoNav) {
      this.stepAutoNav(safeDt);
    } else {
      this.altKm = getSphericalAltKm(this.pos);
      let turnInput = 0;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) turnInput -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) turnInput += 1;

      let altInput = 0;
      if (this.keys.has('Space') || this.keys.has('KeyE')) altInput += 1;
      if (
        this.keys.has('ShiftLeft') ||
        this.keys.has('ShiftRight') ||
        this.keys.has('KeyQ') ||
        this.keys.has('KeyC')
      ) {
        altInput -= 1;
      }

      this.craftYaw = wrapAngle(this.craftYaw + turnInput * 0.85 * safeDt);
      this.craftRoll = damp(this.craftRoll, -turnInput * 0.24, 3.0, safeDt);
      this.craftPitch = damp(this.craftPitch, altInput * 0.24, 2.5, safeDt);

      const spd = this.throttleToSpeed(this.throttle, this.altKm);
      const vertSpeedScale = 0.65 + Math.max(0, this.altKm - 105.0) * 0.036;
      const fwdX = Math.sin(this.craftYaw);
      const fwdZ = -Math.cos(this.craftYaw);

      const targetVx = fwdX * spd;
      const targetVz = fwdZ * spd;
      const targetVy = altInput * vertSpeedScale;

      this.vel[0] = damp(this.vel[0], targetVx, 2.4, safeDt);
      this.vel[1] = damp(this.vel[1], targetVy, 2.6, safeDt);
      this.vel[2] = damp(this.vel[2], targetVz, 2.4, safeDt);

      this.pos[0] += this.vel[0] * safeDt;
      this.pos[1] = clamp(this.pos[1] + this.vel[1] * safeDt, -122.0, 12000.0);
      this.pos[2] += this.vel[2] * safeDt;
      this.altKm = getSphericalAltKm(this.pos);
    }

    if (this.recentering) {
      this.lookYawOffset = dampAngle(this.lookYawOffset, 0, 5.5, safeDt);
      const defaultPitch = this.altKm > 240 ? clamp(this.craftPitch, -1.25, -0.2) : clamp(this.craftPitch - 0.05, -0.45, 0.35);
      this.lookPitch = damp(this.lookPitch, defaultPitch, 5.5, safeDt);
      if (Math.abs(wrapAngle(this.lookYawOffset)) < 0.005) {
        this.lookYawOffset = 0;
        this.recentering = false;
      }
    }

    const rawDensity = estimateCloudDensityCPU(this.pos, this.elapsed);
    this.localCloudDensity = damp(this.localCloudDensity, rawDensity, 2.5, safeDt);
    const stormDepthFactor = smoothstep(98.0, 48.0, this.altKm);
    const targetTurb = this.localCloudDensity * 0.72 + stormDepthFactor * 0.14 + nearFlashStrength * 0.32;
    this.turbulence = damp(this.turbulence, targetTurb, 3.2, safeDt);
    this.speedKmS = Math.hypot(this.vel[0], this.vel[1], this.vel[2]);

    // Periodic crimson anti-collision strobe (active mainly inside/near atmosphere)
    const cycle = this.elapsed % 1.45;
    const p1 = Math.exp(-Math.pow((cycle - 0.08) / 0.035, 2));
    const p2 = Math.exp(-Math.pow((cycle - 0.24) / 0.04, 2)) * 0.85;
    this.beaconIntensity = Math.max(p1, p2) * smoothstep(260.0, 115.0, this.altKm);
  }

  getCameraBasis(): {
    eye: Vec3;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    yaw: number;
    pitch: number;
    roll: number;
  } {
    const t = this.elapsed;
    const turb = this.turbulence;
    const shakeYaw =
      (Math.sin(t * 7.3) * 0.45 + Math.sin(t * 17.1 + 1.3) * 0.3 + Math.sin(t * 31.7) * 0.15) *
      0.006 *
      turb;
    const shakePitch =
      (Math.cos(t * 6.1 + 0.7) * 0.5 + Math.sin(t * 19.4) * 0.3 + Math.cos(t * 28.9) * 0.15) *
      0.007 *
      turb;
    const shakeRoll = (Math.sin(t * 4.7) * 0.6 + Math.cos(t * 13.3) * 0.4) * 0.013 * turb;

    const totalYaw = this.craftYaw + this.lookYawOffset + shakeYaw;
    const totalPitch = clamp(this.lookPitch + shakePitch, -1.55, 1.55);
    const totalRoll = this.craftRoll * Math.cos(this.lookYawOffset) + shakeRoll;

    const basis = buildCameraBasis(totalYaw, totalPitch, totalRoll);
    return {
      eye: this.pos,
      ...basis,
      yaw: totalYaw,
      pitch: totalPitch,
      roll: totalRoll,
    };
  }

  getSignalDirection(): Vec3 {
    const target = this.altKm > 30.0 ? LANDMARKS.signal1Pos : LANDMARKS.signal2Pos;
    return normalize3(sub3(target, this.pos));
  }
}
