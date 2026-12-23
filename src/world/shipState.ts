// Shared telemetry & interface contracts between flight physics, pressure system,
// cockpit glass/weather passes, 3D holographic planetary map, procedural Web Audio engine,
// and diegetic personal logbook.

import { Vec3 } from '../core/math';

export type JovianLayerId =
  | 'exosphere'      // alt > 96 km (deep space -> upper entry limb)
  | 'ammonia'        // 34 .. 96 km (NH3 ice supercells, ~0.5 - 2 bar)
  | 'nh4sh'          // -28 .. 34 km (NH4SH inter-deck chasm & mega-cyclones, ~2 - 8 bar)
  | 'water'          // -140 .. -28 km (deep H2O superstorm layer, ~10 - 60 bar)
  | 'supercritical'  // -12000 .. -140 km (supercritical fluid H2/He ocean, kbar -> 0.5 Mbar)
  | 'metallic'       // -48000 .. -12000 km (liquid metallic hydrogen dynamo zone, 0.5 - 2.5 Mbar)
  | 'core_edge';     // < -48000 km (planetary core boundary & extreme crush zone, > 2.5 Mbar)

export interface PressureTelemetry {
  pressureBar: number;          // Real theoretical Jovian pressure in bar (0 -> 4,000,000+ bar)
  temperatureK: number;         // Theoretical ambient Kelvin (110 K -> 14,000 K near core)
  shieldLoad: number;           // 0..1 nominal, 1.0..1.45 pressure warning zone, >=1.45 crush threshold
  warningLevel: number;         // 0..1 smooth warning pulse intensity (triggers red pulse, glass cracks, groaning)
  integrity: number;            // 1.0 intact -> drains past crush threshold -> 0.0 imploded
  imploded: boolean;            // True once hull catastrophically implodes
  implosionTimer: number;       // Seconds elapsed since implosion (for flash/silence/clean reboot)
  inCalmAnomalyPocket: boolean; // True inside a Layer 3 "Intrusion of the Real" anomalous calm pocket
}

export interface LightningAudioEvent {
  id: number;
  distKm: number;      // 3D distance from craft (for realistic speed-of-sound delay)
  azimuthRad: number;  // Horizontal angle relative to camera gaze (-PI..PI) for stereo panning
  intensity: number;   // 0..1 normalized strike strength
  isDeep: boolean;     // True for lower-layer infrasonic superbolts
}

export type WorldEntityKind =
  | 'uap_orb'       // a light that keeps beside the glass
  | 'beacon_lijun'  // Li Jun's relay, iced over
  | 'cigar'         // a hull with nothing on it
  | 'triangle'      // three lights that keep their distance
  | 'empty_pod'     // the same craft as one's own, with no one in it
  | 'abyss_origin'  // the source, at either of its ends
  | 'lantern';      // a lamp far ahead that blinks twice

export type ExplorationEventId =
  | 'orb'
  | 'beacon'
  | 'leviathan'
  | 'cigar'
  | 'triangle'
  | 'pod'
  | 'blackout'
  | 'origin';

export interface WorldEntityRenderItem {
  kind: WorldEntityKind;
  pos: Vec3;          // World position in km (float64; converted camera-relative on CPU for EntityPass)
  forward: Vec3;      // Unit forward orientation axis in world space
  up: Vec3;           // Unit up orientation axis in world space
  radiusKm: number;   // Primary physical/bounding scale radius in km
  alpha: number;      // 0..1 smooth visibility envelope
  phase: number;      // Continuous animation/rotation/pulse phase
  accent: number;     // Kind-specific modulation (strobe, pulse)
  own?: boolean;      // An empty pod whose instruments are green, as one's own are
}

export interface ShipTelemetry {
  time: number;
  dt: number;
  pos: Vec3;
  vel: Vec3;
  altKm: number;
  speedKmS: number;

  craftYaw: number;
  craftPitch: number;
  craftRoll: number;
  craftRight: Vec3;          // Exact 3D world-space right basis of the craft (from quaternion)
  craftUp: Vec3;             // Exact 3D world-space up basis of the craft (from quaternion)
  craftForward: Vec3;        // Exact 3D world-space forward nose basis of the craft (from quaternion)
  lookYawOffset: number;     // Head free-look yaw inside glass bubble (radians)
  lookPitch: number;         // Head free-look pitch inside glass bubble (radians)

  throttle: number;          // -0.25 .. 1.0 speed lever state (Auto-Nav speed / manual thrust indicator)
  thrustInput: Vec3;         // Craft-local active manual thrust [-1..1] along (right, up, forward)
  angularVelLocal: Vec3;     // Craft-local attitude angular velocity [pitch, yaw, roll] rad/s
  levelingHorizon: boolean;  // True while F one-key planetary horizon leveling is active
  braking: boolean;          // True when Outer Wilds Match-Velocity / retro-brake (X) is active
  autoNav: boolean;
  localCloudDensity: number; // 0..1
  turbulence: number;        // 0..1
  beaconIntensity: number;   // 0..1 periodic crimson anti-collision strobe

  nearFlashStrength: number; // 0..1 nearby lightning intensity
  totalFlashEnergy: number;
  flashColor: Vec3;          // Dominant active electric flash RGB for glass reflections
  stElmoIntensity: number;   // 0..1 electrostatic corona intensity on glass sphere
  rainIntensity: number;     // 0..1 liquid ammonia/water rain & hail intensity on glass sphere

  signalDirWorld: Vec3;      // Unit vector toward active mystery signal
  signalTargetPos: Vec3;     // Active mystery signal world position (km)
  signalDistanceKm: number;
  signalPulse: number;       // 0..1 rhythmic mysterious signal pulse

  gravityCorePower: number;  // 1.0 nominal; drops to 0.0 during lightning strike blackout (M5)
  layerId: JovianLayerId;
  pressure: PressureTelemetry;

  // 3D spatial context & interactive zoom state for the Radar-Green 3D Planetary Map
  trailPoints: Vec3[];       // Recent craft world positions (km)
  routeWaypoints: Vec3[];    // Active Auto-Nav 3D waypoints (km)
  mapZoom: number;           // 0 = compact on console, 1 = expanded centered 3D inspection view
  mapZoomScale: number;      // 1.0 = full planetary view .. 28.0 = magnified local 3D storm sector
  mapInspectYaw: number;     // Interactive orbit yaw (rad) when zoomed in
  mapInspectPitch: number;   // Interactive orbit pitch (rad) when zoomed in
  logbookNews: boolean;      // Something in it has not been read yet
  logbookOpen: boolean;      // True while the physical field notebook is open
  bookPageTurnSeq: number;   // Increments on physical notebook page turn for subtle paper audio

  // Per-frame transient lightning triggers consumed by M3 SoundEngine
  newLightningEvents: LightningAudioEvent[];

  // M4 + M5 Exploration, Non-Human Anomalies & Intrusion of the Real telemetry
  explorationStage: number;           // 0: Signal #1, 1: Signal #2 (Pod-02), 2: Signal #3 (Origin), 3: Free Abyss
  instrumentDistortion: number;       // 0..1 UAP/Abyssal proximity avionics & radar corruption
  blackoutIntensity: number;          // 0..1 direct lightning blackout darkness & avionics loss
  blackoutFlash: number;              // 0..1 momentary blinding hull-strike flash
  gravityAnomalyStrength: number;     // 0..1 local optical/gravity distortion near Abyssal Origin
  leviathanPulse: number;             // 0..1 deep infrasonic presence pulse during leviathan reveal
  leviathanDirWorld: Vec3;            // Unit world vector toward active atmospheric leviathan (3D audio)
  radioEchoActive: number;            // 0..1 eerie distorted long-wave radio call burst
  beaconScanProgress: number;         // 0..1 passive short-range signal capture lock progress (zero text)
  beaconChirpPulse: number;           // 0..1 short-range human transponder ping (Li Jun relay / Pod-02)
  beaconDirWorld: Vec3;               // Unit world vector toward active human beacon (3D audio)
  humanBeaconPos: Vec3 | null;        // Nearby/discovered human hardware world pos (non-human UAPs stay zero-echo!)
  knownPlaces: Vec3[];                // What has been found once stays marked on the map
  worldEntities: WorldEntityRenderItem[]; // Active 3D world entities rendered by EntityPass (max 8)
  /** The living thing in the hollow: drawn by the clouds' own march, as what hides the light. */
  being: { at: Vec3; along: [number, number]; size: number; presence: number; time: number; step: number } | null;
  /** Where most of the lightning's light comes from (world). */
  flashDir: Vec3;
  /** St. Elmo's fire on the glass: its light in the cabin (craft's frame), and what there is to hear of it. */
  corona: { light: { dir: Vec3; strength: number }; events: { dir: Vec3; power: number; again: boolean }[] };
  /** How many times the craft has come through the source. */
  turns: number;
  /** Cracks that have just run through the glass (craft's frame). */
  crackEvents: { dir: Vec3; size: number }[];
  /** Light from something close outside, falling into the cabin. */
  guest: { dir: Vec3; strength: number };
}
