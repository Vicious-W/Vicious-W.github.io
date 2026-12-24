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
  startPrograms,
} from '../core/gl';
import {
  Vec3,
  add3,
  damp,
  dot3,
  len3,
  mat4FromBasis,
  mat4Multiply,
  mat4Perspective,
  normalize3,
  scale3,
  smoothstep,
  sub3,
} from '../core/math';
import { PLANET_CLOUD_TOP_R, PLANET_RADIUS_KM, getPlanetRelInfo } from '../world/atmosphereConfig';
import { mouthNear, otherMouth } from '../world/gate';
import { RING_SUN, inRings, ringDetail } from '../world/rings';
import { SUN, Turn, chart, keyLight, sunFrom } from '../world/chart';
import { Corona } from '../world/corona';
import { Cracks } from '../world/cracks';
import { FlightController } from '../world/flightController';
import { LightningSystem } from '../world/lightningSystem';
import { ShipTelemetry, WorldEntityKind, WorldEntityRenderItem } from '../world/shipState';
import { VolumeTextures, createVolumeTextures } from '../world/volumeTextures';
import { AbyssPass } from './abyssPass';
import { BoltPass } from './boltPass';
import { AtmospherePass, Probe } from './atmospherePass';
import { CloudTops } from './cloudTops';
import { CockpitPass, CockpitRenderParams, inCraft, lightFromOutside } from './cockpitPass';
import { CoronaPass } from './coronaPass';
import { CracksPass } from './cracksPass';
import { CompositePass } from './compositePass';
import { EntityPass } from './entityPass';
import { GateSky } from './gateSky';
import { GlassWeatherPass } from './glassWeatherPass';
import { HoloGlobePass } from './holoGlobePass';
import { MistPass } from './mistPass';
import { RING_REACH_KM, RingPass } from './ringPass';
import { SkyPass } from './skyPass';

const FOV_Y_DEG = 68;
const FOV_Y_RAD = (FOV_Y_DEG * Math.PI) / 180;
const TAN_HALF_FOV = Math.tan(FOV_Y_RAD * 0.5);

/** The little planet shows where one really is. */
function inPlanetFrame(t: ShipTelemetry): ShipTelemetry {
  const { out, where } = chart;
  return {
    ...t,
    pos: where(t.pos), vel: out(t.vel), craftRight: out(t.craftRight), craftUp: out(t.craftUp), craftForward: out(t.craftForward),
    signalDirWorld: out(t.signalDirWorld), signalTargetPos: where(t.signalTargetPos), beaconDirWorld: out(t.beaconDirWorld),
    humanBeaconPos: t.humanBeaconPos && where(t.humanBeaconPos), knownPlaces: t.knownPlaces.map(where),
  };
}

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
  private cloudTops: CloudTops;
  private boltPass: BoltPass;
  private mistPass: MistPass;
  private ringPass: RingPass;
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
  /** The clouds' colour, and what it is changing to. */
  private stain: Vec3 = [1, 1, 1];
  private stainTo: Vec3 = [1, 1, 1];
  /** The work light under the seat: it comes on by itself beside what people left behind. */
  private lamp: { dir: Vec3; level: number } = { dir: [0, 0, -1], level: 0 };
  /** Which way the craft goes, smoothed: the ice of the rings gives way before it. */
  private way: Vec3 = [0, 0, -1];
  /** How much of the clouds' relief shows (see chart.seam). */
  private shown = 1;
  private dazzled = 0;
  /** How much of the stars the eye makes out: by day, or with the sun before it, next to nothing. */
  private starlight = 1;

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
    startPrograms(gl);

    this.emptyVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.emptyVao);

    this.volumes = createVolumeTextures(gl);
    this.skyPass = new SkyPass(gl);
    this.abyssPass = new AbyssPass(gl);
    this.gateSky = new GateSky(gl);
    this.atmosphere = new AtmospherePass(gl);
    this.cloudTops = new CloudTops(gl);
    this.boltPass = new BoltPass(gl);
    this.mistPass = new MistPass(gl);
    this.ringPass = new RingPass(gl);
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

  /** The craft is somewhere else at once: nothing drawn so far holds, and the clouds have another colour. */
  newMap(): void {
    this.invalidateHistory();
    this.stain = this.stainTo = chart.plain ? [1, 1, 1] : this.stainHere();
    this.shown = 1;
  }

  /** It is where it was, but on another map (world/chart.ts): nobody should see a difference. */
  turnMap(turn: Turn): void {
    this.atmosphere.turnMap(turn);
    this.abyssPass.turnMap(turn);
    this.stainTo = chart.plain ? [1, 1, 1] : this.stainHere();
  }

  /** The clouds' colour as one sees it from orbit over this place, against that over the first dive. */
  private stainHere(): Vec3 {
    const gl = this.gl;
    const target = createRenderTarget(gl, 8, 8, [{ internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST }]);
    const px = new Float32Array(8 * 8 * 4);
    const look = (out: (v: Vec3) => Vec3): Vec3 => {
      const high = PLANET_RADIUS_KM + 5200;
      const oc = out([0, high, 0]);
      gl.bindVertexArray(this.emptyVao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, 8, 8);
      this.skyPass.render({
        shapeTex3D: this.volumes.shapeTex3D, innerTex: null, camRelCenter: oc, cCloudTop: (high - PLANET_CLOUD_TOP_R) * (high + PLANET_CLOUD_TOP_R),
        camAltKm: 5200, right: out([1, 0, 0]), up: out([0, 0, -1]), forward: out([0, -1, 0]), tanHalfFov: 0.06, aspect: 1, height: 64, time: 0, globalFlash: 0,
      });
      gl.readPixels(0, 0, 8, 8, gl.RGBA, gl.FLOAT, px);
      const sum: Vec3 = [0, 0, 0];
      for (let i = 0; i < 64; i++) for (let k = 0; k < 3; k++) sum[k] += px[i * 4 + k] / 64;
      return sum;
    };
    const there = look((v) => chart.out(v));
    const home = look((v) => v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    destroyRenderTarget(gl, target);
    const hue = (c: Vec3): Vec3 => scale3(c, 1 / Math.max(1e-6, 0.3 * c[0] + 0.6 * c[1] + 0.1 * c[2]));
    // Without the colour of the light each of them is seen by.
    const { day } = keyLight([0, 0, 0]);
    const lit = hue([0.15 + 1.27 * day, 0.162 + 1.218 * day, 0.196 + 1.104 * day]);
    const dim = hue([0.15, 0.162, 0.196]);
    const a = hue(there).map((x, k) => x / lit[k]);
    const b = hue(home).map((x, k) => x / dim[k]);
    return [0, 1, 2].map((k) => Math.min(2.2, Math.max(0.35, a[k] / Math.max(b[k], 1e-6)))) as Vec3;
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

  /** Whether the pointer is on the notebook in its tray. */
  hitTestBook(normX: number, normY: number, flight: FlightController, telemetry: ShipTelemetry): boolean {
    const { right, up, forward } = flight.getLocalHeadBasis();
    return this.cockpitPass.hitTestBook(normX, normY, {
      camLookRight: right, camLookUp: up, camLookForward: forward, tanHalfFov: TAN_HALF_FOV, aspect: this.width / Math.max(1, this.height), telemetry,
    });
  }
  hitTestLamp(normX: number, normY: number, flight: FlightController, telemetry: ShipTelemetry): boolean {
    const { right, up, forward } = flight.getLocalHeadBasis();
    return this.cockpitPass.hitTestLamp(normX, normY, {
      camLookRight: right, camLookUp: up, camLookForward: forward, tanHalfFov: TAN_HALF_FOV, aspect: this.width / Math.max(1, this.height), telemetry,
    });
  }
  /** Its switch: as it is found, bright, off. */
  switchBookLamp(): void {
    this.cockpitPass.bookLamp = (this.cockpitPass.bookLamp + 1) % 3;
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
    const key = keyLight(cam.eye);
    const lit = flight.lampOn();
    if (lit) this.lamp.dir = lit;
    // Slowly or standing it is where the nose points.
    const going = add3(flight.vel, scale3(flight.craftForward, 0.004));
    this.way = normalize3(this.way.map((w, k) => damp(w, going[k] / Math.max(len3(going), 1e-9), 2.2, telemetry.dt)) as Vec3);
    this.lamp.level = damp(this.lamp.level, lit ? telemetry.gravityCorePower : 0, 1.6, telemetry.dt);
    this.stain = this.stain.map((c, k) => damp(c, this.stainTo[k], 0.8, telemetry.dt)) as Vec3;
    // It sinks as fast as the seam comes nearer, and rises again in its own time.
    this.shown = Math.min(chart.seam(cam.eye, flight.vel, pRel.altKm), this.shown + telemetry.dt / 1.6);

    // 0. The sky at the source's other end, while the source can be seen; and the fluid below the clouds.
    gl.bindVertexArray(this.emptyVao);
    const farEnd = otherMouth(mouthNear(cam.eye));
    const source = telemetry.worldEntities.find((e) => e.kind === 'abyss_origin');
    if (source) this.gateSky.paint(farEnd, this.skyPass, this.abyssPass, this.volumes, flight.elapsed, len3(sub3(source.pos, cam.eye)));
    const deep = AbyssPass.reaches(cam.eye) || this.frameCount === 1;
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

    // 1. Everything beyond the clouds; close to the rings, their ice.
    const ring = inRings(cam.eye);
    const amongIce = RingPass.near(ring);
    if (amongIce || this.frameCount === 1) {
      const upHere = scale3(chart.out(pRel.oc), 1 / pRel.distToCenter);
      const lit = 0.5 + 0.5 * (upHere[0] * RING_SUN[0] + upHere[1] * RING_SUN[1] + upHere[2] * RING_SUN[2]);
      const power = telemetry.gravityCorePower;
      this.ringPass.render({
        at: ring, right: chart.out(cam.right), up: chart.out(cam.up), forward: chart.out(cam.forward), tanHalfFov: TAN_HALF_FOV, aspect,
        width: this.width, height: this.height, time: flight.elapsed, shapeTex: this.volumes.shapeTex3D,
        way: chart.out(this.way), toPlanet: scale3(upHere, -1), shine: (0.30 * lit ** 1.6) / ring.r ** 2,
        glow: [0.02 * power + 0.55 * flight.beaconIntensity, 0.15 * power + 0.03 * flight.beaconIntensity, 0.065 * power + 0.02 * flight.beaconIntensity],
      }, !amongIce);
      gl.bindVertexArray(this.emptyVao);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.skyRT.fbo);
    gl.viewport(0, 0, this.width, this.height);
    this.skyPass.render({
      shapeTex3D: this.volumes.shapeTex3D,
      innerTex: deep ? this.abyssPass.texture : null,
      // The sky stands still while the map turns.
      camRelCenter: chart.out(pRel.oc),
      cCloudTop: pRel.cCloudTop,
      camAltKm: pRel.altKm,
      right: chart.out(cam.right),
      up: chart.out(cam.up),
      forward: chart.out(cam.forward),
      tanHalfFov: TAN_HALF_FOV,
      aspect,
      height: this.height,
      time: flight.elapsed,
      globalFlash: lightning.totalEnergy,
      stars: this.starsSeen(cam.forward, telemetry),
      ring: { at: ringDetail(ring), ice: amongIce ? RING_REACH_KM : 0 },
    });

    // 2. The clouds: the map of their tops, volumes that follow the craft, the march, the full-resolution resolve.
    gl.bindVertexArray(this.emptyVao);
    const around = { shapeTex3D: this.volumes.shapeTex3D, at: cam.eye, altKm: pRel.altKm, time: flight.elapsed, key: key.dir };
    if (this.frameCount === 1) this.cloudTops.update(around, true);
    this.cloudTops.update(around);
    const air = {
      tops: this.cloudTops,
      behind: this.skyRT.textures[0],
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
      key,
      // By day one sees what colour they are: cream, and more of what the place gives them.
      stain: this.stain.map((c, k) => c ** (1 + 0.35 * key.day) * (1 + key.day * ([1.18, 0.97, 0.72][k] - 1))) as Vec3,
      shown: this.shown,
    };
    if (this.frameCount === 1) this.atmosphere.rehearse(air);
    this.atmosphere.render(air);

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

    const guest = this.hideEntities ? undefined : telemetry.worldEntities.find((e) => e.kind === 'uap_orb');
    this.mistPass.render({
      viewProj,
      camPos: cam.eye,
      camVel: flight.vel,
      forward: cam.forward,
      pixel: (2 * TAN_HALF_FOV) / this.height,
      time: flight.elapsed,
      // Under the last clouds it is black; only what sinks past close by shows that one is moving.
      density: Math.max(telemetry.rainIntensity, 0.42 * smoothstep(-112, -165, flight.altKm) * smoothstep(-2400, -900, flight.altKm)),
      beacon: flight.beaconIntensity * telemetry.gravityCorePower,
      cabin: 0.55 * telemetry.gravityCorePower * smoothstep(-90, -160, flight.altKm),
      lamp: { dir: this.lamp.dir, level: this.lamp.level * 0.35 },
      guest: guest ? { at: sub3(guest.pos, cam.eye), level: guest.alpha } : { at: [0, 0, 0], level: 0 },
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
      exposure: this.look(telemetry),
      broken: telemetry.pressure.imploded ? telemetry.pressure.implosionTimer : -1,
      sunAt: this.sunAt(cam, aspect),
      view: [TAN_HALF_FOV * aspect, TAN_HALF_FOV],
      renderHdrOverlay: () => {
        // 1. World-space 3D anomalies & entities in Linear HDR (cloud-depth occluded, lightning backlit,
        //    Einstein gravitational lensing, pre-bloom) strictly BEFORE glass dome & cockpit hardware!
        // In the black before the beginning everything one will meet is drawn once, unseen: the first use of
        // a program takes a moment.
        const rehearsal = this.frameCount === 1;
        if (amongIce) this.ringPass.over();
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
          entities: rehearsal ? this.everyone(cam.eye, cam.forward) : telemetry.worldEntities,
          key,
          backTex: this.skyRT!.textures[0],
          gate: { sky: this.gateSky.texture, ready: rehearsal || this.gateSky.ready(farEnd), mouth: otherMouth(farEnd) },
          lamp: { dir: this.lamp.dir, level: this.lamp.level * 0.046 },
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
            ...lightFromOutside(telemetry.pos, telemetry.altKm, telemetry.localCloudDensity, pressure.inCalmAnomalyPocket),
            flashDir: inCraft(telemetry, telemetry.flashDir), flash: telemetry.nearFlashStrength, flashColor: telemetry.flashColor,
            green: power, red: power * pressure.warningLevel * (pressure.inCalmAnomalyPocket ? 0 : 1),
            gone: pressure.imploded ? Math.max(0, 1 - pressure.implosionTimer / 0.38) : 0,
          }
        );
        this.coronaPass.render(corona, localCam.right, localCam.up, localCam.forward, TAN_HALF_FOV, aspect, this.height);
        this.cockpitPass.render(cockpitParams);
        this.holoGlobePass.render({
          ...cockpitParams, telemetry: chart.plain ? telemetry : inPlanetFrame(telemetry), here: cam.eye,
          clouds: { field: this.atmosphere.fieldTexture, tops: this.cloudTops },
        });
      },
    });

    this.frameCount++;
  }

  /** One of each kind, small and as good as invisible, ahead. */
  private everyone(eye: Vec3, ahead: Vec3): WorldEntityRenderItem[] {
    const kinds: WorldEntityKind[] = ['uap_orb', 'beacon_lijun', 'cigar', 'triangle', 'empty_pod', 'abyss_origin', 'lantern'];
    return kinds.map((kind) => ({
      kind, pos: [0, 1, 2].map((i) => eye[i] + ahead[i] * 8) as Vec3, forward: [0, 0, -1], up: [0, 1, 0], radiusKm: 0.05, alpha: 0.005, phase: 0, accent: 0,
    }));
  }

  /** The eye gets used to the light of what lies before it, within a second or so. */
  private starsSeen(forward: Vec3, t: ShipTelemetry): number {
    const sun = sunFrom(t.pos, t.altKm, t.localCloudDensity);
    const facing = smoothstep(0.30, 0.86, dot3(sun.dir, forward)) * sun.light[0];
    const day = keyLight(t.pos).day * smoothstep(90000, 9000, t.altKm) * smoothstep(-60, 40, t.altKm);
    const to = (1 - 0.93 * day) * (1 - 0.80 * facing);
    this.starlight += (to - this.starlight) * (1 - Math.exp(-t.dt / (to < this.starlight ? 0.35 : 1.3)));
    return this.starlight;
  }

  /** Where the sun stands on the picture, and what makes the light that is found there one (skyPass.ts, "star"). */
  private sunAt(cam: { right: Vec3; up: Vec3; forward: Vec3 }, aspect: number): [number, number, number] {
    const d = chart.in(SUN), z = dot3(d, cam.forward);
    if (z < 0.1) return [0, 0, 0];
    const x = dot3(d, cam.right) / (z * TAN_HALF_FOV * aspect) * 0.5 + 0.5, y = dot3(d, cam.up) / (z * TAN_HALF_FOV) * 0.5 + 0.5;
    const rim = Math.min(x, 1 - x, y, 1 - y);
    const pixel = (2 * TAN_HALF_FOV) / this.height;
    return rim < 0 ? [0, 0, 0] : [x, y, (pixel * pixel * z ** 3) / 1.877e-3 * smoothstep(0, 0.03, rim)];
  }

  /** The eye: it opens a little in the dim hollow, and after a flash close by it sees less for a moment. */
  private look(t: ShipTelemetry): number {
    const bright = Math.min(1, t.nearFlashStrength + t.blackoutFlash);
    this.dazzled += (bright - this.dazzled) * (1 - Math.exp(-t.dt / (bright > this.dazzled ? 0.12 : 1.1)));
    const dim = smoothstep(46, 28, t.altKm) * smoothstep(-74, -30, t.altKm);
    const { day } = keyLight(t.pos);
    return 1.18 * (1 + 0.34 * dim * (1 - day)) * (1 - 0.30 * day * smoothstep(-20, 60, t.altKm)) * (1 - 0.42 * this.dazzled);
  }

  dispose(): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.skyRT);
    destroyRenderTarget(gl, this.fxRT);
    this.skyPass.dispose();
    this.abyssPass.dispose();
    this.gateSky.dispose();
    this.atmosphere.dispose();
    this.cloudTops.dispose();
    this.boltPass.dispose();
    this.mistPass.dispose();
    this.ringPass.dispose();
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
