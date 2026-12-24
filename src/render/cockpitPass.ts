// Hard-sci-fi spherical glass-bubble gravity craft interior, recessed radar-green avionics,
// machined linear throttle rail, heavy louvered floor gravity core, and collimated glass vector HUD.
// Renders in craft-local 3D space (eye at origin, forward -Z, up +Y, right +X) into
// the Linear HDR RGBA16F scene target BEFORE Kawase Bloom & ACES Filmic tonemapping.
// Aesthetic: utilitarian aerospace / deep-submersible hardware (matte anodized titanium & carbon composite,
// planar chamfered facets, recessed bezels, crisp 1-2px P31 radar phosphor green, zero cartoon/plastic look).

import { NIGHT, keyLight, sunFrom } from '../world/chart';
import { FULLSCREEN_VERT, UniformCache, createProgram, early } from '../core/gl';
import { Vec3, clamp, cross3, dot3, lerp, normalize3, smoothstep } from '../core/math';
import { PLANET_RADIUS_KM } from '../world/atmosphereConfig';
import { ShipTelemetry } from '../world/shipState';

export interface CockpitRenderParams {
  camLookRight: Vec3;
  camLookUp: Vec3;
  camLookForward: Vec3;
  tanHalfFov: number;
  aspect: number;
  telemetry: ShipTelemetry;
}

// Shared craft-local spherical glass bubble geometry (must match glassWeatherPass.ts!)
export const GLASS_SPHERE_CENTER: Vec3 = [0.0, -0.10, -0.14];
export const GLASS_SPHERE_RADIUS = 1.56;

// Shared machined linear throttle rail placement & 10-deg ergonomic cant (matched between GLSL & hitTestThrottleScreen!)
const RAIL_CENTER_VEC: Vec3 = [0.525, -0.495, -0.785];
const RAIL_COS = 0.98480775;
const RAIL_SIN = 0.17364818;
const RAIL_SLIDE_REAR = 0.072;
const RAIL_SLIDE_FRONT = -0.076;
const GRIP_OFFSET_QR: Vec3 = [-0.020, 0.102, -0.016];

// The notebook lies on a small tray at the pilot's left hand, tilted towards the eye. In its own frame +X runs
// across it, +Y out of its cover, +Z down the page.
const BOOK_AT: Vec3 = [-0.606, -0.447, -0.892];
const BOOK_HALF: [number, number] = [0.067, 0.093];
const BOOK_AXES: [Vec3, Vec3, Vec3] = (() => {
  const turn = 0.46, tilt = 0.62; // towards the pilot, and up at them (radians)
  const x: Vec3 = [Math.cos(turn), 0, -Math.sin(turn)];
  const z: Vec3 = [Math.sin(turn) * Math.cos(tilt), -Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)];
  return [x, cross3(z, x), z];
})();
/** Where the little lamp over it hangs, in the book's frame. */
const BOOK_LAMP: Vec3 = [-0.028, 0.082, -0.066];
const glsl3 = (v: readonly number[]) => `vec3(${v.map((x) => x.toFixed(6)).join(', ')})`;

/** A direction in the world, as the craft has it: +X right, +Y up, -Z ahead. */
export function inCraft(tel: ShipTelemetry, d: Vec3): Vec3 {
  return [dot3(d, tel.craftRight), dot3(d, tel.craftUp), -dot3(d, tel.craftForward)];
}

/** The steady light that falls into the cabin at a height: the rings' and the sky's, the hollow's, the fire's. */
export function lightFromOutside(pos: Vec3, altKm: number, cloud: number, calm: boolean): { above: Vec3; below: Vec3 } {
  // By day there is the sun, and all the bright cloud: from every side, in a ball of glass, and red at dusk.
  const { colour } = keyLight(pos), night = NIGHT;
  const day = colour.map((c, n) => Math.max(0, c - night[n]) * smoothstep(-20, 60, altKm)) as Vec3;
  const at: [number, Vec3, Vec3][] = [
    // height, from above, from below
    [90000, [0.016, 0.018, 0.024], [0.010, 0.011, 0.014]],
    [2000, [0.018, 0.022, 0.032], [0.022, 0.024, 0.030]],
    [80, [0.020, 0.027, 0.040], [0.010, 0.013, 0.018]],
    [10, [0.014, 0.020, 0.026], [0.007, 0.013, 0.016]],
    [-70, [0.010, 0.014, 0.020], [0.014, 0.018, 0.032]],
    [-110, [0.0040, 0.0055, 0.0090], [0.0022, 0.0028, 0.0048]],
    [-160, [0.0024, 0.0032, 0.0050], [0.0012, 0.0014, 0.0022]],
    [-700, [0.0010, 0.0012, 0.0018], [0.0012, 0.0010, 0.0010]],
    [-4500, [0.0040, 0.0010, 0.0008], [0.0480, 0.0070, 0.0030]],
    [-12000, [0.0230, 0.0090, 0.0034], [0.1060, 0.0400, 0.0145]],
    [-20000, [0.0210, 0.0140, 0.0095], [0.0940, 0.0620, 0.0420]],
    [-30000, [0.0170, 0.0165, 0.0180], [0.0720, 0.0690, 0.0760]],
    [-42000, [0.0160, 0.0175, 0.0235], [0.0650, 0.0720, 0.0990]],
    [-52000, [0.0260, 0.0295, 0.0400], [0.1000, 0.1140, 0.1540]],
  ];
  let i = 0;
  while (i < at.length - 2 && altKm < at[i + 1][0]) i++;
  const [h0, a0, b0] = at[i];
  const [h1, a1, b1] = at[i + 1];
  const s = (h: number) => Math.sign(h) * Math.log1p(Math.abs(h) / 60);
  const f = clamp((s(altKm) - s(h0)) / (s(h1) - s(h0)), 0, 1);
  const k = calm ? 0.066 : 1 + 0.45 * clamp(cloud, 0, 1);
  const mix = (a: Vec3, b: Vec3, sun: number): Vec3 => [0, 1, 2].map((n) => lerp(a[n], b[n], f) * k + sun * day[n]) as Vec3;
  return { above: mix(a0, a1, 0.78), below: mix(b0, b1, 0.56) };
}

/** Plain shapes, by signed distance. */
export const SHAPES_GLSL = `
float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

float sdCylinderY(vec3 p, float r, float h) {
  vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

// Regular octagonal prism in XZ for grounded aerospace/submersible faceted deck & collars
float sdOctagonY(vec3 p, float r, float h) {
  vec2 q = abs(p.xz);
  float oct = max(max(q.x, q.y), (q.x + q.y) * 0.70710678) - r;
  float dy = abs(p.y) - h;
  return min(max(oct, dy), 0.0) + length(max(vec2(oct, dy), 0.0));
}
`;

/**
 * The craft's own form, in metres from the pilot's eye: +X right, +Y up, -Z ahead. Needs "uThrottle", and
 * "uBook": 1 when the notebook is in its place.
 */
export const CABIN_FORM_GLSL = `
const vec3 SPHERE_CENTER = vec3(${GLASS_SPHERE_CENTER[0].toFixed(3)}, ${GLASS_SPHERE_CENTER[1].toFixed(3)}, ${GLASS_SPHERE_CENTER[2].toFixed(3)});
const float SPHERE_R = ${GLASS_SPHERE_RADIUS.toFixed(3)};

// Tight bounding box enclosing 100% of solid interior hardware (pedestal, elevated console, rail throttle, rear frame)
const vec3 SOLID_BMIN = vec3(-0.80, -1.02, -1.08);
const vec3 SOLID_BMAX = vec3( 0.80, -0.30,  0.58);

const vec3 CORE_POS = vec3(0.0, -0.822, -0.56);
const vec3 EMITTER_POS = vec3(0.0, -0.495, -0.895);
const vec3 HOLO_POS = vec3(0.0, -0.355, -0.895);
const vec3 RAIL_CENTER = vec3(${RAIL_CENTER_VEC[0].toFixed(3)}, ${RAIL_CENTER_VEC[1].toFixed(3)}, ${RAIL_CENTER_VEC[2].toFixed(3)});

const float MAT_PEDESTAL = 1.0;
const float MAT_CONSOLE = 2.0;
const float MAT_CORE_CAVITY = 3.0;
const float MAT_THROTTLE_METAL = 4.0;
const float MAT_THROTTLE_GRIP = 5.0;
const float MAT_COLLIMATOR = 6.0;
const float MAT_SCREEN_L = 7.0;
const float MAT_SCREEN_R = 8.0;
const float MAT_SEAT = 9.0;
const float MAT_STRAP = 10.0;
const float MAT_COVER = 20.0;
const float MAT_PAPER = 21.0;
const float MAT_RIBBON = 22.0;

const vec3 BOOK_AT = ${glsl3(BOOK_AT)};
const vec3 BOOK_LAMP = ${glsl3(BOOK_LAMP)};
const mat3 BOOK_AXES = mat3(${BOOK_AXES.map(glsl3).join(', ')});
vec3 toBook(vec3 p) { return (p - BOOK_AT) * BOOK_AXES; }

// Transform craft-local point into left (side=-1) or right (side=+1) angled planar avionics wing frame.
// Local frame: +X outward along screen, +Y normal out of screen toward pilot, -Z upward along screen.
// Anchored at y=-0.476, z=-0.895 with 26-deg backward tilt so 100% of both radar screens sit uncropped in view!
vec3 toWingLocal(vec3 p, float side) {
  vec3 q = p - vec3(side * 0.335, -0.476, -0.895);
  // Rotate inward toward pilot around Y (18.3 deg)
  const float cy = 0.94924;
  float sy = side * 0.31456;
  vec3 qy = vec3(q.x * cy + q.z * sy, q.y, -q.x * sy + q.z * cy);
  // Tilt planar screen face back toward pilot's eyes around local X (26 deg)
  const float cx = 0.89879;
  const float sx = 0.43837;
  return vec3(qy.x, qy.y * cx + qy.z * sx, -qy.y * sx + qy.z * cx);
}

// Transform craft-local point into right-side machined linear throttle rail frame (10 deg ergonomic cant)
vec3 toRailLocal(vec3 p) {
  vec3 q = p - RAIL_CENTER;
  const float c = ${RAIL_COS.toFixed(6)};
  const float s = ${RAIL_SIN.toFixed(6)};
  return vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c);
}

// The seat: a pan on a post, a back that leans a little, a rest for the head, and the straps, which hang where
// they were let go.
vec2 seatForm(vec3 p) {
  vec3 q = p - vec3(0.0, -0.705, 0.10);
  // Padded, sewn across; it gives where one sits.
  float sewn = 0.0016 * smoothstep(0.010, 0.0, abs(mod(q.z + 0.040, 0.080) - 0.040));
  float dip = 0.012 * exp(-dot(q.xz, q.xz) * 26.0);
  float pan = (length(max(abs(q + vec3(0.0, dip, 0.0)) - vec3(0.200, 0.018, 0.200), 0.0)) - 0.024 + sewn) * 0.9;
  float post = sdCylinderY(p - vec3(0.0, -0.785, 0.12), 0.050, 0.075);
  vec3 b = p - vec3(0.0, -0.385, 0.335);
  b = vec3(b.x, b.y * 0.978 + b.z * 0.208, b.z * 0.978 - b.y * 0.208);
  vec3 bw = vec3(b.x * (1.0 + 0.30 * smoothstep(-0.10, 0.30, b.y)), b.yz);
  float across = 0.0016 * smoothstep(0.010, 0.0, abs(mod(b.y + 0.045, 0.090) - 0.045)) * step(b.z, 0.0);
  float back = (length(max(abs(bw) - vec3(0.182, 0.275, 0.016), 0.0)) - 0.022 + across) * 0.85;
  back = max(back, -(length(b * vec3(1.0, 0.62, 1.0) - vec3(0.0, 0.02, -0.30)) - 0.292));
  float head = length(max(abs(b - vec3(0.0, 0.392, -0.008)) - vec3(0.082, 0.040, 0.014), 0.0)) - 0.026;
  head = min(head, sdBox(vec3(abs(b.x) - 0.040, b.y - 0.32, b.z), vec3(0.006, 0.05, 0.006)));
  float s = abs(p.x) - 0.085;
  vec3 st = vec3(s - 0.030 * sin(p.y * 7.0), b.y - 0.03, b.z + 0.046 + 0.012 * sin(p.y * 9.0));
  float strap = sdBox(st, vec3(0.019, 0.235, 0.0025)) * 0.8;
  // Their buckles, at the lower ends.
  strap = min(strap, sdBox(st + vec3(0.0, 0.235, 0.002), vec3(0.015, 0.024, 0.005)) * 0.8);
  float seat = min(min(pan, post), min(back, head));
  return strap < seat ? vec2(strap, MAT_STRAP) : vec2(seat, MAT_SEAT);
}

// Returns vec2(signedDistance, materialId) for grounded hard-sci-fi interior hardware.
// Uses mathematically exact bounding-box branch guards to minimize ALU/register pressure at 2560x1600!
vec2 mapInterior(vec3 p) {
  // -------------------------------------------------------------------------
  // 1. Compact Faceted Octagonal Floor Pedestal & Grounded Load-Bearing Struts
  // -------------------------------------------------------------------------
  vec3 pf = p - vec3(0.0, -0.884, -0.22);
  vec3 pfScaled = vec3(pf.x, pf.y, pf.z * 0.78);
  float dFloor = sdOctagonY(pfScaled, 0.62, 0.056) - 0.008;

  // Heavy chamfered struts bolting elevated front console & throttle pedestal solidly down into floor deck
  vec3 pSym = vec3(abs(p.x), p.y, p.z);
  float dStrutSide = sdCapsule(pSym, vec3(0.29, -0.835, -0.75), vec3(0.325, -0.505, -0.885), 0.026);
  float dStrutCenter = sdBox(p - vec3(0.0, -0.690, -0.880), vec3(0.088, 0.148, 0.066)) - 0.006;
  dFloor = min(dFloor, min(dStrutSide, dStrutCenter));

  vec2 res = vec2(dFloor, MAT_PEDESTAL);
  if (sdBox(p - vec3(0.0, -0.42, 0.17), vec3(0.25, 0.51, 0.30)) < res.x) {
    vec2 seat = seatForm(p);
    if (seat.x < res.x) res = seat;
  }

  // Heavy chamfered octagonal Gravity Core collar, cavity & angled floor louvers (strictly guarded y < -0.76!)
  if (p.y < -0.76 && p.z < -0.34 && p.z > -0.78 && abs(p.x) < 0.24) {
    vec3 pc = p - CORE_POS;
    float rCore = length(pc.xz);
    float dCoreCollar = max(sdOctagonY(pc - vec3(0.0, 0.004, 0.0), 0.176, 0.012) - 0.004, -(rCore - 0.140));
    res.x = min(res.x, dCoreCollar);

    float dWellCut = max(rCore - 0.140, -(pc.y + 0.036));
    res.x = max(res.x, -dWellCut);

    // No stride may pass over the thin slats: at most as far as to where they are looked for.
    float toSlats = max(rCore - 0.146, max(pc.y - 0.018, -0.032 - pc.y));
    if (toSlats > 0.0) res.x = min(res.x, toSlats + 0.004);
    // 5 heavy dark angled structural shielding louver slats spanning across the recessed well
    if (rCore < 0.146 && pc.y > -0.032 && pc.y < 0.018) {
      float slatPeriod = 0.048;
      float zLocal = mod(pc.z + 0.5 * slatPeriod, slatPeriod) - 0.5 * slatPeriod;
      float sY = pc.y + 0.004;
      vec2 slatRot = vec2(zLocal * 0.8988 - sY * 0.4384, zLocal * 0.4384 + sY * 0.8988);
      float dSlat = max(abs(slatRot.x) - 0.0085, abs(slatRot.y) - 0.0045) - 0.0012;
      dSlat = max(dSlat, rCore - 0.141);
      res.x = min(res.x, dSlat);
    }

    float dCoreBase = sdCylinderY(pc - vec3(0.0, -0.032, 0.0), 0.140, 0.005);
    if (dCoreBase < res.x) {
      res = vec2(dCoreBase, MAT_CORE_CAVITY);
    }
  }

  // -------------------------------------------------------------------------
  // 2. Center Recessed Optical Collimator Bay at (0.0, -0.495, -0.895)
  // -------------------------------------------------------------------------
  float dCenBound = sdBox(p - vec3(0.0, -0.525, -0.895), vec3(0.28, 0.095, 0.145));
  if (dCenBound < res.x) {
    vec3 pCen = p - vec3(0.0, -0.528, -0.895);
    float dCenBox = sdBox(pCen, vec3(0.148, 0.028, 0.106)) - 0.005;
    float dCenLip = sdBox(p - vec3(0.0, -0.490, -0.991), vec3(0.150, 0.011, 0.012)) - 0.003;
    float dChassisBridge = sdBox(p - vec3(0.0, -0.530, -0.882), vec3(0.242, 0.024, 0.078)) - 0.004;
    dCenBox = min(min(dCenBox, dCenLip), dChassisBridge);

    vec3 pEm = p - EMITTER_POS;
    float rEm = length(pEm.xz);
    float dEmCut = max(rEm - 0.056, -(pEm.y + 0.015));
    dCenBox = max(dCenBox, -dEmCut);
    float dEmRim = max(abs(rEm - 0.061) - 0.006, abs(pEm.y - 0.001) - 0.003) - 0.001;
    dCenBox = min(dCenBox, dEmRim);

    if (dCenBox < res.x) {
      res = vec2(dCenBox, MAT_CONSOLE);
    }
    float dCollimator = sdCylinderY(pEm - vec3(0.0, -0.013, 0.0), 0.055, 0.003);
    if (dCollimator < res.x) {
      res = vec2(dCollimator, MAT_COLLIMATOR);
    }
  }

  // -------------------------------------------------------------------------
  // 3. Left & Right Planar Faceted Avionics Housings + Overhang Glareshields
  // -------------------------------------------------------------------------
  float dWingBound = sdBox(vec3(abs(p.x) - 0.335, p.y + 0.476, p.z + 0.895), vec3(0.20, 0.105, 0.17));
  if (dWingBound < res.x) {
    float side = (p.x >= 0.0) ? 1.0 : -1.0;
    vec3 qw = toWingLocal(p, side);

    float dWingBody = sdBox(qw, vec3(0.160, 0.025, 0.084)) - 0.005;
    float dCowling = sdBox(qw - vec3(0.0, 0.034, -0.078), vec3(0.162, 0.013, 0.018)) - 0.003;
    float dCheek = sdBox(vec3(abs(qw.x) - 0.155, qw.y - 0.026, qw.z + 0.018), vec3(0.010, 0.012, 0.068)) - 0.002;
    dWingBody = min(dWingBody, min(dCowling, dCheek));

    float dRecessCut = sdBox(qw - vec3(0.0, 0.026, 0.004), vec3(0.136, 0.014, 0.058));
    dWingBody = max(dWingBody, -dRecessCut);

    if (dWingBody < res.x) {
      res = vec2(dWingBody, MAT_CONSOLE);
    }
    float dScreen = sdBox(qw - vec3(0.0, 0.015, 0.004), vec3(0.135, 0.004, 0.057));
    if (dScreen < res.x) {
      res = vec2(dScreen, (side < 0.0) ? MAT_SCREEN_L : MAT_SCREEN_R);
    }
  }

  // -------------------------------------------------------------------------
  // 4. Industrial Machined Linear Throttle Rail + Knurled Cylindrical Grip
  // -------------------------------------------------------------------------
  float dRailBound = sdBox(p - vec3(0.500, -0.590, -0.785), vec3(0.145, 0.275, 0.185));
  if (dRailBound < res.x) {
    vec3 qr = toRailLocal(p);
    float dRailHousing = sdBox(qr, vec3(0.040, 0.028, 0.108)) - 0.004;
    // Grounded lower pedestal block + angled stanchion bolting solidly into floor deck
    float dRailBase = sdBox(qr - vec3(0.0, -0.092, 0.006), vec3(0.035, 0.082, 0.094)) - 0.005;
    float dRailStrut = sdCapsule(p, vec3(0.518, -0.645, -0.780), vec3(0.415, -0.840, -0.710), 0.028);
    dRailHousing = min(min(dRailHousing, dRailBase), dRailStrut);

    float dSlotCut = sdBox(qr - vec3(0.0, 0.024, 0.0), vec3(0.008, 0.020, 0.084));
    dRailHousing = max(dRailHousing, -dSlotCut);

    if (abs(qr.x + 0.014) < 0.016 && abs(qr.z) < 0.082 && qr.y > 0.014) {
      float notchStep = 0.024;
      float zNotch = mod(qr.z + 0.5 * notchStep, notchStep) - 0.5 * notchStep;
      float dDetent = sdBox(vec3(qr.x + 0.013, qr.y - 0.031, zNotch), vec3(0.008, 0.006, 0.0022));
      dRailHousing = max(dRailHousing, -dDetent);
    }

    if (dRailHousing < res.x) {
      res = vec2(dRailHousing, MAT_CONSOLE);
    }

    // Sliding linear throttle carriage + heavy knurled cylindrical grip handle (exact zSlide +0.072..-0.076!)
    float tNorm = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0);
    float zSlide = mix(${RAIL_SLIDE_REAR.toFixed(3)}, ${RAIL_SLIDE_FRONT.toFixed(3)}, tNorm);
    vec3 qc = qr - vec3(0.0, 0.024, zSlide);

    float dCarriage = sdBox(qc, vec3(0.015, 0.010, 0.016)) - 0.002;
    vec3 qStalk = qc - vec3(0.0, 0.040, -0.007);
    vec3 qStalkRot = vec3(qStalk.x, qStalk.y * 0.9659 - qStalk.z * 0.2588, qStalk.y * 0.2588 + qStalk.z * 0.9659);
    float dStalk = sdBox(qStalkRot, vec3(0.0072, 0.038, 0.010)) - 0.002;

    vec3 qGrip = qc - vec3(-0.020, 0.078, -0.016);
    float dCapL = sdCylinderY(vec3(qGrip.y, qGrip.x + 0.036, qGrip.z), 0.0180, 0.0042) - 0.0012;
    float dCapR = sdCylinderY(vec3(qGrip.y, qGrip.x - 0.036, qGrip.z), 0.0180, 0.0042) - 0.0012;
    float dThrottleMetal = min(min(dCarriage, dStalk), min(dCapL, dCapR));

    float dGripCyl = sdCylinderY(vec3(qGrip.y, qGrip.x, qGrip.z), 0.0168, 0.032) - 0.0015;

    if (dThrottleMetal < res.x) {
      res = vec2(dThrottleMetal, MAT_THROTTLE_METAL);
    }
    if (dGripCyl < res.x) {
      res = vec2(dGripCyl, MAT_THROTTLE_GRIP);
    }
  }

  // -------------------------------------------------------------------------
  // 5. At the left hand a tray with a lamp over it, and on the tray the notebook
  // -------------------------------------------------------------------------
  float dTrayBound = sdBox(p - vec3(-0.575, -0.600, -0.830), vec3(0.185, 0.310, 0.215));
  if (dTrayBound < res.x) {
    vec3 qb = toBook(p);
    float tray = sdBox(qb - vec3(0.0, -0.0060, 0.004), vec3(0.078, 0.0022, 0.106)) - 0.0018;
    tray = min(tray, sdBox(qb - vec3(0.0, 0.0015, 0.1105), vec3(0.078, 0.0085, 0.0016)) - 0.0012);
    // Its arm stands on the deck; the lamp's neck comes round from behind.
    tray = min(tray, sdCapsule(p, BOOK_AT - BOOK_AXES[1] * 0.022, vec3(-0.455, -0.835, -0.640), 0.013));
    float neck = min(sdCapsule(qb, vec3(-0.084, -0.004, -0.088), vec3(-0.090, 0.056, -0.098), 0.0032),
                     sdCapsule(qb, vec3(-0.090, 0.056, -0.098), vec3(-0.056, 0.092, -0.082), 0.0032));
    neck = min(neck, sdCapsule(qb, vec3(-0.058, 0.092, -0.083), BOOK_LAMP + vec3(0.0, 0.006, 0.0), 0.0088));
    if (tray < res.x) res = vec2(tray, MAT_CONSOLE);
    if (neck < res.x) res = vec2(neck, MAT_THROTTLE_METAL);
    if (uBook > 0.5) {
      vec2 half_ = vec2(${BOOK_HALF.map((x) => x.toFixed(4)).join(', ')});
      float boards = min(sdBox(qb - vec3(0.0, -0.0012, 0.0), vec3(half_.x, 0.0010, half_.y)),
                         sdBox(qb - vec3(0.0, 0.0148, 0.0), vec3(half_.x, 0.0010, half_.y))) - 0.0012;
      boards = min(boards, sdBox(qb - vec3(-half_.x, 0.0068, 0.0), vec3(0.0010, 0.0080, half_.y)) - 0.0014);
      // An elastic band holds it shut.
      boards = min(boards, sdBox(qb - vec3(0.047, 0.0068, 0.0), vec3(0.0030, 0.0102, half_.y + 0.0016)) - 0.0004);
      float leaves = sdBox(qb - vec3(0.0015, 0.0068, 0.0), vec3(half_.x - 0.0035, 0.0068, half_.y - 0.0030));
      vec3 qr = qb - vec3(-0.016, 0.0060, 0.1020);
      float ribbon = sdBox(vec3(qr.x - 0.05 * qr.z, qr.y + 6.0 * qr.z * qr.z, qr.z), vec3(0.0030, 0.0004, 0.0150)) * 0.8;
      if (boards < res.x) res = vec2(boards, MAT_COVER);
      if (leaves < res.x) res = vec2(leaves, MAT_PAPER);
      if (ribbon < res.x) res = vec2(ribbon, MAT_RIBBON);
    }
  }

  return res;
}
`;

const COCKPIT_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uCamLookRight;
uniform vec3 uCamLookUp;
uniform vec3 uCamLookForward;
uniform float uTanHalfFov;
uniform float uAspect;

uniform float uTime;
uniform float uThrottle;
uniform float uBook;
uniform float uBookLight;       // of the little lamp over the notebook
uniform vec3 uThrustInput;
uniform float uBraking;
uniform float uAutoNav;
uniform float uSpeedKmS;
uniform float uTurbulence;
uniform float uLocalCloudDensity;
uniform float uBeaconIntensity;
uniform float uNearFlash;
uniform float uTotalFlash;
uniform vec3 uFlashColor;
uniform float uGravityCorePower;

uniform vec3 uProgradeLocal;   // Craft-local unit velocity direction (+X right, +Y up, -Z forward)
uniform float uHasVelocity;    // 0..1 smooth mask for speedKmS > 0.002
uniform vec3 uSignalLocal;     // Craft-local unit signal direction
uniform float uSignalAzimuth;  // Craft-local signal azimuth (-PI..PI)
uniform float uSignalElev;     // Craft-local signal elevation (-PI/2..PI/2)
uniform float uSignalPulse;    // 0..1 rhythmic signal pulse
uniform vec3 uPlanetUpLocal;   // Craft-local outward planetary radial up vector (blended in deep space)
uniform float uLevelingHorizon; // 1.0 while F one-key planetary horizon leveling is active

uniform float uShieldLoad;     // 0..1 nominal, 1.0..1.45 pressure warning, >=1.45 crush
uniform float uWarningLevel;   // 0..1 pressure warning intensity
uniform float uIntegrity;      // 1.0 intact -> 0.0 imploded
uniform float uCalmPocket;     // 0..1 anomalous calm pocket
uniform float uMapZoom;        // 0 = compact console radar, 1 = expanded centered inspection
uniform float uAltKm;

uniform float uInstrumentDistortion; // 0..1 UAP / Abyssal proximity analog avionics & sensor-bus failure
uniform float uBlackoutIntensity;    // 0..1 direct lightning-strike dead-cabin blackout
uniform vec3 uFlashDir;       // where the lightning is, in the craft's frame
uniform vec4 uGuest;          // a light close outside: where, how strong
uniform vec3 uSun, uSunLight; // the sun: towards it, and what of it gets here
uniform vec4 uCorona;         // the same, for St. Elmo's fire on the glass
uniform vec3 uFromAbove, uFromBelow;  // what falls in from outside all the time
uniform float uBeaconScanProgress;   // 0..1 passive Li Jun relay / Pod-02 capture lock progress
// Always nought, but the compiler cannot know: so it leaves a loop a loop. Unrolled, the whole shape of the cabin was
// compiled two dozen times over, and the first start took seconds longer.
uniform int uNought;

// Hard-sci-fi P31 aviation/radar phosphor green + restrained dark amber + tactical warning red (Linear HDR)
const vec3 COL_RADAR = vec3(0.060, 0.560, 0.240);
const vec3 COL_RADAR_DIM = vec3(0.018, 0.165, 0.072);
const vec3 COL_AMBER_DIM = vec3(0.460, 0.155, 0.022);
const vec3 COL_CRIMSON = vec3(1.180, 0.038, 0.022);
const vec3 COL_CYAN_CALM = vec3(0.080, 0.480, 0.540);

const float PI = 3.14159265;

// Material IDs

${SHAPES_GLSL}
${CABIN_FORM_GLSL}
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Effective cabin avionics power: extinguishes cleanly on blackout and flickers back with uGravityCorePower
float avionicsPower() {
  return clamp(uGravityCorePower, 0.0, 1.0) *
         (1.0 - smoothstep(0.02, 0.42, clamp(uBlackoutIntensity, 0.0, 1.0)));
}

float safeAtan(float y, float x) {
  return (abs(x) + abs(y) < 1e-6) ? 0.0 : atan(y, x);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec2 intersectBox(vec3 ro, vec3 invRd, vec3 bMin, vec3 bMax) {
  vec3 t0 = (bMin - ro) * invRd;
  vec3 t1 = (bMax - ro) * invRd;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tNear = max(max(tmin.x, tmin.y), tmin.z);
  float tFar = min(min(tmax.x, tmax.y), tmax.z);
  return vec2(tNear, tFar);
}

float intersectGlassSphere(vec3 rd) {
  vec3 oc = -SPHERE_CENTER;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - SPHERE_R * SPHERE_R;
  float disc = max(0.0, b * b - c);
  return -b + sqrt(disc);
}

vec3 calcNormal(vec3 p) {
  vec3 n = vec3(0.0);
  for (int i = uNought; i < 4; i++) {
    vec3 e = (vec3(((i + 3) >> 1) & 1, (i >> 1) & 1, i & 1) * 2.0 - 1.0) * 0.0012;
    n += e * mapInterior(p + e).x;
  }
  return normalize(n);
}

// How deep a place lies in a corner, and how free the ways from it to the two lights outside are: a guest close by
// and the sun. All of it is asked in one loop, so that the shape is compiled once for it and not three times.
void feel(vec3 p, vec3 n, out float ao, out float toGuest, out float toSun) {
  bool guest = uGuest.w > 0.002 && dot(n, uGuest.xyz) > -0.25, sun = uSunLight.r > 0.004 && dot(n, uSun) > -0.25;
  float deep = 0.0, w = 0.58, t = 0.012;
  toGuest = 1.0;
  toSun = 1.0;
  for (int i = uNought; i < 23; i++) {
    if (i == 3 && !guest) i = 13;
    if (i == 13) { if (!sun) break; t = 0.012; }
    float h = 0.018 * float((i + 1) * (i + 1));
    float d = mapInterior(i < 3 ? p + n * h : p + n * 0.003 + (i < 13 ? uGuest.xyz : uSun) * t).x;
    if (i < 3) {
      deep += (h - d) * w;
      w *= 0.50;
    } else {
      // Their shadows' edges widen with the distance.
      if (i < 13) toGuest = min(toGuest, smoothstep(-0.05 * t, 0.09 * t + 0.0015, d));
      else toSun = min(toSun, smoothstep(0.0, 0.035 * t + 0.0012, d));
      t *= 1.55;
    }
  }
  ao = clamp(1.0 - deep * 4.8, 0.14, 1.0);
}

// Restrained gravity core thermal state (subtle dark-amber deep in floor louvers; pulsing dark red on overload)
void evalCoreState(out vec3 coreCol, out float corePulse) {
  float pwr = clamp(uGravityCorePower, 0.0, 1.0) *
              (1.0 - smoothstep(0.02, 0.55, clamp(uBlackoutIntensity, 0.0, 1.0)));
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);
  float rate = mix(0.95, 5.4, warn);
  float wave = 0.5 + 0.5 * sin(uTime * rate);
  float beat = mix(0.84 + 0.16 * wave, 0.28 + 0.72 * pow(wave, 2.2), warn);
  coreCol = mix(COL_AMBER_DIM, COL_CRIMSON, smoothstep(0.05, 0.70, warn));
  corePulse = pwr * beat * mix(0.60, 1.25, warn);
}

// Crisp anti-aliased hairline segment helper in 2D screen coordinates
float segDist2D(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// ---------------------------------------------------------------------------
// Left Recessed Precision Instrument Screen (1-2px Radar Green, Zero Text!)
// Upper: Logarithmic Pressure / Shield Margin scale + 8-bar Hull Integrity hairline
// Lower: Logarithmic Inertial Velocity scale + 3-axis Thrust micro-cross + Match-Velocity Brake indicator
// ---------------------------------------------------------------------------
vec3 evalLeftScreen(vec3 p, float tHit) {
  float pwr = avionicsPower();
  if (pwr < 0.01) return vec3(0.0);

  vec3 qw = toWingLocal(p, -1.0);
  // Screen local coords: u in [-1, 1] left-to-right, v in [-1, 1] bottom-to-top (-qw.z is up!)
  vec2 uvRaw = vec2(qw.x / 0.130, -(qw.z - 0.004) / 0.054);
  if (abs(uvRaw.x) > 1.02 || abs(uvRaw.y) > 1.02) return vec3(0.0);

  // Analog CRT horizontal sync slip & sensor-bus failure when approaching non-human UAPs / Origin
  float dist = clamp(uInstrumentDistortion, 0.0, 1.0);
  vec2 uv = uvRaw;
  float busZero = 0.0;
  float busJitA = 0.0;
  float busJitB = 0.0;
  float crtSag = 1.0;
  if (dist > 0.02) {
    float bandId = floor(uvRaw.y * 18.0 + uTime * 7.3);
    float syncTrig = step(1.0 - dist * 0.44, hash11(bandId + floor(uTime * 15.0) * 19.7));
    float hSlip = (hash11(bandId * 3.1 + floor(uTime * 23.0)) - 0.5) * 0.24 * dist * syncTrig;
    uv.x += hSlip;

    float busStep = floor(uTime * 11.0);
    busZero = step(0.86 - dist * 0.48, hash11(busStep * 7.3 + 1.9)) * smoothstep(0.16, 0.55, dist);
    busJitA = (hash11(busStep * 13.7 + 4.1) - 0.5) * 0.62 * dist * (1.0 - busZero);
    busJitB = (hash11(busStep * 21.3 + 8.7) - 0.5) * 0.68 * dist * (1.0 - busZero);
    crtSag = 1.0 - 0.52 * dist * step(0.80, hash11(floor(uTime * 19.0) + 2.3));
  }

  // Convert physical pixel angular size into screen UV units (~1.2px sharp hairline AA!)
  float pxU = max(tHit * uTanHalfFov * 0.0014 / 0.130, 0.0062);
  float pxV = max(tHit * uTanHalfFov * 0.0014 / 0.054, 0.014);
  // Isotropic distance coords (aspect ~ 2.41 : 1)
  vec2 q = vec2(uv.x * 2.41, uv.y);
  float px = max(tHit * uTanHalfFov * 0.0015 / 0.054, 0.015);

  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);
  float warnPulse = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * mix(4.2, 8.0, warn)), 1.8);
  vec3 em = vec3(0.0);

  // 1. Hairline tactical radar frame border & horizontal section divider
  float borderD = abs(max(abs(uvRaw.x) - 0.94, abs(uvRaw.y) - 0.88));
  float borderLine = smoothstep(pxV * 1.15, pxV * 0.25, borderD);
  float divLine = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y - 0.04)) * step(abs(uv.x), 0.90);
  em += COL_RADAR_DIM * (borderLine * 0.55 + divLine * 0.35);

  // 2. UPPER PANEL (v in [0.16..0.76]): Precision Logarithmic Pressure / Shield Margin Scale
  float scaleX = clamp((uv.x + 0.84) / 1.68, 0.0, 1.0);
  float inScale = step(-0.84, uv.x) * step(uv.x, 0.84);

  // Crisp 1.5px baseline ruler at v = 0.48
  float baseLine = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y - 0.48)) * inScale;
  em += COL_RADAR_DIM * baseLine * 0.65;

  // 16 precision vertical graduation ticks (taller major ticks every 4 divisions; redline tick at 1.0 load = 0.69)
  float tickCell = fract(scaleX * 16.0 + 0.5) - 0.5;
  float tickIdx = floor(scaleX * 16.0 + 0.5);
  float isMajor = step(0.95, cos(tickIdx * PI * 0.5));
  float tickH = mix(0.075, 0.145, isMajor);
  float tickLine = smoothstep(pxU * 1.1, pxU * 0.2, abs(tickCell) / 16.0 * 1.68) *
                   step(0.48, uv.y) * step(uv.y, 0.48 + tickH) * inScale;
  vec3 tickCol = mix(COL_RADAR_DIM * 1.15, COL_CRIMSON * 0.55, step(11.0, tickIdx));
  em += tickCol * tickLine;

  // Shield load precision hairline indicator + sharp vernier tick (briefly zeroes or jitters under UAP distortion!)
  float effLoad = uShieldLoad * (1.0 - 0.82 * uCalmPocket);
  float loadNorm = clamp((effLoad / 1.45 + busJitA) * (1.0 - busZero), 0.0, 1.0);
  float loadBar = smoothstep(pxV * 1.5, pxV * 0.35, abs(uv.y - 0.42)) *
                  step(0.0, scaleX) * smoothstep(loadNorm + 0.008, loadNorm - 0.004, scaleX) * inScale;
  // Crisp vertical pointer cursor right at current shield load
  float curX = -0.84 + loadNorm * 1.68;
  float loadCursor = smoothstep(pxU * 1.5, pxU * 0.3, abs(uv.x - curX)) *
                     step(0.32, uv.y) * step(uv.y, 0.66);

  vec3 loadCol = COL_RADAR;
  if (uCalmPocket > 0.5) {
    loadCol = COL_CYAN_CALM;
  } else if (warn > 0.04) {
    loadCol = mix(COL_RADAR, COL_CRIMSON * (0.9 + 0.6 * warnPulse), smoothstep(0.04, 0.45, warn));
  } else {
    loadCol = mix(COL_RADAR, COL_AMBER_DIM * 1.5, smoothstep(0.75, 0.98, effLoad));
  }
  em += loadCol * (loadBar * 0.95 + loadCursor * 1.35);

  // Ultra-thin 8-segment Hull Integrity hairline at v = 0.21
  float segIdx = floor(scaleX * 8.0);
  float segFrac = fract(scaleX * 8.0);
  float segActive = step(segIdx / 8.0, clamp(uIntegrity, 0.0, 1.0) - 0.001);
  float segLine = smoothstep(pxV * 1.25, pxV * 0.25, abs(uv.y - 0.21)) *
                  step(0.08, segFrac) * step(segFrac, 0.92) * inScale;
  vec3 intCol = mix(COL_RADAR * 0.78, COL_CRIMSON * (0.85 + 0.7 * warnPulse), smoothstep(0.95, 0.35, uIntegrity) + warn * 0.5);
  em += intCol * segLine * mix(0.10, 0.88, segActive);

  // 3. LOWER PANEL (v in [-0.76..-0.12]): Logarithmic Inertial Velocity Ruler + Thrust Vector + Brake Status
  // Left 65% (uv.x in [-0.84..+0.26]): Logarithmic speed bar (0 m/s -> 20,000 km/s smoothly!)
  float spdU = clamp((uv.x + 0.84) / 1.10, 0.0, 1.0);
  float inSpd = step(-0.84, uv.x) * step(uv.x, 0.26);
  float spdAxis = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y + 0.44)) * inSpd;
  em += COL_RADAR_DIM * spdAxis * 0.65;

  // Fine velocity ticks (10 divisions)
  float sTickCell = fract(spdU * 10.0 + 0.5) - 0.5;
  float sTick = smoothstep(pxU * 1.1, pxU * 0.2, abs(sTickCell) / 10.0 * 1.10) *
                step(-0.44, uv.y) * step(uv.y, -0.34) * inSpd;
  em += COL_RADAR_DIM * sTick * 0.85;

  // Logarithmic speed normalization (briefly zeroes or jitters erratically under sensor-bus distortion!)
  float rawLogSpd = clamp(log2(1.0 + max(uSpeedKmS, 0.0) * 60.0) / 18.0, 0.0, 1.0);
  float logSpd = clamp((rawLogSpd + busJitB) * (1.0 - busZero), 0.0, 1.0);
  float spdBar = smoothstep(pxV * 1.4, pxV * 0.3, abs(uv.y + 0.50)) *
                 smoothstep(logSpd + 0.01, logSpd - 0.005, spdU) * inSpd;
  float spdPtrX = -0.84 + logSpd * 1.10;
  float spdCursor = smoothstep(pxU * 1.5, pxU * 0.3, abs(uv.x - spdPtrX)) *
                    step(-0.62, uv.y) * step(uv.y, -0.28);
  vec3 spdCol = mix(COL_RADAR, COL_AMBER_DIM * 1.6, uBraking * 0.55);
  em += spdCol * (spdBar * 0.85 + spdCursor * 1.25);

  // Right 35% of lower panel (q centered around (1.42, -0.44)): Thrust Micro-Cross + Match-Velocity Brake Brackets!
  vec2 qThr = q - vec2(1.42, -0.44);
  float thrRing = smoothstep(px * 1.15, px * 0.25, abs(length(qThr) - 0.24));
  float thrCross = (smoothstep(px * 1.0, px * 0.2, abs(qThr.x)) * step(abs(qThr.y), 0.22) +
                    smoothstep(px * 1.0, px * 0.2, abs(qThr.y)) * step(abs(qThr.x), 0.22)) * 0.38;
  em += COL_RADAR_DIM * (thrRing * 0.70 + thrCross);

  // Live 3-axis thrust deflection vector dot (X = strafe, Y = vertical/fwd)
  vec2 thrVec = clamp(vec2(uThrustInput.x, uThrustInput.y * 0.65 + uThrustInput.z * 0.65), vec2(-1.0), vec2(1.0)) * 0.19;
  float thrDot = smoothstep(0.055, 0.016, length(qThr - thrVec));
  float thrLine = smoothstep(px * 1.1, px * 0.2, segDist2D(qThr, vec2(0.0), thrVec));
  float hasThr = smoothstep(0.05, 0.20, length(uThrustInput));
  em += COL_RADAR * (thrDot * mix(0.45, 1.35, hasThr) + thrLine * hasThr * 0.85);

  // Match-Velocity Brake (X) twin crisp vertical clamp brackets flanking the thrust scope
  float brkX = abs(abs(qThr.x) - 0.35);
  float brkBar = smoothstep(px * 1.25, px * 0.25, brkX) * step(abs(qThr.y), 0.22);
  float brkCap = smoothstep(px * 1.25, px * 0.25, abs(abs(qThr.y) - 0.22)) * step(0.28, abs(qThr.x)) * step(abs(qThr.x), 0.36);
  float brkPulse = 0.72 + 0.28 * sin(uTime * 11.0);
  vec3 brkCol = mix(COL_RADAR_DIM * 0.35, COL_RADAR * 1.45 * brkPulse, uBraking);
  em += brkCol * clamp(brkBar + brkCap, 0.0, 1.0);

  // Subtle rolling monochrome CRT interference & phosphor snow when UAP distortion is active
  if (dist > 0.02 && abs(uvRaw.x) < 0.93 && abs(uvRaw.y) < 0.87) {
    float hWave = 0.5 + 0.5 * sin(uvRaw.y * 7.5 + uTime * 12.4);
    float humBar = hWave * hWave * hWave;
    float snow = step(0.955 - dist * 0.12, hash21(floor(uvRaw * vec2(150.0, 64.0)) + vec2(floor(uTime * 27.0))));
    em = em * crtSag + COL_RADAR_DIM * (humBar * 0.28 + snow * 0.95) * dist;
  }

  // Organic CRT vertical-deflection re-ignition flash during staggered blackout reboot
  if (pwr < 0.85) {
    float vSpan = mix(0.04, 1.0, smoothstep(0.04, 0.55, pwr));
    float crtMask = smoothstep(vSpan + 0.06, vSpan - 0.02, abs(uvRaw.y));
    float scanFlash = exp(-abs(uvRaw.y) * 26.0) * (1.0 - smoothstep(0.12, 0.52, pwr)) * 0.85;
    em = em * crtMask + COL_RADAR * scanFlash * step(abs(uvRaw.x), 0.88);
  }

  return em * pwr;
}

// ---------------------------------------------------------------------------
// Right Recessed Precision Instrument Screen (1-2px Radar Green, Zero Text!)
// Upper: 2D Orthogonal Signal Receiver / Bearing Reticle
// Lower: Precision Drive / Throttle Reference Ruler + Recessed Auto-Nav LED
// ---------------------------------------------------------------------------
vec3 evalRightScreen(vec3 p, float tHit) {
  float pwr = avionicsPower();
  if (pwr < 0.01) return vec3(0.0);

  vec3 qw = toWingLocal(p, 1.0);
  vec2 uvRaw = vec2(qw.x / 0.130, -(qw.z - 0.004) / 0.054);
  if (abs(uvRaw.x) > 1.02 || abs(uvRaw.y) > 1.02) return vec3(0.0);

  float dist = clamp(uInstrumentDistortion, 0.0, 1.0);
  vec2 uv = uvRaw;
  float crtSag = 1.0;
  float huntAz = 0.0;
  float huntEl = 0.0;
  float unlockDrop = 0.0;
  if (dist > 0.02) {
    float bandId = floor(uvRaw.y * 18.0 - uTime * 6.7 + 5.1);
    float syncTrig = step(1.0 - dist * 0.44, hash11(bandId + floor(uTime * 14.0) * 23.1));
    uv.x += (hash11(bandId * 4.7 + floor(uTime * 21.0)) - 0.5) * 0.24 * dist * syncTrig;

    float huntStep = floor(uTime * 8.5);
    huntAz = (hash11(huntStep * 9.1 + 3.7) * 2.0 - 1.0) * 0.82 * smoothstep(0.14, 0.72, dist);
    huntEl = (hash11(huntStep * 15.3 + 7.1) * 2.0 - 1.0) * 0.24 * smoothstep(0.14, 0.72, dist);
    unlockDrop = step(0.84 - dist * 0.45, hash11(floor(uTime * 12.0) * 11.3)) * smoothstep(0.22, 0.65, dist);
    crtSag = 1.0 - 0.52 * dist * step(0.80, hash11(floor(uTime * 17.0) + 6.9));
  }

  float pxU = max(tHit * uTanHalfFov * 0.0014 / 0.130, 0.0062);
  float pxV = max(tHit * uTanHalfFov * 0.0014 / 0.054, 0.014);
  vec2 q = vec2(uv.x * 2.41, uv.y);
  float px = max(tHit * uTanHalfFov * 0.0015 / 0.054, 0.015);

  vec3 em = vec3(0.0);

  // 1. Hairline radar frame border & divider
  float borderD = abs(max(abs(uvRaw.x) - 0.94, abs(uvRaw.y) - 0.88));
  float borderLine = smoothstep(pxV * 1.15, pxV * 0.25, borderD);
  float divLine = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y - 0.04)) * step(abs(uv.x), 0.90);
  em += COL_RADAR_DIM * (borderLine * 0.55 + divLine * 0.35);

  // 2. UPPER PANEL (v in [0.14..0.78]): Signal Receiver Bearing Scope (Azimuth + Elevation)
  float azLine = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y - 0.46)) * step(abs(uv.x), 0.84);
  float centerMark = smoothstep(pxU * 1.1, pxU * 0.2, abs(uv.x)) * step(0.22, uv.y) * step(uv.y, 0.70);
  // Subtle azimuth graduation ticks every 30 deg
  float azTickCell = fract((uv.x + 0.84) / 1.68 * 8.0 + 0.5) - 0.5;
  float azTicks = smoothstep(pxU * 1.1, pxU * 0.2, abs(azTickCell) / 8.0 * 1.68) *
                  step(0.41, uv.y) * step(uv.y, 0.51) * step(abs(uv.x), 0.84);
  em += COL_RADAR_DIM * (azLine * 0.60 + centerMark * 0.50 + azTicks * 0.75);

  // Pinpoint Signal Bearing Pip (hunts erratically / loses bearing when UAP distortion is active!)
  float sigU = clamp(mix(clamp(uSignalAzimuth / 1.65, -1.0, 1.0) * 0.80, huntAz, smoothstep(0.18, 0.78, dist)), -0.82, 0.82);
  float rises = sign(uSignalElev) * pow(min(abs(uSignalElev) / 1.35, 1.0), 0.62) * 0.25;   // a little above the line is to show
  float sigV = 0.46 + clamp(mix(rises, huntEl, smoothstep(0.18, 0.78, dist)), -0.26, 0.26);
  vec2 qSig = q - vec2(sigU * 2.41, sigV);
  float rSig = length(qSig);
  float isBehind = max(smoothstep(1.50, 1.72, abs(uSignalAzimuth)), unlockDrop);
  float pulse = (0.65 + 0.75 * uSignalPulse) * (1.0 - 0.62 * unlockDrop);
  float sigCore = mix(
    smoothstep(0.068, 0.020, rSig),
    smoothstep(px * 1.2, px * 0.2, abs(rSig - 0.068)),
    isBehind
  );
  // Subtle receiver phase ring expanding softly with signalPulse (or tightening during beacon scan!)
  float scan = clamp(uBeaconScanProgress, 0.0, 1.0);
  float phaseRingR = mix(0.08 + uSignalPulse * 0.14, mix(0.18, 0.072, scan), step(0.02, scan));
  float phaseRing = smoothstep(px * 1.1, px * 0.2, abs(rSig - phaseRingR)) *
                    mix((1.0 - uSignalPulse) * 0.55, 0.85, step(0.02, scan));
  // It stands on the line, or hangs from it: so one reads above and below as easily as left and right.
  float stem = smoothstep(px * 1.0, px * 0.2, abs(qSig.x)) * step(min(0.46, sigV), uv.y) * step(uv.y, max(0.46, sigV)) * smoothstep(0.055, 0.075, rSig);
  em += COL_RADAR * (sigCore * 1.35 + phaseRing + 0.75 * stem) * pulse;

  // 3. LOWER PANEL (v in [-0.76..-0.12]): Drive Output Hairline Ruler + Tiny Recessed Auto-Nav LED
  float thrU = clamp((uv.x + 0.84) / 1.24, 0.0, 1.0);
  float inThr = step(-0.84, uv.x) * step(uv.x, 0.40);
  float thrAxis = smoothstep(pxV * 1.1, pxV * 0.2, abs(uv.y + 0.44)) * inThr;
  float zeroU = 0.20;
  float zeroTick = smoothstep(pxU * 1.3, pxU * 0.25, abs(thrU - zeroU) * 1.24) *
                   step(-0.60, uv.y) * step(uv.y, -0.28) * inThr;
  float tTicksCell = fract(thrU * 10.0 + 0.5) - 0.5;
  float tTicks = smoothstep(pxU * 1.05, pxU * 0.2, abs(tTicksCell) / 10.0 * 1.24) *
                 step(-0.44, uv.y) * step(uv.y, -0.35) * inThr;
  em += COL_RADAR_DIM * (thrAxis * 0.65 + zeroTick * 1.15 + tTicks * 0.70);

  float curT = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0) * (1.0 - unlockDrop * 0.85);
  float loT = min(zeroU, curT);
  float hiT = max(zeroU, curT);
  float thrBar = smoothstep(pxV * 1.4, pxV * 0.3, abs(uv.y + 0.50)) *
                 step(loT, thrU) * step(thrU, hiT) * inThr;
  float thrCurX = -0.84 + curT * 1.24;
  float thrCursor = smoothstep(pxU * 1.5, pxU * 0.3, abs(uv.x - thrCurX)) *
                    step(-0.62, uv.y) * step(uv.y, -0.28);
  em += COL_RADAR * (thrBar * 0.85 + thrCursor * 1.25);

  // Tiny recessed physical Auto-Nav status LED jewel at lower right corner (q ~ (1.66, -0.44))
  vec2 qLed = q - vec2(1.66, -0.44);
  float rLed = length(qLed);
  float ledBezel = smoothstep(px * 1.2, px * 0.25, abs(rLed - 0.145));
  float ledCore = smoothstep(0.105, 0.035, rLed);
  float navBreath = (0.86 + 0.14 * sin(uTime * 2.0)) * (1.0 - unlockDrop);
  em += COL_RADAR_DIM * ledBezel * 0.65;
  em += mix(vec3(0.008, 0.014, 0.010), COL_RADAR * 1.45 * navBreath, uAutoNav) * ledCore;

  // Rolling monochrome CRT interference & phosphor snow under UAP distortion
  if (dist > 0.02 && abs(uvRaw.x) < 0.93 && abs(uvRaw.y) < 0.87) {
    float hWave = 0.5 + 0.5 * sin(uvRaw.y * 7.5 - uTime * 11.8 + 2.1);
    float humBar = hWave * hWave * hWave;
    float snow = step(0.955 - dist * 0.12, hash21(floor(uvRaw * vec2(150.0, 64.0)) + vec2(floor(uTime * 29.0) + 17.0)));
    em = em * crtSag + COL_RADAR_DIM * (humBar * 0.28 + snow * 0.95) * dist;
  }

  // Organic CRT vertical-deflection re-ignition flash during staggered blackout reboot
  if (pwr < 0.85) {
    float vSpan = mix(0.04, 1.0, smoothstep(0.04, 0.55, pwr));
    float crtMask = smoothstep(vSpan + 0.06, vSpan - 0.02, abs(uvRaw.y));
    float scanFlash = exp(-abs(uvRaw.y) * 26.0) * (1.0 - smoothstep(0.12, 0.52, pwr)) * 0.85;
    em = em * crtMask + COL_RADAR * scanFlash * step(abs(uvRaw.x), 0.88);
  }

  return em * pwr;
}

// Deeply seated low-key thermal/magnetic cavity visible only through floor grating slats when looking down
vec3 shadeGravityCoreCavity(vec3 p, vec3 coreCol, float corePulse) {
  vec3 pc = p - CORE_POS;
  float r = length(pc.xz);
  // Subtle deeply recessed thermal/magnetic emitter core (never flashy neon!)
  float heart = exp(-r * r * 140.0);
  float coils = smoothstep(0.005, 0.001, abs(fract(r * 38.0) - 0.5) - 0.36) * smoothstep(0.138, 0.05, r);
  vec3 base = vec3(0.003, 0.004, 0.005);
  vec3 glow = coreCol * (heart * 0.55 + coils * 0.12) * corePulse;
  return base + glow;
}

// Shade solid grounded matte anodized titanium & carbon-composite interior hardware
vec3 shadeSolid(vec3 p, vec3 rd, vec3 n, float matId, float tHit, vec3 coreCol, float corePulse) {
  float ao, toGuest, toSun;
  feel(p, n, ao, toGuest, toSun);
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);

  if (matId == MAT_CORE_CAVITY) {
    return shadeGravityCoreCavity(p, coreCol, corePulse);
  }

  // Grounded matte aerospace material defaults (bead-blasted dark titanium / carbon composite)
  vec3 albedo = vec3(0.018, 0.020, 0.024);
  float rough = 0.66;
  float metal = 0.38;
  vec3 emissive = vec3(0.0);

  if (matId == MAT_PEDESTAL) {
    // High-frequency bead-blasted composite micro-grain + subtle panel seam lines + tiny bolt dimples
    float grain = noise2(p.xz * 140.0) * 0.55 + noise2(p.xz * 320.0) * 0.45;
    float seamX = smoothstep(0.0028, 0.0008, abs(abs(p.x) - 0.24)) * step(-0.78, p.z) * step(p.z, 0.32);
    float seamZ = smoothstep(0.0028, 0.0008, abs(p.z + 0.28)) * step(abs(p.x), 0.58);
    float seam = max(seamX, seamZ);
    // Tiny dark recessed collar bolt heads around octagonal Gravity Core flange
    vec3 pc = p - CORE_POS;
    float aBolt = safeAtan(pc.z, pc.x);
    float boltCell = fract(aBolt / (PI * 0.25) + 0.5) - 0.5;
    float dBolt = length(vec2(length(pc.xz) - 0.160, boltCell * 0.160 * (PI * 0.25)));
    float boltDimple = smoothstep(0.0052, 0.0022, dBolt) * step(0.7, n.y);

    albedo = vec3(0.016, 0.018, 0.022) * (0.88 + 0.22 * grain) * (1.0 - 0.45 * seam) * (1.0 - 0.55 * boltDimple);
    rough = 0.72;
    metal = 0.30;
  } else if (matId == MAT_SEAT) {
    // Heavy cloth, worn shiny where one leans.
    vec3 b = p * 620.0;
    float weave = 0.5 + 0.25 * (sin(b.x) * sin(b.y + b.z * 0.7) + sin(b.x * 0.71 + b.z) * sin(b.y * 0.83));
    float worn = noise2(p.xy * 9.0 + p.z * 5.0);
    albedo = vec3(0.046, 0.043, 0.041) * (0.72 + 0.42 * weave) * (0.80 + 0.40 * worn);
    rough = 0.88;
    metal = 0.0;
  } else if (matId == MAT_STRAP) {
    float ribs = 0.5 + 0.5 * sin(p.x * 1900.0);
    albedo = vec3(0.080, 0.064, 0.040) * (0.75 + 0.35 * ribs);
    rough = 0.80;
    metal = 0.0;
  } else if (matId == MAT_CONSOLE) {
    // Matte dark anodized aerospace aluminum with brushed micro-grain & corner hex fasteners
    float grain = noise2(p.xz * 190.0 + p.y * 80.0) * 0.6 + noise2(p.xy * 360.0) * 0.4;
    // Tiny dark recessed corner fasteners on center bay flange
    vec2 fCen = abs(p.xz - vec2(0.0, -0.895)) - vec2(0.128, 0.080);
    float boltCen = smoothstep(0.0046, 0.0018, length(fCen)) * step(0.75, n.y);
    // Tiny fasteners on wing bezels
    float side = (p.x >= 0.0) ? 1.0 : -1.0;
    vec3 qw = toWingLocal(p, side);
    vec2 fWing = abs(vec2(qw.x, qw.z - 0.004)) - vec2(0.146, 0.068);
    float boltWing = smoothstep(0.0042, 0.0016, length(fWing)) * step(0.75, n.y);
    float bolt = max(boltCen, boltWing);

    albedo = vec3(0.019, 0.022, 0.026) * (0.90 + 0.20 * grain) * (1.0 - 0.55 * bolt);
    rough = 0.62;
    metal = 0.45;
  } else if (matId == MAT_COLLIMATOR) {
    // Realistic dark recessed anti-reflective optical collimator lens (NO glowing concentric bullseye!)
    vec3 pEm = p - EMITTER_POS;
    float rEm = length(pEm.xz);
    albedo = vec3(0.003, 0.006, 0.005);
    rough = 0.14;
    metal = 0.06;
    // Whisper-dim dark emerald optical lens glint deep inside aperture when radar is powered
    float lensCenter = exp(-rEm * rEm * 1400.0) * 0.042;
    float subtleLensEdge = smoothstep(0.0035, 0.0008, abs(rEm - 0.046)) * 0.028;
    emissive = COL_RADAR * (lensCenter + subtleLensEdge) * avionicsPower();
  } else if (matId == MAT_SCREEN_L) {
    // Recessed matte low-glare instrument glass + razor-sharp radar-green left telemetry
    albedo = vec3(0.004, 0.007, 0.006);
    rough = 0.18;
    metal = 0.05;
    emissive = evalLeftScreen(p, tHit);
  } else if (matId == MAT_SCREEN_R) {
    // Recessed matte low-glare instrument glass + razor-sharp radar-green right telemetry
    albedo = vec3(0.004, 0.007, 0.006);
    rough = 0.18;
    metal = 0.05;
    emissive = evalRightScreen(p, tHit);
  } else if (matId == MAT_THROTTLE_METAL) {
    // Dark brushed anodized titanium carriage & yoke
    float brush = noise2(p.yz * 280.0);
    albedo = vec3(0.028, 0.032, 0.037) * (0.90 + 0.18 * brush);
    rough = 0.42;
    metal = 0.68;
  } else if (matId == MAT_THROTTLE_GRIP) {
    // Industrial diamond-knurled matte dark cylindrical throttle handle (zero cartoon glow bar!)
    vec3 qr = toRailLocal(p);
    float tNorm = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0);
    float zSlide = mix(${RAIL_SLIDE_REAR.toFixed(3)}, ${RAIL_SLIDE_FRONT.toFixed(3)}, tNorm);
    vec3 qGrip = qr - vec3(${GRIP_OFFSET_QR[0].toFixed(3)}, ${GRIP_OFFSET_QR[1].toFixed(3)}, zSlide + ${GRIP_OFFSET_QR[2].toFixed(3)});
    float gAng = safeAtan(qGrip.z, qGrip.y);
    // Crisp cross-hatched diamond knurling micro-relief
    float knurl = sin(qGrip.x * 540.0 + gAng * 22.0) * sin(qGrip.x * 540.0 - gAng * 22.0);
    albedo = vec3(0.017, 0.019, 0.022) * (0.86 + 0.24 * (0.5 + 0.5 * knurl));
    rough = 0.76;
    metal = 0.22;
    // Tiny subtle recessed 2mm status slit on top of grip (quiet radar green, dims with power)
    float slit = smoothstep(0.011, 0.008, abs(qGrip.x)) *
                 smoothstep(0.0022, 0.0008, abs(qGrip.z)) *
                 step(0.011, qGrip.y);
    vec3 slitCol = mix(COL_RADAR * 0.75, COL_CRIMSON * 0.9, clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket));
    emissive = slitCol * slit * avionicsPower();
  }

  else if (matId == MAT_COVER) {
    // Dark leather, worn pale along its edges; pressed into it a small ringed planet.
    vec3 qb = toBook(p);
    float grain = noise2(qb.xz * 520.0) * 0.6 + noise2(qb.xz * 1300.0) * 0.4;
    vec2 edge = vec2(${BOOK_HALF.map((x) => x.toFixed(4)).join(', ')}) - abs(qb.xz);
    float worn = smoothstep(0.0075, 0.0005, min(edge.x, edge.y) + 0.004 * (noise2(qb.xz * 190.0) - 0.5));
    float scuff = smoothstep(0.66, 0.90, noise2(qb.xz * vec2(60.0, 24.0) + 3.0));
    albedo = vec3(0.105, 0.052, 0.028) * (0.70 + 0.55 * grain) + vec3(0.12, 0.080, 0.050) * (0.55 * worn + 0.14 * scuff);
    vec2 e = qb.xz - vec2(0.002, -0.026);
    float globe_ = abs(length(e) - 0.0125) - 0.0008;
    vec2 r = vec2(0.93 * e.x + 0.37 * e.y, 0.93 * e.y - 0.37 * e.x);
    float hoop = (abs(length(r * vec2(1.0, 3.6)) - 0.0245) - 0.0012) * 0.5;
    if (length(e) < 0.0122 && r.y < 0.0) hoop = 1.0;             // it passes behind
    float pressed = smoothstep(0.0009, -0.0003, min(globe_, hoop)) * step(0.013, qb.y);
    albedo *= 1.0 - 0.68 * pressed;
    if (abs(qb.x - 0.047) < 0.0034 && qb.y > 0.0165) albedo = vec3(0.022, 0.020, 0.019) * (0.8 + 0.4 * noise2(qb.zx * vec2(1500.0, 300.0)));
    rough = 0.58;
    metal = 0.0;
  } else if (matId == MAT_PAPER) {
    vec3 qb = toBook(p);
    albedo = vec3(0.46, 0.39, 0.29) * (0.62 + 0.55 * noise2(vec2(qb.y * 5200.0, (qb.x + qb.z) * 40.0)));
    rough = 0.9;
    metal = 0.0;
  } else if (matId == MAT_RIBBON) {
    albedo = vec3(0.32, 0.030, 0.022);
    rough = 0.7;
    metal = 0.0;
  }

  // Physically restrained specular parameters (matte bead-blasted metal, NEVER glossy plastic!)
  vec3 f0 = mix(vec3(0.032), albedo * 1.45 + vec3(0.025), metal);
  float specPow = mix(64.0, 12.0, rough * rough);
  float specScale = mix(0.45, 0.07, rough);

  // 1. Subtle nocturnal sky/cloud ambient fill (keeps faceted silhouette readable without washing blacks)
  float hemi = 0.5 + 0.5 * n.y;
  vec3 ambSky = mix(uFromBelow, uFromAbove, hemi);
  vec3 col = albedo * ambSky * ao;
  // A few hundredths of what is around are thrown back by the blackest surface: by day it is a grey one.
  float broad = smoothstep(0.06, 0.45, uFromAbove.g);
  if (broad > 0.0) {
    float glance = pow(1.0 - max(dot(n, v), 0.0), 4.0) * (1.0 - 0.6 * rough);
    col += (f0 + 0.10 * glance) * mix(uFromBelow, uFromAbove, smoothstep(-0.7, 0.7, reflect(-v, n).y)) * broad * (0.35 + 0.65 * ao);
  }

  // 2. Subtle localized Gravity Core thermal glow (strictly confined around floor louvers!)
  vec3 toCore = (CORE_POS + vec3(0.0, 0.04, 0.0)) - p;
  float dCore2 = dot(toCore, toCore) + 0.04;
  if (dCore2 < 0.45) {
    vec3 lCore = normalize(toCore);
    float ndlC = max(dot(n, lCore), 0.0);
    float fallC = smoothstep(0.45, 0.04, dCore2);
    col += albedo * ndlC * coreCol * (corePulse * 0.14 * fallC / dCore2) * ao;
  }

  // 3. Whisper-soft radar-green spill from HoloGlobe directly onto center collimator & inner wings
  vec3 toHolo = HOLO_POS - p;
  float dHolo2 = dot(toHolo, toHolo) + 0.10;
  vec3 lHolo = normalize(toHolo);
  float ndlH = max(dot(n, lHolo), 0.0);
  vec3 hH = normalize(lHolo + v);
  float specH = pow(max(dot(n, hH), 0.0), specPow) * specScale;
  vec3 holoCol = mix(COL_RADAR, COL_CRIMSON, clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket) * 0.65);
  vec3 holoRad = holoCol * (0.045 * avionicsPower() / dHolo2);
  col += (albedo * ndlH + f0 * specH) * holoRad * (0.55 + 0.45 * ao);

  // The two screens shine at whoever sits there.
  if (matId == MAT_SEAT || matId == MAT_STRAP) {
    for (int k = 0; k < 2; k++) {
      vec3 to = vec3(k == 0 ? -0.330 : 0.330, -0.440, -0.868) - p;
      float dd = dot(to, to);
      to /= sqrt(dd);
      col += albedo * mix(holoCol, vec3(0.30, 0.36, 0.33), 0.45) * (0.34 * avionicsPower() * (0.04 + 0.96 * pow(max(dot(n, to), 0.0), 1.6)) / (0.055 + dd)) * ao;
    }
  }

  // The notebook's own lamp: a warm pool of light on it, and next to nothing beyond.
  if (uBookLight > 0.002) {
    vec3 qb = toBook(p), toLamp = BOOK_LAMP - qb;
    float d2 = dot(toLamp, toLamp);
    if (d2 < 0.10) {
      vec3 nb = n * BOOK_AXES, l = toLamp / sqrt(d2);
      // Under its shade: it shines down the page, not into the eye.
      float beam = smoothstep(0.30, 0.86, dot(l, normalize(vec3(-0.22, 0.90, -0.36))));
      vec3 hL = normalize(BOOK_AXES * l + v);
      float specL = pow(max(dot(n, hL), 0.0), specPow) * specScale;
      vec3 warm = vec3(1.0, 0.66, 0.38) * (uBookLight * 0.0030 * beam * smoothstep(0.10, 0.03, d2) / (d2 + 0.0030));
      col += (albedo * max(dot(nb, l), 0.0) + f0 * specL * 0.7) * warm * (0.4 + 0.6 * ao);
    }
  }

  // 4. External Lightning Flash crisp directional relief across chamfered matte titanium edges!
  float flashStrength = clamp(uNearFlash * 1.55 + uTotalFlash * 0.12, 0.0, 2.2);
  if (flashStrength > 0.005) {
    vec3 lFlash = uFlashDir;
    float ndlF = max(dot(n, lFlash), 0.0) * 0.85 + 0.15 * hemi;
    vec3 hF = normalize(lFlash + v);
    float specF = pow(max(dot(n, hF), 0.0), specPow) * specScale * 1.6;
    col += (albedo * ndlF * 1.75 + f0 * specF) * uFlashColor * flashStrength * ao;
  }

  // Something close outside that shines: as it moves, the shadows of the desk and the levers go round.
  if (uGuest.w > 0.002) {
    vec3 hG = normalize(uGuest.xyz + v);
    col += (albedo * max(dot(n, uGuest.xyz), 0.0) * 2.1 * toGuest + f0 * pow(max(dot(n, hG), 0.0), specPow) * specScale * 1.3 * toGuest + albedo * 0.10)
         * vec3(1.0, 0.975, 0.93) * uGuest.w * ao;
  }

  // The sun itself, hard and from one side; what stands before it throws a shadow.
  float facing = dot(n, uSun);
  if (uSunLight.r > 0.004 && facing > 0.0) {
    vec3 hS = normalize(uSun + v);
    col += (albedo * facing * 0.95 + f0 * pow(max(dot(n, hS), 0.0), specPow) * specScale * 2.0) * uSunLight * toSun;
  }

  if (uCorona.w > 0.002) {
    vec3 hC = normalize(uCorona.xyz + v);
    col += (albedo * max(dot(n, uCorona.xyz), 0.0) * 1.2 + f0 * pow(max(dot(n, hC), 0.0), specPow) * specScale * 1.6)
         * vec3(0.46, 0.42, 1.10) * uCorona.w * ao;
  }

  // 5. Anti-collision crimson beacon faint upper edge kiss (extinguished when craft power is dead)
  float effBeacon = uBeaconIntensity * avionicsPower();
  if (effBeacon > 0.005) {
    vec3 lBeac = normalize(vec3(0.0, 0.92, -0.38));
    float ndlB = max(dot(n, lBeac), 0.0);
    vec3 hB = normalize(lBeac + v);
    float specB = pow(max(dot(n, hB), 0.0), specPow) * specScale * 0.85;
    col += (albedo * ndlB * 0.45 + f0 * specB) * COL_CRIMSON * (effBeacon * 0.18) * ao;
  }

  // Crisp subtle edge rim separating dark matte hardware cleanly from obsidian night clouds
  float rim = pow(1.0 - ndv, 4.2);
  col += (vec3(0.008, 0.012, 0.019) + uFlashColor * flashStrength * 0.065) * rim * ao;

  return col + emissive;
}

// ---------------------------------------------------------------------------
// Collimated Optical Glass Vector HUD (Outer Wilds Reference Frame — Zero Text!)
// Renders 1px hairline phosphor-green optical collimation markers in craft-local 3D space:
// - Boresight forward cross-ticks at (0, 0, -1)
// - Prograde Velocity Marker (+) at +normalize(vel)
// - Retrograde Velocity Marker (x) at -normalize(vel) (pulses gently when braking)
// - Faint Signal Bearing corner bracket at signalDirLocal
// ---------------------------------------------------------------------------
vec3 evalCollimatedHud(vec3 rd) {
  float pwr = avionicsPower();
  float hudVis = smoothstep(0.18, 0.58, pwr) *
                 smoothstep(0.32, 0.05, clamp(uMapZoom, 0.0, 1.0));
  if (hudVis < 0.005) return vec3(0.0);

  // Grounded optical-collimator jitter, intermittent lock dropout & fragmented hairline ticks under UAP distortion
  float dist = clamp(uInstrumentDistortion, 0.0, 1.0);
  vec2 hudJit = vec2(0.0);
  float lockKeep = 1.0;
  float fragKeep = 1.0;
  if (dist > 0.03) {
    float jStep = floor(uTime * 17.0);
    hudJit = (vec2(hash11(jStep * 5.3 + 1.1), hash11(jStep * 9.7 + 4.3)) - 0.5) * 0.0046 * dist;
    lockKeep = 1.0 - step(1.0 - dist * 0.56, hash11(floor(uTime * 13.0) * 7.1 + 2.9)) * smoothstep(0.30, 0.72, dist);
    if (dist > 0.42) {
      float fMask = step(0.42 * smoothstep(0.42, 0.88, dist), hash21(floor(rd.xy * 620.0) + floor(uTime * 16.0)));
      fragKeep = mix(1.0, fMask, smoothstep(0.42, 0.76, dist));
    }
  }
  if (lockKeep * fragKeep < 0.01) return vec3(0.0);

  // Angular pixel width (~1.05px @ 2560x1600, TanHalfFov=0.6745)
  float pxAng = uTanHalfFov * 0.00125;
  vec3 hud = vec3(0.0);

  // 1. Subtle Craft Nose Boresight at (0, 0, -1): four ultra-thin 4-5px ticks with empty center
  float cosFwd = -rd.z;
  if (cosFwd > 0.992) {
    vec2 bf = rd.xy / max(cosFwd, 0.1) + hudJit * 0.35;
    float rB = length(bf);
    if (rB < 0.022) {
      float hTick = smoothstep(pxAng * 1.1, pxAng * 0.2, abs(bf.y)) *
                    step(0.0055, abs(bf.x)) * step(abs(bf.x), 0.0115);
      float vTick = smoothstep(pxAng * 1.1, pxAng * 0.2, abs(bf.x)) *
                    step(0.0055, abs(bf.y)) * step(abs(bf.y), 0.0115);
      hud += COL_RADAR * clamp(hTick + vTick, 0.0, 1.0) * 0.28;
    }
  }

  // 1a. Its mark may lie beyond the rim of the view, or behind the console: then a fine line beside the nose shows
  // which way to turn, the longer the farther.
  float ahead = -uSignalLocal.z;
  float unseen = max(smoothstep(0.84, 0.76, ahead), smoothstep(-0.32, -0.38, uSignalLocal.y));
  if (unseen > 0.01 && cosFwd > 0.98) {
    vec2 bf = rd.xy / max(cosFwd, 0.1) + hudJit;
    vec2 to = normalize(uSignalLocal.xy + vec2(0.0, 1e-4));
    float along = dot(bf, to), off = abs(dot(bf, vec2(-to.y, to.x)));
    float reach = 0.046 + 0.052 * acos(clamp(ahead, -1.0, 1.0)) / PI;
    float shaft = smoothstep(pxAng * 1.2, pxAng * 0.2, off) * step(0.030, along) * step(along, reach);
    float barb = smoothstep(pxAng * 1.2, pxAng * 0.2, abs(off - (reach - along) * 0.62) * 0.85) * step(reach - 0.0095, along) * step(along, reach + 0.0004);
    hud += COL_RADAR * max(shaft, barb) * (0.34 + 0.40 * uSignalPulse) * unseen * lockKeep;
  }

  // 1b. Whisper-thin Collimated Peripheral Artificial Horizon / Bank Indicator (planetary roll awareness!)
  float horizValid = smoothstep(0.95, 0.72, abs(uPlanetUpLocal.z));
  if (horizValid > 0.005 && cosFwd > 0.94) {
    vec2 bf = rd.xy / max(cosFwd, 0.1) + hudJit;
    vec2 up2 = normalize(uPlanetUpLocal.xy + vec2(0.0, 1e-5));
    vec2 right2 = vec2(up2.y, -up2.x);
    float hx = dot(bf, right2);
    float hy = dot(bf, up2);
    float ahx = abs(hx);

    if (ahx > 0.063 && ahx < 0.130 && abs(hy) < 0.014) {
      float wingBar = smoothstep(pxAng * 1.15, pxAng * 0.20, abs(hy)) *
                      smoothstep(0.0675 - pxAng, 0.0685, ahx) *
                      smoothstep(0.1255 + pxAng, 0.1245, ahx);
      // Tiny 0.008 inward downward-pointing corner tips pointing toward planetary nadir (-up2)
      float nadirTip = smoothstep(pxAng * 1.15, pxAng * 0.20, abs(ahx - 0.068)) *
                       smoothstep(-0.0085 - pxAng, -0.0078, hy) *
                       smoothstep(0.0006 + pxAng, -0.0002, hy);
      float levelPulse = 0.82 + 0.18 * sin(uTime * 9.5);
      float horizAlpha = mix(0.24, 0.58 * levelPulse, clamp(uLevelingHorizon, 0.0, 1.0)) * horizValid * lockKeep;
      hud += COL_RADAR * clamp(wingBar + nadirTip, 0.0, 1.0) * horizAlpha;
    }
  }

  // 2. Prograde Velocity Marker (circle + 3 outer wing/fin ticks) at +uProgradeLocal
  if (uHasVelocity > 0.01) {
    float cosPro = dot(rd, uProgradeLocal);
    if (cosPro > 0.988) {
      vec3 upRef = (abs(uProgradeLocal.y) < 0.92) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
      vec3 pRight = normalize(cross(uProgradeLocal, upRef));
      vec3 pUp = cross(pRight, uProgradeLocal);
      vec3 dv = rd - uProgradeLocal * cosPro;
      vec2 pv = vec2(dot(dv, pRight), dot(dv, pUp)) + hudJit;
      float rP = length(pv);
      if (rP < 0.030) {
        float circ = smoothstep(pxAng * 1.2, pxAng * 0.22, abs(rP - 0.0105));
        float wings = smoothstep(pxAng * 1.15, pxAng * 0.2, abs(pv.y)) *
                      step(0.0105, abs(pv.x)) * step(abs(pv.x), 0.0185);
        float fin = smoothstep(pxAng * 1.15, pxAng * 0.2, abs(pv.x)) *
                    step(0.0105, pv.y) * step(pv.y, 0.0170);
        float brkBoost = 1.0 + uBraking * (0.35 + 0.25 * sin(uTime * 10.0));
        hud += COL_RADAR * clamp(circ + wings + fin, 0.0, 1.0) * 0.62 * uHasVelocity * brkBoost * lockKeep;
      }
    }

    // 3. Retrograde Velocity Marker (circle + inner X ticks) at -uProgradeLocal
    vec3 retroDir = -uProgradeLocal;
    float cosRet = dot(rd, retroDir);
    if (cosRet > 0.988) {
      vec3 upRef = (abs(retroDir.y) < 0.92) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
      vec3 rRight = normalize(cross(retroDir, upRef));
      vec3 rUp = cross(rRight, retroDir);
      vec3 dv = rd - retroDir * cosRet;
      vec2 rv = vec2(dot(dv, rRight), dot(dv, rUp)) + hudJit;
      float rR = length(rv);
      if (rR < 0.026) {
        float circ = smoothstep(pxAng * 1.2, pxAng * 0.22, abs(rR - 0.0100));
        // Diagonal inner X ticks
        float d1 = abs(rv.x - rv.y) * 0.70710678;
        float d2 = abs(rv.x + rv.y) * 0.70710678;
        float xCross = smoothstep(pxAng * 1.15, pxAng * 0.2, min(d1, d2)) *
                       step(0.0028, rR) * step(rR, 0.0095);
        float brkPulse = mix(0.48, 0.85 + 0.35 * sin(uTime * 11.5), uBraking);
        vec3 retCol = mix(COL_RADAR, COL_AMBER_DIM * 1.85, uBraking * 0.45);
        hud += retCol * clamp(circ + xCross, 0.0, 1.0) * uHasVelocity * brkPulse * lockKeep;
      }
    }
  }

  // 4. Faint Radar-Green Signal Bearing Corner Bracket + Passive Beacon Capture Lock Ring at uSignalLocal
  float cosSig = dot(rd, uSignalLocal);
  if (cosSig > 0.978) {
    vec3 upRef = (abs(uSignalLocal.y) < 0.92) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 sRight = normalize(cross(uSignalLocal, upRef));
    vec3 sUp = cross(sRight, uSignalLocal);
    vec3 dv = rd - uSignalLocal * cosSig;
    vec2 svSigned = vec2(dot(dv, sRight), dot(dv, sUp)) + hudJit * 1.3;
    vec2 sv = abs(svSigned);
    if (max(sv.x, sv.y) < 0.036) {
      float boxS = 0.0165;
      float cornerH = smoothstep(pxAng * 1.15, pxAng * 0.2, abs(sv.y - boxS)) *
                      step(boxS - 0.0055, sv.x) * step(sv.x, boxS + 0.0008);
      float cornerV = smoothstep(pxAng * 1.15, pxAng * 0.2, abs(sv.x - boxS)) *
                      step(boxS - 0.0055, sv.y) * step(sv.y, boxS + 0.0008);
      float sigAlpha = (0.22 + 0.24 * uSignalPulse) * lockKeep;
      hud += COL_RADAR * clamp(cornerH + cornerV, 0.0, 1.0) * sigAlpha;

      // Whisper-thin radar-green contracting lock bracket ring while capturing Li Jun's Relay / Pod-02!
      float scan = clamp(uBeaconScanProgress, 0.0, 1.0);
      if (scan > 0.02) {
        float rLock = mix(0.0285, 0.0108, smoothstep(0.0, 1.0, scan));
        float dDiam = abs((sv.x + sv.y) * 0.70710678 - rLock * 0.78);
        // Leave subtle gap near axes so it reads as 4 contracting precision diamond brackets
        float diamGap = step(0.0022, min(sv.x, sv.y));
        float lockDiam = smoothstep(pxAng * 1.15, pxAng * 0.2, dDiam) * diamGap * step(sv.x + sv.y, rLock * 1.18);

        // Radial progress sweep arc tightening cleanly from 0 -> 100% capture (zero text!)
        float rCirc = length(svSigned);
        float ang01 = fract(safeAtan(svSigned.x, svSigned.y) / (2.0 * PI) + 1.0);
        float progArc = smoothstep(pxAng * 1.1, pxAng * 0.2, abs(rCirc - (rLock + 0.0032))) *
                        smoothstep(scan + 0.02, scan - 0.01, ang01);
        float lockBoost = 0.42 + 0.36 * smoothstep(0.88, 1.0, scan);
        hud += COL_RADAR * clamp(lockDiam + progArc * 0.85, 0.0, 1.0) * lockBoost;
      }
    }
  }

  return hud * hudVis * fragKeep;
}

// Physical 360-degree ultra-clean spherical glass envelope, subtle reflections, & collimated HUD
vec4 shadeGlassEnvelope(vec3 rd) {
  float tGlass = intersectGlassSphere(rd);
  vec3 pGlass = rd * tGlass;
  vec3 sDir = normalize(pGlass - SPHERE_CENTER);
  vec3 nIn = -sDir;

  float cosInc = clamp(dot(-rd, nIn), 0.0, 1.0);
  float physFres = 0.010 + 0.18 * pow(1.0 - cosInc, 3.8);
  vec2 screenCentered = vUv * 2.0 - 1.0;
  float edgeCurv = pow(clamp(length(screenCentered * vec2(0.84, 0.94)), 0.0, 1.35), 3.0);

  vec3 rRef = reflect(rd, nIn);
  float pwr = avionicsPower();
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);

  vec3 refl = vec3(0.0);

  // 1. Subtle physical inner-glass reflection of the recessed radar-green screens & HoloGlobe
  if (pwr > 0.01 && rRef.y < -0.05) {
    float tPlane = (-0.48 - pGlass.y) / min(rRef.y, -0.05);
    if (tPlane > 0.0 && tPlane < 3.2) {
      vec3 hit = pGlass + rRef * tPlane;
      // Two soft recessed screen patches reflected subtly on lower curved canopy
      float dScreenL = length((hit.xz - vec2(-0.335, -0.895)) * vec2(2.6, 5.2));
      float dScreenR = length((hit.xz - vec2( 0.335, -0.895)) * vec2(2.6, 5.2));
      float scrRef = exp(-dScreenL * dScreenL * 1.4) + exp(-dScreenR * dScreenR * 1.4);
      vec3 scrCol = mix(COL_RADAR, COL_CRIMSON, warn * 0.45 * step(hit.x, 0.0));
      refl += scrCol * scrRef * (0.009 * pwr * smoothstep(-0.05, -0.42, rRef.y) * smoothstep(3.2, 1.2, tPlane));
    }
  }

  // 2. Whisper-subtle HoloGlobe green glass glint on front dome
  if (pwr > 0.01 && uMapZoom < 0.5) {
    vec3 toH = HOLO_POS - pGlass;
    float proj = dot(toH, rRef);
    if (proj > 0.0) {
      float perp2 = dot(toH, toH) - proj * proj;
      float holoRefl = exp(-perp2 * 22.0) * smoothstep(0.20, -0.35, rd.z);
      refl += mix(COL_RADAR, COL_CRIMSON, warn * 0.5) * holoRefl * (0.018 * pwr);
    }
  }

  // 3. The red beacon stands on the crown of the glass: around its foot the glass glows with it, and nowhere else.
  float effBeacon = uBeaconIntensity * pwr;
  if (effBeacon > 0.005 && sDir.y > 0.5) {
    float off = 1.0 - sDir.y;
    refl += COL_CRIMSON * (effBeacon * (0.030 * exp(-off * 90.0) + 0.006 * exp(-off * 14.0)));
  }

  // 4. External electric lightning catching subtle curved optical glass surface
  float flashStrength = clamp(uNearFlash * 1.15 + uTotalFlash * 0.06, 0.0, 1.6);
  if (flashStrength > 0.005) {
    vec2 spUv = vec2(safeAtan(sDir.x, -sDir.z), asin(clamp(sDir.y, -1.0, 1.0)));
    float microSpec = pow(noise2(spUv * 62.0), 3.4) * 0.40 + 0.60;
    float flashRim = (0.009 + edgeCurv * 0.032 + physFres * 0.35) * microSpec;
    refl += uFlashColor * flashStrength * flashRim;
  }

  // 5. Barely perceptible lower structural titanium seal ring where glass mates with lower hull
  vec3 coolRim = vec3(0.005, 0.009, 0.015) * (edgeCurv * 0.45 + physFres * 0.70);
  float lowerSeam = smoothstep(0.012, 0.002, abs(sDir.y + 0.65)) * 0.20;
  vec3 seamCol = vec3(0.012, 0.015, 0.020) * lowerSeam;

  // 6. Collimated optical phosphor-green vector HUD projected cleanly on the glass
  vec3 hudCol = evalCollimatedHud(rd);

  float absorbAlpha = clamp(0.005 + edgeCurv * 0.018 + lowerSeam * 0.45, 0.0, 0.18);
  vec3 outRgb = clamp(refl + coolRim + seamCol + hudCol, vec3(0.0), vec3(6.0));
  return vec4(outRgb, absorbAlpha);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamLookForward +
    uCamLookRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamLookUp * (ndc.y * uTanHalfFov)
  );

  vec3 coreCol;
  float corePulse;
  evalCoreState(coreCol, corePulse);

  // Tight AABB early-out: >80% of 360-degree glass view skips SDF marching completely (~0.3ms GPU!)
  vec3 safeRd = vec3(
    abs(rd.x) < 1e-5 ? (rd.x < 0.0 ? -1e-5 : 1e-5) : rd.x,
    abs(rd.y) < 1e-5 ? (rd.y < 0.0 ? -1e-5 : 1e-5) : rd.y,
    abs(rd.z) < 1e-5 ? (rd.z < 0.0 ? -1e-5 : 1e-5) : rd.z
  );
  vec3 invRd = 1.0 / safeRd;
  vec2 boxHit = intersectBox(vec3(0.0), invRd, SOLID_BMIN, SOLID_BMAX);

  // And another for what stands up behind one: the back of the seat.
  vec2 behind = intersectBox(vec3(0.0), invRd, vec3(-0.24, -0.32, 0.17), vec3(0.24, 0.10, 0.46));
  bool low = boxHit.y > max(boxHit.x, 0.0), high = behind.y > max(behind.x, 0.0);

  if (low || high) {
    float t = max(0.06, min(low ? boxHit.x : 1e9, high ? behind.x : 1e9));
    float tMax = min(max(low ? boxHit.y : 0.0, high ? behind.y : 0.0), 1.54);
    float hitMat = -1.0;

    for (int i = 0; i < 32; i++) {
      vec3 p = rd * t;
      vec2 res = mapInterior(p);
      float d = res.x;
      float pxRadius = t * uTanHalfFov * 0.0013;
      if (d < pxRadius * 0.65) {
        hitMat = res.y;
        break;
      }
      t += d;
      if (t > tMax) break;
    }

    if (hitMat > 0.0) {
      vec3 pHit = rd * t;
      vec3 n = calcNormal(pHit);
      vec3 solidCol = shadeSolid(pHit, rd, n, hitMat, t, coreCol, corePulse);
      solidCol = clamp(solidCol, vec3(0.0), vec3(10.0));
      fragColor = vec4(solidCol, 1.0);
      return;
    }
  }

  fragColor = shadeGlassEnvelope(rd);
}
`;

export class CockpitPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, FULLSCREEN_VERT, COCKPIT_FRAG, 'cockpitPass');
    this.u = new UniformCache(gl, this.program);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create CockpitPass VAO');
    this.vao = vao;
  }

  // Screen-space hit test & 1:1 pointer projection for the physical right-hand linear throttle assembly.
  // normX in [0..1] (left -> right), normY in [0..1] (top -> bottom).
  hitTestThrottleScreen(
    normX: number,
    normY: number,
    params: CockpitRenderParams
  ): { hit: boolean; throttleFromPointer: number } {
    const curThrottle = params.telemetry.throttle;
    const tCur = clamp((curThrottle + 0.25) / 1.25, 0.0, 1.0);

    const r = params.camLookRight;
    const u = params.camLookUp;
    const f = params.camLookForward;
    const tanF = Math.max(params.tanHalfFov, 1e-4);
    const asp = Math.max(params.aspect, 1e-4);

    // Exact inverse of GLSL toRailLocal(p) -> projects rail-local (qrX, qrY, qrZ) to [0..1]^2 screen UV
    const projectRailPoint = (qrX: number, qrY: number, qrZ: number): [number, number, number] => {
      const px = RAIL_CENTER_VEC[0] + qrX * RAIL_COS - qrZ * RAIL_SIN;
      const py = RAIL_CENTER_VEC[1] + qrY;
      const pz = RAIL_CENTER_VEC[2] + qrX * RAIL_SIN + qrZ * RAIL_COS;

      const vx = px * r[0] + py * r[1] + pz * r[2];
      const vy = px * u[0] + py * u[1] + pz * u[2];
      const depth = px * f[0] + py * f[1] + pz * f[2];
      if (depth <= 0.08) return [0, 0, -1];

      const ndcX = vx / (depth * tanF * asp);
      const ndcY = vy / (depth * tanF);
      return [ndcX * 0.5 + 0.5, 0.5 - ndcY * 0.5, depth];
    };

    const rear = projectRailPoint(
      GRIP_OFFSET_QR[0],
      GRIP_OFFSET_QR[1],
      RAIL_SLIDE_REAR + GRIP_OFFSET_QR[2]
    );
    const front = projectRailPoint(
      GRIP_OFFSET_QR[0],
      GRIP_OFFSET_QR[1],
      RAIL_SLIDE_FRONT + GRIP_OFFSET_QR[2]
    );
    const zCur = RAIL_SLIDE_REAR + (RAIL_SLIDE_FRONT - RAIL_SLIDE_REAR) * tCur;
    const cur = projectRailPoint(
      GRIP_OFFSET_QR[0],
      GRIP_OFFSET_QR[1],
      zCur + GRIP_OFFSET_QR[2]
    );

    if (rear[2] <= 0 || front[2] <= 0 || cur[2] <= 0) {
      return { hit: false, throttleFromPointer: curThrottle };
    }

    // Aspect-corrected isotropic [0..1] screen coordinates (1.0 = full viewport height)
    const ptrX = normX * asp;
    const ptrY = normY;
    const rearX = rear[0] * asp;
    const rearY = rear[1];
    const frontX = front[0] * asp;
    const frontY = front[1];

    const abX = frontX - rearX;
    const abY = frontY - rearY;
    const abLen2 = abX * abX + abY * abY;
    const projT =
      abLen2 > 1e-8
        ? clamp(((ptrX - rearX) * abX + (ptrY - rearY) * abY) / abLen2, 0.0, 1.0)
        : tCur;

    const throttleFromPointer = clamp(-0.25 + projT * 1.25, -0.25, 1.0);

    const distHandle = Math.hypot(ptrX - cur[0] * asp, ptrY - cur[1]);
    const segClosestX = rearX + abX * projT;
    const segClosestY = rearY + abY * projT;
    const distHandleSeg = Math.hypot(ptrX - segClosestX, ptrY - segClosestY);

    // Also allow clicking directly on the machined linear slot underneath the handle
    const slotRear = projectRailPoint(0.0, 0.028, RAIL_SLIDE_REAR);
    const slotFront = projectRailPoint(0.0, 0.028, RAIL_SLIDE_FRONT);
    let distSlotSeg = 999.0;
    if (slotRear[2] > 0 && slotFront[2] > 0) {
      const srX = slotRear[0] * asp;
      const srY = slotRear[1];
      const sfX = slotFront[0] * asp;
      const sfY = slotFront[1];
      const sAbX = sfX - srX;
      const sAbY = sfY - srY;
      const sLen2 = sAbX * sAbX + sAbY * sAbY;
      const sT = sLen2 > 1e-8 ? clamp(((ptrX - srX) * sAbX + (ptrY - srY) * sAbY) / sLen2, 0.0, 1.0) : tCur;
      distSlotSeg = Math.hypot(ptrX - (srX + sAbX * sT), ptrY - (srY + sAbY * sT));
    }

    const hit = distHandle <= 0.052 || distHandleSeg <= 0.032 || distSlotSeg <= 0.032;
    return { hit, throttleFromPointer };
  }

  /** The little lamp over the notebook: 0 off, 1 as it is found, 2 bright. */
  bookLamp = 1;

  /** Whether a place on the screen (0..1 from the top left) is on that lamp. */
  hitTestLamp(normX: number, normY: number, params: CockpitRenderParams): boolean {
    const { camLookRight: r, camLookUp: u, camLookForward: f } = params;
    // Its head, and the neck it hangs from.
    return [BOOK_LAMP, [-0.058, 0.092, -0.083] as Vec3].some((place) => {
      const at = [0, 1, 2].map((k) => BOOK_AT[k] + BOOK_AXES[0][k] * place[0] + BOOK_AXES[1][k] * place[1] + BOOK_AXES[2][k] * place[2]) as Vec3;
      const depth = dot3(at, f);
      if (depth < 0.08) return false;
      const x = 0.5 + (0.5 * dot3(at, r)) / (depth * params.tanHalfFov * params.aspect), y = 0.5 - (0.5 * dot3(at, u)) / (depth * params.tanHalfFov);
      return Math.hypot((normX - x) * params.aspect, normY - y) < 0.026;
    });
  }

  /** Whether a place on the screen (0..1 from the top left) is on the notebook. */
  hitTestBook(normX: number, normY: number, params: CockpitRenderParams): boolean {
    const { camLookRight: r, camLookUp: u, camLookForward: f } = params;
    const corners: [number, number][] = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [a, , c] = BOOK_AXES;
      const at = [0, 1, 2].map((k) => BOOK_AT[k] + a[k] * sx * (BOOK_HALF[0] + 0.012) + c[k] * sz * (BOOK_HALF[1] + 0.014)) as Vec3;
      const depth = dot3(at, f);
      if (depth < 0.08) return false;
      corners.push([0.5 + (0.5 * dot3(at, r)) / (depth * params.tanHalfFov * params.aspect), 0.5 - (0.5 * dot3(at, u)) / (depth * params.tanHalfFov)]);
    }
    // On the same side of all four edges.
    let turn = 0;
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[(i + 1) % 4];
      const side = Math.sign((x1 - x0) * (normY - y0) - (y1 - y0) * (normX - x0));
      if (turn !== 0 && side !== turn) return false;
      turn = side;
    }
    return true;
  }

  render(params: CockpitRenderParams): void {
    const gl = this.gl;
    const tel = params.telemetry;

    // Project world-space velocity & mystery signal into exact quaternion craft-local space (+X right, +Y up, -Z fwd)
    const cRight = tel.craftRight;
    const cUp = tel.craftUp;
    const cFwd = tel.craftForward;

    const velX = dot3(tel.vel, cRight);
    const velY = dot3(tel.vel, cUp);
    const velFwd = dot3(tel.vel, cFwd);
    const velLen = Math.hypot(velX, velY, velFwd);
    const progradeLocal: Vec3 =
      velLen > 1e-6 ? [velX / velLen, velY / velLen, -velFwd / velLen] : [0.0, 0.0, -1.0];
    const hasVelocity = clamp((tel.speedKmS - 0.002) / 0.006, 0.0, 1.0);

    const sigX = dot3(tel.signalDirWorld, cRight);
    const sigY = dot3(tel.signalDirWorld, cUp);
    const sigFwd = dot3(tel.signalDirWorld, cFwd);
    const sigLen = Math.hypot(sigX, sigY, sigFwd);
    const signalLocal: Vec3 =
      sigLen > 1e-6 ? [sigX / sigLen, sigY / sigLen, -sigFwd / sigLen] : [0.0, 0.0, -1.0];
    const signalAzimuth = Math.atan2(sigX, sigFwd);
    const signalElev = Math.asin(clamp(sigLen > 1e-6 ? sigY / sigLen : 0.0, -1.0, 1.0));

    // Local outward planetary up vector (blended smoothly toward [0,1,0] above 8,000..35,000 km in deep space)
    const rawUp = normalize3([tel.pos[0], tel.pos[1] + PLANET_RADIUS_KM, tel.pos[2]]);
    const deepBlend = smoothstep(8000.0, 35000.0, tel.altKm);
    const blendedUp: Vec3 = [
      lerp(rawUp[0], 0.0, deepBlend),
      lerp(rawUp[1], 1.0, deepBlend),
      lerp(rawUp[2], 0.0, deepBlend),
    ];
    const bUpLen = Math.hypot(blendedUp[0], blendedUp[1], blendedUp[2]);
    const refUp: Vec3 = bUpLen > 1e-5 ? [blendedUp[0] / bUpLen, blendedUp[1] / bUpLen, blendedUp[2] / bUpLen] : [0.0, 1.0, 0.0];
    const puX = dot3(refUp, cRight);
    const puY = dot3(refUp, cUp);
    const puFwd = dot3(refUp, cFwd);
    const puLen = Math.hypot(puX, puY, puFwd);
    const planetUpLocal: Vec3 =
      puLen > 1e-6 ? [puX / puLen, puY / puLen, -puFwd / puLen] : [0.0, 1.0, 0.0];

    const effectivePower = tel.pressure.imploded ? 0.0 : clamp(tel.gravityCorePower, 0.0, 1.0);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniform3fv(this.u.loc('uCamLookRight'), params.camLookRight);
    gl.uniform3fv(this.u.loc('uCamLookUp'), params.camLookUp);
    gl.uniform3fv(this.u.loc('uCamLookForward'), params.camLookForward);
    gl.uniform1f(this.u.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.u.loc('uAspect'), params.aspect);

    gl.uniform1f(this.u.loc('uTime'), tel.time);
    gl.uniform1f(this.u.loc('uThrottle'), tel.throttle);
    gl.uniform1f(this.u.loc('uBook'), tel.logbookOpen ? 0 : 1);
    // It breathes when there is something new in it.
    const lamp = [0, 0.55, 2.1][this.bookLamp];
    const news = tel.logbookNews ? Math.max(lamp + 0.5, 0.5) + (0.4 + 0.35 * Math.min(1, this.bookLamp)) * Math.sin((tel.time * 2 * Math.PI) / 3.4) : lamp;
    gl.uniform1f(this.u.loc('uBookLight'), news * effectivePower * (1 - smoothstep(0.02, 0.42, tel.blackoutIntensity)));
    gl.uniform3fv(this.u.loc('uThrustInput'), tel.thrustInput);
    gl.uniform1f(this.u.loc('uBraking'), tel.braking ? 1.0 : 0.0);
    // Steady while it flies; it blinks when it has been stopped and waits to go on.
    const waits = tel.autoNav && Math.abs(tel.throttle) < 0.04;
    gl.uniform1f(this.u.loc('uAutoNav'), !tel.autoNav ? 0 : waits ? smoothstep(-0.2, 0.2, Math.sin(tel.time * 3.9)) : 1);
    gl.uniform1f(this.u.loc('uSpeedKmS'), tel.speedKmS);
    gl.uniform1f(this.u.loc('uTurbulence'), tel.turbulence);
    gl.uniform1f(this.u.loc('uLocalCloudDensity'), tel.localCloudDensity);
    gl.uniform1f(this.u.loc('uBeaconIntensity'), tel.beaconIntensity);
    gl.uniform1f(this.u.loc('uNearFlash'), tel.nearFlashStrength);
    gl.uniform1f(this.u.loc('uTotalFlash'), tel.totalFlashEnergy);
    gl.uniform3fv(this.u.loc('uFlashColor'), tel.flashColor);
    gl.uniform3fv(this.u.loc('uFlashDir'), inCraft(tel, tel.flashDir));
    gl.uniform4f(this.u.loc('uGuest'), ...inCraft(tel, tel.guest.dir), tel.guest.strength);
    gl.uniform4f(this.u.loc('uCorona'), ...tel.corona.light.dir, tel.corona.light.strength);
    const outside = lightFromOutside(tel.pos, tel.altKm, tel.localCloudDensity, tel.pressure.inCalmAnomalyPocket);
    const sun = sunFrom(tel.pos, tel.altKm, tel.localCloudDensity);
    gl.uniform3fv(this.u.loc('uSun'), inCraft(tel, sun.dir));
    gl.uniform3fv(this.u.loc('uSunLight'), sun.light);
    gl.uniform3fv(this.u.loc('uFromAbove'), outside.above);
    gl.uniform3fv(this.u.loc('uFromBelow'), outside.below);
    gl.uniform1f(this.u.loc('uGravityCorePower'), effectivePower);

    gl.uniform3fv(this.u.loc('uProgradeLocal'), progradeLocal);
    gl.uniform1f(this.u.loc('uHasVelocity'), hasVelocity);
    gl.uniform3fv(this.u.loc('uSignalLocal'), signalLocal);
    gl.uniform1f(this.u.loc('uSignalAzimuth'), signalAzimuth);
    gl.uniform1f(this.u.loc('uSignalElev'), signalElev);
    gl.uniform1f(this.u.loc('uSignalPulse'), tel.signalPulse);
    gl.uniform3fv(this.u.loc('uPlanetUpLocal'), planetUpLocal);
    gl.uniform1f(this.u.loc('uLevelingHorizon'), tel.levelingHorizon ? 1.0 : 0.0);

    gl.uniform1f(this.u.loc('uShieldLoad'), tel.pressure.shieldLoad);
    gl.uniform1f(this.u.loc('uWarningLevel'), tel.pressure.warningLevel);
    gl.uniform1f(this.u.loc('uIntegrity'), tel.pressure.integrity);
    gl.uniform1f(this.u.loc('uCalmPocket'), tel.pressure.inCalmAnomalyPocket ? 1.0 : 0.0);
    gl.uniform1f(this.u.loc('uMapZoom'), clamp(tel.mapZoom, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uAltKm'), tel.altKm);

    gl.uniform1f(this.u.loc('uInstrumentDistortion'), clamp(tel.instrumentDistortion, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uBlackoutIntensity'), clamp(tel.blackoutIntensity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uBeaconScanProgress'), clamp(tel.beaconScanProgress, 0.0, 1.0));

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

early(FULLSCREEN_VERT, COCKPIT_FRAG);
