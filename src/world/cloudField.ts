// The lie of the clouds inside the giant: where the decks, canyons, towers, cyclones and hollows are,
// at a scale of kilometres. It is a field of signed distances (km, positive inside cloud), evaluated on
// the graphics card into a volume that follows the craft (atmospherePass.ts); the march adds everything
// finer. From the top down, by altitude above the 1-bar datum:
//
//   +108 .. +92   a thin veil of ammonia ice
//    +92 .. +36   the ammonia deck: thunderheads over a deck cut by canyons and wide openings
//    +36 .. -28   the great hollow: hanging pouches above, columns that join the decks, the cyclones
//    -28 .. -128  the water storms: a second sea of cloud, hollowed by caverns
//
// The cyclone "Mega" goes through all of it: a wall around a clear eye, open to the sky.

import { LANDMARKS } from './atmosphereConfig';

/**
 * The volume: "side" cells across both ways, "layers" of them from the bottom up; the space it covers
 * is in km. It repeats sideways and follows the craft.
 */
export const FIELD = Object.freeze({ side: 256, layers: 128, width: 768, height: 256, bottom: -140 });
/** How far sideways the clouds are drawn before the haze has taken them (km; under half the width). */
export const FIELD_REACH = 368;

const f = (v: number, digits = 2) => v.toFixed(digits);
const xz = (p: readonly number[]) => `vec2(${f(p[0])}, ${f(p[2])})`;

/** Columns that join the two decks around the way down: x, z, radius, lean (km, km, km, km per km). */
const COLUMNS: readonly [number, number, number, number][] = [
  [-66, -254, 8.5, 0.10],
  [-36, -376, 7.0, -0.12],
  [34, -408, 10.0, 0.08],
  [168, -196, 12.5, -0.10],
  [-138, -330, 13.0, 0.06],
  [-104, -152, 9.0, 0.14],
  [222, -352, 11.0, -0.06],
  [-216, -226, 12.0, 0.05],
  [118, -128, 6.5, 0.12],
  [96, -446, 9.0, -0.08],
];

/** Looks up the baked volume. q = (x, altitude, z) in km. */
export const FIELD_SAMPLE_GLSL = `
uniform sampler3D uField;
const float PLANET_2R = 140000.0;
const vec3 FIELD_INV = vec3(1.0 / ${f(FIELD.width, 1)}, 1.0 / ${f(FIELD.width, 1)}, 1.0 / ${f(FIELD.height, 1)});

// World position (km) to (x, altitude, z): the ground falls away with the planet's curve.
vec3 toLocal(vec3 p) { return vec3(p.x, p.y + dot(p.xz, p.xz) / PLANET_2R, p.z); }

// x: signed distance into cloud (km), y: how smooth and streaked (0 billows .. 1 ribbons),
// z: rust (0 ammonia white .. 1 brown), w: thin veil (0..1)
vec4 fieldAt(vec3 q) {
  return textureLod(uField, vec3(q.x, q.z, q.y - ${f(FIELD.bottom, 1)}) * FIELD_INV, 0.0);
}
`;

/** Evaluates the field itself. Needs uShapeTex and uTime. */
export const CLOUD_FIELD_GLSL = `
uniform vec2 uShift;           // where this map lies on the plane of the pattern (world/chart.ts), km
uniform vec2 uWeather;         // how far the noise has been moved under what is laid out by hand, km
float smax(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}
float smin(float a, float b, float k) { return -smax(-a, -b, k); }

// Baked noise with a spread of one; its largest features are a quarter of "period" (km) apart.
float billows(vec3 p, float period) { p.xz += uWeather; return (textureLod(uShapeTex, p / period, 0.0).r - 0.5) * 5.9; }
float swells(vec3 p, float period) { p.xz += uWeather; return (textureLod(uShapeTex, p / period, 0.0).g - 0.5) * 5.9; }

vec3 hash32(vec2 p) {
  uvec3 v = uvec3(ivec3(ivec2(p) + 4096, 77));
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777215.0;
}

const vec2 MEGA = ${xz(LANDMARKS.vortexCenter)};
const vec2 TWIN = ${xz(LANDMARKS.twinStormCenter)};
const vec2 FAST = ${xz(LANDMARKS.fastVortexCenter)};

// The radius (km) of the Mega cyclone's wall at an altitude: a stadium, wider towards the sky.
float megaRadius(float h) { return mix(21.0, 66.0, pow(clamp((h + 40.0) / 136.0, 0.0, 1.0), 1.35)); }

// Cloud coordinates wound up around a storm, so what lies near it is drawn into its turn.
vec2 wound(vec2 q, vec2 c, float turn, float reach) {
  vec2 d = q - c;
  float a = turn * exp(-dot(d, d) / (reach * reach));
  float s = sin(a), k = cos(a);
  return c + vec2(k * d.x - s * d.y, s * d.x + k * d.y);
}

// A storm's wall: ribbons that climb as they turn, around a clear eye.
float stormWall(vec3 q, vec2 c, float radius, float thick, float arms, float spin, float seed) {
  vec2 d = q.xz - c;
  float r = length(d);
  if (r > radius + thick * 3.0 + 40.0) return -40.0;
  float a = atan(d.y, d.x);
  float turn = spin * uTime;
  // The wall's own noise turns with it.
  float s = sin(turn), k = cos(turn);
  vec2 e = vec2(k * d.x + s * d.y, -s * d.x + k * d.y);
  float rib = sin(arms * (a - turn) + r * 0.075 - q.y * 0.052 + seed);
  float rough = swells(vec3(e.x, q.y * 1.9 + r * 0.35, e.y) + seed * 7.0, 170.0);
  float fold = sin(2.0 * arms * (a - turn) - r * 0.05 - q.y * 0.118 + seed * 2.0);
  return thick * (0.82 + 0.34 * rib) - abs(r - radius - 3.8 * rib - 2.2 * fold) + rough * 5.0;
}

vec4 cloudField(vec3 q) {
  q.xz += uShift;
  float h = q.y;
  vec2 at = q.xz;
  vec2 flow = wound(wound(wound(at, MEGA, 1.9, 105.0), TWIN, -1.5, 80.0), FAST, 1.6, 34.0);
  vec2 windA = vec2(0.085, 0.020) * uTime;
  vec2 windB = vec2(-0.060, 0.030) * uTime;
  vec3 qa = vec3(flow.x + windA.x, h, flow.y + windA.y);
  vec3 qb = vec3(flow.x + windB.x, h, flow.y + windB.y);

  float dMega = length(at - MEGA);
  float eye = megaRadius(h);

  // ---- the ammonia deck
  float mass = swells(vec3(qa.x, h * 0.5, qa.z) + 31.0, 680.0);
  float dome = billows(vec3(qa.x, h * 0.9, qa.z), 230.0);
  float knob = billows(vec3(qa.x, h * 1.1, qa.z) + 57.0, 92.0);
  // Along the way down the thunderheads stand close and tall.
  float beside = smoothstep(150.0, 45.0, length(at - vec2(8.0, clamp(at.y, -205.0, 10.0))));
  // From place to place it has another character: here torn up by thunderheads, there drawn out smooth, with
  // long waves running over it. Around the way down it is as it is.
  float away = smoothstep(260.0, 900.0, length(at - vec2(10.0, -180.0)));
  float mood = away > 0.0 ? away * swells(vec3(at.x, 50.0, at.y * 1.7) + 401.0, 4300.0) : 0.0;
  float even = smoothstep(0.10, 1.25, mood), wild = smoothstep(-0.25, -1.3, mood);
  float top = 71.0 + 6.5 * mass + (8.5 - 6.2 * even + 4.5 * wild) * dome + (2.2 - 1.5 * even) * knob + 11.0 * beside
            + even * (4.0 + 1.7 * sin(dot(at, vec2(0.050, 0.121)) + 2.3 * mass));
  // None of them reaches the top of the volume, or it would be cut off flat there.
  top = smin(top, 97.0 + 1.6 * knob, 12.0);
  float pouch = max(0.0, billows(vec3(qa.x, h * 0.4, qa.z) + 11.0, 74.0) + 0.3);
  float base = 41.0 - 3.0 * mass - 4.2 * pouch;
  float deck = min(top - h, h - base);
  // Openings: wide wells where one looks from the sky down into the hollow.
  // Elsewhere they are drawn out along the wind, and their edges are torn. They widen upwards and lean this way
  // and that: with upright walls they looked like shafts, and from the side like doors.
  float gap = swells(vec3(qa.x * (1.0 - 0.45 * away), h * 1.3, qa.z * (1.0 + 0.25 * away)) + 211.0, 560.0) - 2.4 * beside - 0.8 * even + 0.25 * wild;
  deck = smin(deck, (0.62 - gap) * 26.0 + 0.20 * (58.0 - h) + dome * (5.5 + 4.5 * away) + knob * (2.0 + 2.5 * away), 12.0);
  // Canyons, winding between the thunderheads.
  float ridge = abs(swells(vec3(qa.x * 0.62, h * 0.12, qa.z) + 97.0, 760.0)) + 1.4 * beside + 0.45 * even;
  deck = smin(deck, ridge * 46.0 - 8.0 - 0.16 * max(h - 40.0, 0.0) + knob * 2.6, 10.0);
  // Around the great cyclone the deck is torn open; only its arms cross the gap. Light falls in there.
  vec2 dm = at - MEGA;
  float arms = smoothstep(0.15, 0.95, sin(2.0 * atan(dm.y, dm.x) + dMega * 0.055 - 0.02 * uTime));
  deck = smin(deck, abs(dMega - eye - 47.0) - 15.0 + 34.0 * arms + 5.0 * dome, 9.0);
  // The canyon the signal leads down, closed by the deck's floor behind the first relay.
  float bend = 10.0 + 9.0 * sin(-(at.y + 72.0) * 0.0165);
  float halfWidth = mix(9.0, 27.0, smoothstep(42.0, 88.0, h)) - 5.0 * smoothstep(-150.0, -185.0, at.y);
  float way = abs(at.x - bend) - halfWidth + dome * 4.4 + knob * 2.4;
  way = smax(way, max(at.y - 60.0, -226.0 - at.y) * 0.6, 14.0);
  way = smax(way, (47.0 + 0.10 * (at.y + 165.0) - h) * 0.9, 8.0);
  deck = smin(deck, way, 7.0);

  // ---- the great hollow: columns that join the decks
  float columns = -60.0;
  float u = clamp((h + 30.0) / 70.0, 0.0, 1.0);
  float flare = 1.0 + 2.6 * pow(u, 6.0) + 1.9 * pow(1.0 - u, 5.0);
  // They sway on their way up, each its own way, so what one sees between two of them is no window.
  vec2 stood = at + 6.0 * vec2(swells(vec3(qa.x, h * 1.7, qa.z) + 13.0, 200.0), swells(vec3(qa.z, h * 1.7, qa.x) + 83.0, 200.0));
  for (int i = 0; i < ${COLUMNS.length}; i++) {
    vec4 c = vec4[](${COLUMNS.map((c) => `vec4(${c.map((v) => f(v)).join(', ')})`).join(', ')})[i];
    vec2 d = stood - c.xy - vec2(c.w, -0.6 * c.w) * (h - 4.0);
    columns = max(columns, c.z * mix(1.0, flare, 0.65 + 0.7 * fract(c.x * 0.371)) - length(d));
  }
  // Farther off, one column to a cell of 150 km, or none.
  if (length(at - vec2(10.0, -270.0)) > 250.0) {
    vec2 cell = floor(at / 150.0);
    for (int i = 0; i < 9; i++) {
      vec2 id = cell + vec2(i % 3, i / 3) - 1.0;
      vec3 r = hash32(id + floor(uWeather / 37.0));
      vec2 c = (id + 0.2 + 0.6 * r.xy) * 150.0;
      if (r.z > 0.6 || length(c - vec2(10.0, -270.0)) < 262.0) continue;
      vec2 d = stood - c - (r.xy - 0.5) * 0.3 * (h - 4.0);
      columns = max(columns, (6.0 + 12.0 * r.z) * mix(1.0, flare, 0.65 + 0.7 * r.x) - length(d));
    }
  }
  if (columns > -40.0) columns += (dome * 2.6 + knob * 1.9) * (0.7 + 0.6 * u);
  float inHollow = min(h + 126.0, 62.0 - h);
  columns = min(columns, inHollow);

  // ---- the water storms
  float swell = swells(vec3(qb.x, h * 0.5, qb.z) + 71.0, 620.0);
  float heap = billows(vec3(qb.x, h, qb.z) + 23.0, 210.0);
  float sea = -31.0 + 8.0 * swell + 6.5 * heap + 1.6 * knob;
  float water = sea - h;
  float cave = swells(vec3(qb.x, h * 1.5, qb.z) + 141.0, 430.0) + 0.45 * heap;
  water = smin(water, (0.42 - cave) * 24.0, 12.0);
  water = smin(water, (h + 128.0) * 0.8, 10.0);
  // The well below the empty pod: the way down goes through it, and there is no floor to be seen.
  vec2 well = at - mix(vec2(-14.0, -300.0), vec2(-24.0, -355.0), smoothstep(-16.0, -52.0, h));
  float throat = 17.0 - 4.0 * smoothstep(-40.0, -66.0, h) + 15.0 * smoothstep(-70.0, -124.0, h);
  water = smin(water, length(well * vec2(1.0, 0.86)) - throat + 4.6 * heap + 2.6 * knob, 8.0);
  water = smin(water, abs(dMega - eye - 38.0) - 13.0 + 30.0 * arms + 5.0 * heap, 9.0);

  // ---- the cyclones
  float wall = stormWall(q, MEGA, eye, mix(9.0, 17.0, smoothstep(-30.0, 80.0, h)), 3.0, 0.020, 0.0);
  wall = min(wall, min(h + 118.0, 93.0 + 3.0 * dome - h));
  float clear = dMega - eye + 3.0;                     // nothing but air inside the eye
  float tu = clamp((h + 30.0) / 78.0, 0.0, 1.0);
  float twin = stormWall(q, TWIN, mix(13.0, 42.0, pow(tu, 1.2)), mix(7.0, 13.0, tu), 2.0, -0.032, 3.0);
  twin = min(twin, min(h + 60.0, 48.0 - h));
  float fu = clamp((h - 18.0) / 66.0, 0.0, 1.0);
  float fast = stormWall(q, FAST, mix(6.0, 21.0, pow(fu, 1.2)), mix(3.5, 7.0, fu), 2.0, 0.075, 6.0);
  fast = min(fast, min(h - 14.0, 86.0 - h));

  float d = smax(deck, columns, 9.0);
  d = smax(d, water, 9.0);
  d = smin(d, clear, 6.0);
  float storm = max(max(wall, twin), fast);
  d = smax(d, storm, 5.0);

  // ---- what kind of cloud it is
  float ribbon = clamp(smoothstep(-8.0, 6.0, storm - max(max(deck, columns), water)), 0.0, 1.0);
  ribbon = max(ribbon * 0.95, max(0.55 * smoothstep(74.0, 90.0, h), 0.58 * even * smoothstep(52.0, 66.0, h)));
  // Its rim follows the heaps: by the broad swells alone it ran along the axes, and a patch of brown with
  // corners looked like a block cut out of the clouds.
  float belt = sin(at.y * 0.0095 + 0.0031 * at.x + 0.75 * mass + 0.62 * dome + 0.34 * knob) * 0.5 + 0.5;
  float rust = smoothstep(0.35, 0.85, belt) * 0.5 * smoothstep(-70.0, -20.0, h);
  rust = mix(rust, 0.85, smoothstep(-12.0, 4.0, wall) * smoothstep(70.0, 10.0, h));
  rust = mix(rust, 0.35, smoothstep(-8.0, 4.0, twin));

  // ---- thin stuff: ice above, streaks of rain falling from the deck, vapour over the sea
  float ice = smoothstep(0.1, 1.4, swells(vec3(qa.x, h * 4.0, qa.z * 2.2) + 19.0, 330.0)) * smoothstep(90.0, 98.0, h) * smoothstep(110.0, 102.0, h);
  float fall = smoothstep(0.25, 1.5, swells(vec3(qa.x, h * 0.10, qa.z) + 43.0, 66.0) + 0.5 * mass);
  fall *= smoothstep(base + 2.0, base - 3.0, h) * smoothstep(base - 34.0, base - 9.0, h) * smoothstep(-16.0, 2.0, deck + (base - h));
  float steam = 0.5 * exp(-max(h - sea, 0.0) / 6.0) * smoothstep(-52.0, -30.0, h) + 0.16 * smoothstep(-34.0, -60.0, h);
  float veil = clamp(max(max(0.7 * ice, fall), steam) * smoothstep(-6.0, 6.0, dMega - eye), 0.0, 1.0);

  return vec4(clamp(d, -40.0, 40.0), ribbon, rust, veil);
}
`;
