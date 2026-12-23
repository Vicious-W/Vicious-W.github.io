// What stays when the page is closed: what is written in the notebook, what has been found, how often one has
// come through, and what the weather was. "What was written in the notebook is all still there", it says there,
// and so it is. Kept in the browser, on this computer. ?new=1 begins with an empty one.

import type { Vec3 } from '../core/math';

const KEY = 'night-flight/voyages';

export interface Kept {
  /** The notebook's entries, in the order they came in. */
  written: string[];
  /** Whether all of them have been read. */
  read: boolean;
  /** Where something was found, in the planet's frame, km. */
  found: Vec3[];
  turns: number;
  /** Which weather it was the last time, and which place (weather.ts, places.ts). */
  sky: number;
  place: number;
}

const NOTHING: Kept = { written: [], read: false, found: [], turns: 0, sky: 0, place: 0 };

export class Memory {
  private last = '';

  constructor(anew: boolean) {
    if (anew) this.forget();
  }

  recall(): Kept {
    try {
      const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Kept> | null;
      if (!k || !Array.isArray(k.written)) return { ...NOTHING };
      return {
        written: k.written.filter((s) => typeof s === 'string'),
        read: k.read === true,
        found: Array.isArray(k.found) ? k.found.filter((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) : [],
        turns: Number.isFinite(k.turns) ? Math.max(0, Math.floor(k.turns!)) : 0,
        sky: Number.isFinite(k.sky) ? Math.max(0, Math.floor(k.sky!)) : 0,
        place: Number.isFinite(k.place) ? Math.max(0, Math.floor(k.place!)) : 0,
      };
    } catch {
      return { ...NOTHING };
    }
  }

  /** Cheap to call every frame: it only writes when something is new. */
  keep(now: Kept): void {
    const text = JSON.stringify(now);
    if (text === this.last) return;
    this.last = text;
    try {
      localStorage.setItem(KEY, text);
    } catch {
      // A browser that keeps nothing: then it is all forgotten.
    }
  }

  private forget(): void {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Nothing was kept.
    }
  }
}
