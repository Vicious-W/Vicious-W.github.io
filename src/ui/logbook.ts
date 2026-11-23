// Passive diegetic personal field notebook (INSIDE / Dark Souls philosophy) +
// restrained hull-implosion / signal-lost recovery overlay.
// Zero visible text during normal flight; self-contained CSS and inline SVG schematics.

import { clamp } from '../core/math';
import { ShipTelemetry } from '../world/shipState';

type LogbookTab = 'voyage' | 'craft' | 'jovian' | 'signals';

interface InterceptEntry {
  id: string;
  code: string;
  title: string;
  tag: string;
  body: string;
  wavePath: string;
}

const KNOWN_INTERCEPTS: Record<string, InterceptEntry> = {
  sig_01: {
    id: 'sig_01',
    code: '01',
    title: '夜面深层周期脉冲',
    tag: '初始追踪锚点',
    body: '频率极低、相位稳定的非自然脉冲群，源自巨星夜面风暴带下方。每 4.2 秒重复一次三连短促谐波，衰减曲线不符合任何已知气态行星放电模型；尾段夹杂着一段极微弱的二号舱应答残音。',
    wavePath:
      'M 2 14 L 18 14 L 22 6 L 26 21 L 30 14 L 40 14 L 43 9 L 46 18 L 49 14 L 58 14 L 61 11 L 64 16 L 67 14 L 116 14 L 120 6 L 124 21 L 128 14 L 138 14 L 141 9 L 144 18 L 147 14 L 182 14',
  },
  sig_02: {
    id: 'sig_02',
    code: '02',
    title: '二号舱中继信标残段',
    tag: '氨冰云峡截获',
    body: '从失联折返点边缘捞出的缓存片段。雷达回波在三十秒内彻底归零，只有气压与风速记录仍在持续。最后留下的语音很平静：“它停在玻璃外面，可所有仪器都说那里是空的。我跟着它往下。”',
    wavePath:
      'M 2 14 L 26 14 L 30 4 L 33 23 L 36 8 L 40 14 L 84 14 L 88 12 L 92 16 L 96 14 L 132 14 L 135 5 L 139 22 L 143 14 L 182 14',
  },
  beacon_lin: {
    id: 'beacon_lin',
    code: '02',
    title: '林的折返中继残片',
    tag: '氨冰风暴带',
    body: '二号舱抛离的短程中继壳体，外壳覆满氨冰晶。黑匣子最后几帧没有任何故障警报，只记录到一次垂直下潜的手动推杆动作，和一段来源方向不断移动的深层脉冲。',
    wavePath:
      'M 2 14 L 24 14 L 28 7 L 32 20 L 36 14 L 74 14 L 77 10 L 81 17 L 85 14 L 126 14 L 130 6 L 134 21 L 138 14 L 182 14',
  },
  uap_orb: {
    id: 'uap_orb',
    code: '03',
    title: '零回波伴飞光源',
    tag: '局部异常记录',
    body: '剧烈乱流中与球舱并排悬停的单一发光球体。无尾流、无热辐射梯度、无主动雷达反射面。垂直切入下方云渊时，周边云壁未产生任何可见气动扰动。',
    wavePath:
      'M 2 14 L 62 14 C 72 14 78 5 92 5 C 106 5 112 14 122 14 L 182 14',
  },
  empty_pod: {
    id: 'empty_pod',
    code: '04',
    title: '静风隙中的二号球舱',
    tag: '深层目视确认',
    body: '与本舱同型号的球形玻璃泡飞行器，静悬于无底云峡的静风隙间。壳体完好无损，暗琥珀仪表仍在低频闪烁，舱门密封锁未被破坏。舱内空无一人。',
    wavePath:
      'M 2 14 L 44 14 L 48 11 L 52 14 L 90 14 L 94 11 L 98 14 L 136 14 L 140 11 L 144 14 L 182 14',
  },
  radio_echo: {
    id: 'radio_echo',
    code: '05',
    title: '失真长波回响',
    tag: '超高压层杂音',
    body: '强电磁干扰底噪里反复浮现的断续呼叫，声纹与林高度吻合，却夹杂着尚未到达的深度读数。关闭接收增益后，舱壁玻璃共振里似乎仍残留着那段节拍。',
    wavePath:
      'M 2 14 L 16 14 L 20 8 L 24 19 L 28 10 L 32 18 L 36 14 L 66 14 L 70 4 L 74 24 L 78 7 L 82 20 L 86 14 L 122 14 L 126 10 L 130 17 L 134 14 L 182 14',
  },
  abyss_source: {
    id: 'abyss_source',
    code: '06',
    title: '不可归类的深渊源头',
    tag: '坐标失效',
    body: '常规气压曲线在此处悄然断裂。深度、方向与重力参照不再服从人类仪表的刻度。它既不回应，也不驱逐——只是先于所有语言存在于此。',
    wavePath:
      'M 2 14 L 30 14 L 34 14 Q 60 14 70 14 T 92 14 T 114 14 L 182 14',
  },
};

const STYLE_ID = 'nf-logbook-styles';

const LOGBOOK_CSS = `
.nf-lb-tab-btn {
  position: fixed;
  right: 18px;
  bottom: 18px;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(201, 136, 66, 0.28);
  border-radius: 6px;
  background: rgba(6, 9, 14, 0.62);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.18;
  transition: opacity 0.32s ease, border-color 0.32s ease, background 0.32s ease, transform 0.26s ease;
  z-index: 30;
  outline: none;
}
.nf-lb-tab-btn:hover,
.nf-lb-tab-btn:focus-visible,
.nf-lb-tab-btn.is-open {
  opacity: 0.78;
  border-color: rgba(201, 136, 66, 0.56);
  background: rgba(10, 14, 20, 0.86);
}
.nf-lb-tab-btn.is-open {
  opacity: 0.0;
  pointer-events: none;
}
.nf-lb-tab-btn.is-hidden {
  opacity: 0.0;
  pointer-events: none;
}
.nf-lb-tab-btn svg {
  width: 16px;
  height: 16px;
  display: block;
}
.nf-lb-unread-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #c98842;
  box-shadow: 0 0 6px rgba(201, 136, 66, 0.85);
  opacity: 0;
  transition: opacity 0.3s ease;
  pointer-events: none;
}
.nf-lb-tab-btn.has-unread .nf-lb-unread-dot {
  opacity: 0.92;
  animation: nf-pulse-dot 2.8s ease-in-out infinite;
}
@keyframes nf-pulse-dot {
  0%, 100% { opacity: 0.35; transform: scale(0.9); }
  50% { opacity: 0.95; transform: scale(1.15); }
}

.nf-lb-drawer {
  position: fixed;
  top: 16px;
  right: 16px;
  bottom: 16px;
  width: min(424px, calc(100vw - 32px));
  background: #06090ef0;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid rgba(201, 136, 66, 0.18);
  border-radius: 8px;
  box-shadow: 0 18px 54px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(201, 136, 66, 0.08);
  color: rgba(218, 212, 200, 0.86);
  font-family: "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", system-ui, -apple-system, sans-serif;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 35;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateX(calc(100% + 26px));
  transition:
    transform 0.38s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.28s ease,
    visibility 0s linear 0.38s;
}
.nf-lb-drawer.is-open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateX(0);
  transition:
    transform 0.42s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.32s ease,
    visibility 0s linear 0s;
}

.nf-lb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 15px 18px 12px 18px;
  border-bottom: 1px solid rgba(201, 136, 66, 0.12);
  flex-shrink: 0;
}
.nf-lb-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
}
.nf-lb-title {
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.18em;
  color: rgba(218, 198, 170, 0.9);
}
.nf-lb-subtitle {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  letter-spacing: 0.12em;
  color: rgba(166, 158, 144, 0.48);
}
.nf-lb-close-btn {
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: rgba(182, 170, 152, 0.56);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 0.2s ease, border-color 0.2s ease, background 0.2s ease;
}
.nf-lb-close-btn:hover {
  color: #c98842;
  border-color: rgba(201, 136, 66, 0.25);
  background: rgba(201, 136, 66, 0.06);
}

.nf-lb-nav {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  border-bottom: 1px solid rgba(201, 136, 66, 0.12);
  flex-shrink: 0;
}
.nf-lb-nav-item {
  position: relative;
  padding: 10px 4px;
  border: none;
  background: transparent;
  color: rgba(172, 165, 152, 0.56);
  font-family: inherit;
  font-size: 12px;
  letter-spacing: 0.16em;
  cursor: pointer;
  transition: color 0.22s ease, background 0.22s ease;
}
.nf-lb-nav-item:hover {
  color: rgba(224, 212, 192, 0.85);
  background: rgba(201, 136, 66, 0.04);
}
.nf-lb-nav-item.is-active {
  color: #c98842;
}
.nf-lb-nav-item.is-active::after {
  content: '';
  position: absolute;
  left: 18%;
  right: 18%;
  bottom: 0;
  height: 1.5px;
  background: #c98842;
}
.nf-lb-nav-badge {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #4fa876;
  margin-left: 4px;
  vertical-align: middle;
  opacity: 0;
  transition: opacity 0.25s ease;
}
.nf-lb-nav-item.has-new .nf-lb-nav-badge {
  opacity: 0.9;
}

.nf-lb-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 20px 22px 20px;
  scrollbar-width: thin;
  scrollbar-color: rgba(201, 136, 66, 0.25) transparent;
}
.nf-lb-body::-webkit-scrollbar {
  width: 4px;
}
.nf-lb-body::-webkit-scrollbar-thumb {
  background: rgba(201, 136, 66, 0.25);
  border-radius: 2px;
}

.nf-lb-pane {
  display: none;
}
.nf-lb-pane.is-active {
  display: block;
  animation: nf-pane-in 0.24s ease;
}
@keyframes nf-pane-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

.nf-lb-entry {
  padding-bottom: 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid rgba(201, 136, 66, 0.1);
}
.nf-lb-entry:last-child {
  border-bottom: none;
  margin-bottom: 0;
  padding-bottom: 4px;
}
.nf-lb-entry-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 7px;
}
.nf-lb-entry-head {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.1em;
  color: rgba(201, 136, 66, 0.88);
}
.nf-lb-entry-tag {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: rgba(166, 158, 144, 0.46);
}
.nf-lb-entry-tag.is-green {
  color: rgba(79, 168, 118, 0.78);
}
.nf-lb-p {
  font-size: 12.5px;
  line-height: 1.82;
  color: rgba(212, 206, 195, 0.8);
  text-align: justify;
}
.nf-lb-note {
  margin-top: 12px;
  padding: 10px 12px;
  border-left: 2px solid rgba(201, 136, 66, 0.42);
  background: rgba(201, 136, 66, 0.04);
  font-size: 11.5px;
  line-height: 1.72;
  color: rgba(188, 180, 166, 0.74);
}

.nf-lb-svg-box {
  margin-bottom: 14px;
  padding: 10px;
  border: 1px solid rgba(201, 136, 66, 0.14);
  border-radius: 6px;
  background: rgba(3, 5, 9, 0.65);
}
.nf-lb-svg-box svg {
  width: 100%;
  height: auto;
  display: block;
}

.nf-lb-key-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 8px 14px;
  align-items: center;
  margin-top: 4px;
  margin-bottom: 14px;
}
.nf-lb-key {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  padding: 2px 7px;
  border: 1px solid rgba(201, 136, 66, 0.28);
  border-radius: 3px;
  background: rgba(201, 136, 66, 0.06);
  color: rgba(224, 184, 134, 0.9);
  white-space: nowrap;
  justify-self: start;
}
.nf-lb-key-desc {
  font-size: 12px;
  line-height: 1.45;
  color: rgba(206, 200, 190, 0.78);
}

.nf-lb-legend {
  display: grid;
  grid-template-columns: 1fr;
  gap: 7px;
  padding-top: 10px;
  border-top: 1px solid rgba(201, 136, 66, 0.1);
}
.nf-lb-legend-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11.5px;
  color: rgba(190, 183, 170, 0.74);
}
.nf-lb-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}

.nf-lb-live-strip {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-bottom: 12px;
}
.nf-lb-metric {
  padding: 8px 9px;
  border: 1px solid rgba(201, 136, 66, 0.14);
  border-radius: 5px;
  background: rgba(4, 7, 12, 0.72);
}
.nf-lb-metric-label {
  font-size: 10px;
  letter-spacing: 0.08em;
  color: rgba(164, 156, 144, 0.56);
  margin-bottom: 4px;
}
.nf-lb-metric-val {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: rgba(222, 210, 192, 0.9);
  white-space: nowrap;
}
.nf-lb-metric-val.is-warn {
  color: #d4584c;
}
.nf-lb-metric-val.is-calm {
  color: #5cb88a;
}
.nf-lb-bar-track {
  margin-top: 5px;
  height: 3px;
  background: rgba(201, 136, 66, 0.12);
  border-radius: 2px;
  overflow: hidden;
}
.nf-lb-bar-fill {
  height: 100%;
  width: 0%;
  background: #4fa876;
  transition: width 0.18s linear, background-color 0.25s ease;
}

.nf-lb-wave {
  width: 100%;
  height: 26px;
  display: block;
  margin: 6px 0 8px 0;
  opacity: 0.78;
}
.nf-lb-quiet-band {
  margin-top: 14px;
  padding: 12px;
  border: 1px dashed rgba(201, 136, 66, 0.16);
  border-radius: 5px;
  text-align: center;
  font-size: 11px;
  letter-spacing: 0.14em;
  color: rgba(154, 146, 136, 0.44);
}

/* Restrained Implosion / Signal-Lost Overlay */
.nf-imp-overlay {
  position: fixed;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: #000000;
  z-index: 60;
  pointer-events: none;
  opacity: 0;
  font-family: "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", system-ui, -apple-system, sans-serif;
}
.nf-imp-overlay.is-active {
  display: flex;
  pointer-events: auto;
  opacity: 1;
}
.nf-imp-flash {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at 50% 50%, rgba(235, 242, 255, 0.92), rgba(160, 195, 235, 0.52) 48%, rgba(18, 24, 34, 0.96) 100%);
  opacity: 0;
  pointer-events: none;
}
.nf-imp-cracks {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  pointer-events: none;
}
.nf-imp-content {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 28px 32px;
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 1.5s ease, transform 1.5s ease;
  pointer-events: none;
}
.nf-imp-content.is-revealed {
  opacity: 1;
  transform: translateY(0);
  pointer-events: auto;
}
.nf-imp-glyph {
  width: 44px;
  height: 44px;
  margin-bottom: 22px;
  opacity: 0.72;
}
.nf-imp-heading {
  font-size: 14px;
  font-weight: 400;
  letter-spacing: 0.34em;
  color: rgba(214, 206, 194, 0.84);
  margin-bottom: 9px;
  padding-left: 0.34em;
}
.nf-imp-sub {
  font-size: 11.5px;
  letter-spacing: 0.16em;
  color: rgba(164, 152, 138, 0.52);
  margin-bottom: 34px;
  padding-left: 0.16em;
}
.nf-imp-actions {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  justify-content: center;
}
.nf-imp-btn {
  padding: 9px 20px;
  border: 1px solid rgba(201, 136, 66, 0.3);
  border-radius: 4px;
  background: rgba(10, 13, 18, 0.72);
  color: rgba(216, 198, 172, 0.84);
  font-family: inherit;
  font-size: 12px;
  letter-spacing: 0.16em;
  cursor: pointer;
  transition: border-color 0.24s ease, color 0.24s ease, background 0.24s ease;
}
.nf-imp-btn:hover {
  border-color: rgba(201, 136, 66, 0.72);
  color: #e2bc8b;
  background: rgba(201, 136, 66, 0.1);
}
.nf-imp-btn.is-secondary {
  border-color: rgba(140, 150, 162, 0.24);
  color: rgba(182, 186, 190, 0.72);
}
.nf-imp-btn.is-secondary:hover {
  border-color: rgba(182, 192, 204, 0.55);
  color: rgba(225, 228, 232, 0.92);
  background: rgba(160, 175, 195, 0.08);
}
`;

function formatAltitude(altKm: number): string {
  const sign = altKm >= 0 ? '+' : '-';
  const abs = Math.abs(altKm);
  if (abs >= 1000) {
    return `${sign}${Math.round(abs).toLocaleString('en-US')} km`;
  }
  return `${sign}${abs.toFixed(1)} km`;
}

function formatPressure(bar: number): string {
  if (bar < 0.005) return '0 bar';
  if (bar < 10) return `${bar.toFixed(2)} bar`;
  if (bar < 1000) return `${bar.toFixed(1)} bar`;
  if (bar < 1_000_000) return `${(bar / 1000).toFixed(1)} kbar`;
  return `${(bar / 1_000_000).toFixed(2)} Mbar`;
}

/**
 * Maps real planetary altitude (+250,000 km -> -60,000 km) onto the SVG Jovian cross-section Y axis [16..278].
 */
function altitudeToDiagramY(altKm: number): number {
  if (altKm >= 96) {
    // Exosphere band: y 16..46
    const u = Math.log10(1 + Math.max(0, altKm - 96)) / Math.log10(250000);
    return 46 - clamp(u, 0, 1) * 30;
  }
  if (altKm >= 34) {
    // Ammonia band: y 46..78
    return 46 + ((96 - altKm) / (96 - 34)) * 32;
  }
  if (altKm >= -28) {
    // NH4SH chasm: y 78..110
    return 78 + ((34 - altKm) / (34 - -28)) * 32;
  }
  if (altKm >= -140) {
    // Water-ice storms: y 110..146
    return 110 + ((-28 - altKm) / (-28 - -140)) * 36;
  }
  if (altKm >= -12000) {
    // Supercritical H2: y 146..190 (log depth)
    const u = Math.log(-altKm / 140) / Math.log(12000 / 140);
    return 146 + clamp(u, 0, 1) * 44;
  }
  if (altKm >= -48000) {
    // Metallic H transition: y 190..242 (warning threshold -41,000 km lands at y ~= 232)
    const u = (-altKm - 12000) / (48000 - 12000);
    return 190 + clamp(u, 0, 1) * 52;
  }
  // Core boundary & critical crush band: y 242..278 (-53,000 km lands at y ~= 257)
  const u = (-altKm - 48000) / 12000;
  return 242 + clamp(u, 0, 1) * 36;
}

export class PersonalLogbook {
  private styleEl: HTMLStyleElement;
  private tabBtn: HTMLButtonElement;
  private drawerEl: HTMLElement;
  private navButtons: Map<LogbookTab, HTMLButtonElement> = new Map();
  private paneEls: Map<LogbookTab, HTMLElement> = new Map();
  private signalsContainer: HTMLElement;

  // Live depth elements (only updated while open & on the Jovian tab)
  private depthMarkerEl: SVGGElement;
  private depthLineEl: SVGLineElement;
  private depthHaloEl: SVGCircleElement;
  private depthDiamondEl: SVGPolygonElement;
  private altValEl: HTMLElement;
  private presValEl: HTMLElement;
  private shieldValEl: HTMLElement;
  private shieldBarEl: HTMLElement;

  // Implosion overlay elements
  private impOverlayEl: HTMLElement;
  private impFlashEl: HTMLElement;
  private impCracksEl: SVGSVGElement;
  private impContentEl: HTMLElement;
  private impSafeBtn: HTMLButtonElement;
  private impOrbitBtn: HTMLButtonElement;

  private open = false;
  private activeTab: LogbookTab = 'voyage';
  private unlockedOrder: string[] = ['sig_01'];
  private unlockedSet: Set<string> = new Set(['sig_01']);
  private hasUnreadSignal = false;

  private implosionActive = false;
  private implosionRevealed = false;
  private lastUiSyncMs = 0;

  private onRebootSafeCb: () => void = () => {};
  private onRebootOrbitCb: () => void = () => {};

  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundStopProp: (e: Event) => void;

  constructor() {
    this.styleEl = document.createElement('style');
    this.styleEl.id = STYLE_ID;
    this.styleEl.textContent = LOGBOOK_CSS;
    document.head.appendChild(this.styleEl);

    // 1. Text-free bottom-right graphic bookmark trigger
    this.tabBtn = document.createElement('button');
    this.tabBtn.type = 'button';
    this.tabBtn.className = 'nf-lb-tab-btn';
    this.tabBtn.setAttribute('aria-label', '航行手记');
    this.tabBtn.innerHTML = `
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M5 3.5H14.5C15.05 3.5 15.5 3.95 15.5 4.5V16.5H5.5C4.67 16.5 4 15.83 4 15V4.5C4 3.95 4.45 3.5 5 3.5Z" stroke="#c98842" stroke-width="1.2"/>
        <line x1="7" y1="3.8" x2="7" y2="16.2" stroke="#c98842" stroke-width="1" stroke-opacity="0.65"/>
        <line x1="9.2" y1="7.5" x2="13.2" y2="7.5" stroke="#c98842" stroke-width="1" stroke-opacity="0.72"/>
        <line x1="9.2" y1="10.5" x2="12.6" y2="10.5" stroke="#4fa876" stroke-width="1" stroke-opacity="0.72"/>
      </svg>
      <span class="nf-lb-unread-dot" aria-hidden="true"></span>
    `;
    this.tabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggle();
    });

    // 2. Right-hand translucent personal field notebook drawer
    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'nf-lb-drawer';
    this.drawerEl.setAttribute('aria-hidden', 'true');
    this.drawerEl.innerHTML = this.buildDrawerHtml();

    this.signalsContainer = this.drawerEl.querySelector('[data-nf-signals]') as HTMLElement;
    this.depthMarkerEl = this.drawerEl.querySelector('#nf-depth-marker') as SVGGElement;
    this.depthLineEl = this.drawerEl.querySelector('#nf-depth-line') as SVGLineElement;
    this.depthHaloEl = this.drawerEl.querySelector('#nf-depth-halo') as SVGCircleElement;
    this.depthDiamondEl = this.drawerEl.querySelector('#nf-depth-diamond') as SVGPolygonElement;
    this.altValEl = this.drawerEl.querySelector('[data-nf-alt]') as HTMLElement;
    this.presValEl = this.drawerEl.querySelector('[data-nf-pres]') as HTMLElement;
    this.shieldValEl = this.drawerEl.querySelector('[data-nf-shield]') as HTMLElement;
    this.shieldBarEl = this.drawerEl.querySelector('[data-nf-shield-bar]') as HTMLElement;

    const tabs: LogbookTab[] = ['voyage', 'craft', 'jovian', 'signals'];
    for (const tab of tabs) {
      const btn = this.drawerEl.querySelector(`[data-nf-tab="${tab}"]`) as HTMLButtonElement;
      const pane = this.drawerEl.querySelector(`[data-nf-pane="${tab}"]`) as HTMLElement;
      this.navButtons.set(tab, btn);
      this.paneEls.set(tab, pane);
      btn.addEventListener('click', () => this.selectTab(tab));
    }

    const closeBtn = this.drawerEl.querySelector('[data-nf-close]') as HTMLButtonElement;
    closeBtn.addEventListener('click', () => this.setOpen(false));

    this.renderSignalsList();

    // 3. Restrained Implosion / Signal-Lost recovery screen
    this.impOverlayEl = document.createElement('div');
    this.impOverlayEl.className = 'nf-imp-overlay';
    this.impOverlayEl.setAttribute('aria-hidden', 'true');
    this.impOverlayEl.innerHTML = `
      <div class="nf-imp-flash" data-imp-flash></div>
      <svg class="nf-imp-cracks" data-imp-cracks viewBox="0 0 1000 625" preserveAspectRatio="none" fill="none" aria-hidden="true">
        <path d="M500 312 L342 194 L198 118 L40 24" stroke="rgba(225,240,255,0.85)" stroke-width="1.3"/>
        <path d="M500 312 L684 182 L848 92 L982 18" stroke="rgba(225,240,255,0.82)" stroke-width="1.2"/>
        <path d="M500 312 L646 438 L818 540 L970 612" stroke="rgba(225,240,255,0.78)" stroke-width="1.2"/>
        <path d="M500 312 L322 448 L156 544 L18 615" stroke="rgba(225,240,255,0.8)" stroke-width="1.3"/>
        <path d="M500 312 L486 142 L512 10" stroke="rgba(205,225,250,0.65)" stroke-width="0.9"/>
        <path d="M500 312 L520 492 L494 622" stroke="rgba(205,225,250,0.65)" stroke-width="0.9"/>
        <path d="M342 194 L276 266 L112 288" stroke="rgba(205,225,250,0.58)" stroke-width="0.8"/>
        <path d="M684 182 L746 278 L930 304" stroke="rgba(205,225,250,0.58)" stroke-width="0.8"/>
        <circle cx="500" cy="312" r="96" stroke="rgba(220,235,255,0.45)" stroke-width="0.9" stroke-dasharray="16 9 6 12"/>
      </svg>
      <div class="nf-imp-content" data-imp-content>
        <svg class="nf-imp-glyph" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="17" stroke="#c98842" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="9 5 3 6"/>
          <path d="M12 24 H18 L21 17 L25 31 L28 24 H36" stroke="#b84038" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
          <line x1="9" y1="39" x2="39" y2="9" stroke="#c98842" stroke-opacity="0.32" stroke-width="1"/>
        </svg>
        <div class="nf-imp-heading">遥测信号中断</div>
        <div class="nf-imp-sub">引力场护壳超过临界承压 · 球舱失联</div>
        <div class="nf-imp-actions">
          <button type="button" class="nf-imp-btn" data-imp-safe>返回安全深层</button>
          <button type="button" class="nf-imp-btn is-secondary" data-imp-orbit>返回外层星夜</button>
        </div>
      </div>
    `;

    this.impFlashEl = this.impOverlayEl.querySelector('[data-imp-flash]') as HTMLElement;
    this.impCracksEl = this.impOverlayEl.querySelector('[data-imp-cracks]') as SVGSVGElement;
    this.impContentEl = this.impOverlayEl.querySelector('[data-imp-content]') as HTMLElement;
    this.impSafeBtn = this.impOverlayEl.querySelector('[data-imp-safe]') as HTMLButtonElement;
    this.impOrbitBtn = this.impOverlayEl.querySelector('[data-imp-orbit]') as HTMLButtonElement;

    this.impSafeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onRebootSafeCb();
    });
    this.impOrbitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onRebootOrbitCb();
    });

    // Prevent wheel/pointer events inside notebook drawer from leaking to outer listeners.
    this.boundStopProp = (e: Event) => e.stopPropagation();
    this.drawerEl.addEventListener('pointerdown', this.boundStopProp);
    this.drawerEl.addEventListener('dblclick', this.boundStopProp);
    this.drawerEl.addEventListener('wheel', this.boundStopProp);

    this.boundKeyDown = (e: KeyboardEvent) => {
      if (this.implosionActive) return;
      if (e.code === 'Tab' || e.code === 'KeyL') {
        e.preventDefault();
        this.toggle();
      } else if (e.code === 'Escape' && this.open) {
        e.preventDefault();
        this.setOpen(false);
      }
    };
    window.addEventListener('keydown', this.boundKeyDown);

    document.body.appendChild(this.tabBtn);
    document.body.appendChild(this.drawerEl);
    document.body.appendChild(this.impOverlayEl);
  }

  toggle(): void {
    if (this.implosionActive) return;
    this.setOpen(!this.open);
  }

  setOpen(open: boolean): void {
    if (this.implosionActive && open) return;
    this.open = open;
    this.drawerEl.classList.toggle('is-open', open);
    this.drawerEl.setAttribute('aria-hidden', open ? 'false' : 'true');
    this.tabBtn.classList.toggle('is-open', open);
    if (open && this.activeTab === 'signals') {
      this.clearUnreadFlag();
    }
    if (open) {
      this.lastUiSyncMs = 0;
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  unlockEntry(id: string): void {
    const cleanId = id.trim();
    if (!cleanId || this.unlockedSet.has(cleanId)) return;
    this.unlockedSet.add(cleanId);
    this.unlockedOrder.push(cleanId);
    this.renderSignalsList();

    if (!this.open || this.activeTab !== 'signals') {
      this.hasUnreadSignal = true;
      this.tabBtn.classList.add('has-unread');
      const sigBtn = this.navButtons.get('signals');
      sigBtn?.classList.add('has-new');
    }
  }

  update(telemetry: ShipTelemetry, onRebootSafe: () => void, onRebootOrbit: () => void): void {
    this.onRebootSafeCb = onRebootSafe;
    this.onRebootOrbitCb = onRebootOrbit;

    const p = telemetry.pressure;

    // 1. Handle implosion / signal-lost sequence
    if (p.imploded) {
      if (!this.implosionActive) {
        this.implosionActive = true;
        this.implosionRevealed = false;
        if (this.open) {
          this.setOpen(false);
        }
        this.tabBtn.classList.add('is-hidden');
        this.impOverlayEl.classList.add('is-active');
        this.impOverlayEl.setAttribute('aria-hidden', 'false');
        this.impContentEl.classList.remove('is-revealed');
      }

      const t = p.implosionTimer;
      // Crisp 0.25s glass fracture flash fading rapidly into pitch black.
      if (t < 0.28) {
        const flashAmt = Math.pow(clamp(1.0 - t / 0.25, 0.0, 1.0), 1.65);
        const crackAmt = clamp(1.0 - t / 0.27, 0.0, 1.0);
        this.impFlashEl.style.opacity = flashAmt.toFixed(3);
        this.impCracksEl.style.opacity = crackAmt.toFixed(3);
      } else {
        if (this.impFlashEl.style.opacity !== '0') {
          this.impFlashEl.style.opacity = '0';
          this.impCracksEl.style.opacity = '0';
        }
      }

      // Quietly reveal restrained signal-lost screen after brief pitch-black silence.
      if (t >= 1.45 && !this.implosionRevealed) {
        this.implosionRevealed = true;
        this.impContentEl.classList.add('is-revealed');
      }
      return;
    }

    if (this.implosionActive) {
      this.implosionActive = false;
      this.implosionRevealed = false;
      this.tabBtn.classList.remove('is-hidden');
      this.impOverlayEl.classList.remove('is-active');
      this.impOverlayEl.setAttribute('aria-hidden', 'true');
      this.impContentEl.classList.remove('is-revealed');
      this.impFlashEl.style.opacity = '0';
      this.impCracksEl.style.opacity = '0';
    }

    // 2. Zero per-frame DOM work while closed or outside the Jovian cross-section tab.
    if (!this.open || this.activeTab !== 'jovian') return;

    const nowMs = performance.now();
    if (nowMs - this.lastUiSyncMs < 95) return;
    this.lastUiSyncMs = nowMs;

    const y = altitudeToDiagramY(telemetry.altKm);
    this.depthMarkerEl.setAttribute('transform', `translate(0 ${y.toFixed(1)})`);

    const isCalm = p.inCalmAnomalyPocket;
    const isWarn = p.warningLevel > 0.04;
    const markerColor = isCalm ? '#5cb88a' : isWarn ? '#d4584c' : '#e0a25c';
    this.depthLineEl.setAttribute('stroke', markerColor);
    this.depthDiamondEl.setAttribute('fill', markerColor);
    this.depthHaloEl.setAttribute('stroke', markerColor);

    this.altValEl.textContent = formatAltitude(telemetry.altKm);
    this.presValEl.textContent = formatPressure(p.pressureBar);

    if (isCalm) {
      this.shieldValEl.textContent = '反常静压';
      this.shieldValEl.className = 'nf-lb-metric-val is-calm';
      this.shieldBarEl.style.width = `${Math.round(clamp(p.shieldLoad * 100, 4, 100))}%`;
      this.shieldBarEl.style.backgroundColor = '#5cb88a';
    } else {
      const loadPct = Math.round(p.shieldLoad * 100);
      this.shieldValEl.textContent = `${loadPct}%`;
      this.shieldValEl.className = isWarn ? 'nf-lb-metric-val is-warn' : 'nf-lb-metric-val';
      this.shieldBarEl.style.width = `${Math.round(clamp((p.shieldLoad / 1.45) * 100, 0, 100))}%`;
      this.shieldBarEl.style.backgroundColor = isWarn
        ? '#c9493f'
        : p.shieldLoad > 0.72
          ? '#c98842'
          : '#4fa876';
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    this.drawerEl.removeEventListener('pointerdown', this.boundStopProp);
    this.drawerEl.removeEventListener('dblclick', this.boundStopProp);
    this.drawerEl.removeEventListener('wheel', this.boundStopProp);
    this.tabBtn.remove();
    this.drawerEl.remove();
    this.impOverlayEl.remove();
    this.styleEl.remove();
  }

  private selectTab(tab: LogbookTab): void {
    this.activeTab = tab;
    for (const [k, btn] of this.navButtons) {
      btn.classList.toggle('is-active', k === tab);
    }
    for (const [k, pane] of this.paneEls) {
      pane.classList.toggle('is-active', k === tab);
    }
    if (tab === 'signals') {
      this.clearUnreadFlag();
    }
    if (tab === 'jovian') {
      this.lastUiSyncMs = 0;
    }
  }

  private clearUnreadFlag(): void {
    if (!this.hasUnreadSignal) return;
    this.hasUnreadSignal = false;
    this.tabBtn.classList.remove('has-unread');
    this.navButtons.get('signals')?.classList.remove('has-new');
  }

  private renderSignalsList(): void {
    const itemsHtml = this.unlockedOrder
      .map((id, idx) => {
        const entry = KNOWN_INTERCEPTS[id] ?? {
          id,
          code: String(idx + 1).padStart(2, '0'),
          title: `未归类截获信号 · ${id}`,
          tag: '新记录',
          body: '被动接收阵列捕获到一段无法匹配已知自然频谱的孤立调制脉冲，原始波形已并入航行缓存。',
          wavePath: 'M 2 14 L 46 14 L 50 7 L 54 20 L 58 14 L 124 14 L 128 9 L 132 18 L 136 14 L 182 14',
        };
        return `
          <div class="nf-lb-entry">
            <div class="nf-lb-entry-meta">
              <span class="nf-lb-entry-head">#${entry.code} · ${entry.title}</span>
              <span class="nf-lb-entry-tag is-green">${entry.tag}</span>
            </div>
            <svg class="nf-lb-wave" viewBox="0 0 184 28" fill="none" aria-hidden="true">
              <line x1="0" y1="14" x2="184" y2="14" stroke="rgba(201,136,66,0.16)" stroke-width="0.8" stroke-dasharray="2 3"/>
              <path d="${entry.wavePath}" stroke="#4fa876" stroke-width="1.15" stroke-linejoin="round"/>
            </svg>
            <p class="nf-lb-p">${entry.body}</p>
          </div>
        `;
      })
      .join('');

    this.signalsContainer.innerHTML = `
      ${itemsHtml}
      <div class="nf-lb-quiet-band">被动长波监听中 · 等待深层新回波</div>
    `;
  }

  private buildDrawerHtml(): string {
    return `
      <div class="nf-lb-header">
        <div class="nf-lb-title-group">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="#c98842" stroke-opacity="0.72" stroke-width="1.1"/>
            <circle cx="8" cy="8" r="1.8" fill="#4fa876" fill-opacity="0.85"/>
          </svg>
          <span class="nf-lb-title">航行手记</span>
          <span class="nf-lb-subtitle">POD-03 · A-III</span>
        </div>
        <button type="button" class="nf-lb-close-btn" data-nf-close aria-label="收起手记">
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
            <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          </svg>
        </button>
      </div>

      <nav class="nf-lb-nav" role="tablist">
        <button type="button" class="nf-lb-nav-item is-active" data-nf-tab="voyage">航志</button>
        <button type="button" class="nf-lb-nav-item" data-nf-tab="craft">操控</button>
        <button type="button" class="nf-lb-nav-item" data-nf-tab="jovian">巨星</button>
        <button type="button" class="nf-lb-nav-item" data-nf-tab="signals">信号<span class="nf-lb-nav-badge"></span></button>
      </nav>

      <div class="nf-lb-body">
        <!-- Tab 1: Voyage Log -->
        <section class="nf-lb-pane is-active" data-nf-pane="voyage">
          <div class="nf-lb-entry">
            <div class="nf-lb-entry-meta">
              <span class="nf-lb-entry-head">一 · A-III 营地</span>
              <span class="nf-lb-entry-tag">DAY 214</span>
            </div>
            <p class="nf-lb-p">探索队在星系 A 的第三颗类地行星刚立稳营地。所有人都在测绘浅海、矿脉与薄大气，没人急着去碰外轨那颗巨型气态行星。晴夜抬头时，它沉沉悬在星海一侧，暗得近乎吞光，只有云渊深处偶有大陆尺度的闪电无声跳动。</p>
          </div>

          <div class="nf-lb-entry">
            <div class="nf-lb-entry-meta">
              <span class="nf-lb-entry-head">二 · 林的最后航迹</span>
              <span class="nf-lb-entry-tag">DAY 219</span>
            </div>
            <p class="nf-lb-p">林独自调走了二号球形引力舱，只留下一组上层氨冰云带的折返坐标。按计划，他只切入风暴顶层采集静电场样本，四小时内便会拉升返航。中继站等了十九个小时。最后一段回传里没有求救，只有三十秒沉重气流声，和一声不像雷鸣的低频闷响。</p>
          </div>

          <div class="nf-lb-entry">
            <div class="nf-lb-entry-meta">
              <span class="nf-lb-entry-head">三 · 深渊脉冲</span>
              <span class="nf-lb-entry-tag">DAY 221</span>
            </div>
            <p class="nf-lb-p">营地搁置搜救后的第二个夜里，长波监听阵列截获了一道来自巨星夜面深处的周期脉冲。频谱既不像自然射电暴，也不属于我们的信标协议——可调制尾端偏偏挂着一段二号舱的短促应答尾音。站里倾向于将它记作电离层折射伪回波。</p>
          </div>

          <div class="nf-lb-entry">
            <div class="nf-lb-entry-meta">
              <span class="nf-lb-entry-head">四 · 独自下潜</span>
              <span class="nf-lb-entry-tag">出发前</span>
            </div>
            <p class="nf-lb-p">我复核了三号球舱的引力护壳与立体星图，没有向主控台报备。一旦越过巨星外层稀薄大气，便没有任何拖曳、救援或兜底方案。如果那道信号只是仪器在寂静中制造的错觉，至少我要亲自看清它停在哪一片云海之下。</p>
          </div>
        </section>

        <!-- Tab 2: Craft Sketches -->
        <section class="nf-lb-pane" data-nf-pane="craft">
          <div class="nf-lb-svg-box">
            <svg viewBox="0 0 360 176" fill="none" aria-hidden="true">
              <!-- Subtle drafting frame -->
              <line x1="16" y1="146" x2="344" y2="146" stroke="rgba(201,136,66,0.14)" stroke-width="0.8" stroke-dasharray="3 3"/>
              <!-- Left: Spherical Glass-Bubble Pod profile -->
              <circle cx="84" cy="84" r="55" stroke="rgba(201,136,66,0.52)" stroke-width="1.15"/>
              <circle cx="84" cy="84" r="51" stroke="rgba(160,190,220,0.18)" stroke-width="0.8" stroke-dasharray="5 4"/>
              <!-- Compact dark pedestal -->
              <path d="M45 122 Q84 134 123 122 L115 135 Q84 142 53 135 Z" fill="rgba(201,136,66,0.1)" stroke="#c98842" stroke-opacity="0.7" stroke-width="1"/>
              <!-- Recessed Gravity Core -->
              <ellipse cx="84" cy="129" rx="14" ry="4.5" fill="rgba(201,136,66,0.22)" stroke="#c98842" stroke-width="1"/>
              <circle cx="84" cy="129" r="2.2" fill="#e2a85c"/>
              <!-- Pilot silhouette (minimalist) -->
              <circle cx="78" cy="76" r="6.5" stroke="rgba(218,212,200,0.42)" stroke-width="1"/>
              <path d="M67 116 L70 91 Q78 86 86 92 L90 116" stroke="rgba(218,212,200,0.36)" stroke-width="1"/>
              <!-- Speed lever on right arm -->
              <line x1="105" y1="119" x2="112" y2="102" stroke="#4fa876" stroke-width="1.4" stroke-linecap="round"/>
              <circle cx="112" cy="101" r="2.3" fill="#4fa876"/>
              <!-- Floating 3D Holographic Globe above crescent console -->
              <circle cx="104" cy="79" r="13" stroke="#4fa876" stroke-opacity="0.78" stroke-width="1"/>
              <ellipse cx="104" cy="79" rx="20" ry="4.8" transform="rotate(-18 104 79)" stroke="#c98842" stroke-opacity="0.65" stroke-width="0.9"/>
              <circle cx="100" cy="74" r="1.8" fill="#e2bc8b"/>
              <path d="M100 74 Q105 79 108 85" stroke="#4fa876" stroke-width="0.9" stroke-dasharray="2 2"/>
              <!-- Callout annotations -->
              <line x1="118" y1="68" x2="166" y2="42" stroke="rgba(79,168,118,0.45)" stroke-width="0.8"/>
              <text x="172" y="45" fill="rgba(79,168,118,0.9)" font-size="10" font-family="sans-serif">立体 3D 行星星图</text>
              <text x="172" y="58" fill="rgba(176,170,158,0.62)" font-size="9" font-family="sans-serif">标示巨星光环、航线与自身微小位置</text>

              <line x1="116" y1="101" x2="166" y2="88" stroke="rgba(201,136,66,0.45)" stroke-width="0.8"/>
              <text x="172" y="91" fill="rgba(222,184,132,0.88)" font-size="10" font-family="sans-serif">速度摇杆</text>
              <text x="172" y="104" fill="rgba(176,170,158,0.62)" font-size="9" font-family="sans-serif">前推加速 · 后拉减速 · X 键悬停</text>

              <line x1="98" y1="130" x2="166" y2="132" stroke="rgba(201,136,66,0.45)" stroke-width="0.8"/>
              <text x="172" y="135" fill="rgba(222,184,132,0.88)" font-size="10" font-family="sans-serif">引力核心与承压预警环</text>
              <text x="172" y="148" fill="rgba(176,170,158,0.62)" font-size="9" font-family="sans-serif">常规暗琥珀 · 超压脉动暗红 · 断电熄灭</text>

              <text x="20" y="164" fill="rgba(166,158,144,0.48)" font-size="9" font-family="monospace">360° 全透明球舱 · 引力场驱动（无失速）</text>
            </svg>
          </div>

          <div class="nf-lb-key-grid">
            <span class="nf-lb-key">左键拖动</span>
            <span class="nf-lb-key-desc">360° 自由环视（松手停留在当前朝向）</span>

            <span class="nf-lb-key">双击 / R</span>
            <span class="nf-lb-key-desc">视角平滑回正至飞行前方</span>

            <span class="nf-lb-key">W S / 滚轮</span>
            <span class="nf-lb-key-desc">推拉速度摇杆（<code style="color:#c98842">X</code> 一键悬停）</span>

            <span class="nf-lb-key">A D / 方向</span>
            <span class="nf-lb-key-desc">手动转向（打舵自动切回手动驾驶）</span>

            <span class="nf-lb-key">Space / E</span>
            <span class="nf-lb-key-desc">引力上升 · <code style="color:#c98842">Shift / Q</code> 垂直下潜</span>

            <span class="nf-lb-key">G</span>
            <span class="nf-lb-key-desc">开关自动导航（沿立体航线追踪当前信号）</span>

            <span class="nf-lb-key">Tab / L</span>
            <span class="nf-lb-key-desc">展开或收起手记（<code style="color:#c98842">Esc</code> 关闭）</span>
          </div>

          <div class="nf-lb-legend">
            <div class="nf-lb-legend-row">
              <span class="nf-lb-swatch" style="background:#4fa876;"></span>
              <span>暗绿弧线与航迹：自动导航激活及历史下潜轨迹</span>
            </div>
            <div class="nf-lb-legend-row">
              <span class="nf-lb-swatch" style="background:#c98842;"></span>
              <span>脉动琥珀菱标：当前锁定的深层神秘信号源</span>
            </div>
            <div class="nf-lb-legend-row">
              <span class="nf-lb-swatch" style="background:#b84038;"></span>
              <span>暗红承压环与球壳边缘细纹：进入超压警报区，继续下潜将内爆</span>
            </div>
          </div>
        </section>

        <!-- Tab 3: Jovian Notes -->
        <section class="nf-lb-pane" data-nf-pane="jovian">
          <div class="nf-lb-live-strip">
            <div class="nf-lb-metric">
              <div class="nf-lb-metric-label">当前高度 / 深度</div>
              <div class="nf-lb-metric-val" data-nf-alt>+230,600 km</div>
            </div>
            <div class="nf-lb-metric">
              <div class="nf-lb-metric-label">推算环境气压</div>
              <div class="nf-lb-metric-val" data-nf-pres>0 bar</div>
            </div>
            <div class="nf-lb-metric">
              <div class="nf-lb-metric-label">引力护壳负载</div>
              <div class="nf-lb-metric-val" data-nf-shield>0%</div>
              <div class="nf-lb-bar-track"><div class="nf-lb-bar-fill" data-nf-shield-bar></div></div>
            </div>
          </div>

          <div class="nf-lb-svg-box">
            <svg viewBox="0 0 360 292" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="nf-jov-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#070d17"/>
                  <stop offset="18%" stop-color="#17202e"/>
                  <stop offset="34%" stop-color="#2b211b"/>
                  <stop offset="50%" stop-color="#152236"/>
                  <stop offset="68%" stop-color="#161b2e"/>
                  <stop offset="86%" stop-color="#291722"/>
                  <stop offset="100%" stop-color="#451919"/>
                </linearGradient>
                <pattern id="nf-crush-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
                  <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(210,75,65,0.34)" stroke-width="1.2"/>
                </pattern>
              </defs>

              <!-- Planetary radial column -->
              <rect x="20" y="16" width="84" height="262" rx="3" fill="url(#nf-jov-grad)" stroke="rgba(201,136,66,0.24)" stroke-width="0.9"/>

              <!-- Layer divider lines -->
              <line x1="20" y1="46" x2="104" y2="46" stroke="rgba(201,136,66,0.28)" stroke-width="0.8"/>
              <line x1="20" y1="78" x2="104" y2="78" stroke="rgba(201,136,66,0.24)" stroke-width="0.8"/>
              <line x1="20" y1="110" x2="104" y2="110" stroke="rgba(201,136,66,0.24)" stroke-width="0.8"/>
              <line x1="20" y1="146" x2="104" y2="146" stroke="rgba(201,136,66,0.28)" stroke-width="0.8"/>
              <line x1="20" y1="190" x2="104" y2="190" stroke="rgba(201,136,66,0.28)" stroke-width="0.8"/>
              <line x1="20" y1="242" x2="104" y2="242" stroke="rgba(201,136,66,0.34)" stroke-width="0.9"/>

              <!-- Galileo 22.7 bar subtle tick inside Water layer (~y=122) -->
              <line x1="20" y1="122" x2="104" y2="122" stroke="rgba(160,190,220,0.3)" stroke-width="0.7" stroke-dasharray="2 2"/>

              <!-- Pressure Warning Zone (-41,000 km / 1.8 Mbar -> y=232) -->
              <line x1="16" y1="232" x2="348" y2="232" stroke="rgba(212,88,76,0.62)" stroke-width="0.9" stroke-dasharray="3 2"/>

              <!-- Critical Crush Zone (< -53,000 km -> y=257..278) -->
              <rect x="20" y="257" width="84" height="21" fill="url(#nf-crush-hatch)"/>
              <line x1="20" y1="257" x2="104" y2="257" stroke="#d4584c" stroke-width="1"/>

              <!-- Layer labels -->
              <text x="114" y="34" fill="rgba(190,196,204,0.8)" font-size="10" font-family="sans-serif">外逸层与星环</text>
              <text x="352" y="34" text-anchor="end" fill="rgba(154,152,146,0.62)" font-size="9" font-family="monospace">&gt;+96 km · &lt;0.3 bar</text>

              <text x="114" y="65" fill="rgba(216,206,190,0.85)" font-size="10" font-family="sans-serif">氨冰超级风暴带</text>
              <text x="352" y="65" text-anchor="end" fill="rgba(168,160,148,0.65)" font-size="9" font-family="monospace">+34 km · 0.3–2.2 bar</text>

              <text x="114" y="97" fill="rgba(216,194,166,0.85)" font-size="10" font-family="sans-serif">硫氢化铵云峡</text>
              <text x="352" y="97" text-anchor="end" fill="rgba(168,160,148,0.65)" font-size="9" font-family="monospace">-28 km · 2.2–8.5 bar</text>

              <text x="114" y="128" fill="rgba(182,202,224,0.86)" font-size="10" font-family="sans-serif">深层水冰雷暴层</text>
              <text x="352" y="128" text-anchor="end" fill="rgba(168,160,148,0.65)" font-size="9" font-family="monospace">-140 km · 65 bar</text>
              <text x="114" y="140" fill="rgba(140,168,196,0.62)" font-size="8.5" font-family="sans-serif">常规探测器极限 ~22.7 bar (-65 km)</text>

              <text x="114" y="172" fill="rgba(182,192,216,0.84)" font-size="10" font-family="sans-serif">超临界流体氢深海</text>
              <text x="352" y="172" text-anchor="end" fill="rgba(168,160,148,0.65)" font-size="9" font-family="monospace">-12k km · 0.45 Mbar</text>

              <text x="114" y="214" fill="rgba(212,174,142,0.86)" font-size="10" font-family="sans-serif">液态金属氢过渡带</text>
              <text x="352" y="214" text-anchor="end" fill="rgba(168,160,148,0.65)" font-size="9" font-family="monospace">-48k km · 2.4 Mbar</text>
              <text x="114" y="228" fill="rgba(212,88,76,0.86)" font-size="8.5" font-family="sans-serif">护壳警报线 -41,000 km · 1.8 Mbar</text>

              <text x="114" y="254" fill="rgba(222,126,112,0.9)" font-size="10" font-family="sans-serif">行星内核外缘</text>
              <text x="352" y="254" text-anchor="end" fill="rgba(212,88,76,0.78)" font-size="9" font-family="monospace">&gt; 2.4 Mbar</text>
              <text x="114" y="271" fill="rgba(218,92,80,0.92)" font-size="9" font-family="sans-serif">临界摧毁带 (&lt; -53,000 km · 护壳崩解)</text>

              <!-- Live craft depth marker -->
              <g id="nf-depth-marker" transform="translate(0 18)">
                <line id="nf-depth-line" x1="12" y1="0" x2="108" y2="0" stroke="#e0a25c" stroke-opacity="0.72" stroke-width="1"/>
                <circle id="nf-depth-halo" cx="62" cy="0" r="6" stroke="#e0a25c" stroke-opacity="0.45" stroke-width="0.9"/>
                <polygon id="nf-depth-diamond" points="62,-3.8 65.8,0 62,3.8 58.2,0" fill="#e0a25c"/>
              </g>
            </svg>
          </div>

          <div class="nf-lb-note">
            行星半径约 70,000 km，无固态地表。引力场护壳可抵御至 1.8 Mbar 静水压强，但超出警报线后壳体将持续受压形变；若强行潜入 -53,000 km 临界区，护壳将在数秒内失稳内爆。
          </div>
        </section>

        <!-- Tab 4: Intercepts -->
        <section class="nf-lb-pane" data-nf-pane="signals">
          <div data-nf-signals></div>
        </section>
      </div>
    `;
  }
}
