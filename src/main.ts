// Night Flight (夜航) — Entry point, M1+M2.5+M3 orchestration, Multi-Scale Click-to-Zoom 3D Radar,
// Interactive Draggable Physical Throttle Lever, URL deep-linking, and ?debug=1 telemetry.

import { SoundEngine } from './audio/soundEngine';
import { Vec3, add3, clamp, damp, len3, normalize3, scale3, smoothstep, sub3 } from './core/math';
import { GLASS_SPHERE_CENTER, GLASS_SPHERE_RADIUS } from './render/cockpitPass';
import { NightFlightRenderer } from './render/renderer';
import { PersonalLogbook } from './ui/logbook';
import {
  PLANET_RADIUS_KM,
  PRESETS,
  getJovianLayerId,
  getLayerName,
  resolveEventPreset,
  resolvePreset,
} from './world/atmosphereConfig';
import { chart } from './world/chart';
import { Corona } from './world/corona';
import { Cracks } from './world/cracks';
import { ExplorationDirector } from './world/explorationDirector';
import { FlightController } from './world/flightController';
import { facing, passage } from './world/gate';
import { LightningSystem } from './world/lightningSystem';
import { Memory } from './world/memory';
import { PLACES, placeColumns } from './world/places';
import { otherWeather, weather } from './world/weather';
import { PressureSystem } from './world/pressureSystem';
import { ExplorationEventId, ShipTelemetry } from './world/shipState';

declare global {
  interface Window {
    __NF?: {
      fps: number;
      frameMs: number;
      /** Pictures drawn so far. */
      pictures: number;
      altKm: number;
      layer: string;
      autoNav: boolean;
      braking: boolean;
      levelingHorizon: boolean;
      horizonRollDeg: number;
      throttle: number;
      speedKmS: number;
      vel: Vec3;
      craftForward: Vec3;
      cloudDensity: number;
      flashEnergy: number;
      pressureBar: number;
      shieldLoad: number;
      warningLevel: number;
      integrity: number;
      imploded: boolean;
      audioUnlocked: boolean;
      logbookOpen: boolean;
      mapZoomed: boolean;
      mapZoomScale: number;
      stage: number;
      signalKm: number;
      distortion: number;
      blackout: number;
      gravityCorePower: number;
      inCalmPocket: boolean;
      beaconScan: number;
      radioEcho: number;
      entityCount: number;
      entityKinds: string[];
      resolution: string;
      cloudResolution: string;
      jumpPreset: (name: string) => void;
      jumpEvent: (eventId: ExplorationEventId) => void;
      triggerBlackout: () => void;
      triggerFlash: () => void;
      /** Lightning leaping across ahead: how far off, how long, how much higher than the craft (km). */
      bolt: (distKm: number, lengthKm?: number, upKm?: number) => void;
      setLook: (yawDeg: number, pitchDeg: number) => void;
      rotateCraft: (yawDeg: number, pitchDeg: number, rollDeg?: number) => void;
      levelHorizon: () => void;
      setThrottle: (v: number) => void;
      /** By hand, straight on, at a speed (km/s). */
      go: (kmS: number) => void;
      /** Over a place on the planet: a direction from its middle, how high (km), which way to look. */
      visit: (site: Vec3, overKm: number, headDeg?: number, tiltDeg?: number) => void;
      toggleLogbook: () => void;
      toggleMapZoom: () => void;
      setMapZoomScale: (s: number) => void;
      /** Checking aids (tools/): stop the clock, step it by hand, time the graphics card. */
      hold: (on: boolean) => void;
      advance: (seconds: number, hz?: number, draw?: boolean) => void;
      bench: (frames: number, hz?: number) => number[];
    };
  }
}

/** The first of the cloud probes are for the craft itself: where it is and where it will be. */
const CRAFT_PROBES = 4;

function formatPressure(bar: number): string {
  if (bar < 0.01) return '0.00 bar';
  if (bar < 1000) return `${bar.toFixed(1)} bar`;
  if (bar < 1_000_000) return `${(bar / 1000).toFixed(1)} kbar`;
  return `${(bar / 1_000_000).toFixed(2)} Mbar`;
}

/** How closely the map is drawn when nobody has set it: the clouds around and the way down to them fill it. */
function mapScaleFor(altKm: number): number {
  if (altKm < -600 || altKm > 1500) return 1;
  const reach = Math.max(300, 160 + 1.55 * (altKm - 60));
  return 10 * (320 / reach) ** (1 / 2.35);
}

function bootstrap(): void {
  const canvas = document.getElementById('gl-canvas') as HTMLCanvasElement | null;
  const curtain = document.getElementById('fade-curtain') as HTMLDivElement | null;
  const debugHud = document.getElementById('debug-hud') as HTMLDivElement | null;
  if (!canvas) throw new Error('Missing #gl-canvas');

  const params = new URLSearchParams(window.location.search);
  const debugMode = params.get('debug') === '1';
  const forceStElmo = params.get('stelmo') === '1';
  const forceRain = params.get('rain') === '1';
  const openLogbookAtStart = params.get('logbook') === '1';
  const openMapAtStart = params.get('map') === '1';
  const mapScaleParam = params.get('mapscale');
  if (debugMode && debugHud) {
    debugHud.style.display = 'block';
  }

  const renderer = new NightFlightRenderer(canvas);
  renderer.hideCabin = params.get('cabin') === '0';
  renderer.hideEntities = params.get('entities') === '0';
  const flight = new FlightController(canvas);
  const lightning = new LightningSystem();
  const corona = new Corona(GLASS_SPHERE_CENTER, GLASS_SPHERE_RADIUS);
  const cracks = new Cracks(GLASS_SPHERE_CENTER, GLASS_SPHERE_RADIUS);
  const pressureSystem = new PressureSystem();
  const director = new ExplorationDirector();
  director.setTurns(Number(params.get('turns') ?? 0) || 0); // For checking: how often one has come through.
  const soundEngine = new SoundEngine();
  const logbook = new PersonalLogbook();

  // ?hold=1: the clock stands still until a checking tool turns it, chance deals the same every time, and
  // nothing is remembered. ?hold=play: only the clock, all else as it is for a player (tools/player).
  const checking = params.get('hold') === '1';
  // Not when one jumps right into the middle.
  const whole = !checking && !['event', 'layer', 't', 'site', 'at', 'turns', 'sky', 'place'].some((k) => params.has(k));
  const memory = whole ? new Memory(params.has('new')) : null;
  // The weather: the first time as the way was composed; whoever comes again finds other clouds.
  const chance = () => (checking ? 0.37 : Math.random());
  let sky = Math.max(0, Math.floor(Number(params.get('sky') ?? params.get('turns') ?? 0) || 0));
  // And where on the planet the signal comes from: never twice running from the same place.
  let place = Math.max(0, Math.floor(Number(params.get('place') ?? 0) || 0));
  const other = (last: number) => 1 + ((last <= 0 ? 0 : last) + Math.floor(chance() * (last <= 0 ? PLACES : PLACES - 1))) % PLACES;
  if (memory) {
    const kept = memory.recall();
    director.recall(kept);
    logbook.recall(kept.written, kept.read);
    if (director.returning) {
      sky = otherWeather(kept.sky, chance());
      place = other(kept.place);
    }
  }
  chart.setWeather(weather(sky));
  chart.setHome(placeColumns(place));
  /** Another voyage: the signal comes from elsewhere, from under other clouds. Only out in space. */
  const elsewhere = () => {
    sky = otherWeather(sky, chance());
    place = other(place);
    chart.setWeather(weather(sky));
    chart.setHome(placeColumns(place));
  };

  if (openLogbookAtStart) {
    logbook.setOpen(true);
  }

  // Every voyage has its own chances; with the clock in hand (the checking tools) always the same.
  if (!checking) director.chance(Math.random());

  let hullImploded = false;
  flight.setInputSuppressed(() => logbook.isOpen() || hullImploded);

  // Apply URL deep-link event/preset or time jump BEFORE initializing smart radar scale
  const eventParam = params.get('event')?.toLowerCase();
  const layerParam = params.get('layer')?.toLowerCase();
  const timeParam = params.get('t');
  const yParam = params.get('y');
  const yawParam = params.get('yaw');
  const pitchParam = params.get('pitch');

  const resolvedEvent = eventParam ? resolveEventPreset(eventParam) : undefined;
  if (resolvedEvent) {
    flight.applyPreset(resolvedEvent.preset);
  } else if (timeParam !== null && !Number.isNaN(Number(timeParam))) {
    flight.jumpToTime(Number(timeParam));
  } else if (layerParam && resolvePreset(layerParam)) {
    flight.applyPreset(resolvePreset(layerParam)!);
  } else {
    flight.applyPreset(PRESETS.deep);
  }

  if (yParam !== null && !Number.isNaN(Number(yParam))) {
    flight.pos[1] = Number(yParam);
    flight.altKm = Math.hypot(flight.pos[0], flight.pos[1] + 70000, flight.pos[2]) - 70000;
  }
  if (yawParam !== null && !Number.isNaN(Number(yawParam))) {
    flight.lookYawOffset = (Number(yawParam) * Math.PI) / 180;
  }
  if (pitchParam !== null && !Number.isNaN(Number(pitchParam))) {
    flight.lookPitch = (Number(pitchParam) * Math.PI) / 180;
  }

  // Any place, for looking at it: ?at=x,altitude,z&head=degrees&tilt=degrees (nothing moves by itself).
  const atParam = params.get('at')?.split(',').map(Number);
  if (atParam && atParam.length === 3 && atParam.every(Number.isFinite)) {
    const [x, alt, z] = atParam;
    flight.applyPreset({
      name: 'at', label: 'at',
      pos: [x, alt - (x * x + z * z) / 140000, z],
      yaw: (Number(params.get('head') ?? 0) * Math.PI) / 180,
      pitch: (Number(params.get('tilt') ?? 0) * Math.PI) / 180,
      throttle: 0, autoNav: false,
    });
  }

  // Over any place on the planet: a direction from its middle, and how high above it (km).
  const visit = (site: Vec3, over: number, headDeg: number, tiltDeg: number) => {
    const r = PLANET_RADIUS_KM + over;
    const up = normalize3(site);
    chart.reset();
    flight.applyPreset({ name: 'site', label: 'site', pos: chart.place([up[0] * r, up[1] * r - PLANET_RADIUS_KM, up[2] * r]), yaw: 0, pitch: 0, throttle: 0, autoNav: false });
    const turn = chart.follow(flight.pos, [0, 0, 0], flight.altKm);
    if (turn) flight.turnMap(turn);
    renderer.newMap();
    flight.face((headDeg * Math.PI) / 180, (tiltDeg * Math.PI) / 180);
  };
  // ?site=x,y,z&over=km&head=degrees&tilt=degrees
  const site = params.get('site')?.split(',').map(Number);
  if (site && site.length === 3 && site.every(Number.isFinite)) {
    visit(site as Vec3, Number(params.get('over') ?? 400), Number(params.get('head') ?? 0), Number(params.get('tilt') ?? 0));
  }

  if (resolvedEvent) {
    const camInit = flight.getCameraBasis();
    director.stageEvent(resolvedEvent.id, camInit.eye, camInit.forward);
  } else {
    director.syncStageToAltitude(flight.altKm);
  }

  // Interactive Click-to-Zoom 3D Radar + Draggable Physical Throttle state
  let mapZoomed = openMapAtStart;
  let mapZoom = openMapAtStart ? 1.0 : 0.0;
  const initialMapScale =
    mapScaleParam !== null && !Number.isNaN(Number(mapScaleParam))
      ? clamp(Number(mapScaleParam), 1.0, 28.0)
      : openMapAtStart
        ? mapScaleFor(flight.altKm)
        : 1.0;
  let mapScaleOwn = mapScaleParam !== null; // the wheel has set it: from then on it stays
  let mapZoomScaleTarget = initialMapScale;
  let mapZoomScale = initialMapScale;
  let mapInspectYaw = 0.0;
  let mapInspectPitch = 0.18;

  let activeGesture: 'none' | 'map' | 'throttle' = 'none';
  let mapLastX = 0;
  let mapLastY = 0;
  let mapDownInside = false;
  let latestTelemetry: ShipTelemetry | null = null;

  const setMapZoomed = (next: boolean) => {
    mapZoomed = next;
    if (next) {
      mapScaleOwn = mapScaleParam !== null;
    } else {
      mapInspectYaw = 0;
      mapInspectPitch = 0.18;
    }
  };

  // Wire Draggable Physical Throttle Lever + Click-to-Zoom & Multi-Scale 3D Radar into FlightController
  flight.setPointerInterceptor({
    onPointerDown: (e: PointerEvent): boolean => {
      if (!latestTelemetry || logbook.isOpen()) return false;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);

      if (mapZoomed) {
        activeGesture = 'map';
        mapDownInside = renderer.hitTestMap(nx, ny, flight, latestTelemetry);
        mapLastX = e.clientX;
        mapLastY = e.clientY;
        canvas.style.cursor = mapDownInside ? 'grabbing' : '';
        return true;
      }

      // Check direct mouse grab on the physical right-hand machined linear throttle lever
      const thrHit = renderer.hitTestThrottle(nx, ny, flight, latestTelemetry);
      if (thrHit.hit) {
        activeGesture = 'throttle';
        flight.setDraggedThrottle(thrHit.throttleFromPointer);
        canvas.style.cursor = 'grabbing';
        return true;
      }

      return false;
    },
    onPointerMove: (e: PointerEvent): void => {
      if (!latestTelemetry) return;
      if (activeGesture === 'throttle') {
        const rect = canvas.getBoundingClientRect();
        const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
        const thrHit = renderer.hitTestThrottle(nx, ny, flight, latestTelemetry);
        flight.setDraggedThrottle(thrHit.throttleFromPointer);
        return;
      }

      if (activeGesture === 'map' && mapZoomed && mapDownInside) {
        const dx = e.clientX - mapLastX;
        const dy = e.clientY - mapLastY;
        mapLastX = e.clientX;
        mapLastY = e.clientY;
        mapInspectYaw += dx * 0.0075;
        mapInspectPitch = clamp(mapInspectPitch + dy * 0.0065, -1.25, 1.25);
      }
    },
    onPointerUp: (_e: PointerEvent, wasClick: boolean): void => {
      if (activeGesture === 'throttle') {
        flight.setDraggedThrottle(null);
      } else if (activeGesture === 'map' && mapZoomed && wasClick && !mapDownInside) {
        setMapZoomed(false);
      }
      activeGesture = 'none';
      mapDownInside = false;
      canvas.style.cursor = '';
    },
    onCanvasClick: (e: PointerEvent): boolean => {
      if (!latestTelemetry || logbook.isOpen()) return false;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      if (renderer.hitTestMap(nx, ny, flight, latestTelemetry)) {
        setMapZoomed(!mapZoomed);
        return true;
      }
      if (!mapZoomed && renderer.hitTestLamp(nx, ny, flight, latestTelemetry)) {
        renderer.switchBookLamp();
        return true;
      }
      if (!mapZoomed && renderer.hitTestBook(nx, ny, flight, latestTelemetry)) {
        logbook.setOpen(true);
        return true;
      }
      return false;
    },
    onWheel: (e: WheelEvent): boolean => {
      if (!mapZoomed) return false;
      const step = -Math.sign(e.deltaY);
      if (step !== 0) {
        mapScaleOwn = true;
        mapZoomScaleTarget = clamp(mapZoomScaleTarget * Math.pow(1.25, step), 1.0, 28.0);
      }
      return true;
    },
  });

  // Ergonomic hover cursor feedback over interactive cockpit avionics (3D Radar & Physical Throttle)
  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    if (
      !latestTelemetry ||
      logbook.isOpen() ||
      activeGesture !== 'none' ||
      canvas.classList.contains('dragging')
    ) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (renderer.hitTestMap(nx, ny, flight, latestTelemetry)) {
      canvas.style.cursor = mapZoomed ? 'grab' : 'zoom-in';
      return;
    }
    if (!mapZoomed && renderer.hitTestThrottle(nx, ny, flight, latestTelemetry).hit) {
      canvas.style.cursor = 'ns-resize';
      return;
    }
    if (!mapZoomed && (renderer.hitTestLamp(nx, ny, flight, latestTelemetry) || renderer.hitTestBook(nx, ny, flight, latestTelemetry))) {
      canvas.style.cursor = 'pointer';
      return;
    }
    canvas.style.cursor = '';
  });

  // The pointer goes away when the hand has been still for a while.
  let pointerMoved = performance.now();
  for (const kind of ['pointermove', 'pointerdown', 'wheel'] as const) {
    window.addEventListener(kind, () => {
      pointerMoved = performance.now();
      canvas.classList.remove('idle');
    }, { passive: true });
  }

  // Rolling 3D dive trail for the 3D Radar Planetary Map
  const MAX_TRAIL_POINTS = 96;
  const trailPoints: Vec3[] = [];
  const resetTrail = (p: Vec3) => {
    trailPoints.length = 0;
    trailPoints.push([p[0], p[1], p[2]]);
  };
  resetTrail(flight.pos);

  // Unlock procedural Web Audio smoothly on first user interaction (browser autoplay compliant)
  const unlockAudioOnce = () => {
    if (!soundEngine.isUnlocked()) {
      soundEngine.unlock();
    }
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  document.addEventListener('visibilitychange', () => soundEngine.setAway(document.hidden));
  // Whoever reaches for the stick puts the notebook down: before anyone else hears of the key.
  const FLYING = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyF', 'KeyG', 'KeyX', 'Space', 'ShiftLeft', 'ShiftRight']);
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!logbook.isOpen() || !FLYING.has(e.code) || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    logbook.setOpen(false);
  }, true);
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    unlockAudioOnce();
    if (e.code === 'KeyM' && !e.repeat) {
      soundEngine.setMuted(!soundEngine.isMuted());
    } else if (e.code === 'KeyV' && !e.repeat && !logbook.isOpen() && !hullImploded) {
      setMapZoomed(!mapZoomed);
    } else if (e.code === 'Escape' && mapZoomed && !logbook.isOpen()) {
      setMapZoomed(false);
    }
  });

  // Trigger opening atmospheric superbolt if starting inside/near cloud layers
  const initialCam = flight.getCameraBasis();
  lightning.seed(checking ? flight.altKm * 13 + flight.pos[2] * 7 + 42 + sky * 977 : Math.random() * 1e5);
  lightning.triggerShowcaseFlash(initialCam.eye, initialCam.forward);
  if (flight.altKm < 210 && flight.altKm > -200) {
    setTimeout(() => {
      const camNow = flight.getCameraBasis();
      lightning.triggerShowcaseFlash(camNow.eye, camNow.forward);
    }, 2000);
  }

  window.addEventListener('resize', () => renderer.resize());

  // Reveal smoothly from black with zero text/title
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      curtain?.classList.add('revealed');
    });
  });

  const rebootToPreset = (presetName: string) => {
    const p = resolvePreset(presetName) ?? PRESETS.deep;
    if (hullImploded) logbook.unlockEntry('after_break');
    pressureSystem.reset();
    cracks.renew();
    director.reset();
    hullImploded = false;
    setMapZoomed(false);
    chart.reset();
    if (p === PRESETS.deep) elsewhere();
    flight.applyPreset(p);
    director.syncStageToAltitude(flight.altKm);
    resetTrail(flight.pos);
    renderer.newMap();
    const cam = flight.getCameraBasis();
    lightning.triggerShowcaseFlash(cam.eye, cam.forward);
  };

  const jumpToEvent = (eventId: ExplorationEventId) => {
    const ev = resolveEventPreset(eventId);
    if (!ev) return;
    pressureSystem.reset();
    hullImploded = false;
    setMapZoomed(false);
    chart.reset();
    flight.applyPreset(ev.preset);
    resetTrail(flight.pos);
    renderer.newMap();
    const cam = flight.getCameraBasis();
    director.stageEvent(ev.id, cam.eye, cam.forward);
    lightning.triggerShowcaseFlash(cam.eye, cam.forward);
  };

  /** After the glass has gone: nothing, for a while. Then one is out there again, before it all. */
  const wake = () => {
    if (curtain) {
      curtain.style.transition = 'none';
      curtain.classList.remove('revealed');
      void curtain.offsetHeight;
      curtain.style.transition = '';
    }
    rebootToPreset('deep');
    requestAnimationFrame(() => requestAnimationFrame(() => curtain?.classList.add('revealed')));
  };

  const state = {
    fps: 0,
    frameMs: 0,
    pictures: 0,
    altKm: flight.altKm,
    layer: getLayerName(flight.altKm),
    autoNav: flight.autoNav,
    braking: false,
    levelingHorizon: false,
    horizonRollDeg: 0,
    throttle: flight.throttle,
    speedKmS: 0,
    vel: [0, 0, 0] as Vec3,
    craftForward: [0, 0, -1] as Vec3,
    cloudDensity: 0,
    flashEnergy: 0,
    pressureBar: 0,
    shieldLoad: 0,
    warningLevel: 0,
    integrity: 1,
    imploded: false,
    audioUnlocked: false,
    logbookOpen: logbook.isOpen(),
    mapZoomed,
    mapZoomScale,
    stage: 0,
    signalKm: 0,
    distortion: 0,
    blackout: 0,
    gravityCorePower: 1,
    inCalmPocket: false,
    beaconScan: 0,
    radioEcho: 0,
    entityCount: 0,
    entityKinds: [] as string[],
    resolution: `${renderer.width}x${renderer.height}`,
    cloudResolution: `${renderer.cloudWidth}x${renderer.cloudHeight}`,
    jumpPreset: (name: string) => rebootToPreset(name),
    jumpEvent: (eventId: ExplorationEventId) => jumpToEvent(eventId),
    triggerBlackout: () => director.triggerBlackout(),
    triggerFlash: () => {
      const cam = flight.getCameraBasis();
      lightning.triggerShowcaseFlash(cam.eye, cam.forward);
    },
    bolt: (distKm: number, lengthKm = 24, upKm = 2) => {
      const cam = flight.getCameraBasis();
      const mid = add3(cam.eye, add3(scale3(cam.forward, distKm), scale3(cam.up, upKm)));
      const half = add3(scale3(cam.right, lengthKm * 0.42), scale3(cam.up, lengthKm * 0.27));
      lightning.strikeBetween(add3(mid, half), sub3(mid, half), cam.eye, cam.forward);
    },
    setLook: (yawDeg: number, pitchDeg: number) => {
      flight.lookYawOffset = (yawDeg * Math.PI) / 180;
      flight.lookPitch = (pitchDeg * Math.PI) / 180;
    },
    rotateCraft: (yawDeg: number, pitchDeg: number, rollDeg = 0) => {
      flight.autoNav = false;
      flight.rotateCraftLocal(
        (yawDeg * Math.PI) / 180,
        (pitchDeg * Math.PI) / 180,
        (rollDeg * Math.PI) / 180
      );
    },
    levelHorizon: () => {
      flight.autoNav = false;
      flight.triggerHorizonLevel();
    },
    setThrottle: (v: number) => {
      flight.throttle = clamp(v, -0.25, 1.0);
    },
    go: (kmS: number) => {
      flight.autoNav = false;
      flight.vel = scale3(flight.craftForward, kmS);
    },
    visit: (at: Vec3, overKm: number, headDeg = 0, tiltDeg = -30) => {
      visit(at, overKm, headDeg, tiltDeg);
      resetTrail(flight.pos);
    },
    toggleLogbook: () => logbook.toggle(),
    toggleMapZoom: () => setMapZoomed(!mapZoomed),
    setMapZoomScale: (s: number) => {
      mapScaleOwn = true;
      mapZoomScaleTarget = clamp(s, 1.0, 28.0);
    },
    hold: (on: boolean) => {
      held = on;
    },
    advance: (seconds: number, hz = 60, draw = true) => {
      const n = Math.max(1, Math.round(seconds * hz));
      for (let i = 0; i < n; i++) {
        const telemetry = simulate(1 / hz);
        if (draw) present(telemetry);
      }
    },
    bench: (frames: number, hz = 60) => {
      const gl = renderer.gl;
      const px = new Uint8Array(4);
      const ms: number[] = [];
      for (let i = 0; i < frames; i++) {
        const t0 = performance.now();
        present(simulate(1 / hz));
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // Waits for the graphics card.
        ms.push(performance.now() - t0);
      }
      return ms;
    },
  };
  window.__NF = state;
  // For looking into things by hand while developing; not in the finished page.
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) Object.assign(window, { __dev: { flight, renderer, director, lightning, chart, logbook, cracks } });

  let lastTime = performance.now();
  let fpsFrames = 0;
  let fpsAccum = 0;
  let smoothedMs = 16.6;
  let prevCorePower = 1.0;
  let struck = false;
  let lastAsked = -1;
  let held = params.has('hold');

  function tick(now: number): void {
    // Eighty or ninety pictures a second are plenty; more would only heat the graphics card.
    if (now - lastTime < 9.4 && !held) {
      requestAnimationFrame(tick);
      return;
    }
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    if (now - pointerMoved > 2600) canvas?.classList.add('idle');

    smoothedMs = smoothedMs * 0.92 + rawDt * 1000 * 0.08;
    fpsFrames++;
    fpsAccum += rawDt;
    if (fpsAccum >= 0.4) {
      state.fps = Math.round(fpsFrames / fpsAccum);
      state.frameMs = Number(smoothedMs.toFixed(1));
      fpsFrames = 0;
      fpsAccum = 0;
    }

    if (!held) present(simulate(Math.min(Math.max(rawDt, 0.001), 0.05)));
    requestAnimationFrame(tick);
  }

  function simulate(dt: number): ShipTelemetry {
    // What the clouds are like here and around, as they were drawn a moment ago.
    const answers = renderer.takeCloudAnswers();
    if (answers && answers.length > CRAFT_PROBES) {
      const near = answers.slice(0, CRAFT_PROBES).map((a) => a.probe);
      flight.setSurroundings(
        near.reduce((sum, p) => sum + p.body, 0) / CRAFT_PROBES,
        near.reduce((sum, p) => sum + p.veil, 0) / CRAFT_PROBES
      );
      lightning.learn(answers.slice(CRAFT_PROBES).map((a) => ({ at: a.at, far: a.probe.far })), flight.pos);
    }

    flight.reading = logbook.isOpen();
    if (!hullImploded) {
      flight.update(dt, lightning.nearFlashStrength, prevCorePower);
      facing(flight.pos);
      const way = passage(flight.pos);
      if (way) {
        // Up above another voyage begins; down below one is where one was.
        if (way.into === 'above') {
          elsewhere();
          flight.carry({ pos: chart.place(way.pos), turn: (v) => chart.in(way.turn(v)) });
        } else {
          chart.reset();
          flight.carry(way);
        }
        director.passed(way.into);
        resetTrail(flight.pos);
        renderer.newMap();
      }
      const turn = chart.follow(flight.pos, flight.vel, flight.altKm);
      if (turn) {
        flight.turnMap(turn);
        lightning.turnMap(turn);
        director.turnMap(turn);
        renderer.turnMap(turn);
      }
    }

    // Close zoomed radar automatically if logbook opens or hull implodes
    if ((logbook.isOpen() || hullImploded) && mapZoomed) {
      setMapZoomed(false);
    }

    mapZoom = damp(mapZoom, mapZoomed ? 1.0 : 0.0, 9.5, dt);
    if (mapZoom < 0.002 && !mapZoomed) mapZoom = 0.0;
    if (mapZoom > 0.998 && mapZoomed) mapZoom = 1.0;
    if (mapZoomed && !mapScaleOwn) mapZoomScaleTarget = mapScaleFor(flight.altKm);
    mapZoomScale = damp(mapZoomScale, mapZoomed ? mapZoomScaleTarget : 1.0, 8.5, dt);

    const cam = flight.getCameraBasis();

    // Update M4 + M5 360° Natural Director & Encounter State Machine
    const exp = director.update(
      dt,
      cam.eye,
      flight.vel,
      cam.forward,
      flight.altKm,
      flight.localCloudDensity,
      lightning.nearFlashStrength,
      lightning.totalEnergy,
      flight.reading,
      hullImploded,
      { right: flight.craftRight, up: flight.craftUp, forward: flight.craftForward }
    );
    memory?.keep({ written: logbook.written, read: !logbook.hasNews(), ...director.known, sky, place });
    flight.pods = exp.worldEntities.filter((e) => e.kind === 'empty_pod').map((e) => e.pos);

    if (exp.requestBacklightFlashPos) {
      lightning.triggerTargetedFlash(exp.requestBacklightFlashPos, cam.eye, cam.forward);
    }
    lightning.setSuppressed(exp.inCalmAnomalyPocket);
    lightning.setQuiet(exp.stormBreath);
    flight.setActiveSignalTarget(exp.signalTargetPos);
    pressureSystem.setAnomalousCalmPocket(exp.inCalmAnomalyPocket);
    for (let i = 0; i < exp.newlyUnlockedLogIds.length; i++) {
      logbook.unlockEntry(exp.newlyUnlockedLogIds[i]);
    }

    lightning.update(dt, cam.eye, cam.forward, flight.localCloudDensity);
    const pressure = pressureSystem.update(dt, flight.altKm);
    hullImploded = pressure.imploded;
    if (hullImploded && pressure.implosionTimer > 5.2) wake();
    cracks.update(dt, pressure.warningLevel, 1 - pressure.integrity, pressure.imploded);

    const effectiveCorePower = hullImploded ? 0.0 : exp.gravityCorePower;
    prevCorePower = effectiveCorePower;

    const lastTrail = trailPoints[trailPoints.length - 1];
    const minStepKm = Math.max(2.5, Math.abs(flight.altKm) * 0.035);
    const there = chart.where(flight.pos); // in the planet's frame, as the little planet shows it
    if (!lastTrail || len3(sub3(there, lastTrail)) >= minStepKm) {
      trailPoints.push(there);
      if (trailPoints.length > MAX_TRAIL_POINTS) {
        trailPoints.shift();
      }
    }

    // Rain and ice are where the clouds are drawn; charge gathers on the glass in the thick of them.
    const cloudy = clamp(flight.localCloudDensity * 1.25 + flight.localVeil * 0.55, 0, 1);
    const rawRain = clamp(cloudy * (0.55 + 0.45 * smoothstep(0.05, 0.9, flight.speedKmS)), 0, 1);
    const rawStElmo = clamp(
      flight.localCloudDensity * 0.62 + flight.localVeil * 0.18 + flight.localCloudDensity * lightning.nearFlashStrength * 0.6,
      0,
      1
    );

    const charge = forceStElmo ? 0.92 : rawStElmo;
    if (exp.blackoutFlash > 0 && !struck) corona.struck();
    struck = exp.blackoutFlash > 0;
    corona.update(dt, hullImploded ? 0 : charge, lightning.nearFlashStrength, flight.getLocalHeadBasis().forward);

    const signalTargetPos = exp.signalTargetPos;
    const signalDirWorld = normalize3(sub3(signalTargetPos, flight.pos));
    const signalDistanceKm = len3(sub3(signalTargetPos, flight.pos));
    const signalPulse = exp.signalPulse;

    const telemetry: ShipTelemetry = {
      time: flight.elapsed,
      dt,
      pos: flight.pos,
      vel: flight.vel,
      altKm: flight.altKm,
      speedKmS: flight.speedKmS,

      craftYaw: flight.craftYaw,
      craftPitch: flight.craftPitch,
      craftRoll: flight.craftRoll,
      craftRight: flight.craftRight,
      craftUp: flight.craftUp,
      craftForward: flight.craftForward,
      lookYawOffset: flight.lookYawOffset,
      lookPitch: flight.lookPitch,

      throttle: flight.throttle,
      thrustInput: flight.thrustInput,
      angularVelLocal: flight.angularVelLocal,
      levelingHorizon: flight.levelingHorizon,
      braking: flight.braking,
      autoNav: flight.autoNav,
      localCloudDensity: flight.localCloudDensity,
      turbulence: exp.inCalmAnomalyPocket ? flight.turbulence * 0.08 : flight.turbulence,
      beaconIntensity: flight.beaconIntensity,

      nearFlashStrength: lightning.nearFlashStrength,
      totalFlashEnergy: lightning.totalEnergy,
      flashColor: lightning.dominantFlashColor,
      flashDir: lightning.flashDir,
      stElmoIntensity: charge,
      corona: { light: corona.light, events: corona.drainEvents() },
      crackEvents: cracks.drainEvents(),
      rainIntensity: forceRain ? 0.95 : rawRain,

      signalDirWorld,
      signalTargetPos,
      signalDistanceKm,
      signalPulse,

      gravityCorePower: effectiveCorePower,
      layerId: getJovianLayerId(flight.altKm),
      pressure,

      trailPoints,
      routeWaypoints: flight.getRouteWaypoints(),
      mapZoom,
      mapZoomScale,
      mapInspectYaw,
      mapInspectPitch,
      logbookOpen: logbook.isOpen(),
      logbookNews: logbook.hasNews(),
      bookPageTurnSeq: logbook.getPageTurnSeq(),
      newLightningEvents: lightning.drainAudioEvents(),

      explorationStage: exp.stage,
      instrumentDistortion: exp.instrumentDistortion,
      blackoutIntensity: exp.blackoutIntensity,
      blackoutFlash: exp.blackoutFlash,
      gravityAnomalyStrength: exp.gravityAnomalyStrength,
      leviathanPulse: exp.leviathanPulse,
      leviathanDirWorld: exp.leviathanDirWorld,
      radioEchoActive: exp.radioEchoActive,
      beaconScanProgress: exp.beaconScanProgress,
      beaconChirpPulse: exp.beaconChirpPulse,
      beaconDirWorld: exp.beaconDirWorld,
      humanBeaconPos: exp.humanBeaconPos,
      knownPlaces: exp.knownPlaces,
      worldEntities: exp.worldEntities,
      being: exp.being,
      guest: exp.guest,
      turns: exp.turns,
    };
    latestTelemetry = telemetry;
    if (held && telemetry.newLightningEvents.length) {
      const w = window as unknown as { __strikes?: number[][] };
      (w.__strikes ??= []).push(...telemetry.newLightningEvents.map((e) => [e.distKm, e.intensity]));
    }
    report(telemetry);
    return telemetry;
  }

  /** Copies what the simulation just did into window.__NF, for the tools and the debug read-out. */
  function report(telemetry: ShipTelemetry): void {
    const { pressure } = telemetry;
    state.altKm = Number(flight.altKm.toFixed(1));
    state.layer = getLayerName(flight.altKm);
    state.autoNav = flight.autoNav;
    state.braking = flight.braking;
    state.levelingHorizon = flight.levelingHorizon;
    state.horizonRollDeg = Number(((flight.getHorizonRollErrorRad() * 180) / Math.PI).toFixed(1));
    state.throttle = Number(flight.throttle.toFixed(2));
    state.speedKmS = Number(flight.speedKmS.toFixed(3));
    state.vel = [
      Number(flight.vel[0].toFixed(2)),
      Number(flight.vel[1].toFixed(2)),
      Number(flight.vel[2].toFixed(2)),
    ];
    state.craftForward = [
      Number(flight.craftForward[0].toFixed(3)),
      Number(flight.craftForward[1].toFixed(3)),
      Number(flight.craftForward[2].toFixed(3)),
    ];
    state.cloudDensity = Number(flight.localCloudDensity.toFixed(2));
    state.flashEnergy = Number(lightning.totalEnergy.toFixed(1));
    state.pressureBar = Number(pressure.pressureBar.toFixed(2));
    state.shieldLoad = Number(pressure.shieldLoad.toFixed(2));
    state.warningLevel = Number(pressure.warningLevel.toFixed(2));
    state.integrity = Number(pressure.integrity.toFixed(2));
    state.imploded = pressure.imploded;
    state.audioUnlocked = soundEngine.isUnlocked();
    state.logbookOpen = logbook.isOpen();
    state.mapZoomed = mapZoomed;
    state.mapZoomScale = Number(mapZoomScale.toFixed(1));
    state.stage = telemetry.explorationStage;
    state.signalKm = Number(telemetry.signalDistanceKm.toFixed(2));
    state.distortion = Number(telemetry.instrumentDistortion.toFixed(2));
    state.blackout = Number(telemetry.blackoutIntensity.toFixed(2));
    state.gravityCorePower = Number(telemetry.gravityCorePower.toFixed(2));
    state.inCalmPocket = pressure.inCalmAnomalyPocket;
    state.beaconScan = Number(telemetry.beaconScanProgress.toFixed(2));
    state.radioEcho = Number(telemetry.radioEchoActive.toFixed(2));
    state.entityCount = telemetry.worldEntities.length;
    state.entityKinds = [...telemetry.worldEntities.map((e) => e.kind), ...(telemetry.being ? ['leviathan'] : [])];
    state.resolution = `${renderer.width}x${renderer.height}`;
    state.cloudResolution = `${renderer.cloudWidth}x${renderer.cloudHeight}`;
  }

  function present(telemetry: ShipTelemetry): void {
    state.pictures++;
    const { pressure } = telemetry;
    const cam = flight.getCameraBasis();
    renderer.renderFrame(flight, lightning, corona, cracks, telemetry);
    const ahead = flight.vel;
    // The clouds are asked some thirty times a second; that is often enough.
    if (Math.abs(flight.elapsed - lastAsked) > 0.03) {
      lastAsked = flight.elapsed;
      renderer.probeClouds(
        [
          cam.eye,
          add3(cam.eye, scale3(ahead, 0.12)),
          add3(cam.eye, scale3(ahead, 0.3)),
          add3(cam.eye, scale3(ahead, 0.5)),
          ...lightning.candidates(28, cam.eye, cam.forward),
        ],
        flight.elapsed
      );
    }
    soundEngine.update(telemetry, cam.right, cam.forward);
    logbook.update(telemetry);

    if (debugMode && debugHud) {
      const spdStr =
        state.speedKmS >= 2.0
          ? `${state.speedKmS.toFixed(1)} km/s`
          : `${(state.speedKmS * 1000).toFixed(0)} m/s`;
      const mapStr = mapZoomed ? `ZOOM ${mapZoomScale.toFixed(1)}x` : 'COMPACT';
      const entStr = state.entityKinds.length > 0 ? state.entityKinds.join(',') : 'NONE';
      debugHud.textContent =
        `FPS: ${state.fps} (${state.frameMs} ms)\n` +
        `RES: ${state.resolution}  CLOUD: ${state.cloudResolution}\n` +
        `ALT: ${state.altKm.toFixed(1)} km  [${state.layer}]  STAGE: ${state.stage}\n` +
        `NAV: ${state.autoNav ? 'AUTO (G)' : state.levelingHorizon ? 'LEVEL (F)' : state.braking ? 'BRAKE (X)' : '6DOF (G)'}  ROLL: ${state.horizonRollDeg.toFixed(0)}°  SPD: ${spdStr}  THR: ${Math.round(flight.throttle * 100)}%  MAP: ${mapStr}\n` +
        `PRES: ${formatPressure(pressure.pressureBar)}${state.inCalmPocket ? ' [CALM]' : ''}  SHIELD: ${Math.round(pressure.shieldLoad * 100)}%  INT: ${Math.round(pressure.integrity * 100)}%  CORE: ${Math.round(telemetry.gravityCorePower * 100)}%\n` +
        `DISTORT: ${state.distortion.toFixed(2)}  SCAN: ${Math.round(state.beaconScan * 100)}%  ENT: [${entStr}]  AUDIO: ${soundEngine.isUnlocked() ? (soundEngine.isMuted() ? 'MUTE' : 'ON') : 'IDLE'}`;
    }
  }

  requestAnimationFrame(tick);
}

bootstrap();
