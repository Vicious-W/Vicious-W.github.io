// The thunderstorm's cloud, shared by the cloud march (clouds.frag) and the mist around the
// aircraft (mist.frag). Its baked shape (night/storm.js, a distance field, one voxel is 250 m)
// is roughened by the billows of the base noise and by the edge detail, and its edge is mist.
// Needs: uBaseNoise, uDetailNoise, uBaseOffset, uDetailOffset, uDensityScale, uSunDir (the
// moon), uFlashPos, uFlashWeight, altitudeAt(), BASE_PERIOD, BASE_Y_SCALE, DETAIL_PERIOD,
// CLOUD_BOTTOM and the STORM_* defines.

uniform sampler3D uStorm;
uniform vec2 uStormCam;     // camera position in the storm volume, from its corner (m)
// The second storm (night/storm.js), in its own volume of the same size: where its corner is from
// the first's (xz, m) and whether it has been baked yet (y: 1); and its centre and the radii
// between which fair-weather clouds come back around it (like STORM_CALM).
uniform sampler3D uStorm2;
uniform vec3 uStorm2At;
uniform vec4 uStorm2Calm;
uniform sampler3D uMistNoise;
// Scud and veils of mist on the journey's way, and pockets of thinner air in the rear tower
// (journey.js), nearest first: ellipsoids turned to the path. Unused slots come last, size.w 0.
#define SCUD_MAX 8
const float SCUD_THIN = 0.28;
uniform vec4 uScudPos[SCUD_MAX];  // centre relative to the camera (y: altitude)
uniform vec4 uScudSize[SCUD_MAX]; // radii across, up, along (m); w: how deep in mist its middle is (< 0: a pocket)
uniform vec2 uScudTurn[SCUD_MAX]; // the path's right there (world x, z)
uniform vec3 uMistOffset;   // where the mist noise is (m, wrapped): it drifts with the air

// The abyss (PLAN.md 5.2): from under the second storm on, there is no sea. Decks of cloud lie
// one under another, kilometres apart, down into the dark, one more over the aircraft; holed a
// few kilometres across, and swirled by vortices tens of kilometres wide. uAlien: how far the
// world has turned into it (0..1). Each deck: its middle (m: far below sea level, most of them)
// and half its thickness. Each vortex: its centre (world x, z), radius, and turn at its middle.
// (They are set from night/abyss.js.)
uniform float uAlien;
// The abyss's code is compiled only into the passes' abyss variants (sky.js): in the others it
// would slow the first storm down, for nothing (the shaders grow, and run slower even where it
// is never used).
#ifdef ABYSS
#define IN_ABYSS (uAlien > 0.0)
#else
#define IN_ABYSS false
#endif
#define DECKS 5
uniform vec2 DECK[DECKS];
uniform vec4 SWIRL[3];

// The edge of the storm is not a surface. From the outer edge of its shape the cloud thickens
// over FRINGE metres into the core, eaten away by turbulent mist at every scale down to a
// couple of metres: wisps and veils at first, then lumps with clear air between them, then
// cloud with holes, then the core.
const float FRINGE = 320.0;
// How much of the fringe the mist can eat away (0..1), how sharp the edge of a wisp is (in
// units of the fringe's depth), and how dense the wisps at its outer edge are.
const float ERODE = 0.72;
const float MIST_EDGE = 0.32;
const float MIST_THIN = 0.3;
const float MIST_PERIOD = 256.0; // one tile of the mist noise (2 m texels)
// The light marches see the storm's average: it turns opaque over this depth (m), starting
// LIGHT_START metres inside the outer edge of its shape. Light spreads through the eaten-away
// fringe, so the mist in it is lit nearly alike, holes and all.
const float LIGHT_RAMP = 420.0;
const float LIGHT_START = 110.0;

float stormSD(vec3 suv, float lod) {
  return (textureLod(uStorm, suv, lod).r * 2.0 - 1.0) * STORM_RANGE;
}

vec3 stormUv(vec3 p, float alt) {
  return vec3(p.x + uStormCam.x, alt, p.z + uStormCam.y) / STORM_SIZE;
}

bool inStormBox(vec3 suv) {
  return all(greaterThan(suv, vec3(0.0))) && all(lessThan(suv, vec3(1.0)));
}

vec3 stormUv2(vec3 p, float alt) {
  return vec3(p.x + uStormCam.x - uStorm2At.x, alt, p.z + uStormCam.y - uStorm2At.z) / STORM_SIZE;
}

// Whether p lies in either storm's volume.
bool inAStorm(vec3 p, float alt) {
  return inStormBox(stormUv(p, alt)) || (uStorm2At.y > 0.5 && inStormBox(stormUv2(p, alt)));
}

// The baked distance at p (m, positive inside) in whichever storm's volume it lies; the floor
// of the range in neither (the volumes do not overlap).
float stormField(vec3 p, float alt, float lod) {
  // (One exit: Direct3D warns of every early return.)
  float sd = -STORM_RANGE;
  vec3 suv = stormUv(p, alt);
  if (inStormBox(suv)) {
    sd = stormSD(suv, lod);
  } else if (uStorm2At.y > 0.5) {
    vec3 s2 = stormUv2(p, alt);
    if (inStormBox(s2)) sd = (textureLod(uStorm2, s2, lod).r * 2.0 - 1.0) * STORM_RANGE;
  }
  return sd;
}

// Where p is in the world (x, z: the storm frame).
vec2 worldXZ(vec3 p) {
  return p.xz + uStormCam + STORM_MIN;
}

// How much fair-weather cloud there may be at p: none around either storm, all far from both.
float stormCalm(vec3 p) {
  vec2 w = worldXZ(p);
  return min(smoothstep(STORM_CALM.z, STORM_CALM.w, length(w - STORM_CALM.xy)), smoothstep(uStorm2Calm.z, uStorm2Calm.w, length(w - uStorm2Calm.xy)));
}

// Whether p is within the inner radius of either storm's calm (no fair cloud at all there).
bool nearAStorm(vec3 p) {
  vec2 w = worldXZ(p);
  vec2 a = w - STORM_CALM.xy;
  vec2 b = w - uStorm2Calm.xy;
  return dot(a, a) < STORM_CALM.z * STORM_CALM.z || dot(b, b) < uStorm2Calm.z * uStorm2Calm.z;
}

// The storm's billows, at the scale of its towers: the lumpy Perlin-Worley of every other
// cloud, and a smooth swell (the creased, warped turbulence that the day's clouds use drew
// swirling veins over the storm's faces in the moonlight). The anvil is a smoother shelf.
float stormBillows(vec4 n, float alt) {
  return mix(1.0, 0.3, smoothstep(10000.0, 11500.0, alt)) * (650.0 * (n.r - 0.5) + 200.0 * (n.b - 0.5));
}

vec4 baseNoiseAt(vec3 p, float lodB) {
  return textureLod(uBaseNoise, (p + uBaseOffset) * vec3(1.0, BASE_Y_SCALE, 1.0) / BASE_PERIOD, lodB);
}

// The stretch of the current ray that passes within reach of any scud or pocket, worked out
// once per ray (scudSpan); samples elsewhere skip them. gT: where along the ray the current
// sample is (-1 for samples off the ray, such as light marches: they ignore the scud).
float gScudT0 = 1e9;
float gScudT1 = -1e9;
float gT = -1.0;
// Where the ray enters and leaves each one's reach (t), worked out once per ray.
vec2 gSpan[SCUD_MAX];

// How far out (in units of its radii) a scud or pocket can still change the cloud: the billows
// and edge detail reach up to about 170 m past a scud's shape, which in its scaled inside is
// 170 / (FRINGE * how deep in mist its middle is); a pocket's wall has the fringe.
float scudReachK(vec4 r) {
  return r.w > 0.0 ? clamp(1.0 + 170.0 / (FRINGE * r.w), 1.3, 2.4) : 1.0 + 1.2 * FRINGE / min(r.x, min(r.y, r.z));
}

void scudSpan(vec3 origin, vec3 dir) {
  gScudT0 = 1e9;
  gScudT1 = -1e9;
  for (int i = 0; i < SCUD_MAX; i++) {
    gSpan[i] = vec2(1e9, -1e9);
    vec4 r = uScudSize[i];
    if (r.w == 0.0) continue;
    // In the scud's own frame, scaled by its radii, its reach is a sphere.
    vec2 a = uScudTurn[i];
    vec3 oc = origin - uScudPos[i].xyz;
    vec3 o = vec3(dot(oc.xz, a), oc.y, a.y * oc.x - a.x * oc.z) / r.xyz;
    vec3 v = vec3(dot(dir.xz, a), dir.y, a.y * dir.x - a.x * dir.z) / r.xyz;
    float k = scudReachK(r);
    float va = dot(v, v);
    float b = dot(o, v);
    float disc = b * b - va * (dot(o, o) - k * k);
    if (disc < 0.0) continue;
    float sq = sqrt(disc);
    float t1 = (-b + sq) / va;
    if (t1 < 0.0) continue;
    gSpan[i] = vec2(max((-b - sq) / va, 0.0), t1);
    gScudT0 = min(gScudT0, gSpan[i].x);
    gScudT1 = max(gScudT1, t1);
  }
}

bool inScudSpan() {
  return gT >= gScudT0 && gT <= gScudT1;
}

// How far along the ray the reach of the next scud or pocket begins (m): 0 within one, far when
// none is ahead (or for samples off the ray).
float scudReach(vec3 p) {
  if (gT < 0.0 || gT > gScudT1) return 1e9;
  if (gT < gScudT0) return gScudT0 - gT;
  float ahead = 1e9;
  for (int i = 0; i < SCUD_MAX; i++) {
    vec2 sp = gSpan[i];
    if (gT <= sp.y) ahead = min(ahead, max(sp.x - gT, 0.0));
  }
  return ahead;
}

// The storm's shape (metres inside its outer edge) with the scud and pockets at p; n: the base
// noise there. A scud's inside is scaled to the storm's fringe, so the mist eats its edge away
// like the storm's; its middle is as deep in mist as its size.w says. edgeK: how much of the
// storm's large edge detail applies (less to a fragment); thin: its density against the
// storm's (scud is thin: one sees through it, wisp behind wisp).
float withScud(vec3 p, vec4 n, float shape, out float edgeK, out float thin) {
  edgeK = 1.0;
  thin = 1.0;
  if (!inScudSpan()) return shape;
  for (int i = 0; i < SCUD_MAX; i++) {
    // Only those whose reach this ray is in.
    if (gT < gSpan[i].x || gT > gSpan[i].y) continue;
    vec4 r = uScudSize[i];
    vec3 d = p - uScudPos[i].xyz;
    vec2 a = uScudTurn[i];
    float k = length(vec3(dot(d.xz, a), d.y, a.y * d.x - a.x * d.z) / r.xyz);
    if (r.w > 0.0) {
      float s = (1.0 - k) * FRINGE * r.w + (n.r - 0.5) * 150.0 + (n.g - 0.5) * 70.0;
      if (s > shape) {
        shape = s;
        edgeK = 0.35;
        thin = SCUD_THIN;
      }
    } else {
      // A pocket: the cloud gives way around it, and its walls get the fringe of mist.
      shape = min(shape, (k - 1.0) * FRINGE * 1.2);
    }
  }
  return shape;
}

// Edge detail (80 to 320 m bulges) added to shape (metres inside the outer edge); ragged near
// the cloud base. fine adds a finer octave (close range).
float stormEdge(vec3 p, float z, float lodD, bool fine) {
  vec3 dq = (p + uDetailOffset) / DETAIL_PERIOD;
  vec3 dn = textureLod(uDetailNoise, dq, lodD).rgb;
  float dfbm = dn.r * 0.625 + dn.g * 0.25 + dn.b * 0.125;
  if (fine) {
    // Integer frequency multiple keeps the wrapped detail offset continuous.
    vec3 dn2 = textureLod(uDetailNoise, dq * 3.0, lodD + 1.585).rgb;
    dfbm = dfbm * 0.94 + (dn2.r * 0.625 + dn2.g * 0.25 + dn2.b * 0.125) * 0.06;
  }
  float ragged = mix(1.7, 1.0, smoothstep(0.0, 140.0, z));
  return 48.0 * ragged * (dfbm - 0.5) * 2.0;
}

// The mist at p: low where the edge of the cloud keeps its mist, high where it is eaten away
// (0..1, evenly spread). flow: the smooth part of the base noise there (its blue and alpha),
// which displaces the mist; as the two drift apart the mist curls and stirs. lodM: mip level of
// the mist noise for the pixel's footprint; fine adds an octave four times finer (2 m), for
// close range.
float mistNoise(vec3 p, vec2 flow, float lodM, bool fine) {
  vec2 f = flow - 0.5;
  vec3 q = (p + uMistOffset + vec3(f.x, 0.6 * (f.x - f.y), f.y) * 9.0) / MIST_PERIOD;
  float e = textureLod(uMistNoise, q, lodM).r;
  if (fine) {
    // Integer multiple: the wrapped offset stays continuous.
    e = e * 0.6 + textureLod(uMistNoise, q * 4.0, lodM + 2.0).r * 0.4;
    // Mixing two noises bunches values towards the middle; spread them out again.
    e = clamp((e - 0.5) * 1.35 + 0.5, 0.0, 1.0);
  }
  return e;
}

// The abyss's decks, swirled: a point's place in their pattern (world x, z).
// (The vortices come round again every SWIRL_REPEAT metres each way, for the journey that goes
// on for ever: the nearest of each.)
const float SWIRL_REPEAT = 150000.0;
vec2 swirlCentre(int i, vec2 w) {
  vec2 c = SWIRL[i].xy;
  return c + SWIRL_REPEAT * floor((w - c) / SWIRL_REPEAT + 0.5);
}

vec2 abyssWarp(vec2 w) {
  for (int i = 0; i < 3; i++) {
    vec2 o = swirlCentre(i, w);
    vec2 v = w - o;
    float k = 1.0 - length(v) / SWIRL[i].z;
    if (k > 0.0) {
      float a = SWIRL[i].w * k * k;
      float c = cos(a);
      float s = sin(a);
      w = o + vec2(c * v.x - s * v.y, s * v.x + c * v.y);
    }
  }
  return w;
}

// How far inside the nearest deck's slab alt is (m; negative outside), holes not counted: for
// coarse tests and skips.
float deckSlab(float alt) {
  float best = -1e5;
  for (int i = 0; i < DECKS; i++) best = max(best, DECK[i].y - abs(alt - DECK[i].x));
  return best;
}

// The searchlight under the nose (lamps.js SEARCHLIGHT, key F): where it is relative to the
// camera (world axes, m), where it points, how strong (rgb, 0 when off), and the cosines of its
// beam's core and edge. Its light at p (as the clouds' samples: x, z from the camera, y altitude):
// a narrow beam with a faint spill round it.
uniform vec3 uSpotPos;
uniform vec3 uSpotDir;
uniform vec3 uSpot;
uniform vec2 uSpotCos;
vec3 spotFrom(vec3 p, float camAlt, out float dist) {
  vec3 l = p - vec3(uSpotPos.x, camAlt + uSpotPos.y, uSpotPos.z);
  float d2 = dot(l, l);
  dist = sqrt(d2);
  float c = dot(l, uSpotDir) / max(dist, 1e-3);
  float cone = smoothstep(uSpotCos.y, uSpotCos.x, c) + 0.015 * smoothstep(uSpotCos.y - 0.09, uSpotCos.y, c);
  return uSpot * (cone / (d2 + 1.0));
}

// The light of the deep (uAbyssGlow, from under the last deck) that reaches a deck at alt from
// below: each deck under it lets 60% of it through, by its holes and through its thin parts.
uniform vec3 uAbyssGlow; // irradiance
uniform vec3 uAbyssHaze; // the abyss's air at the camera, lit by the deep: radiance, far off
vec3 deepLight(vec3 p, float alt) {
  float k = 1.0;
  for (int i = 0; i < DECKS; i++) {
    if (DECK[i].x + DECK[i].y < alt) k *= 0.6; // (abyss.js: DEEP.through)
  }
  return uAbyssGlow * k;
}

// The decks are a gas giant's clouds: banded. Across the wind (world z) they run in zones, where
// the cloud is thick and its top high, and belts, where it is thinner and lower and parts in long
// rifts; along the wind (world x) everything is drawn out into streaks. Each deck drifts with its
// own wind, so the layers slide past one another (uAbyssTime: s, the journey's).
uniform float uAbyssTime;
const float DECK_WIND[5] = float[5](22.0, -15.0, 31.0, -24.0, 40.0); // m/s along x
// (out) Of the last deck sample (not a light march's): how much of a zone it is in, 0 a belt.
float gZone = 0.5;

// Deck i's pattern at w (its swirled place): c, how thick its cloud is there (0..1, about evenly
// spread), and how much of a zone it is.
float deckPattern(int i, vec2 w, float lod, bool coarse, out float zone) {
  float fi = float(i);
  float x = w.x - uAbyssTime * DECK_WIND[i];
  float band = textureLod(uBaseNoise, vec3(x / 260000.0, 0.137 * fi + 0.05, w.y / 56000.0), lod + 1.0).r;
  zone = smoothstep(0.4, 0.6, band);
  float c = textureLod(uBaseNoise, vec3(x / 72000.0, 0.0399 * fi, w.y / 9500.0), lod).r;
  if (!coarse) {
    c = 0.65 * c + 0.35 * textureLod(uBaseNoise, vec3((x + 7100.0) / 27000.0, 0.0406 * fi + 0.008, (w.y - 3900.0) / 3300.0), lod).r;
    c = 0.5 + (c - 0.5) / 0.74;
  }
  return c;
}

// The decks at p: metres inside their outer edge, with their rifts (lodB: mip of the noise).
float deckShapeOf(vec3 p, float alt, float lodB, bool coarse) {
  float shape = -STORM_RANGE;
  if (uAlien > 0.0) {
    vec2 world = worldXZ(p);
    vec2 w = abyssWarp(world);
    for (int i = 0; i < DECKS; i++) {
      float slab = DECK[i].y - abs(alt - DECK[i].x);
      if (slab > -900.0) {
        float zone;
        float c = deckPattern(i, w, max(lodB - 2.0, 0.0), coarse, zone);
        // Zones thick and high, belts thinner and lower; thicker where the streaks are.
        float mid = DECK[i].x + mix(-0.35, 0.2, zone) * DECK[i].y;
        float thickHalf = DECK[i].y * mix(0.55, 1.08, zone) * (0.62 + 0.76 * c);
        float y = (alt - mid) / DECK[i].y;
        // Rifts where the streaks thin out, in the belts mostly; their rims rounded.
        float rift = (c - mix(0.3, 0.08, zone)) * 1500.0 - 260.0 * y * y;
        float d = min(thickHalf - abs(alt - mid), rift);
        if (d > shape) {
          shape = d;
          if (!coarse) gZone = zone;
        }
      }
    }
    // Each vortex's eye: a well through every deck, a few kilometres across, its walls ragged.
    for (int i = 0; i < 3; i++) {
      vec2 v = world - swirlCentre(i, world);
      float r = length(v);
      float eye = 0.15 * SWIRL[i].z;
      if (r < 1.6 * eye) {
        float rag = coarse ? 1.0 : 1.0 + 0.12 * sin(5.0 * atan(v.y, v.x) + r / 900.0);
        shape = min(shape, (r - eye * rag) * 0.8);
      }
    }
  }
  return shape;
}

float deckShape(vec3 p, float alt, float lodB) {
  return deckShapeOf(p, alt, lodB, false);
}

#ifdef ABYSS
// Fog between the decks (abyss.js's fogAt, the same sums): banks a few kilometres across,
// drifting with the wind, from just above the lower deck to just under the upper one; and banks
// laid on the path for the moments that want one (uFogBank: world x, z, radius, density).
uniform vec4 uFogBank[3];
uniform float uFogDrift; // how much of the drifting banks there is (moments.js's fogQuiet)

float fogHash(ivec2 c) {
  uint h = (uint(c.x) * 0x9E3779B1u) ^ (uint(c.y) * 0x85EBCA77u);
  h ^= h >> 15u;
  h *= 0x2C1B3C6Du;
  h ^= h >> 12u;
  h *= 0x297A2D39u;
  h ^= h >> 15u;
  return float(h) * (1.0 / 4294967296.0);
}

float fogNoise(vec2 q) {
  vec2 i = floor(q);
  vec2 f = q - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  ivec2 c = ivec2(i);
  float a = fogHash(c);
  float b = fogHash(c + ivec2(1, 0));
  float d = fogHash(c + ivec2(0, 1));
  float e = fogHash(c + ivec2(1, 1));
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}

// How much of the deep's light reaches into the fog at alt, where it is d dense: what comes up
// from under it has crossed the fog below (spread by it, not lost: a tenth of its depth), so deep
// in a dense bank it is gloom, lamps and flashes all the light there is.
float fogShade(float d, float alt) {
  return exp(-0.1 * d * uDensityScale * max(alt - FOG_LOW.x, 0.0));
}

// Its density at p (in the clouds' units), alt being p's altitude.
float abyssFog(vec3 p, float alt) {
  vec2 w = worldXZ(p);
  float fx = w.x - FOG_WIND * uAbyssTime;
  // Thickest low down, thinning upwards to a top that rises and falls over a kilometre or two:
  // from the side a heap of fog, not a wall.
  float lump = fogNoise(vec2(fx, w.y) / 1700.0 + vec2(3.7, 9.2));
  float top = FOG_HIGH.y - 1100.0 * (1.0 - lump) + 500.0 * (fogNoise(vec2(fx, w.y) / 600.0 + vec2(2.1, 4.3)) - 0.5);
  float k = smoothstep(FOG_LOW.x, FOG_LOW.y, alt - 500.0 * lump) * (1.0 - smoothstep(FOG_LOW.y + 300.0 * lump, top, alt));
  if (k <= 0.0) return 0.0;
  float f = 0.65 * fogNoise(vec2(fx, w.y) / FOG_CELL) + 0.35 * fogNoise(vec2(fx, w.y) / FOG_CELL2 + vec2(17.3, 5.1));
  float d = FOG_DENSITY * uFogDrift * smoothstep(FOG_EDGE.x, FOG_EDGE.y, f);
  // (The banks laid on the path patchy too.)
  float patchy = 0.5 + 0.8 * fogNoise(vec2(fx, w.y) / 900.0 + vec2(1.3, 7.7));
  for (int i = 0; i < 3; i++) {
    if (uFogBank[i].z > 0.0) d = max(d, uFogBank[i].w * patchy * (1.0 - smoothstep(0.45, 1.0, length(w - uFogBank[i].xy) / uFogBank[i].z)));
  }
  return d * k;
}
#endif

// The decks for the light marches: their holes from the coarser noise alone, without the
// vortices' eyes (light does not need their detail; the march takes several of these a sample).
float deckShapeLight(vec3 p, float alt, float lodB) {
  return deckShapeOf(p, alt, lodB, true);
}

// Density of the storm's cloud (0..1) at shape metres inside the outer edge of its shape, where
// the mist noise is e. Going in, more and more of the air holds mist (the mist noise decides
// where), until the holes close; each wisp has a clear edge and is fairly dense already, so
// near the outer edge the fringe is wisps with clear air between them, not a thin fog.
float stormMist(float shape, float e) {
  float prof = shape / FRINGE;
  float inWisp = smoothstep(0.0, MIST_EDGE, prof - ERODE * e);
  return inWisp * mix(MIST_THIN, 1.0, clamp(prof, 0.0, 1.0));
}

// ---- lighting of the storm. Near the storm there is no other cloud, so its light marches use
// the storm alone (two fetches a sample), not the full density function.

// Metres inside the storm's surface at p: the baked distance plus the billows.
float stormShape(vec3 p, float lodB) {
  float alt = altitudeAt(p);
  float shape = -STORM_RANGE;
  if (alt >= CLOUD_BOTTOM) {
    shape = stormField(p, alt, max(lodB - 3.0, 0.0));
    // (Beyond 700 m the billows could not reach.)
    if (shape >= -700.0) shape += stormBillows(textureLod(uBaseNoise, (p + uBaseOffset) * vec3(1.0, BASE_Y_SCALE, 1.0) / BASE_PERIOD, lodB), alt);
  }
  // The abyss's decks: their light and shadows are the storm's.
  if (IN_ABYSS && deckSlab(alt) > -900.0) shape = max(shape, deckShapeLight(p, alt, lodB));
  return shape;
}

// Optical depth of the storm from p along l, in growing steps up to reach.
float stormDepth(vec3 p, vec3 l, float first, float growth, int steps, float reach, float lodB, float jitter) {
  float od = 0.0;
  float prev = 0.0;
  float d = first * (0.7 + 0.6 * jitter);
  for (int j = 0; j < 6; j++) {
    if (j >= steps) break;
    float next = min(d, reach);
    float seg = next - prev;
    if (seg <= 0.0) break;
    float inside = stormShape(p + l * (prev + 0.5 * seg), lodB + 1.0 + float(j) * 0.6);
    od += clamp((inside - LIGHT_START) / LIGHT_RAMP, 0.0, 1.0) * seg;
    prev = next;
    d *= growth;
  }
  return od * uDensityScale;
}

// How much of the storm lies at q, 0..1, from a coarse level of the baked shape: soft, for
// shadows cast from far away.
float stormBlock(vec3 q, float lod) {
  float alt = altitudeAt(q);
  float sd = stormField(q, alt, lod);
  if (IN_ABYSS) sd = max(sd, deckSlab(alt) - 300.0);
  return clamp(sd / 600.0 + 0.4, 0.0, 1.0);
}

// The moon as seen from p past the far parts of the storm (other towers, the anvil): 0..1.
float moonFar(vec3 p) {
  return (1.0 - stormBlock(p + uSunDir * 4200.0, 2.0)) * (1.0 - stormBlock(p + uSunDir * 9500.0, 3.0));
}

// How open the air is above p: x for the few hundred metres just above (the tops of bulges are
// open, walls half, undersides closed), y for the sky itself (closed under the anvil or an
// overhang). They shade the storm's unlit side into shape.
vec2 skyOpen(vec3 p, float lodB) {
  float near = 1.0 - clamp(stormShape(p + vec3(0.0, 420.0, 0.0), lodB + 2.0) / 420.0 + 0.5, 0.0, 1.0);
  float far = 1.0 - clamp(stormField(p + vec3(0.0, 1900.0, 0.0), altitudeAt(p) + 1900.0, 2.0) / 900.0 + 0.5, 0.0, 1.0);
  return vec2(near, near * (0.3 + 0.7 * far));
}

// Falloff of light from a source at distance d (m) per unit of its power (power = irradiance
// at 1 km in clear air): inverse square, a little lost to rain and haze.
float sourceFalloff(float d, float soft) {
  float dKm = d * 1e-3;
  return exp(-dKm / 8.0) / (dKm * dKm + soft);
}

float flashFalloff(vec3 p) {
  float e = 0.0;
  for (int k = 0; k < 3; k++) e += uFlashWeight[k] * sourceFalloff(length(uFlashPos[k] - p), 0.12);
  return e;
}

vec3 flashCentre() {
  return uFlashPos[0] * uFlashWeight.x + uFlashPos[1] * uFlashWeight.y + uFlashPos[2] * uFlashWeight.z;
}

// Light scattered towards the viewer (along -dir) at p of the storm, from lightning at src that
// sits depth metres inside its cloud; without the falloff. Lightning is buried in cloud: its
// light spreads through the cloud, so the cloud around it glows, less the more cloud lies
// between; what gets out crosses the open air and lights the clouds that face it like a lamp:
// their bulges shadow each other (a few fine steps), and whatever stands in the way further on
// shadows them too (coarse taps of the baked shape along the whole way, which cost little).
// What lies between p and lightning at src (see lightningLit): x, the optical depth of what
// stands in the way (it shadows); y, how much the light has spread through cloud (1 = not).
vec2 lightningPath(vec3 p, vec3 src, float depth, float spreadLength, int taps, float lodB, float jitter) {
  vec3 lc = src - p;
  float dl = length(lc);
  vec3 l = lc / max(dl, 1.0);
  float nearReach = min(dl, 420.0);
  float od = stormDepth(p, l, 30.0, 3.0, 3, nearReach, lodB + 0.5, 0.5 + 0.5 * jitter);
  float through = od / uDensityScale;
  float span = dl - depth - nearReach;
  if (span > 0.0) {
    float seg = span / float(taps);
    float lod = clamp(log2(max(seg, 1.0) / 250.0), 0.5, 3.0);
    float cloud = 0.0;
    for (int k = 0; k < 4; k++) {
      if (k >= taps) break;
      cloud += stormBlock(p + l * (nearReach + seg * (float(k) + 0.5)), lod);
    }
    through += cloud * seg;
  }
  // Shadows of what stands between; the shell of cloud around the lightning itself does not
  // shadow, it spreads the light.
  float odAll = through * uDensityScale;
  through += min(depth, max(dl - nearReach, 0.0));
  return vec2(odAll, 1.0 + through / spreadLength);
}

// The light of lightning scattered towards the viewer, from its path (lightningPath); cosF:
// between the view ray and the way to the lightning. It comes from a glowing stretch of cloud,
// not from a point: the forward peak of the phase function is spread out (a sharp one would
// make every wisp before it sparkle).
float lightningPhase(float cosF, vec2 path) {
  float odAll = path.x;
  float direct = cloudPhase(cosF, 0.6) * exp(-odAll)
               + 1.1 * (0.85 * cloudPhase(cosF, 0.36) * exp(-odAll * 0.25) + 0.65 * cloudPhase(cosF, 0.2) * exp(-odAll * 0.0625));
  return (0.8 / (4.0 * PI) + direct) / (path.y * path.y);
}

float lightningLit(vec3 p, vec3 dir, vec3 src, float depth, float spreadLength, int taps, float lodB, float jitter) {
  return lightningPhase(dot(dir, normalize(src - p)), lightningPath(p, src, depth, spreadLength, taps, lodB, jitter));
}
