// Night Flight (夜航) — Entry point, URL deep-linking, main loop, and hidden ?debug=1 telemetry.

import { NightFlightRenderer } from './render/renderer';
import { PRESETS, getLayerName, resolvePreset } from './world/atmosphereConfig';
import { FlightController } from './world/flightController';
import { LightningSystem } from './world/lightningSystem';

declare global {
  interface Window {
    __NF?: {
      fps: number;
      frameMs: number;
      altKm: number;
      layer: string;
      autoNav: boolean;
      speedKmS: number;
      cloudDensity: number;
      flashEnergy: number;
      resolution: string;
      cloudResolution: string;
      jumpPreset: (name: string) => void;
      triggerFlash: () => void;
      setLook: (yawDeg: number, pitchDeg: number) => void;
    };
  }
}

function bootstrap(): void {
  const canvas = document.getElementById('gl-canvas') as HTMLCanvasElement | null;
  const curtain = document.getElementById('fade-curtain') as HTMLDivElement | null;
  const debugHud = document.getElementById('debug-hud') as HTMLDivElement | null;
  if (!canvas) throw new Error('Missing #gl-canvas');

  const params = new URLSearchParams(window.location.search);
  const debugMode = params.get('debug') === '1';
  if (debugMode && debugHud) {
    debugHud.style.display = 'block';
  }

  const renderer = new NightFlightRenderer(canvas);
  const flight = new FlightController(canvas);
  const lightning = new LightningSystem();

  // Apply URL deep-link preset or time jump (defaults cleanly to Layer 0 Outer Rim)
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

  // Trigger an opening atmospheric superbolt right as the fade-in settles when entering cloud layers!
  const initialCam = flight.getCameraBasis();
  lightning.seed(flight.altKm * 13 + flight.pos[2] * 7 + 42);
  lightning.triggerShowcaseFlash(initialCam.eye, initialCam.forward);
  if (flight.altKm < 210) {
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

  const state = {
    fps: 0,
    frameMs: 0,
    altKm: flight.altKm,
    layer: getLayerName(flight.altKm),
    autoNav: flight.autoNav,
    speedKmS: 0,
    cloudDensity: 0,
    flashEnergy: 0,
    resolution: `${renderer.width}x${renderer.height}`,
    cloudResolution: `${renderer.cloudWidth}x${renderer.cloudHeight}`,
    jumpPreset: (name: string) => {
      const p = resolvePreset(name);
      if (!p) return;
      flight.applyPreset(p);
      renderer.invalidateHistory();
      const cam = flight.getCameraBasis();
      lightning.triggerShowcaseFlash(cam.eye, cam.forward);
    },
    triggerFlash: () => {
      const cam = flight.getCameraBasis();
      lightning.triggerShowcaseFlash(cam.eye, cam.forward);
    },
    setLook: (yawDeg: number, pitchDeg: number) => {
      flight.lookYawOffset = (yawDeg * Math.PI) / 180;
      flight.lookPitch = (pitchDeg * Math.PI) / 180;
    },
  };
  window.__NF = state;

  let lastTime = performance.now();
  let fpsFrames = 0;
  let fpsAccum = 0;
  let smoothedMs = 16.6;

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

    flight.update(dt, lightning.nearFlashStrength);
    const cam = flight.getCameraBasis();
    lightning.update(dt, cam.eye, cam.forward);
    renderer.renderFrame(flight, lightning);

    state.altKm = Number(flight.altKm.toFixed(1));
    state.layer = getLayerName(flight.altKm);
    state.autoNav = flight.autoNav;
    state.speedKmS = Number(flight.speedKmS.toFixed(3));
    state.cloudDensity = Number(flight.localCloudDensity.toFixed(2));
    state.flashEnergy = Number(lightning.totalEnergy.toFixed(1));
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
        `NAV: ${state.autoNav ? 'AUTO (G)' : 'MANUAL (G)'}  SPD: ${spdStr}  THR: ${Math.round(flight.throttle * 100)}%\n` +
        `DENS: ${state.cloudDensity.toFixed(2)}  FLASH: ${state.flashEnergy.toFixed(1)}`;
    }

    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
}

bootstrap();
