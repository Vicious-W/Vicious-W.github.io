// Orchestrates all WebGL2 render passes for Night Flight (M1 + M2):
// 1. Full-res Star System A sky, rings, outpost planet, 70,000 km Jupiter & deep interior -> skyRT
// 2. Half-res volumetric gas giant fluid clouds + MRT depth -> cloudRawRT
// 3. Temporal cloud reprojection resolve -> cloudHistRT[writeIdx]
// 4. Full-res additive 3D branching lightning bolts + near-field mist advection -> fxRT
// 5. Linear HDR composite (hdrRT) + GlassWeatherPass -> CockpitPass -> HoloGlobePass
// 6. 3-tier Dual-Kawase optical bloom + ACES Filmic Tone Mapping + Blue-Noise dither -> screen

import {
  RenderTarget,
  createRenderTarget,
  createWebGL2Context,
  destroyRenderTarget,
} from '../core/gl';
import {
  Mat4,
  mat4FromBasis,
  mat4Identity,
  mat4Multiply,
  mat4Perspective,
} from '../core/math';
import { getPlanetRelInfo } from '../world/atmosphereConfig';
import { FlightController } from '../world/flightController';
import { LightningSystem } from '../world/lightningSystem';
import { ShipTelemetry } from '../world/shipState';
import { VolumeTextures, createVolumeTextures } from '../world/volumeTextures';
import { BoltPass } from './boltPass';
import { CloudPass } from './cloudPass';
import { CockpitPass, CockpitRenderParams } from './cockpitPass';
import { CompositePass } from './compositePass';
import { EntityPass } from './entityPass';
import { GlassWeatherPass } from './glassWeatherPass';
import { HoloGlobePass } from './holoGlobePass';
import { MistPass } from './mistPass';
import { SkyPass } from './skyPass';

const FOV_Y_DEG = 68;
const FOV_Y_RAD = (FOV_Y_DEG * Math.PI) / 180;
const TAN_HALF_FOV = Math.tan(FOV_Y_RAD * 0.5);

export class NightFlightRenderer {
  readonly gl: WebGL2RenderingContext;
  private emptyVao: WebGLVertexArrayObject;
  private volumes: VolumeTextures;

  private skyPass: SkyPass;
  private cloudPass: CloudPass;
  private boltPass: BoltPass;
  private mistPass: MistPass;
  private entityPass: EntityPass;
  private glassWeatherPass: GlassWeatherPass;
  private cockpitPass: CockpitPass;
  private holoGlobePass: HoloGlobePass;
  private compositePass: CompositePass;

  private skyRT: RenderTarget | null = null;
  private fxRT: RenderTarget | null = null;
  private cloudRawRT: RenderTarget | null = null;
  private cloudHistRT: [RenderTarget | null, RenderTarget | null] = [null, null];

  private histWriteIdx = 0;
  private prevViewProj: Mat4 = mat4Identity();
  private resetHistory = true;
  private frameCount = 0;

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
    this.cloudPass = new CloudPass(gl);
    this.boltPass = new BoltPass(gl);
    this.mistPass = new MistPass(gl);
    this.entityPass = new EntityPass(gl);
    this.glassWeatherPass = new GlassWeatherPass(gl);
    this.cockpitPass = new CockpitPass(gl);
    this.holoGlobePass = new HoloGlobePass(gl);
    this.compositePass = new CompositePass(gl);

    this.resize();
  }

  invalidateHistory(): void {
    this.resetHistory = true;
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

    const aspect = w / h;
    this.cloudWidth = Math.max(480, Math.min(1360, Math.round(w * 0.54)));
    this.cloudHeight = Math.max(270, Math.round(this.cloudWidth / aspect));

    destroyRenderTarget(gl, this.skyRT);
    destroyRenderTarget(gl, this.fxRT);
    destroyRenderTarget(gl, this.cloudRawRT);
    destroyRenderTarget(gl, this.cloudHistRT[0]);
    destroyRenderTarget(gl, this.cloudHistRT[1]);

    const rgba16f = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    const r16f = { internalFormat: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, filter: gl.NEAREST };

    this.skyRT = createRenderTarget(gl, w, h, [rgba16f]);
    this.fxRT = createRenderTarget(gl, w, h, [rgba16f]);
    this.cloudRawRT = createRenderTarget(gl, this.cloudWidth, this.cloudHeight, [rgba16f, r16f]);
    this.cloudHistRT[0] = createRenderTarget(gl, this.cloudWidth, this.cloudHeight, [rgba16f]);
    this.cloudHistRT[1] = createRenderTarget(gl, this.cloudWidth, this.cloudHeight, [rgba16f]);

    this.compositePass.resize(w, h);
    this.resetHistory = true;
  }

  renderFrame(flight: FlightController, lightning: LightningSystem, telemetry: ShipTelemetry): void {
    this.resize();
    if (!this.skyRT || !this.fxRT || !this.cloudRawRT || !this.cloudHistRT[0] || !this.cloudHistRT[1]) {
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

    // 1. Full-res Sky, Stars, Outpost Planet, Real-Jupiter 70,000 km Sphere, Rings & Deep Interior
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.skyRT.fbo);
    gl.viewport(0, 0, this.width, this.height);
    this.skyPass.render({
      shapeTex3D: this.volumes.shapeTex3D,
      camRelCenter: pRel.oc,
      cCloudTop: pRel.cCloudTop,
      cAtmoOuter: pRel.cAtmoOuter,
      camAltKm: pRel.altKm,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      time: flight.elapsed,
      globalFlash: lightning.totalEnergy,
    });

    // 2. Half-res Volumetric Cloud Raymarch + MRT Cloud Depth
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.cloudRawRT.fbo);
    gl.viewport(0, 0, this.cloudWidth, this.cloudHeight);
    this.cloudPass.renderRaymarch({
      volumes: this.volumes,
      lightning,
      camPos: cam.eye,
      camRelCenter: pRel.oc,
      cVolCeiling: pRel.cVolCeiling,
      camAltKm: pRel.altKm,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      time: flight.elapsed,
      frame: this.frameCount,
      width: this.cloudWidth,
      height: this.cloudHeight,
      beaconIntensity: flight.beaconIntensity,
    });

    // 3. Temporal Reprojection Resolve
    const readIdx = 1 - this.histWriteIdx;
    const writeRT = this.cloudHistRT[this.histWriteIdx]!;
    const readRT = this.cloudHistRT[readIdx]!;

    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, writeRT.fbo);
    gl.viewport(0, 0, this.cloudWidth, this.cloudHeight);
    this.cloudPass.renderTemporalResolve({
      currCloudTex: this.cloudRawRT.textures[0],
      currDepthTex: this.cloudRawRT.textures[1],
      prevHistoryTex: readRT.textures[0],
      camPos: cam.eye,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      prevViewProj: this.prevViewProj,
      flashDelta: lightning.flashDelta,
      resetHistory: this.resetHistory,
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
      cloudDepthTex: this.cloudRawRT.textures[1],
      cloudTex: writeRT.textures[0],
    });

    this.mistPass.render({
      viewProj,
      camPos: cam.eye,
      camVel: flight.vel,
      right: cam.right,
      up: cam.up,
      forward: cam.forward,
      time: flight.elapsed,
      localDensity: flight.localCloudDensity,
      beaconIntensity: flight.beaconIntensity,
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
      cloudTex: writeRT.textures[0],
      fxTex: this.fxRT.textures[0],
      blueNoiseTex: this.volumes.blueNoiseTex2D,
      width: this.width,
      height: this.height,
      frame: this.frameCount,
      nearFlash: lightning.nearFlashStrength,
      renderHdrOverlay: () => {
        // 1. World-space 3D anomalies & entities in Linear HDR (cloud-depth occluded, lightning backlit,
        //    Einstein gravitational lensing, pre-bloom) strictly BEFORE glass dome & cockpit hardware!
        this.entityPass.render({
          camPos: cam.eye,
          right: cam.right,
          up: cam.up,
          forward: cam.forward,
          tanHalfFov: TAN_HALF_FOV,
          aspect,
          time: flight.elapsed,
          cloudDepthTex: this.cloudRawRT!.textures[1],
          cloudTex: writeRT.textures[0],
          skyTex: this.skyRT!.textures[0],
          lightning,
          entities: telemetry.worldEntities,
          blackoutIntensity: telemetry.blackoutIntensity,
        });
        gl.bindVertexArray(this.emptyVao);
        // 2. Glass weather on outer/inner dome -> Opaque pedestal & glass Fresnel -> Floating 3D HoloGlobe!
        this.glassWeatherPass.render(cockpitParams);
        this.cockpitPass.render(cockpitParams);
        this.holoGlobePass.render(cockpitParams);
      },
    });

    this.prevViewProj = viewProj;
    this.histWriteIdx = readIdx;
    this.resetHistory = false;
    this.frameCount++;
  }

  dispose(): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.skyRT);
    destroyRenderTarget(gl, this.fxRT);
    destroyRenderTarget(gl, this.cloudRawRT);
    destroyRenderTarget(gl, this.cloudHistRT[0]);
    destroyRenderTarget(gl, this.cloudHistRT[1]);
    this.skyPass.dispose();
    this.cloudPass.dispose();
    this.boltPass.dispose();
    this.mistPass.dispose();
    this.entityPass.dispose();
    this.glassWeatherPass.dispose();
    this.cockpitPass.dispose();
    this.holoGlobePass.dispose();
    this.compositePass.dispose();
    this.volumes.dispose();
    gl.deleteVertexArray(this.emptyVao);
  }
}
