// Spherical glass-bubble gravity craft controller:
// - Full 3D stall-free manual flight (heading, throttle/speed lever, hover, climb/descend)
// - Decoupled 360-degree mouse-drag free look (stays where released; double-click or R recenters)
// - One-toggle Auto-Nav mode smoothly diving along the mystery signal route through all gas giant layers

import {
  Vec3,
  buildCameraBasis,
  clamp,
  damp,
  dampAngle,
  lerp,
  normalize3,
  smoothstep,
  sub3,
  wrapAngle,
} from '../core/math';
import { LANDMARKS, LayerPreset, PRESETS, estimateCloudDensityCPU } from './atmosphereConfig';

// Waypoints defining the default Auto-Nav mystery signal dive route (km).
const AUTO_ROUTE: Vec3[] = [
  [0.0, 15.8, 18.0],      // Layer 0: outer starry rim
  [0.8, 11.8, -8.0],      // Descending toward towering supercell anvil wall
  [2.5, 8.6, -32.0],      // Entering colossal storm canyon
  [4.5, 6.4, -56.0],      // Signal #1 deep inside Layer 1 storm deck
  [9.5, 3.2, -72.0],      // Breaking out beneath upper ceiling into Layer 2 void
  [12.0, 2.3, -88.0],     // Sweeping past the giant rotating mega-vortex
  [-4.0, -0.8, -104.0],   // Plunging into bottomless lower cloud sea
  [-12.0, -3.2, -118.0],  // Layer 3 abyssal signal depths
  [-22.0, -5.2, -148.0],  // Endless deeper abyss
];

export class FlightController {
  pos: Vec3 = [0, 15.8, 18.0];
  vel: Vec3 = [0, 0, -0.25];
  craftYaw = 0;         // Heading of craft in world XZ (0 = -Z)
  craftRoll = 0;        // Gentle banking & turbulence roll
  craftPitch = 0;       // Subtle climb/dive tilt

  // Decoupled 360-degree view orientation relative to craft heading
  lookYawOffset = 0;    // Relative to craftYaw (unrestricted 360°)
  lookPitch = -0.22;    // Absolute pitch [-88°, +88°]
  private recentering = false;

  throttle = 0.42;      // Speed lever [-0.3 .. 1.0]
  autoNav = true;
  routeIndex = 1;
  elapsed = 0;

  // Dynamic physical state exposed to renderer & audio
  localCloudDensity = 0;
  turbulence = 0;
  beaconIntensity = 0;  // Periodic red anti-collision strobe illuminating nearby cloud vapor
  speedKmS = 0;

  // Input states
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
    this.craftYaw = preset.yaw;
    this.lookYawOffset = 0;
    this.lookPitch = preset.pitch;
    this.throttle = preset.throttle;
    this.autoNav = preset.autoNav;
    this.craftRoll = 0;
    this.craftPitch = 0;
    this.recentering = false;

    const fwd: Vec3 = [Math.sin(this.craftYaw), 0, -Math.cos(this.craftYaw)];
    const spd = this.throttleToSpeed(this.throttle);
    this.vel = [fwd[0] * spd, 0, fwd[2] * spd];

    // Pick closest forward waypoint on Auto-Nav route
    this.routeIndex = this.findNextRouteIndex(this.pos);
  }

  // Jump directly to a simulated elapsed time `tSeconds` along the Auto-Nav route.
  jumpToTime(tSeconds: number): void {
    this.applyPreset(PRESETS.orbit);
    const dt = 0.25;
    const steps = Math.min(4000, Math.max(0, Math.floor(tSeconds / dt)));
    for (let i = 0; i < steps; i++) {
      this.stepAutoNav(dt);
      this.elapsed += dt;
    }
    this.lookYawOffset = 0;
    this.lookPitch = clamp(this.craftPitch - 0.08, -0.5, 0.35);
  }

  private findNextRouteIndex(p: Vec3): number {
    let best = 1;
    let bestDist = Infinity;
    for (let i = 0; i < AUTO_ROUTE.length - 1; i++) {
      const wp = AUTO_ROUTE[i];
      const d = Math.hypot(wp[0] - p[0], (wp[1] - p[1]) * 3.0, wp[2] - p[2]);
      if (d < bestDist) {
        bestDist = d;
        best = Math.min(AUTO_ROUTE.length - 1, i + 1);
      }
    }
    return best;
  }

  private throttleToSpeed(t: number): number {
    // 0.0 -> hover; 0.45 -> ~0.34 km/s (340 m/s fast atmospheric cruise); 1.0 -> 0.85 km/s
    if (t >= 0) {
      return t * 0.85;
    }
    return t * 0.35;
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
      // Speed lever adjustment via scroll wheel (works in both Auto-Nav & Manual mode)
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
        // Any direct steering/altitude input immediately grants full manual flight control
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
    // Advance along route; beyond last waypoint, keep exploring deeper in a gentle curving descent.
    let target: Vec3;
    if (this.routeIndex < AUTO_ROUTE.length) {
      target = AUTO_ROUTE[this.routeIndex];
      const d = Math.hypot(
        target[0] - this.pos[0],
        (target[1] - this.pos[1]) * 1.8,
        target[2] - this.pos[2]
      );
      if (d < 4.5 && this.routeIndex < AUTO_ROUTE.length - 1) {
        this.routeIndex++;
        target = AUTO_ROUTE[this.routeIndex];
      }
    } else {
      target = [
        this.pos[0] + Math.sin(this.elapsed * 0.03) * 18.0,
        Math.max(-7.5, this.pos[1] - 0.8),
        this.pos[2] - 25.0,
      ];
    }

    const toTarget = sub3(target, this.pos);
    const desiredYaw = Math.atan2(toTarget[0], -toTarget[2]);
    const prevYaw = this.craftYaw;
    this.craftYaw = dampAngle(this.craftYaw, desiredYaw, 0.7, dt);

    const yawRate = wrapAngle(this.craftYaw - prevYaw) / Math.max(dt, 1e-4);
    const targetRoll = clamp(-yawRate * 0.32, -0.22, 0.22);
    this.craftRoll = damp(this.craftRoll, targetRoll, 2.2, dt);

    const horizDist = Math.hypot(toTarget[0], toTarget[2]);
    const desiredPitch = Math.atan2(toTarget[1], Math.max(horizDist, 1.0));
    this.craftPitch = damp(this.craftPitch, clamp(desiredPitch, -0.45, 0.35), 1.4, dt);

    const spd = this.throttleToSpeed(this.throttle);
    const dir = normalize3(toTarget);
    const desiredVel: Vec3 = [dir[0] * spd, dir[1] * spd, dir[2] * spd];

    this.vel[0] = damp(this.vel[0], desiredVel[0], 1.8, dt);
    this.vel[1] = damp(this.vel[1], desiredVel[1], 1.8, dt);
    this.vel[2] = damp(this.vel[2], desiredVel[2], 1.8, dt);

    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;
  }

  update(dt: number, nearFlashStrength: number): void {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;

    // Throttle lever controls (work identically in Auto-Nav and Manual flight!)
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) {
      this.throttle = clamp(this.throttle + safeDt * 0.55, -0.25, 1.0);
    }
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) {
      this.throttle = clamp(this.throttle - safeDt * 0.55, -0.25, 1.0);
    }

    if (this.autoNav) {
      this.stepAutoNav(safeDt);
    } else {
      // Smooth gravity-drive manual flight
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
      this.craftPitch = damp(this.craftPitch, altInput * 0.22, 2.5, safeDt);

      const spd = this.throttleToSpeed(this.throttle);
      const fwdX = Math.sin(this.craftYaw);
      const fwdZ = -Math.cos(this.craftYaw);

      const targetVx = fwdX * spd;
      const targetVz = fwdZ * spd;
      const targetVy = altInput * 0.42;

      this.vel[0] = damp(this.vel[0], targetVx, 2.6, safeDt);
      this.vel[1] = damp(this.vel[1], targetVy, 2.8, safeDt);
      this.vel[2] = damp(this.vel[2], targetVz, 2.6, safeDt);

      this.pos[0] += this.vel[0] * safeDt;
      this.pos[1] = clamp(this.pos[1] + this.vel[1] * safeDt, -8.5, 22.0);
      this.pos[2] += this.vel[2] * safeDt;
    }

    // Smooth view recenter on double-click / R
    if (this.recentering) {
      this.lookYawOffset = dampAngle(this.lookYawOffset, 0, 5.5, safeDt);
      this.lookPitch = damp(this.lookPitch, clamp(this.craftPitch - 0.08, -0.45, 0.35), 5.5, safeDt);
      if (Math.abs(wrapAngle(this.lookYawOffset)) < 0.005) {
        this.lookYawOffset = 0;
        this.recentering = false;
      }
    }

    // Estimate local cloud density & storm turbulence for camera micro-buffeting
    const rawDensity = estimateCloudDensityCPU(this.pos, this.elapsed);
    this.localCloudDensity = damp(this.localCloudDensity, rawDensity, 2.5, safeDt);
    const stormDepthFactor = smoothstep(12.2, 6.0, this.pos[1]);
    const targetTurb = this.localCloudDensity * 0.72 + stormDepthFactor * 0.16 + nearFlashStrength * 0.35;
    this.turbulence = damp(this.turbulence, targetTurb, 3.2, safeDt);
    this.speedKmS = Math.hypot(this.vel[0], this.vel[1], this.vel[2]);

    // Periodic crimson anti-collision strobe (double-pulse every 1.45s like real aircraft beacons)
    const cycle = this.elapsed % 1.45;
    const p1 = Math.exp(-Math.pow((cycle - 0.08) / 0.035, 2));
    const p2 = Math.exp(-Math.pow((cycle - 0.24) / 0.04, 2)) * 0.85;
    this.beaconIntensity = Math.max(p1, p2);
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
    // Organic multi-frequency air-pocket buffeting (subtle, physical, never nauseating)
    const shakeYaw =
      (Math.sin(t * 7.3) * 0.45 + Math.sin(t * 17.1 + 1.3) * 0.3 + Math.sin(t * 31.7) * 0.15) *
      0.0065 *
      turb;
    const shakePitch =
      (Math.cos(t * 6.1 + 0.7) * 0.5 + Math.sin(t * 19.4) * 0.3 + Math.cos(t * 28.9) * 0.15) *
      0.0075 *
      turb;
    const shakeRoll = (Math.sin(t * 4.7) * 0.6 + Math.cos(t * 13.3) * 0.4) * 0.014 * turb;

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
    const target = this.pos[1] > 4.2 ? LANDMARKS.signal1Pos : LANDMARKS.signal2Pos;
    return normalize3(sub3(target, this.pos));
  }
}
