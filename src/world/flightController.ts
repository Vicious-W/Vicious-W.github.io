// Outer Wilds-inspired 6-DOF Newtonian gravity-craft flight controller (true 70,000 km Jupiter scale):
// - Reference frame: the colossal gas giant itself (planet-centric inertial frame).
// - Quaternion craft orientation (zero gimbal lock even pitching straight down -90° at the planet!).
// - Left-drag rotates the CRAFT's 3D nose attitude (console stays anchored around pilot; planet & stars turn)
//   WITHOUT altering the inertial velocity vector until thrusters fire!
// - Right-drag (or Alt + Left-drag) swivels 360° free head-look inside the glass sphere (stays where released;
//   double-click or R recenters gaze).
// - 6-DOF gravity thrusters: W/S (forward/back), A/D (lateral strafe), Space/Shift (up/down), Q/E (roll).
// - X (hold or tap): Match Velocity / Retro-Brake — fires omnidirectional counter-gravity braking to bring
//   relative planetary speed smoothly to 0.0 m/s (true stationary hover).
// - Physical right-hand throttle lever supports direct mouse grab & drag (both Auto-Nav & Manual drive).
// - True 2.53g Jovian gravity actively compensated by internal Gravity Core (uncompensated free-fall on blackout!).

import {
  Quat,
  Vec3,
  add3,
  buildCameraBasis,
  clamp,
  cross3,
  damp,
  dampAngle,
  dot3,
  len3,
  lerp,
  normalize3,
  quatFromAxisAngle,
  quatFromBasis,
  quatIdentity,
  quatLookAt,
  quatMultiply,
  quatNormalize,
  quatSlerp,
  quatToBasis,
  scale3,
  smoothstep,
  sub3,
  wrapAngle,
} from '../core/math';
import {
  LANDMARKS,
  LayerPreset,
  PLANET_CENTER,
  PLANET_RADIUS_KM,
  PLANET_RING_NORMAL,
  PRESETS,
  getSphericalAltKm,
} from './atmosphereConfig';
import { chart } from './chart';
import { RING_REACH_ICE_KM, RingPlace, inRings, ringPace } from './rings';

interface AutoWaypoint {
  pos: Vec3;
  lookAt?: Vec3;           // Optional explicit world point to frame during approach & observation hold
  captureDistKm?: number;  // Custom arrival radius (precision close-range for Signal #1/#2/Origin!)
  holdSeconds?: number;    // Brief dramatic observation hover before advancing to next deep layer
}

// Seamless Auto-Nav trajectory from 230,600 km deep space -> Signal #1 (Li Jun Relay close-up!) ->
// Layer 2 Chasm & Mega-Cyclone Cigar Monolith pass -> Signal #2 (Empty Pod-02 18m hover!) ->
// Layer 3 Water-Storm (Blackout climax) -> Supercritical & Metallic Hydrogen ->
// Signal #3 (Ultimate Abyssal Origin framed dead-center inside the -43,500 km Calm Pocket!).
const AUTO_WAYPOINTS: AutoWaypoint[] = [
  { pos: [0.0, 215000.0, 96000.0] },                                                 // 0: 230,600 km deep space
  { pos: [0.0, 58000.0, 26500.0] },                                                  // 1: Rapidly growing giant
  { pos: [0.0, 14500.0, 6800.0] },                                                   // 2: Planet swallows sky
  { pos: [0.0, 2800.0, 1380.0] },                                                    // 3: Curved horizon skim
  { pos: [0.0, 520.0, 310.0] },                                                      // 4: Outer exosphere halo
  { pos: [0.0, 148.0, 115.0], captureDistKm: 24.0 },                                 // 5: Piercing glowing limb
  { pos: [4.0, 86.0, -30.0], captureDistKm: 18.0 },                                  // 6: Layer 1 anvil top
  { pos: [12.0, 62.0, -110.0], captureDistKm: 14.0 },                                // 7: Layer 1 supercell canyon (Orb encounter)
  {
    pos: [18.0, 52.005, -164.966],                                                   // 8: beside Li Jun's relay, 34 m off
    lookAt: LANDMARKS.signal1Pos,
    captureDistKm: 0.0035,
    holdSeconds: 10,
  },
  { pos: [10.0, 12.0, -210.0], captureDistKm: 14.0 },                                // 9: Layer 2 Inter-Deck Chasm (Leviathan / Triangle)
  {
    pos: [63.5, 6.0, -283.0],                                                        // 10: in the cyclone's eye, looking up at what hangs in it
    lookAt: LANDMARKS.cigarMonolithPos,
    captureDistKm: 1.5,
    holdSeconds: 16,
  },
  {
    pos: [-14.0, -17.9991, -297.9935],                                               // 11: six and a half metres from the empty pod
    lookAt: LANDMARKS.emptyPodPos,
    captureDistKm: 0.0012,
    holdSeconds: 13,
  },
  { pos: [-24.0, -54.0, -355.0], captureDistKm: 14.0 },                              // 12: Layer 3 deep water-storm (Blackout climax)
  { pos: [-38.0, -3200.0, -415.0] },                                                 // 13: Supercritical fluid H2 ocean
  { pos: [-44.0, -22000.0, -434.0] },                                                // 14: Metallic H transition -> Pressure Warning Zone
  {
    pos: [-44.0, -43440.0, -250.0],                                                  // 15: into the calm, the source ahead
    lookAt: LANDMARKS.abyssOriginPos,
    captureDistKm: 60.0,
  },
  {
    pos: [-45.0, -43498.2, -411.0],                                                  // 16: 29 km from the source. No further by itself.
    lookAt: LANDMARKS.abyssOriginPos,
    captureDistKm: 0.35,
  },
];

const AUTO_ROUTE: Vec3[] = AUTO_WAYPOINTS.map((w) => w.pos);

export interface PointerInterceptor {
  /** Called on pointerdown; return true to capture this pointer gesture (e.g. throttle drag or zoomed radar orbit). */
  onPointerDown(e: PointerEvent): boolean;
  /** Called on pointermove while captured by interceptor. */
  onPointerMove(e: PointerEvent): void;
  /** Called on pointerup while captured by interceptor, with wasClick=true if travel < 6px. */
  onPointerUp(e: PointerEvent, wasClick: boolean): void;
  /** Called on a short left-click that was NOT captured on down (e.g. clicking compact 3D radar to zoom). */
  onCanvasClick(e: PointerEvent): boolean;
  /** Called on wheel; return true if consumed. */
  onWheel?(e: WheelEvent): boolean;
}

export class FlightController {
  pos: Vec3 = [0, 215000, 96000];
  vel: Vec3 = [0, -14000, -6200];

  // Exact 3D unit quaternion orientation of the craft (gimbal-lock free!)
  craftQuat: Quat = quatIdentity();
  craftRight: Vec3 = [1, 0, 0];
  craftUp: Vec3 = [0, 1, 0];
  craftForward: Vec3 = [0, 0, -1];

  // Legacy Euler summary (derived from craftQuat every frame for telemetry/audio compatibility)
  craftYaw = 0;
  craftPitch = -1.25;
  craftRoll = 0;

  // Decoupled 360° head free-look inside the glass bubble (Right-drag or Alt+Left-drag)
  lookYawOffset = 0;
  lookPitch = 0;
  private recenteringHead = false;

  // Smooth rotational angular velocity (craft-local rad/s) for weighty aerospace steering feel & gyro audio
  private angVelYaw = 0;
  private angVelPitch = 0;
  private angVelRoll = 0;
  angularVelLocal: Vec3 = [0, 0, 0];
  levelingHorizon = false;

  throttle = 0.62;
  thrustInput: Vec3 = [0, 0, 0];
  braking = false;
  private brakeLatched = false;
  /** Coming to rest in front of something. */
  private settling = false;
  /** How long the brake has been on, s. */
  private brakeFor = 0;
  private draggedThrottleTarget: number | null = null;

  autoNav = true;
  routeIndex = 1;
  private waypointHoldTimer = 0;
  /** Seconds since a standing start; the drive takes hold slowly. */
  private sinceRest = 1e6;
  elapsed = 0;
  private activeSignalTarget: Vec3 | null = null;

  altKm = 230600;
  localCloudDensity = 0;
  /** Thin rain, ice or vapour around the craft, 0..1. */
  localVeil = 0;
  /** What the picture says the craft is in (from the atmosphere's probes). */
  private surroundings = { body: 0, veil: 0 };
  turbulence = 0;
  beaconIntensity = 0;
  speedKmS = 0;

  private keys = new Set<string>();
  private dragMode: 'none' | 'steer' | 'roll' | 'freelook' | 'intercepted' = 'none';
  private pointerMoved = 0;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private canvas: HTMLCanvasElement;
  private interceptor: PointerInterceptor | null = null;
  private isInputSuppressed: () => boolean = () => false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.syncBasisFromQuat();
    this.bindEvents();
  }

  setPointerInterceptor(interceptor: PointerInterceptor | null): void {
    this.interceptor = interceptor;
  }

  setInputSuppressed(predicate: () => boolean): void {
    this.isInputSuppressed = predicate;
  }

  // Called while mouse-dragging the physical right-hand throttle lever (null on release).
  setDraggedThrottle(value: number | null): void {
    if (value === null) {
      this.draggedThrottleTarget = null;
      return;
    }
    const clamped = clamp(value, -0.25, 1.0);
    this.draggedThrottleTarget = clamped;
    this.throttle = clamped;
    if (!this.autoNav) {
      if (Math.abs(clamped) < 0.04) {
        this.brakeLatched = true;
      } else {
        this.brakeLatched = false;
      }
    }
  }

  clearActiveKeys(): void {
    this.keys.clear();
  }

  private syncBasisFromQuat(): void {
    const b = quatToBasis(this.craftQuat);
    this.craftRight = b.right;
    this.craftUp = b.up;
    this.craftForward = b.forward;

    this.craftPitch = Math.asin(clamp(b.forward[1], -1, 1));
    const horizLen = Math.hypot(b.forward[0], b.forward[2]);
    if (horizLen > 1e-4) {
      this.craftYaw = Math.atan2(b.forward[0], -b.forward[2]);
    }
    const worldUp: Vec3 = [0, 1, 0];
    const flatRight = cross3(b.forward, worldUp);
    const frLen = len3(flatRight);
    if (frLen > 1e-4) {
      const nfr = scale3(flatRight, 1 / frLen);
      const nfu = cross3(nfr, b.forward);
      this.craftRoll = Math.atan2(dot3(b.right, nfu), dot3(b.right, nfr));
    } else {
      this.craftRoll = 0;
    }
  }

  applyPreset(preset: LayerPreset): void {
    this.pos = [...preset.pos];
    this.altKm = getSphericalAltKm(this.pos);
    this.throttle = preset.throttle;
    this.autoNav = preset.autoNav;
    this.lookYawOffset = 0;
    this.lookPitch = 0;
    this.recenteringHead = false;
    this.angVelYaw = 0;
    this.angVelPitch = 0;
    this.angVelRoll = 0;
    this.angularVelLocal = [0, 0, 0];
    this.levelingHorizon = false;
    this.thrustInput = [0, 0, 0];
    this.braking = false;
    this.brakeLatched = false;
    this.draggedThrottleTarget = null;

    const basis = buildCameraBasis(preset.yaw, preset.pitch, 0);
    this.craftQuat = quatFromBasis(basis.right, basis.up, basis.forward);
    this.syncBasisFromQuat();

    this.routeIndex = this.findNextRouteIndex(this.pos);
    this.waypointHoldTimer = 0;
    const spd = this.throttleToSpeed(this.throttle, this.altKm, this.autoNav);
    if (this.autoNav && this.routeIndex < AUTO_ROUTE.length) {
      const dir = normalize3(sub3(chart.place(AUTO_ROUTE[this.routeIndex]), this.pos));
      this.vel = [dir[0] * spd, dir[1] * spd, dir[2] * spd];
    } else {
      this.vel = [
        this.craftForward[0] * spd,
        this.craftForward[1] * spd,
        this.craftForward[2] * spd,
      ];
    }
    this.sinceRest = 1e6;
    if (preset.name === 'deep') {
      this.sinceRest = 0;
      this.vel = scale3(this.craftForward, 0.25);
    }
    this.speedKmS = len3(this.vel);
  }

  /** Comes out somewhere else with the same way on, everything turned alike. */
  carry(to: { pos: Vec3; turn: (v: Vec3) => Vec3 }): void {
    this.pos = [...to.pos];
    this.vel = to.turn(this.vel);
    this.craftQuat = quatFromBasis(to.turn(this.craftRight), to.turn(this.craftUp), to.turn(this.craftForward));
    this.syncBasisFromQuat();
    this.altKm = getSphericalAltKm(this.pos);
    this.routeIndex = this.findNextRouteIndex(this.pos);
    this.waypointHoldTimer = 0;
    this.sinceRest = 0; // one drifts out, whatever the hand is doing
  }

  jumpToTime(tSeconds: number): void {
    this.applyPreset(PRESETS.deep);
    const dt = 0.25;
    const steps = Math.min(5000, Math.max(0, Math.floor(tSeconds / dt)));
    for (let i = 0; i < steps; i++) {
      this.stepAutoNav(dt);
      this.speedKmS = len3(this.vel);
      this.elapsed += dt;
    }
    this.lookYawOffset = 0;
    this.lookPitch = 0;
  }

  rotateCraftLocal(yawRad: number, pitchRad: number, rollRad = 0): void {
    let dq = quatIdentity();
    if (Math.abs(yawRad) > 1e-7) {
      dq = quatMultiply(dq, quatFromAxisAngle([0, 1, 0], yawRad));
    }
    if (Math.abs(pitchRad) > 1e-7) {
      dq = quatMultiply(dq, quatFromAxisAngle([1, 0, 0], pitchRad));
    }
    if (Math.abs(rollRad) > 1e-7) {
      dq = quatMultiply(dq, quatFromAxisAngle([0, 0, -1], rollRad));
    }
    this.craftQuat = quatNormalize(quatMultiply(this.craftQuat, dq));
    this.syncBasisFromQuat();
  }

  // Trigger smooth one-key planetary horizon leveling (F key):
  // Rolls the craft cleanly around its current craftForward axis until the console sits level
  // with the planet's local horizontal plane — zero change to nose aim or inertial velocity!
  /** The cloud the craft is really in, as drawn: 0 clear .. 1 the thick of it; and thin veils. */
  setSurroundings(body: number, veil: number): void {
    this.surroundings = { body, veil };
  }

  triggerHorizonLevel(): void {
    this.levelingHorizon = true;
  }

  // Exact planetary reference up vector (radial outward near/inside planet, blended smoothly toward
  // world +Y ecliptic north in deep space so horizon leveling aligns cleanly with rings & equator).
  getPlanetaryRefUp(): Vec3 {
    const rawUp = normalize3([this.pos[0], this.pos[1] + PLANET_RADIUS_KM, this.pos[2]]);
    const deepBlend = smoothstep(8000.0, 35000.0, this.altKm);
    if (deepBlend <= 0.001) return rawUp;
    return normalize3([
      rawUp[0] * (1 - deepBlend),
      rawUp[1] * (1 - deepBlend) + deepBlend,
      rawUp[2] * (1 - deepBlend),
    ]);
  }

  // Signed roll bank angle (radians) relative to the planet's local horizontal plane (0 = dead level).
  getHorizonRollErrorRad(): number {
    const refUp = this.getPlanetaryRefUp();
    const cf = this.craftForward;
    const projUp = sub3(refUp, scale3(cf, dot3(refUp, cf)));
    if (len3(projUp) < 1e-3) return 0;
    const desiredUp = normalize3(projUp);
    return Math.atan2(dot3(desiredUp, this.craftRight), dot3(desiredUp, this.craftUp));
  }

  private findNextRouteIndex(p: Vec3): number {
    const curAlt = getSphericalAltKm(p);
    // Avoid skipping nearby landmarks in the same altitude band (e.g. Mega-Cyclone Cigar or Signal #1/#2)
    for (let i = 1; i < AUTO_WAYPOINTS.length; i++) {
      const wp = AUTO_WAYPOINTS[i];
      const wpAlt = getSphericalAltKm(wp.pos);
      const d = len3(sub3(chart.place(wp.pos), p));
      if (wpAlt < curAlt - 1.5 || (Math.abs(wpAlt - curAlt) <= 12.0 && d > 1.0 && d < 95.0)) {
        return i;
      }
    }
    return AUTO_WAYPOINTS.length - 1;
  }

  /** Where the craft is in the rings, while they are dense there and near enough to matter. */
  private ring: RingPlace | null = null;
  private feelRings(): void {
    this.ring = null;
    if (this.altKm < 15000 || this.altKm > 95000) return;
    const at = inRings(this.pos);
    if (at.density > 0.05 && Math.abs(at.h) < 24000) this.ring = at;
  }

  /** Nobody tears through the ice: coming down on it the craft slows, so that one arrives among the blocks. */
  private easeIntoRings(): void {
    if (!this.ring) return;
    const pace = ringPace(this.ring.h);
    const n = chart.in(PLANET_RING_NORMAL);
    const off = dot3(this.vel, n);
    let flat = sub3(this.vel, scale3(n, off));
    const speed = len3(flat);
    if (speed > pace.along) flat = scale3(flat, pace.along / speed);
    const closing = off * this.ring.h < 0 || Math.abs(this.ring.h) < 0.03;
    this.vel = add3(flat, scale3(n, closing ? clamp(off, -pace.closing, pace.closing) : off));
  }

  /** Whether this is what calls at present. */
  private isSignal(mark: Vec3): boolean {
    return len3(sub3(chart.place(mark), this.getSignalTarget())) < 0.05;
  }

  // Smooth proximity precision-docking slowdown near fine 3D landmarks (Relay, Empty Pod-02, Cigar, Origin)
  // so both Auto-Nav and manual 6-DOF flight glide smoothly right up to 15-55m inspection range!
  private getLandmarkProximitySpeedCap(): number {
    const dRelay = len3(sub3(chart.place(LANDMARKS.signal1Pos), this.pos));
    const dPod = len3(sub3(chart.place(LANDMARKS.emptyPodPos), this.pos));
    const dOrigin = len3(sub3(chart.place(LANDMARKS.abyssOriginPos), this.pos));
    let cap = Infinity;
    // Once it has been read it holds nobody back.
    if (dRelay < 9.0) cap = Math.min(cap, this.isSignal(LANDMARKS.signal1Pos) ? 0.016 + dRelay * 0.95 : 0.22 + dRelay * 2.5);
    if (dPod < 9.0) cap = Math.min(cap, this.isSignal(LANDMARKS.emptyPodPos) ? 0.011 + dPod * 0.95 : 0.16 + dPod * 2.5);
    // Towards the source everything slows down: hard at first, then more and more gently.
    if (dOrigin < 14000.0) cap = Math.min(cap, 0.35 + Math.min(dOrigin, 120) * 0.13 + clamp(dOrigin - 120, 0, 640) * 0.21 + Math.max(dOrigin - 760, 0) * 0.34);
    return cap;
  }

  /**
   * Whoever flies at what was left here comes to rest in front of it instead of shooting past: the nearer, the
   * slower, and the drift across the way is shed. Flying on past it or away from it nothing holds one back.
   */
  private settleTowards(dt: number, pushing: boolean): void {
    // How far off it begins, and how far before it one stops; the source stops nobody.
    for (const [mark, from, before] of [[LANDMARKS.signal1Pos, 14, 0.032], [LANDMARKS.emptyPodPos, 14, 0.0064], [LANDMARKS.abyssOriginPos, 24000, -1]] as [Vec3, number, number][]) {
      const to = sub3(chart.place(mark), this.pos);
      const d = len3(to);
      if (d > from || !this.isSignal(mark)) continue;
      const way = scale3(to, 1 / Math.max(d, 1e-6));
      const speed = len3(this.vel);
      const along = dot3(this.vel, way);
      const nose = dot3(way, this.craftForward);
      let meant = Math.max(smoothstep(0.86, 0.97, nose), smoothstep(0.93, 0.99, along / Math.max(speed, 1e-6)) * smoothstep(0.2, 0.7, nose));
      // Close to, a small error is a wide angle: once it was meant it stays so, until one turns away from it.
      if (d < 2.5 && meant > 0.5) this.settling = true;
      if (d > 3 || nose < 0) this.settling = false;
      if (this.settling) meant = Math.max(meant, smoothstep(0, 0.35, nose));
      // The source draws in whoever goes roughly its way.
      const draws = before < 0;
      if (draws) meant = smoothstep(0.30, 0.70, nose);
      if (meant <= 0) return;
      const most = draws ? Infinity : 0.85 * Math.max(d - before, 0);
      const next = along > most ? lerp(along, most, meant * (1 - Math.exp(-9 * dt))) : along;
      const shed = pushing || d < 1 ? Math.exp(-(draws ? 6 : lerp(7, 1.8, smoothstep(0.05, 0.6, d))) * meant * dt) : 1;
      this.vel = add3(scale3(way, next), scale3(sub3(this.vel, scale3(way, along)), shed));
      return;
    }
  }

  // Soft gravity-field repulsion shell preventing the player from clipping inside solid 3D landmarks.
  private enforceLandmarkStandOff(): void {
    const guards: Array<{ center: Vec3; minR: number }> = [
      { center: chart.place(LANDMARKS.signal1Pos), minR: 0.017 },
      { center: chart.place(LANDMARKS.emptyPodPos), minR: 0.0042 },
      { center: chart.place(LANDMARKS.cigarMonolithPos), minR: 7.4 },
    ];
    for (let i = 0; i < guards.length; i++) {
      const g = guards[i];
      const dx = this.pos[0] - g.center[0];
      const dy = this.pos[1] - g.center[1];
      const dz = this.pos[2] - g.center[2];
      const d = Math.hypot(dx, dy, dz);
      if (d < g.minR && d > 1e-6) {
        const push = g.minR / d;
        this.pos[0] = g.center[0] + dx * push;
        this.pos[1] = g.center[1] + dy * push;
        this.pos[2] = g.center[2] + dz * push;
        const nx = dx / d;
        const ny = dy / d;
        const nz = dz / d;
        const vn = this.vel[0] * nx + this.vel[1] * ny + this.vel[2] * nz;
        if (vn < 0) {
          this.vel[0] -= nx * vn;
          this.vel[1] -= ny * vn;
          this.vel[2] -= nz * vn;
        }
      }
    }
  }

  // Altitude-adaptive gravity drive reference speed (km/s), tuned for a cohesive ~6-minute full-journey cruise
  // across the 70,000 km gas giant with automatic precision slowdown near fine landmarks!
  private throttleToSpeed(t: number, altKm: number, auto = false): number {
    const aboveAtmo = Math.max(0, altKm - 102.0);
    const belowCloud = Math.max(0, -135.0 - altKm);
    // On its own the craft lets the giant grow slowly: about a hundred seconds down to its air.
    const orbitalCruise = aboveAtmo * (auto ? 0.115 : 0.185);
    const deepEntryBoost = smoothstep(-86.0, -180.0, altKm) * 24.0;
    const deepSlip = belowCloud * 0.16 + deepEntryBoost;
    // By itself it goes on faster where there is far to go: over the cloud tops, through the great hollow;
    // and past the empty pod it lets itself fall.
    const atmoMax = 2.65 + (auto
      ? 0.6 * smoothstep(48.0, 56.0, altKm) + 1.2 * smoothstep(62.0, 78.0, altKm) + 2.6 * smoothstep(90.0, 116.0, altKm)
        + 0.9 * smoothstep(40.0, 24.0, altKm) + 1.3 * smoothstep(-24.0, -52.0, altKm)
      : 0);
    const proxCap = this.getLandmarkProximitySpeedCap();
    const maxForward = Math.min(atmoMax + orbitalCruise + deepSlip, proxCap);
    if (t >= 0) {
      return t * maxForward;
    }
    return t * Math.min(0.85 + (orbitalCruise + deepSlip) * 0.45, proxCap);
  }

  // Weighty, controllable altitude-adaptive Newtonian acceleration (km/s^2)
  private getThrustAccelKmS2(altKm: number): number {
    const aboveAtmo = Math.max(0, altKm - 102.0);
    const belowCloud = Math.max(0, -135.0 - altKm);
    let rawAccel = 0.88 + aboveAtmo * 0.082 + belowCloud * 0.085;
    if (this.ring) {
      const pace = ringPace(this.ring.h);
      rawAccel = Math.min(rawAccel, 1.1 * (pace.closing + pace.along));
    }
    const proxCap = this.getLandmarkProximitySpeedCap();
    return Number.isFinite(proxCap) ? Math.min(rawAccel, Math.max(0.025, proxCap * 0.85)) : rawAccel;
  }

  private bindEvents(): void {
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (this.isInputSuppressed()) return;
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      if (e.button === 1) e.preventDefault();
      this.pointerMoved = 0;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;

      if (e.button === 0 && this.interceptor && this.interceptor.onPointerDown(e)) {
        this.dragMode = 'intercepted';
        this.canvas.setPointerCapture(e.pointerId);
        return;
      }

      if (e.button === 1) {
        this.dragMode = 'roll';
        this.levelingHorizon = false;
      } else if (e.button === 2 || e.altKey) {
        this.dragMode = 'freelook';
        this.recenteringHead = false;
      } else {
        this.dragMode = 'steer';
      }
      this.canvas.classList.add('dragging');
      this.canvas.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (this.dragMode === 'none') return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.pointerMoved += Math.hypot(dx, dy);

      if (this.dragMode === 'intercepted') {
        this.interceptor?.onPointerMove(e);
        return;
      }

      const sensitivity = 0.0029;
      if (this.dragMode === 'steer') {
        if (this.pointerMoved > 4.0 && this.autoNav) {
          this.autoNav = false;
        }
        const yawStep = -dx * sensitivity;
        const pitchStep = -dy * sensitivity;
        this.rotateCraftLocal(yawStep, pitchStep, 0);
        this.angVelYaw = clamp(yawStep * 12.0, -1.8, 1.8);
        this.angVelPitch = clamp(pitchStep * 12.0, -1.8, 1.8);
      } else if (this.dragMode === 'roll') {
        if (this.pointerMoved > 3.0 && this.autoNav) {
          this.autoNav = false;
        }
        this.levelingHorizon = false;
        const rollStep = dx * 0.0048;
        this.rotateCraftLocal(0, 0, rollStep);
        this.angVelRoll = clamp(rollStep * 12.0, -2.4, 2.4);
      } else if (this.dragMode === 'freelook') {
        this.lookYawOffset = wrapAngle(this.lookYawOffset + dx * sensitivity);
        this.lookPitch = clamp(this.lookPitch - dy * sensitivity, -1.50, 1.50);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (this.dragMode === 'none') return;
      const wasClick = this.pointerMoved < 6.0;
      const mode = this.dragMode;
      this.dragMode = 'none';
      this.canvas.classList.remove('dragging');
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }

      if (mode === 'intercepted') {
        this.interceptor?.onPointerUp(e, wasClick);
        return;
      }

      if (mode === 'steer' && wasClick && e.button === 0 && !e.altKey) {
        this.interceptor?.onCanvasClick(e);
      }
    };

    const onDblClick = () => {
      if (this.isInputSuppressed()) return;
      this.recenteringHead = true;
    };

    const onWheel = (e: WheelEvent) => {
      if (this.isInputSuppressed()) return;
      e.preventDefault();
      if (this.interceptor?.onWheel && this.interceptor.onWheel(e)) {
        return;
      }
      const step = -Math.sign(e.deltaY);
      if (this.autoNav) {
        this.throttle = clamp(this.throttle + step * 0.06, -0.25, 1.0);
      } else {
        this.brakeLatched = false;
        const dv = this.getThrustAccelKmS2(this.altKm) * 0.16 * step;
        this.vel[0] += this.craftForward[0] * dv;
        this.vel[1] += this.craftForward[1] * dv;
        this.vel[2] += this.craftForward[2] * dv;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (this.isInputSuppressed()) {
        this.keys.clear();
        return;
      }
      const code = e.code;
      this.keys.add(code);

      if (code === 'KeyG' && !e.repeat) {
        this.autoNav = !this.autoNav;
        this.brakeLatched = false;
        if (this.autoNav) {
          this.routeIndex = this.findNextRouteIndex(this.pos);
          const refMax = Math.max(0.5, this.throttleToSpeed(1.0, this.altKm));
          this.throttle = clamp(Math.max(0.55, this.speedKmS / refMax), 0.15, 0.85);
        }
      } else if (code === 'KeyR' && !e.repeat) {
        this.recenteringHead = true;
      } else if (code === 'KeyF' && !e.repeat) {
        this.levelingHorizon = true;
      } else if (code === 'KeyX' || code === 'Backspace') {
        if (this.autoNav) {
          this.throttle = 0;
        } else {
          this.brakeLatched = true;
        }
      } else if (
        code === 'KeyA' ||
        code === 'KeyD' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space' ||
        code === 'ShiftLeft' ||
        code === 'ShiftRight' ||
        code === 'KeyQ' ||
        code === 'KeyE'
      ) {
        this.autoNav = false;
        this.brakeLatched = false;
        if (code === 'KeyQ' || code === 'KeyE') {
          this.levelingHorizon = false;
        }
      } else if (
        !this.autoNav &&
        (code === 'KeyW' || code === 'KeyS' || code === 'ArrowUp' || code === 'ArrowDown')
      ) {
        this.brakeLatched = false;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    const onBlur = () => {
      this.keys.clear();
      this.dragMode = 'none';
      this.draggedThrottleTarget = null;
      this.canvas.classList.remove('dragging');
    };

    this.canvas.addEventListener('contextmenu', onContextMenu);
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
    this.ring = null;
    this.thrustInput = [0, 0, 0];
    this.angularVelLocal = [0, 0, 0];
    this.levelingHorizon = false;
    this.braking = this.throttle <= 0.01 && this.speedKmS > 0.005;

    let wp = AUTO_WAYPOINTS[Math.min(this.routeIndex, AUTO_WAYPOINTS.length - 1)];
    let target = chart.place(wp.pos);
    let d = len3(sub3(target, this.pos));
    const isFinalOriginWp = this.routeIndex >= AUTO_WAYPOINTS.length - 1;

    // At a thousand kilometres a second a place on the way is passed from far off, or it would have to turn back for it.
    const defaultCapture = this.altKm > 300 ? Math.max(45.0, this.altKm * 0.16) : Math.max(14.0, -this.altKm * 0.1);
    const captureDist = wp.captureDistKm ?? defaultCapture;

    let holdingObservation = false;
    if (!isFinalOriginWp && d < captureDist) {
      const holdDur = wp.holdSeconds ?? 0;
      if (holdDur > 0 && this.waypointHoldTimer < holdDur) {
        holdingObservation = true;
        this.waypointHoldTimer += dt;
      } else {
        this.waypointHoldTimer = 0;
        this.routeIndex++;
        wp = AUTO_WAYPOINTS[Math.min(this.routeIndex, AUTO_WAYPOINTS.length - 1)];
        target = chart.place(wp.pos);
        d = len3(sub3(target, this.pos));
      }
    }

    const toTarget = sub3(this.around(target), this.pos);
    const far = len3(toTarget);
    const dir = far > 1e-5 ? scale3(toTarget, 1.0 / far) : [...this.craftForward];

    // Frame landmarks cleanly during close approach & observation holds (Relay, Cigar, Empty Pod-02, Abyssal Origin)!
    let aimDir: Vec3;
    const lookThreshold = wp.holdSeconds ? 16.0 : 90.0;
    if (wp.lookAt && (holdingObservation || isFinalOriginWp || d < lookThreshold)) {
      const toLook = sub3(chart.place(wp.lookAt), this.pos);
      const lookDir = normalize3(toLook);
      const blend = holdingObservation || isFinalOriginWp ? 1.0 : smoothstep(lookThreshold, lookThreshold * 0.18, d);
      aimDir = normalize3([
        lerp(dir[0], lookDir[0], blend),
        lerp(dir[1], lookDir[1], blend),
        lerp(dir[2], lookDir[2], blend),
      ]);
    } else {
      const entryBlend = smoothstep(2400.0, 130.0, this.altKm);
      aimDir = normalize3([dir[0], dir[1] * (1.0 - 0.65 * entryBlend), dir[2]]);
    }

    const targetQuat = quatLookAt(aimDir, [0, 1, 0]);
    const slerpRate = holdingObservation || isFinalOriginWp ? 2.4 : 1.5;
    const slerpAlpha = 1 - Math.exp(-slerpRate * dt);
    this.craftQuat = quatSlerp(this.craftQuat, targetQuat, slerpAlpha);
    this.syncBasisFromQuat();

    const spd = this.throttleToSpeed(this.throttle, this.altKm, true);
    // Smooth arrival braking for landmark observation holds AND the final Abyssal Origin vantage.
    // Note: getLandmarkProximitySpeedCap() already scales speed smoothly from 9 km down to precision docking range,
    // so only brake sharply in the final ~3.5 * captureDist to avoid double-braking 400m early!
    let arriveScale = 1.0;
    if (holdingObservation) {
      arriveScale = 0.0;
    } else if (isFinalOriginWp) {
      arriveScale = smoothstep(0.25, 10.0, d);
    } else if (wp.holdSeconds && wp.holdSeconds > 0) {
      // It comes to rest there: the nearer, the slower, in some fifteen seconds from ten kilometres off.
      arriveScale = clamp((0.62 * d + 0.0006) / Math.max(spd, 1e-6), 0, 1);
    }
    this.sinceRest += dt;
    // Half round the planet in a few minutes, once it is out of the clouds.
    const cruise = this.altKm > 8000 ? 0 : clamp((this.arcTo(target) - 250) * 0.11, 0, 3600) * clamp(this.throttle, 0, 1) * smoothstep(92, 320, this.altKm);
    // However far the way, speed builds up over some seconds.
    const effSpd = Math.min(Math.max(spd * arriveScale, cruise), 0.3 * Math.exp(Math.max(0, this.sinceRest - 3.5) * 1.35), 0.6 + 1.45 * this.speedKmS);
    const desiredVel: Vec3 = [dir[0] * effSpd, dir[1] * effSpd, dir[2] * effSpd];

    const velDamp = holdingObservation ? 4.2 : 2.2;
    this.vel[0] = damp(this.vel[0], desiredVel[0], velDamp, dt);
    this.vel[1] = damp(this.vel[1], desiredVel[1], velDamp, dt);
    this.vel[2] = damp(this.vel[2], desiredVel[2], velDamp, dt);

    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;
    this.enforceLandmarkStandOff();
    this.altKm = getSphericalAltKm(this.pos);
  }

  /** The voyage has two ends: the planet's innermost core, and somewhere past the rings. */
  private keepWithin(): void {
    const rel = sub3(this.pos, PLANET_CENTER);
    const r = len3(rel);
    const kept = clamp(r, PLANET_RADIUS_KM - 59000, PLANET_RADIUS_KM + 420000);
    if (kept !== r) this.pos = add3(PLANET_CENTER, scale3(rel, kept / Math.max(r, 1)));
  }

  /** How far it is along the ground, km. */
  private arcTo(target: Vec3): number {
    return Math.acos(clamp(dot3(normalize3(sub3(this.pos, PLANET_CENTER)), normalize3(sub3(target, PLANET_CENTER))), -1, 1)) * PLANET_RADIUS_KM;
  }

  /** The way to a place on the other side of the planet leads around it, not through it. */
  private around(target: Vec3): Vec3 {
    if (this.altKm > 8000 || this.altKm < -200) return target;
    const angle = this.arcTo(target) / PLANET_RADIUS_KM;
    if (angle * PLANET_RADIUS_KM < 760) return target;
    const u = normalize3(sub3(this.pos, PLANET_CENTER));
    const v = normalize3(sub3(target, PLANET_CENTER));
    const ahead = normalize3(sub3(v, scale3(u, dot3(u, v))));
    const height = clamp(angle * PLANET_RADIUS_KM * 0.16, 330, 6500);
    const step = Math.min(angle, 0.008 + this.altKm / 26000);
    return add3(PLANET_CENTER, scale3(add3(scale3(u, Math.cos(step)), scale3(ahead, Math.sin(step))), PLANET_RADIUS_KM + height));
  }

  /** Upright where it is, looking a way (0: towards -Z) and up or down from the horizon there, radians. */
  face(yaw: number, pitch: number): void {
    const up = normalize3(sub3(this.pos, PLANET_CENTER));
    const ref: Vec3 = Math.abs(up[2]) < 0.97 ? [0, 0, -1] : [1, 0, 0];
    const north = normalize3(sub3(ref, scale3(up, dot3(ref, up))));
    const east = cross3(north, up);
    const level = add3(scale3(north, Math.cos(yaw)), scale3(east, Math.sin(yaw)));
    const forward = add3(scale3(level, Math.cos(pitch)), scale3(up, Math.sin(pitch)));
    const right = normalize3(cross3(level, up));
    this.craftQuat = quatFromBasis(right, cross3(right, forward), forward);
    this.syncBasisFromQuat();
  }

  /** The map has changed under the craft: everything it has is turned with it. */
  turnMap(turn: (v: Vec3) => Vec3): void {
    this.pos = add3(PLANET_CENTER, turn(sub3(this.pos, PLANET_CENTER)));
    this.vel = turn(this.vel);
    this.craftQuat = quatFromBasis(turn(this.craftRight), turn(this.craftUp), turn(this.craftForward));
    this.syncBasisFromQuat();
  }

  // Unstabilized 2.53g Jovian free-fall during M5 lightning-strike gravity core blackout!
  private stepBlackoutFreeFall(dt: number, gravityCorePower: number): void {
    this.altKm = getSphericalAltKm(this.pos);
    this.thrustInput = [0, 0, 0];
    this.braking = false;
    this.levelingHorizon = false;

    const corePwr = clamp(gravityCorePower, 0, 1);
    const rx = -this.pos[0];
    const ry = -PLANET_RADIUS_KM - this.pos[1];
    const rz = -this.pos[2];
    const dist = Math.max(12000.0, Math.hypot(rx, ry, rz));
    // True 2.53g Jovian gravity (24.79 m/s^2 = 0.02479 km/s^2) uncompensated during core outage
    const gKmS2 = 0.02479 * Math.pow(PLANET_RADIUS_KM / dist, 2) * (1.0 - corePwr);
    this.vel[0] += (rx / dist) * gKmS2 * dt;
    this.vel[1] += (ry / dist) * gKmS2 * dt;
    this.vel[2] += (rz / dist) * gKmS2 * dt;

    // Gentle dense-storm aerodynamic drag
    if (this.altKm < 115.0) {
      const dragMul = Math.exp(-(0.06 + this.localCloudDensity * 0.10) * dt);
      this.vel[0] *= dragMul;
      this.vel[1] *= dragMul;
      this.vel[2] *= dragMul;
    }

    // Subtle unstabilized roll/pitch storm tumble drift while gravity gyros are offline
    const tumbleRoll = (0.24 + 0.12 * Math.sin(this.elapsed * 2.1)) * (1.0 - corePwr);
    const tumblePitch = (-0.09 + 0.06 * Math.cos(this.elapsed * 1.7)) * (1.0 - corePwr);
    this.rotateCraftLocal(0, tumblePitch * dt, tumbleRoll * dt);
    this.angularVelLocal = [tumblePitch, 0, tumbleRoll];

    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;
    this.altKm = getSphericalAltKm(this.pos);
  }

  private stepManualNewtonian(dt: number, gravityCorePower: number): void {
    this.altKm = getSphericalAltKm(this.pos);
    this.feelRings();

    // 1. Local 6-DOF Roll (Q / E or Middle-Drag) + F One-Key Planetary Horizon Leveling
    let rollInput = 0;
    if (this.keys.has('KeyQ')) rollInput -= 1;
    if (this.keys.has('KeyE')) rollInput += 1;

    if (rollInput !== 0 || this.dragMode === 'roll') {
      this.levelingHorizon = false;
    }

    if (this.levelingHorizon) {
      const rollErr = this.getHorizonRollErrorRad();
      if (Math.abs(rollErr) < 0.004) {
        this.rotateCraftLocal(0, 0, rollErr);
        this.angVelRoll = 0;
        this.levelingHorizon = false;
      } else {
        const rollStep = clamp(rollErr * (1 - Math.exp(-8.2 * dt)), -2.8 * dt, 2.8 * dt);
        this.rotateCraftLocal(0, 0, rollStep);
        this.angVelRoll = rollStep / Math.max(dt, 1e-4);
      }
    } else if (this.dragMode !== 'roll') {
      this.angVelRoll = damp(this.angVelRoll, rollInput * 1.75, 8.5, dt);
    }

    if (this.dragMode !== 'steer') {
      this.angVelYaw = damp(this.angVelYaw, 0, 14.0, dt);
      this.angVelPitch = damp(this.angVelPitch, 0, 14.0, dt);
    }

    const residualYaw = this.dragMode === 'steer' ? 0 : this.angVelYaw * dt;
    const residualPitch = this.dragMode === 'steer' ? 0 : this.angVelPitch * dt;
    const rollDelta = this.levelingHorizon || this.dragMode === 'roll' ? 0 : this.angVelRoll * dt;
    if (
      Math.abs(residualYaw) > 1e-6 ||
      Math.abs(residualPitch) > 1e-6 ||
      Math.abs(rollDelta) > 1e-6
    ) {
      this.rotateCraftLocal(residualYaw, residualPitch, rollDelta);
    }
    this.angularVelLocal = [this.angVelPitch, this.angVelYaw, this.angVelRoll];

    // 2. 6-DOF Gravity Thrust in Craft Local Frame + Mouse-Dragged Physical Throttle Lever
    let thrFwd = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) thrFwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) thrFwd -= 1;
    if (thrFwd === 0 && this.draggedThrottleTarget !== null && Math.abs(this.draggedThrottleTarget) >= 0.04) {
      thrFwd = clamp(this.draggedThrottleTarget, -1.0, 1.0);
    }

    let thrRight = 0;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) thrRight += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) thrRight -= 1;

    let thrUp = 0;
    if (this.keys.has('Space')) thrUp += 1;
    if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) thrUp -= 1;

    const corePwr = clamp(gravityCorePower, 0, 1);
    const anyThrust = (Math.abs(thrFwd) > 0.01 || thrRight !== 0 || thrUp !== 0) && corePwr > 0.1;
    if (anyThrust) {
      this.brakeLatched = false;
    }

    this.thrustInput = corePwr > 0.1 ? [thrRight, thrUp, thrFwd] : [0, 0, 0];
    const accel = this.getThrustAccelKmS2(this.altKm) * corePwr;

    if (anyThrust) {
      const ax =
        this.craftForward[0] * thrFwd +
        this.craftRight[0] * thrRight +
        this.craftUp[0] * thrUp;
      const ay =
        this.craftForward[1] * thrFwd +
        this.craftRight[1] * thrRight +
        this.craftUp[1] * thrUp;
      const az =
        this.craftForward[2] * thrFwd +
        this.craftRight[2] * thrRight +
        this.craftUp[2] * thrUp;
      const aLen = Math.hypot(ax, ay, az);
      const thrustMag = Math.min(1.0, Math.hypot(thrFwd, thrRight, thrUp));
      const scale = aLen > 1e-4 ? (accel * thrustMag) / aLen : 0;

      this.vel[0] += ax * scale * dt;
      this.vel[1] += ay * scale * dt;
      this.vel[2] += az * scale * dt;
    }

    // 3. True 2.53g Jovian Gravity (24.79 m/s^2) actively compensated by internal Gravity Core!
    // When gravityCorePower == 1.0, compensation = 100% (allows true stationary hover on X brake).
    // If core power sags or blacks out (M5 lightning strike), uncompensated Jovian gravity pulls craft inward!
    if (corePwr < 0.999) {
      const rx = -this.pos[0];
      const ry = -PLANET_RADIUS_KM - this.pos[1];
      const rz = -this.pos[2];
      const dist = Math.max(12000.0, Math.hypot(rx, ry, rz));
      const gKmS2 = 0.02479 * Math.pow(PLANET_RADIUS_KM / dist, 2) * (1.0 - corePwr);
      this.vel[0] += (rx / dist) * gKmS2 * dt;
      this.vel[1] += (ry / dist) * gKmS2 * dt;
      this.vel[2] += (rz / dist) * gKmS2 * dt;
    }

    // 4. Outer Wilds Match-Velocity / Retro-Brake (X): cancels ALL velocity relative to Jupiter
    const brakeActive =
      (this.keys.has('KeyX') || this.keys.has('Backspace') || this.brakeLatched) && corePwr > 0.1;
    const curSpeed = len3(this.vel);
    this.braking = brakeActive && curSpeed > 0.0005;
    this.brakeFor = brakeActive ? this.brakeFor + dt : 0;

    if (brakeActive) {
      if (curSpeed < 0.0008) {
        this.vel = [0, 0, 0];
        this.brakeLatched = false;
        this.braking = false;
      } else {
        // It takes hold within a moment, and brings the craft to rest in some two seconds from any speed.
        const grip = smoothstep(0, 0.4, this.brakeFor);
        const speedDrop = Math.min(curSpeed, accel * 0.5 * grip * dt);
        const factor = Math.max(0, (curSpeed - speedDrop) / curSpeed) * Math.exp(-1.3 * grip * dt);
        this.vel[0] *= factor;
        this.vel[1] *= factor;
        this.vel[2] *= factor;
      }
    }

    // 5. Physical regime drag: ZERO drag in vacuum space (>115 km); gentle fluid gas resistance inside clouds/interior
    if (this.altKm < 115.0) {
      const atmoIn = smoothstep(115.0, 82.0, this.altKm);
      const deepIn = smoothstep(-140.0, -450.0, this.altKm);
      const dragCoeff = atmoIn * (0.075 + this.localCloudDensity * 0.16) + deepIn * 0.14;
      const dragMul = Math.exp(-dragCoeff * dt);
      this.vel[0] *= dragMul;
      this.vel[1] *= dragMul;
      this.vel[2] *= dragMul;
    }

    // In space and in the deep there is much to pass: not quite as fast there, or it would be over in no time.
    const hurry = lerp(1.85, 1.25, Math.max(smoothstep(300, 4000, this.altKm), smoothstep(-200, -1500, this.altKm)));
    this.sinceRest += dt;
    const maxManualSpd = Math.min(Math.max(1.85, this.throttleToSpeed(1.0, this.altKm) * hurry), 2.2 * Math.exp(Math.max(0, this.sinceRest - 5) * 1.2));
    const spdAfter = len3(this.vel);
    if (spdAfter > maxManualSpd) {
      const clampMul = maxManualSpd / spdAfter;
      this.vel[0] *= clampMul;
      this.vel[1] *= clampMul;
      this.vel[2] *= clampMul;
    }

    this.settleTowards(dt, thrFwd > 0.1);
    this.easeIntoRings();

    // 6. Integrate inertial position relative to Jupiter + gentle landmark repulsion buffer
    this.pos[0] += this.vel[0] * dt;
    this.pos[1] += this.vel[1] * dt;
    this.pos[2] += this.vel[2] * dt;
    this.keepWithin();
    this.enforceLandmarkStandOff();
    this.altKm = getSphericalAltKm(this.pos);

    // 7. Sync cockpit mechanical throttle lever cleanly unless currently mouse-dragged
    if (this.draggedThrottleTarget === null) {
      const refSpd = Math.max(0.5, this.throttleToSpeed(1.0, this.altKm));
      const fwdSpd = dot3(this.vel, this.craftForward);
      const leverTarget = this.braking
        ? 0.0
        : clamp(fwdSpd / refSpd + thrFwd * 0.28, -0.25, 1.0);
      this.throttle = damp(this.throttle, leverTarget, 6.0, dt);
    }
  }

  update(dt: number, nearFlashStrength: number, gravityCorePower = 1.0): void {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;

    if (this.isInputSuppressed()) {
      this.keys.clear();
    }

    if (gravityCorePower < 0.25) {
      // Gravity Core offline (M5 lightning blackout): uncompensated 2.53g free-fall & gyro tumble!
      this.stepBlackoutFreeFall(safeDt, gravityCorePower);
    } else if (this.autoNav) {
      if (this.draggedThrottleTarget === null) {
        if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) {
          this.throttle = clamp(this.throttle + safeDt * 0.52, -0.25, 1.0);
        }
        if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) {
          this.throttle = clamp(this.throttle - safeDt * 0.52, -0.25, 1.0);
        }
      }
      this.stepAutoNav(safeDt);
    } else {
      this.stepManualNewtonian(safeDt, gravityCorePower);
    }

    if (this.recenteringHead) {
      this.lookYawOffset = dampAngle(this.lookYawOffset, 0, 7.0, safeDt);
      this.lookPitch = damp(this.lookPitch, 0, 7.0, safeDt);
      if (Math.abs(wrapAngle(this.lookYawOffset)) < 0.004 && Math.abs(this.lookPitch) < 0.004) {
        this.lookYawOffset = 0;
        this.lookPitch = 0;
        this.recenteringHead = false;
      }
    }

    const inClouds = this.altKm < 110 && this.altKm > -138;
    this.localCloudDensity = damp(this.localCloudDensity, inClouds ? this.surroundings.body : 0, 3.2, safeDt);
    this.localVeil = damp(this.localVeil, inClouds ? this.surroundings.veil : 0, 3.2, safeDt);
    const stormDepthFactor = smoothstep(98.0, 48.0, this.altKm);
    const targetTurb =
      this.localCloudDensity * 0.72 + stormDepthFactor * 0.14 + nearFlashStrength * 0.32;
    this.turbulence = damp(this.turbulence, targetTurb, 3.2, safeDt);
    this.speedKmS = len3(this.vel);

    const cycle = this.elapsed % 1.45;
    const p1 = Math.exp(-Math.pow((cycle - 0.08) / 0.035, 2));
    const p2 = Math.exp(-Math.pow((cycle - 0.24) / 0.04, 2)) * 0.85;
    // Down in the dark there is nothing for it to light.
    // Out in space neither, but among the ice of the rings.
    const lit = Math.max(smoothstep(260.0, 115.0, this.altKm), this.ring ? smoothstep(RING_REACH_ICE_KM, 0.05, Math.abs(this.ring.h)) : 0);
    this.beaconIntensity = Math.max(p1, p2) * lit * (1 - 0.8 * smoothstep(-140, -400, this.altKm));
  }

  getLocalHeadBasis(): { right: Vec3; up: Vec3; forward: Vec3 } {
    const t = this.elapsed;
    const turb = this.turbulence;
    const shakeYaw =
      (Math.sin(t * 7.3) * 0.45 + Math.sin(t * 17.1 + 1.3) * 0.3 + Math.sin(t * 31.7) * 0.15) *
      0.0045 *
      turb;
    const shakePitch =
      (Math.cos(t * 6.1 + 0.7) * 0.5 + Math.sin(t * 19.4) * 0.3 + Math.cos(t * 28.9) * 0.15) *
      0.0052 *
      turb;
    const shakeRoll = (Math.sin(t * 4.7) * 0.6 + Math.cos(t * 13.3) * 0.4) * 0.0085 * turb;

    return buildCameraBasis(
      this.lookYawOffset + shakeYaw,
      clamp(this.lookPitch + shakePitch, -1.53, 1.53),
      shakeRoll
    );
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
    const head = this.getLocalHeadBasis();
    const cr = this.craftRight;
    const cu = this.craftUp;
    const cf = this.craftForward;

    const toWorld = (v: Vec3): Vec3 =>
      normalize3(add3(add3(scale3(cr, v[0]), scale3(cu, v[1])), scale3(cf, -v[2])));

    const right = toWorld(head.right);
    const up = toWorld(head.up);
    const forward = toWorld(head.forward);

    return {
      eye: this.pos,
      right,
      up,
      forward,
      yaw: this.craftYaw + this.lookYawOffset,
      pitch: clamp(this.craftPitch + this.lookPitch, -1.55, 1.55),
      roll: this.craftRoll,
    };
  }

  setActiveSignalTarget(pos: Vec3): void {
    this.activeSignalTarget = [pos[0], pos[1], pos[2]];
  }

  getSignalTarget(): Vec3 {
    if (this.activeSignalTarget) return this.activeSignalTarget;
    return chart.place(this.altKm > 30 ? LANDMARKS.signal1Pos : this.altKm > -85 ? LANDMARKS.emptyPodPos : LANDMARKS.abyssOriginPos);
  }

  getSignalDirection(): Vec3 {
    return normalize3(sub3(this.getSignalTarget(), this.pos));
  }

  /** In the planet's frame. */
  getRouteWaypoints(): Vec3[] {
    return AUTO_ROUTE;
  }
}
