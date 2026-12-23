// What the clouds are like on this voyage. The noise they are made of can be moved under the canyon, the wells
// and the cyclones that are laid out by hand (chart.ts, "weather"): then the way down is the same, and every
// wall along it another. The first time it is the weather the way was composed in. The others have been looked
// at one by one: where one stops the air is clear, and the great hull is in sight (?sky=1 ... 14 shows them).

const OTHERS: readonly (readonly [number, number])[] = [
  [23593, 22663], [-11586, -9897], [-7826, -18253], [7684, -2613], [-18949, -10065], [13404, -19342], [-13309, 10035],
  [22234, 3861], [-3319, -15767], [11430, 10608], [2756, -24290], [6026, 15115], [-1985, 9188], [-24712, -4679],
];

/** How far the noise is moved, km. 0: not at all. */
export function weather(n: number): readonly [number, number] {
  return n > 0 ? OTHERS[(n - 1) % OTHERS.length] : [0, 0];
}

/** Another than last time. */
export function otherWeather(last: number, chance: number): number {
  const n = 1 + Math.min(OTHERS.length - 1, Math.floor(chance * OTHERS.length));
  return n === last ? (n % OTHERS.length) + 1 : n;
}
