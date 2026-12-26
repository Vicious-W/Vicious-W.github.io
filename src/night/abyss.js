/**
 * The abyss (PLAN.md 5.2): from under the second storm on there is no sea. Decks of cloud lie
 * one under another, kilometres apart, down into the dark, and one more over the aircraft;
 * holed a few kilometres across and swirled by vortices tens of kilometres wide (storm.glsl draws
 * them). Lightning lives in them: deep down it lights the decks from below.
 *
 * DECKS: each deck's middle (m: most far below sea level) and half its thickness. SWIRLS: each
 * vortex's centre (world x, z), radius and turn at its middle (radians). DECK_LOW: under the last
 * deck there is only the dark.
 */
export const DECKS = Object.freeze([
  [3700, 380],
  [-700, 330],
  [-4600, 480],
  [-9500, 650],
  [-16000, 900]
]);
export const SWIRLS = Object.freeze([
  [-95000, -30000, 26000, 2.6],
  [-140000, -44000, 34000, -3.1],
  [-185000, -24000, 30000, 2.8]
]);
export const DECK_LOW = -17500;
// The vortices come round again every SWIRL_REPEAT metres each way (storm.glsl's swirlCentre).
export const SWIRL_REPEAT = 150000;

/** How far world (x, z) is from the nearest vortex's eye, in radii of that eye. */
export function eyeDistance(x, z) {
  let best = Infinity;
  for (const [cx, cz, r] of SWIRLS) {
    const ox = cx + SWIRL_REPEAT * Math.floor((x - cx) / SWIRL_REPEAT + 0.5);
    const oz = cz + SWIRL_REPEAT * Math.floor((z - cz) / SWIRL_REPEAT + 0.5);
    best = Math.min(best, Math.hypot(x - ox, z - oz) / (0.15 * r));
  }
  return best;
}
// The march goes through the top two decks; deeper ones are drawn as their tops alone
// (clouds.frag), seen only through the holes above them.
export const DECK_MARCHED_LOW = -2000;

/** How far inside the nearest deck's slab y is (m; holes not counted). */
export function deckSlab(y) {
  let best = -1e5;
  for (const [mid, half] of DECKS) best = Math.max(best, half - Math.abs(y - mid));
  return best;
}

/**
 * The light of the deep (storm.glsl's deepLight): violet, from under the last deck; each deck
 * lets through a share of it (THROUGH, as in storm.glsl). swell: how it swells with the
 * discharges down there (lightning.js's deep). Irradiance (rgb) under the decks at y, or at the
 * bottom with y = -Infinity. HAZE: the abyss's air glows with it (lit from below, it lights the
 * view's far end): its radiance far off, against the light at its height.
 */
export const DEEP = Object.freeze({ color: [0.73, 0.32, 1.0], power: 0.8, through: 0.6, haze: 0.1 });
export function deepLight(y, swell = 0, out = [0, 0, 0]) {
  let k = DEEP.power * (0.55 + 0.6 * swell);
  for (const [mid, half] of DECKS) if (mid + half < y) k *= DEEP.through;
  for (let c = 0; c < 3; c++) out[c] = DEEP.color[c] * k;
  return out;
}

/**
 * Fog between the decks (storm.glsl's abyssFog, the same sums): banks a few kilometres across,
 * drifting with the wind, lying low over the lower deck, their tops heaped up and down (the
 * aircraft is now in them, now skimming over them); and banks
 * laid on the path for the moments that want one (journey.js's fogBanks, moments.js FOG_BANKS).
 * Density in the clouds' units (uDensityScale 0.19/m: 0.05 is about 300 m to see through).
 */
export const FOG = Object.freeze({ cell: 2600, cell2: 1100, wind: 9, density: 0.05, from: 0.55, to: 0.85, low: [150, 600], high: [1500, 2400] });

/** A hash of a grid cell, 0..1 (storm.glsl's fogHash: the same bits). */
function fogHash(cx, cz) {
  let h = (Math.imul(cx | 0, 0x9e3779b1) ^ Math.imul(cz | 0, 0x85ebca77)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function fogNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = fogHash(ix, iz);
  const b = fogHash(ix + 1, iz);
  const c = fogHash(ix, iz + 1);
  const d = fogHash(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

const smooth = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * The fog's density at world (x, alt, z) at journey time t; banks: [x, z, radius, density] each;
 * drifting: how much of the drifting banks there is (moments.js's fogQuiet).
 */
export function fogAt(x, alt, z, t, banks = [], drifting = 1) {
  const fx = x - FOG.wind * t;
  // Thickest low down, thinning upwards to a top that rises and falls over a kilometre or two:
  // from the side a heap of fog, not a wall.
  const lump = fogNoise(fx / 1700 + 3.7, z / 1700 + 9.2);
  const top = FOG.high[1] - 1100 * (1 - lump) + 500 * (fogNoise(fx / 600 + 2.1, z / 600 + 4.3) - 0.5);
  const k = smooth(FOG.low[0], FOG.low[1], alt - 500 * lump) * (1 - smooth(FOG.low[1] + 300 * lump, top, alt));
  if (k <= 0) return 0;
  const f = 0.65 * fogNoise(fx / FOG.cell, z / FOG.cell) + 0.35 * fogNoise(fx / FOG.cell2 + 17.3, z / FOG.cell2 + 5.1);
  let d = FOG.density * drifting * smooth(FOG.from, FOG.to, f);
  // (The banks laid on the path patchy too.)
  const patch = 0.5 + 0.8 * fogNoise(fx / 900 + 1.3, z / 900 + 7.7);
  for (const [bx, bz, r, density] of banks) {
    if (r > 0) d = Math.max(d, density * patch * (1 - smooth(0.45, 1, Math.hypot(x - bx, z - bz) / r)));
  }
  return d * k;
}
