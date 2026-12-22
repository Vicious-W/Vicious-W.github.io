// One frame, pass by pass:
//  0. the fluid below the clouds (half), what the source shows (a side a frame)
//  1. sky, stars, rings, the planet from outside                             -> skyRT (full)
//  2. the clouds (atmospherePass.ts)                                         -> full resolution
//  3. lightning channels and what drifts past close by                       -> fxRT (full, additive)
//  4. composite in linear light, then what is out there, the glass, the cabin, the map
//  5. bloom, tone curve, dither                                              -> screen

import {
  RenderTarget,
  createRenderTarget,
  createWebGL2Context,
  destroyRenderTarget,
} from '../core/gl';
import {
  Vec3,
  len3,
  mat4FromBasis,
  mat4Multiply,
  mat4Perspective,
  sub3,
} from '../core/math';
import { getPlanetRelInfo } from '../world/atmosphereConfig';
import { mouthNear, otherMouth } from '../world/gate';
import { Corona } from '../world/corona';
import { Cracks } from '../world/cracks';
import { FlightController } from '../world/flightController';
import { LightningSystem } from '../world/lightningSystem';
import { ShipTelemetry } from '../world/shipState';
import { VolumeTextures, createVolumeTextures } from '../world/volumeTextures';
import { AbyssPass } from './abyssPass';
import { BoltPass } from './boltPass';
import { AtmospherePass, Probe } from './atmospherePass';
import { CockpitPass, CockpitRenderParams, inCraft, lightFromOutside } from './cockpitPass';
import { CoronaPass } from './coronaPass';
import { CracksPass } from './cracksPass';
import { CompositePass } from './compositePass';
import { EntityPass } from './entityPass';
import { GateSky } from './gateSky';
import { GlassWeatherPass } from './glassWeatherPass';
import { HoloGlobePass } from './holoGlobePass';
import { MistPass } from './mistPass';
import { SkyPass } from './skyPass';

const FOV_Y_DEG = 68;
const FOV_Y_RAD = (FOV_Y_DEG * Math.PI) / 180;
const TAN_HALF_FOV = Math.tan(FOV_Y_RAD * 0.5);

/** The storms one has come down through, still at it overhead: a few strokes every few seconds. */
function leftAbove(t: number): number {
  const dice = (n: number) => {
    const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
    return x - Math.floor(x);
  };
  let sum = 0;
  for (let k = Math.floor(t / 1.7) - 1; k <= Math.floor(t / 1.7); k++) {
    if (dice(k) > 0.62) continue;
    for (let s = 0; s < 3; s++) {
      const since = t - (k + 0.7 * dice(k + 0.31)) * 1.7 - s * (0.06 + 0.12 * dice(k + s * 0.17));
      if (since > 0) sum += (1 - s * 0.25) * Math.exp(-since * 11) * (0.5 + 2.5 * dice(k + 0.77));
    }
  }
  return sum;
}

export class NightFlightRenderer {
  readonly gl: WebGL2RenderingContext;
  private emptyVao: WebGLVertexArrayObject;
  private volumes: VolumeTextures;

  private skyPass: SkyPass;
  private abyssPass: AbyssPass;
  private gateSky: GateSky;
  private atmosphere: AtmospherePass;
  private boltPass: BoltPass;
  private mistPass: MistPass;
  private entityPass: EntityPass;
  private glassWeatherPass: GlassWeatherPass;
  private coronaPass: CoronaPass;
  private cracksPass: CracksPass;
  private cockpitPass: CockpitPass;
  private holoGlobePass: HoloGlobePass;
  private compositePass: CompositePass;

  private skyRT: RenderTarget | null = null;
  private fxRT: RenderTarget | null = null;

  private frameCount = 0;

  /** Checking aids: leave out the cabin and its glass, or what is out there. */
  hideCabin = false;
  hideEntities = false;

  width = 1;
  height = 1;
  cloudWidth = 1;
  cloudHeight = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.gl = createWebGL2Context(canvas);
    const gl = this.gl;

    this.emptyVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.emptyVao);

    this.volumes = createVolumeTextures(gl);
    this.skyPass = new SkyPass(gl);
    this.abyssPass = new AbyssPass(gl);
    this.gateSky = new GateSky(gl);
    this.atmosphere = new AtmospherePass(gl);
    this.boltPass = new BoltPass(gl);
    this.mistPass = new MistPass(gl);
    this.entityPass = new EntityPass(gl);
    this.glassWeatherPass = new GlassWeatherPass(gl);
    this.coronaPass = new CoronaPass(gl);
    this.cracksPass = new CracksPass(gl);
    this.cockpitPass = new CockpitPass(gl);
    this.holoGlobePass = new HoloGlobePass(gl);
    this.compositePass = new CompositePass(gl);

    this.resize();
  }

  invalidateHistory(): void {
    this.atmosphere.invalidate();
    this.abyssPass.invalidate();
  }

  /** Asks what the clouds are like at some places; the answers come a frame or two later. */
  probeClouds(points: Vec3[], time: number): void {
    this.atmosphere.probe(points, this.volumes, time);
  }

  /** The latest answers, once: null until new ones have come. */
  takeCloudAnswers(): { at: Vec3; probe: Probe }[] | null {
    return this.atmosphere.takeAnswers();
  }

  // Exact craft-local 3D screen-space hit-test against the 3D Radar Planetary Map (compact or zoomed).
  hitTestMap(
    normX: number,
    normY: number,
    flight: FlightController,
    telemetry: ShipTelemetry
  ): boolean {
    const aspect = this.width / Math.max(1, this.height);
    const localCam = flight.getLocalHeadBasis();
    return this.holoGlobePass.hitTestScreen(normX, normY, {
      camLookRight: localCam.right,
      camLookUp: localCam.up,
      camLookForward: localCam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      telemetry,
    });
  }

  // Exact craft-local 3D screen-space hit-test & drag projection for the physical right-hand throttle lever.
  hitTestThrottle(
    normX: number,
    normY: number,
    flight: FlightController,
    telemetry: ShipTelemetry
  ): { hit: boolean; throttleFromPointer: number } {
    const aspect = this.width / Math.max(1, this.height);
    const localCam = flight.getLocalHeadBasis();
    return this.cockpitPass.hitTestThrottleScreen(normX, normY, {
      camLookRight: localCam.right,
      camLookUp: localCam.up,
      camLookForward: localCam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      telemetry,
    });
  }

  resize(): void {
    const gl = this.gl;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    const w = Math.max(2, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(2, Math.round(this.canvas.clientHeight * dpr));

    if (w === this.width && h === this.height && this.skyRT) return;

    this.canvas.width = w;
    this.canvas.height = h;
    this.width = w;
    this.height = h;

    destroyRenderTarget(gl, this.skyRT);
    destroyRenderTarget(gl, this.fxRT);

    const rgba16f = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };

    this.skyRT = createRenderTarget(gl, w, h, [rgba16f]);
    this.fxRT = createRenderTarget(gl, w, h, [rgba16f]);
    this.atmosphere.resize(w, h);
    this.abyssPass.resize(w, h);
    this.cloudWidth = this.atmosphere.width;
    this.cloudHeight = this.atmosphere.height;
    this.compositePass.resize(w, h);
  }

  renderFrame(flight: FlightController, lightning: LightningSystem, corona: Corona, cracks: Cracks, telemetry: ShipTelemetry): void {
    this.resize();
    if (!this.skyRT || !this.fxRT) {
      return;
    }

    const gl = this.gl;
    const aspect = this.width / this.height;
    const cam = flight.getCameraBasis();

    const view = mat4FromBasis(cam.right, cam.up, cam.forward, cam.eye);
    const farClip = flight.altKm > 300 ? 450000.0 : 900.0;
    const nearClip = flight.altKm > 300 ? 1.0 : 0.005;
    const proj = mat4Perspective(FOV_Y_RAD, aspect, nearClip, farClip);
    const viewProj = mat4Multiply(proj, view);

    const pRel = getPlanetRelInfo(cam.eye);

    // 0. The sky at the source's other end, while the source can be seen; and the fluid below the clouds.
    gl.bindVertexArray(this.emptyVao);
    const farEnd = otherMouth(mouthNear(cam.eye));
    const source = telemetry.worldEntities.find((e) => e.kind === 'abyss_origin');
    if (source) this.gateSky.paint(farEnd, this.skyPass, this.abyssPass, this.volumes, flight.elapsed, len3(sub3(source.pos, cam.eye)));
    const deep = AbyssPass.reaches(cam.eye);
    if (deep) {
      this.abyssPass.render({
        shapeTex: this.volumes.shapeTex3D,
        blueNoiseTex: this.volumes.blueNoiseTex2D,
        camPos: cam.eye,
        right: cam.right,
        up: cam.up,
        forward: cam.forward,
        tanHalfFov: TAN_HALF_FOV,
        aspect,
        speedKmS: flight.speedKmS,
        flash: lightning.totalEnergy + leftAbove(flight.elapsed),
      }, telemetry.dt);
    }

    // 1. Everything beyond the clouds.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.skyRT.fbo);
    gl.viewport(0, 0, this.width, this.height);
    this.skyPass.render({
      shapeTex3D: this.volumes.shapeTex3D,
      innerTex: deep ? this.abyssPass.texture : null,
      camRelCenter: pRel.oc,
      cCloudTop: pRel.cCloudTop,
      camAltKm: pRel.altKm,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      height: this.height,
      time: flight.elapsed,
      globalFlash: lightning.totalEnergy,
    });

    // 2. The clouds: volumes that follow the craft, the march, the full-resolution resolve.
    gl.bindVertexArray(this.emptyVao);
    this.atmosphere.render({
      volumes: this.volumes,
      lightning,
      camPos: cam.eye,
      camRelCenter: pRel.oc,
      ceiling: pRel.cVolCeiling,
      altKm: pRel.altKm,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      time: flight.elapsed,
      being: this.hideEntities ? null : telemetry.being,
    });

    // 4. Full-res Additive Exterior FX: 3D Branching Lightning Bolts + Near-Field Vapor/Ice Advection
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fxRT.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.boltPass.render({
      lightning,
      viewProj,
      camPos: cam.eye,
      width: this.width,
      height: this.height,
      cloudDepthTex: this.atmosphere.depth,
      cloudTex: this.atmosphere.colour,
    });

    this.mistPass.render({
      viewProj,
      camPos: cam.eye,
      camVel: flight.vel,
      forward: cam.forward,
      pixel: (2 * TAN_HALF_FOV) / this.height,
      time: flight.elapsed,
      density: telemetry.rainIntensity,
      beacon: flight.beaconIntensity * telemetry.gravityCorePower,
      lamp: { dir: cam.forward, level: 0 },
      lightning,
    });

    // Craft-local head gaze basis (1:1 collimated with external world camera!):
    // When rotating the craft nose with Left-drag, headLocal stays at (0,0) so the console & 3D radar
    // stay anchored cleanly in front of the pilot while Jupiter & stars rotate smoothly outside.
    // Right-drag / Alt+drag swivels the head freely 360° inside the glass bubble!
    const localCam = flight.getLocalHeadBasis();

    const cockpitParams: CockpitRenderParams = {
      camLookRight: localCam.right,
      camLookUp: localCam.up,
      camLookForward: localCam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      telemetry,
    };

    // 5. Linear HDR Composite + GlassWeather -> Cockpit -> 3D HoloGlobe -> Bloom -> ACES -> Dither
    gl.bindVertexArray(this.emptyVao);
    this.compositePass.render({
      skyTex: this.skyRT.textures[0],
      cloudTex: this.atmosphere.colour,
      fxTex: this.fxRT.textures[0],
      blueNoiseTex: this.volumes.blueNoiseTex2D,
      width: this.width,
      height: this.height,
      frame: this.frameCount,
      nearFlash: lightning.nearFlashStrength,
      renderHdrOverlay: () => {
        // 1. World-space 3D anomalies & entities in Linear HDR (cloud-depth occluded, lightning backlit,
        //    Einstein gravitational lensing, pre-bloom) strictly BEFORE glass dome & cockpit hardware!
        if (!this.hideEntities) this.entityPass.render({
          camPos: cam.eye,
          right: cam.right,
          up: cam.up,
          forward: cam.forward,
          tanHalfFov: TAN_HALF_FOV,
          aspect,
          time: flight.elapsed,
          fogHere: telemetry.localCloudDensity,
          fieldTex: this.atmosphere.fieldTexture,
          lightTex: this.atmosphere.lightTexture,
          shapeTex: this.volumes.shapeTex3D,
          cloudTex: this.atmosphere.colour,
          lightning,
          entities: telemetry.worldEntities,
          backTex: this.skyRT!.textures[0],
          gate: { sky: this.gateSky.texture, ready: this.gateSky.ready(farEnd), mouth: otherMouth(farEnd) },
          lamp: { dir: cam.forward, level: 0 },
        });
        gl.bindVertexArray(this.emptyVao);
        if (this.hideCabin) return;
        // 2. Glass weather on outer/inner dome -> Opaque pedestal & glass Fresnel -> Floating 3D HoloGlobe!
        this.glassWeatherPass.render(cockpitParams, { sky: this.skyRT!.textures[0], clouds: this.atmosphere.colour });
        const { pressure } = telemetry;
        const power = pressure.imploded ? 0 : telemetry.gravityCorePower;
        this.cracksPass.render(
          cracks,
          { ...localCam, tanHalfFov: TAN_HALF_FOV, aspect, height: this.height },
          {
            ...lightFromOutside(telemetry.altKm, telemetry.localCloudDensity, pressure.inCalmAnomalyPocket),
            flashDir: inCraft(telemetry, telemetry.flashDir), flash: telemetry.nearFlashStrength, flashColor: telemetry.flashColor,
            green: power, red: power * pressure.warningLevel * (pressure.inCalmAnomalyPocket ? 0 : 1),
            gone: pressure.imploded ? Math.max(0, 1 - pressure.implosionTimer / 0.38) : 0,
          }
        );
        this.coronaPass.render(corona, localCam.right, localCam.up, localCam.forward, TAN_HALF_FOV, aspect, this.height);
        this.cockpitPass.render(cockpitParams);
        this.holoGlobePass.render(cockpitParams);
      },
    });

    this.frameCount++;
  }

  dispose(): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.skyRT);
    destroyRenderTarget(gl, this.fxRT);
    this.skyPass.dispose();
    this.abyssPass.dispose();
    this.gateSky.dispose();
    this.atmosphere.dispose();
    this.boltPass.dispose();
    this.mistPass.dispose();
    this.entityPass.dispose();
    this.glassWeatherPass.dispose();
    this.coronaPass.dispose();
    this.cracksPass.dispose();
    this.cockpitPass.dispose();
    this.holoGlobePass.dispose();
    this.compositePass.dispose();
    this.volumes.dispose();
    gl.deleteVertexArray(this.emptyVao);
  }
}
