// Night Flight (夜航) — Entry point, M1+M2.5+M3 orchestration, Click-to-Zoom 3D Radar,
// URL deep-linking, and ?debug=1 telemetry.

import { SoundEngine } from './audio/soundEngine';
import { Vec3, clamp, damp, len3, smoothstep, sub3 } from './core/math';
import { NightFlightRenderer } from './render/renderer';
import { PersonalLogbook } from './ui/logbook';
import { PRESETS, getJovianLayerId, getLayerName, resolvePreset } from './world/atmosphereConfig';
import { FlightController } from './world/flightController';
import { LightningSystem } from './world/lightningSystem';
import { PressureSystem } from './world/pressureSystem';
import { ShipTelemetry } from './world/shipState';

declare global {
  interface Window {
    __NF?: {
      fps: number;
      frameMs: number;
      altKm: number;
      layer: string;
      autoNav: boolean;
      braking: boolean;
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
      resolution: string;
      cloudResolution: string;
      jumpPreset: (name: string) => void;
      triggerFlash: () => void;
      setLook: (yawDeg: number, pitchDeg: number) => void;
      rotateCraft: (yawDeg: number, pitchDeg: number, rollDeg?: number) => void;
      toggleLogbook: () => void;
      toggleMapZoom: () => void;
    };
  }
}

// Compute the haunting 4.2-second triple-harmonic mystery signal pulse envelope [0..1]
// matching Personal Logbook Intercept Entry #01.
function evalMysterySignalPulse(time: number): number {
  const period = 4.2;
  const p = time % period;
  const b1 = Math.exp(-Math.pow((p - 0.18) / 0.085, 2));
  const b2 = Math.exp(-Math.pow((p - 0.44) / 0.075, 2)) * 0.72;
  const b3 = Math.exp(-Math.pow((p - 0.68) / 0.070, 2)) * 0.48;
  return Math.max(b1, b2, b3);
}

function formatPressure(bar: number): string {
  if (bar < 0.01) return '0.00 bar';
  if (bar < 1000) return `${bar.toFixed(1)} bar`;
  if (bar < 1_000_000) return `${(bar / 1000).toFixed(1)} kbar`;
  return `${(bar / 1_000_000).toFixed(2)} Mbar`;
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
  if (debugMode && debugHud) {
    debugHud.style.display = 'block';
  }

  const renderer = new NightFlightRenderer(canvas);
  const flight = new FlightController(canvas);
  const lightning = new LightningSystem();
  const pressureSystem = new PressureSystem();
  const soundEngine = new SoundEngine();
  const logbook = new PersonalLogbook();

  if (openLogbookAtStart) {
    logbook.setOpen(true);
  }

  // Interactive Click-to-Zoom 3D Radar Planetary Map state
  let mapZoomed = openMapAtStart;
  let mapZoom = openMapAtStart ? 1.0 : 0.0;
  let mapInspectYaw = 0.0;
  let mapInspectPitch = 0.14;
  let mapLastX = 0;
  let mapLastY = 0;
  let mapDownInside = false;
  let latestTelemetry: ShipTelemetry | null = null;

  const setMapZoomed = (next: boolean) => {
    mapZoomed = next;
    if (!next) {
      mapInspectYaw = 0;
      mapInspectPitch = 0.14;
    }
  };

  // Wire Click-to-Zoom & Zoomed 3D Radar Orbit cleanly into FlightController
  flight.setPointerInterceptor({
    onPointerDown: (e: PointerEvent): boolean => {
      if (!mapZoomed || !latestTelemetry) return false;
      const rect = canvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
      mapDownInside = renderer.hitTestMap(nx, ny, flight, latestTelemetry);
      mapLastX = e.clientX;
      mapLastY = e.clientY;
      // While zoomed, capture left pointer gestures to orbit the 3D radar (or click outside to close)
      return true;
    },
    onPointerMove: (e: PointerEvent): void => {
      if (!mapZoomed || !mapDownInside) return;
      const dx = e.clientX - mapLastX;
      const dy = e.clientY - mapLastY;
      mapLastX = e.clientX;
      mapLastY = e.clientY;
      mapInspectYaw += dx * 0.0075;
      mapInspectPitch = clamp(mapInspectPitch + dy * 0.0065, -1.25, 1.25);
    },
    onPointerUp: (_e: PointerEvent, wasClick: boolean): void => {
      if (mapZoomed && wasClick && !mapDownInside) {
        setMapZoomed(false);
      }
      mapDownInside = false;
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
      return false;
    },
    onWheel: (): boolean => {
      return mapZoomed;
    },
  });

  // Subtle hover cursor cue when hovering directly over the 3D Radar Planetary Map
  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    if (!latestTelemetry || logbook.isOpen() || canvas.classList.contains('dragging')) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    const overMap = renderer.hitTestMap(nx, ny, flight, latestTelemetry);
    canvas.style.cursor = overMap ? (mapZoomed ? 'grab' : 'zoom-in') : '';
  });

  // Rolling 3D dive trail for the 3D Radar Planetary Map
  const MAX_TRAIL_POINTS = 96;
  const trailPoints: Vec3[] = [];
  const resetTrail = (p: Vec3) => {
    trailPoints.length = 0;
    trailPoints.push([p[0], p[1], p[2]]);
  };

  // Apply URL deep-link preset or time jump (defaults cleanly to Layer 0 Deep Space Approach)
  const layerParam = params.get('layer')?.toLowerCase();
  const timeParam = params.get('t');
  const yParam = params.get('y');
  const yawParam = params.get('yaw');
  const pitchParam = params.get('pitch');

  if (timeParam !== null && !Number.isNaN(Number(timeParam))) {
    flight.jumpToTime(Number(timeParam));
  } else if (layerParam && resolvePreset(layerParam)) {
    flight.applyPreset(resolvePreset(layerParam)!);
  } else {
    flight.applyPreset(PRESETS.deep);
  }

  if (yParam !== null && !Number.isNaN(Number(yParam))) {
    flight.pos[1] = Number(yParam);
  }
  if (yawParam !== null && !Number.isNaN(Number(yawParam))) {
    flight.lookYawOffset = (Number(yawParam) * Math.PI) / 180;
  }
  if (pitchParam !== null && !Number.isNaN(Number(pitchParam))) {
    flight.lookPitch = (Number(pitchParam) * Math.PI) / 180;
  }

  resetTrail(flight.pos);

  // Unlock procedural Web Audio smoothly on first user interaction (browser autoplay compliant)
  const unlockAudioOnce = () => {
    if (!soundEngine.isUnlocked()) {
      soundEngine.unlock();
    }
  };
  window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    unlockAudioOnce();
    if (e.code === 'KeyM' && !e.repeat) {
      soundEngine.setMuted(!soundEngine.isMuted());
    } else if (e.code === 'KeyV' && !e.repeat && !logbook.isOpen()) {
      setMapZoomed(!mapZoomed);
    } else if (e.code === 'Escape' && mapZoomed && !logbook.isOpen()) {
      setMapZoomed(false);
    }
  });

  // Trigger opening atmospheric superbolt if starting inside/near cloud layers
  const initialCam = flight.getCameraBasis();
  lightning.seed(flight.altKm * 13 + flight.pos[2] * 7 + 42);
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
    pressureSystem.reset();
    setMapZoomed(false);
    flight.applyPreset(p);
    resetTrail(flight.pos);
    renderer.invalidateHistory();
    const cam = flight.getCameraBasis();
    lightning.triggerShowcaseFlash(cam.eye, cam.forward);
  };

  const onRebootSafe = () => rebootToPreset('chasm');
  const onRebootOrbit = () => rebootToPreset('deep');

  const state = {
    fps: 0,
    frameMs: 0,
    altKm: flight.altKm,
    layer: getLayerName(flight.altKm),
    autoNav: flight.autoNav,
    braking: false,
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
    resolution: `${renderer.width}x${renderer.height}`,
    cloudResolution: `${renderer.cloudWidth}x${renderer.cloudHeight}`,
    jumpPreset: (name: string) => rebootToPreset(name),
    triggerFlash: () => {
      const cam = flight.getCameraBasis();
      lightning.triggerShowcaseFlash(cam.eye, cam.forward);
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
    toggleLogbook: () => logbook.toggle(),
    toggleMapZoom: () => setMapZoomed(!mapZoomed),
  };
  window.__NF = state;

  let lastTime = performance.now();
  let fpsFrames = 0;
  let fpsAccum = 0;
  let smoothedMs = 16.6;
  let hullImploded = false;

  function tick(now: number): void {
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    smoothedMs = smoothedMs * 0.92 + rawDt * 1000 * 0.08;
    fpsFrames++;
    fpsAccum += rawDt;
    if (fpsAccum >= 0.4) {
      state.fps = Math.round(fpsFrames / fpsAccum);
      state.frameMs = Number(smoothedMs.toFixed(1));
      fpsFrames = 0;
      fpsAccum = 0;
    }

    // Freeze propulsion cleanly once hull has imploded
    if (!hullImploded) {
      flight.update(dt, lightning.nearFlashStrength);
    }

    // Smoothly animate 3D Radar Map zoom expansion & collapse
    mapZoom = damp(mapZoom, mapZoomed ? 1.0 : 0.0, 9.5, dt);
    if (mapZoom < 0.002 && !mapZoomed) mapZoom = 0.0;
    if (mapZoom > 0.998 && mapZoomed) mapZoom = 1.0;

    const cam = flight.getCameraBasis();
    lightning.update(dt, cam.eye, cam.forward);
    const pressure = pressureSystem.update(dt, flight.altKm);
    hullImploded = pressure.imploded;

    // Record adaptive 3D dive trail for the 3D Radar Planetary Map
    const lastTrail = trailPoints[trailPoints.length - 1];
    const minStepKm = Math.max(4.0, Math.abs(flight.altKm) * 0.045);
    if (!lastTrail || len3(sub3(flight.pos, lastTrail)) >= minStepKm) {
      trailPoints.push([flight.pos[0], flight.pos[1], flight.pos[2]]);
      if (trailPoints.length > MAX_TRAIL_POINTS) {
        trailPoints.shift();
      }
    }

    // Derive physical rain/hail and St. Elmo's Fire charge intensity from Jovian atmosphere state
    const inCloudLayer =
      smoothstep(104.0, 74.0, flight.altKm) * smoothstep(-220.0, -40.0, flight.altKm);
    const rawRain = clamp(
      inCloudLayer *
        (0.28 + flight.localCloudDensity * 0.78) *
        (0.55 + clamp(flight.speedKmS * 1.4, 0, 0.7)),
      0,
      1
    );
    const rawStElmo = clamp(
      inCloudLayer *
        (0.18 +
          flight.localCloudDensity * 0.45 +
          flight.turbulence * 0.42 +
          lightning.nearFlashStrength * 0.45),
      0,
      1
    );

    const signalTargetPos = flight.getSignalTarget();
    const signalDirWorld = flight.getSignalDirection();
    const signalDistanceKm = len3(sub3(signalTargetPos, flight.pos));
    const signalPulse = evalMysterySignalPulse(flight.elapsed);
    const gravityCorePower = pressure.imploded ? 0.0 : 1.0;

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
      braking: flight.braking,
      autoNav: flight.autoNav,
      localCloudDensity: flight.localCloudDensity,
      turbulence: flight.turbulence,
      beaconIntensity: flight.beaconIntensity,

      nearFlashStrength: lightning.nearFlashStrength,
      totalFlashEnergy: lightning.totalEnergy,
      flashColor: lightning.dominantFlashColor,
      stElmoIntensity: forceStElmo ? 0.92 : rawStElmo,
      rainIntensity: forceRain ? 0.95 : rawRain,

      signalDirWorld,
      signalTargetPos,
      signalDistanceKm,
      signalPulse,

      gravityCorePower,
      layerId: getJovianLayerId(flight.altKm),
      pressure,

      trailPoints,
      routeWaypoints: flight.getRouteWaypoints(),
      mapZoom,
      mapInspectYaw,
      mapInspectPitch,
      newLightningEvents: lightning.drainAudioEvents(),
    };
    latestTelemetry = telemetry;

    renderer.renderFrame(flight, lightning, telemetry);
    soundEngine.update(telemetry, cam.right, cam.forward);
    logbook.update(telemetry, onRebootSafe, onRebootOrbit);

    // Update quiet verification telemetry
    state.altKm = Number(flight.altKm.toFixed(1));
    state.layer = getLayerName(flight.altKm);
    state.autoNav = flight.autoNav;
    state.braking = flight.braking;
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
    state.resolution = `${renderer.width}x${renderer.height}`;
    state.cloudResolution = `${renderer.cloudWidth}x${renderer.cloudHeight}`;

    if (debugMode && debugHud) {
      const spdStr =
        state.speedKmS >= 2.0
          ? `${state.speedKmS.toFixed(1)} km/s`
          : `${(state.speedKmS * 1000).toFixed(0)} m/s`;
      debugHud.textContent =
        `FPS: ${state.fps} (${state.frameMs} ms)\n` +
        `RES: ${state.resolution}  CLOUD: ${state.cloudResolution}\n` +
        `ALT: ${state.altKm.toFixed(1)} km  [${state.layer}]\n` +
        `NAV: ${state.autoNav ? 'AUTO (G)' : state.braking ? 'BRAKE (X)' : '6DOF (G)'}  SPD: ${spdStr}  MAP: ${mapZoomed ? 'ZOOM' : 'COMPACT'}\n` +
        `PRES: ${formatPressure(pressure.pressureBar)}  SHIELD: ${Math.round(pressure.shieldLoad * 100)}%  INT: ${Math.round(pressure.integrity * 100)}%\n` +
        `RAIN: ${telemetry.rainIntensity.toFixed(2)}  STELMO: ${telemetry.stElmoIntensity.toFixed(2)}  AUDIO: ${soundEngine.isUnlocked() ? (soundEngine.isMuted() ? 'MUTE' : 'ON') : 'IDLE'}`;
    }

    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootstrap();
