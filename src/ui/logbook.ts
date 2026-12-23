// Passive diegetic physical hardbound field notebook (INSIDE / Dark Souls philosophy) +
// restrained hull-implosion / signal-lost recovery overlay.
// Zero visible text during normal flight; self-contained CSS, paper texture SVG filters,
// and hand-drafted ink/graphite technical schematics.

import { clamp } from '../core/math';
import { ShipTelemetry } from '../world/shipState';

type LogbookTab = 'voyage' | 'craft' | 'jovian' | 'signals';

const SPREAD_ORDER: LogbookTab[] = ['voyage', 'craft', 'jovian', 'signals'];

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
    body: '频率极低、相位稳定的非自然脉冲群，源自巨星夜面风暴带下方。每 4.2 秒重复一次三连短促谐波，衰减曲线不符合任何已知气态行星放电模型；尾段夹杂着一段极微弱的二号舱应答残音——属于李君的呼号尾码。',
    wavePath:
      'M 4 22 L 26 22 L 31 7 L 36 35 L 41 22 L 54 22 L 58 13 L 62 30 L 66 22 L 79 22 L 83 17 L 87 26 L 91 22 L 154 22 L 159 7 L 164 35 L 169 22 L 182 22 L 186 13 L 190 30 L 194 22 L 207 22 L 211 17 L 215 26 L 219 22 L 274 22',
  },
  sig_02: {
    id: 'sig_02',
    code: '02B',
    title: '二号舱中继语音残段',
    tag: '氨冰云峡截获',
    body: '从失联折返点边缘捞出的缓存片段。雷达回波在三十秒内彻底归零，只有气压与风速记录仍在持续。李君留下的最后一段语音很平静：“它停在玻璃外面，可所有仪器都说那里是空的。我跟着它往下。”',
    wavePath:
      'M 2 14 L 26 14 L 30 4 L 33 23 L 36 8 L 40 14 L 84 14 L 88 12 L 92 16 L 96 14 L 132 14 L 135 5 L 139 22 L 143 14 L 182 14',
  },
  beacon_lin: {
    id: 'beacon_lin',
    code: '02',
    title: '李君的折返中继残片',
    tag: '氨冰风暴带',
    body: '李君二号舱抛离的短程中继壳体，外壳覆满氨冰晶。黑匣子最后几帧没有任何故障警报，只记录到一次垂直下潜的手动推力动作，和一段来源方向不断移动的深层脉冲。',
    wavePath:
      'M 2 14 L 24 14 L 28 7 L 32 20 L 36 14 L 74 14 L 77 10 L 81 17 L 85 14 L 126 14 L 130 6 L 134 21 L 138 14 L 182 14',
  },
  beacon_lijun: {
    id: 'beacon_lijun',
    code: '02',
    title: '李君的折返中继残片',
    tag: '氨冰风暴带',
    body: '李君二号舱抛离的短程中继壳体，外壳覆满氨冰晶。黑匣子最后几帧没有任何故障警报，只记录到一次垂直下潜的手动推力动作，和一段来源方向不断移动的深层脉冲。',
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
  uap_monolith: {
    id: 'uap_monolith',
    code: '04',
    title: '无尾流非人构体',
    tag: '仪表失真记录',
    body: '在狂暴垂直风切变中静悬或无声掠过的暗色几何体。表面无接缝、无推进羽流、无气动激波，雷达截面恒为零。抵近时舱内高度、气压与速度读数成片跳变失锁，驶离后才自行恢复。',
    wavePath:
      'M 2 14 L 54 14 L 54 24 L 57 3 L 59 14 L 126 14 L 126 4 L 128 24 L 130 14 L 182 14',
  },
  empty_pod: {
    id: 'empty_pod',
    code: '05',
    title: '静风隙中的二号球舱',
    tag: '深层目视确认',
    body: '李君驾驶的二号球形玻璃泡飞行器，静悬于无底云峡的静风隙间。壳体完好无损，暗琥珀仪表仍在低频闪烁，舱门密封锁未被破坏。舱内空无一人。',
    wavePath:
      'M 2 14 L 44 14 L 48 11 L 52 14 L 90 14 L 94 11 L 98 14 L 136 14 L 140 11 L 144 14 L 182 14',
  },
  radio_echo: {
    id: 'radio_echo',
    code: '06',
    title: '失真长波回响',
    tag: '超高压层杂音',
    body: '强电磁干扰底噪里反复浮现的断续呼叫，声纹与李君高度吻合，却夹杂着尚未到达的深度报数。关闭接收增益后，舱壁玻璃共振里似乎仍残留着那段节拍。',
    wavePath:
      'M 2 14 L 16 14 L 20 8 L 24 19 L 28 10 L 32 18 L 36 14 L 66 14 L 70 4 L 74 24 L 78 7 L 82 20 L 86 14 L 122 14 L 126 10 L 130 17 L 134 14 L 182 14',
  },
  abyss_source: {
    id: 'abyss_source',
    code: '07',
    title: '不可归类的深渊源头',
    tag: '坐标失效',
    body: '常规气压曲线在此处悄然断裂。深度、方向与重力参照不再服从人类仪表的刻度。它既不回应，也不驱逐——只是先于所有语言存在于此。',
    wavePath:
      'M 2 14 L 30 14 L 34 14 Q 60 14 70 14 T 92 14 T 114 14 L 182 14',
  },
  own_pod: {
    id: 'own_pod',
    code: '05B',
    title: '另一只球舱',
    tag: '同一处静风隙',
    body: '李君的球舱旁边多了一只。仪表亮着雷达绿，推杆停在我习惯停的位置，手记摊开在控制台一角。舱内同样空无一人。',
    wavePath:
      'M 2 14 L 44 14 L 48 11 L 52 14 L 58 14 L 62 11 L 66 14 L 90 14 L 94 11 L 98 14 L 104 14 L 108 11 L 112 14 L 136 14 L 140 11 L 144 14 L 182 14',
  },
  same_sky: {
    id: 'same_sky',
    code: '08',
    title: '同一片星空',
    tag: '230,600 公里',
    body: '穿过去之后，前方悬着同一颗巨星：同样的光环，同样的倾角，同样的距离。手记里写过的字都在。信号仍从云层下面传来，每 4.2 秒一次。',
    wavePath:
      'M 2 14 L 14 14 L 18 5 L 22 23 L 26 14 L 38 14 L 41 9 L 45 19 L 49 14 L 58 14 L 62 11 L 66 17 L 70 14 L 114 14 L 118 5 L 122 23 L 126 14 L 138 14 L 141 9 L 145 19 L 149 14 L 158 14 L 162 11 L 166 17 L 170 14 L 182 14',
  },
  abyss_origin: {
    id: 'abyss_origin',
    code: '07',
    title: '不可归类的深渊源头',
    tag: '坐标失效',
    body: '常规气压曲线在此处悄然断裂。深度、方向与重力参照不再服从人类仪表的刻度。它既不回应，也不驱逐——只是先于所有语言存在于此。',
    wavePath:
      'M 2 14 L 30 14 L 34 14 Q 60 14 70 14 T 92 14 T 114 14 L 182 14',
  },
};

const STYLE_ID = 'nf-logbook-styles';

const LOGBOOK_CSS = `
/* Text-free whisper-subtle bottom-right notebook bookmark trigger */
.nf-lb-tab-btn {
  position: fixed;
  right: 18px;
  bottom: 18px;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(196, 174, 138, 0.24);
  border-radius: 5px;
  background: rgba(6, 9, 13, 0.58);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.16;
  transition: opacity 0.3s ease, border-color 0.3s ease, background 0.3s ease, transform 0.26s ease;
  z-index: 30;
  outline: none;
}
.nf-lb-tab-btn:hover,
.nf-lb-tab-btn:focus-visible {
  opacity: 0.72;
  border-color: rgba(208, 182, 140, 0.56);
  background: rgba(12, 15, 19, 0.84);
}
.nf-lb-tab-btn.is-open,
.nf-lb-tab-btn.is-hidden {
  opacity: 0;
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
  background: #4fa876;
  box-shadow: 0 0 6px rgba(79, 168, 118, 0.85);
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

/* Soft dark cockpit backdrop dimmer (clicking outside closes book) */
.nf-book-backdrop {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px 44px 20px 24px;
  background: radial-gradient(ellipse at 50% 48%, rgba(12, 10, 8, 0.26) 0%, rgba(2, 4, 7, 0.52) 100%);
  z-index: 36;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.34s ease, visibility 0s linear 0.36s;
}
.nf-book-backdrop.is-open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 0.34s ease, visibility 0s linear 0s;
}

/* Centered open hardbound notebook container */
.nf-book-stage {
  position: relative;
  width: min(860px, 90vw);
  height: min(560px, 82vh);
  transform: translateY(18px) scale(0.968);
  transition: transform 0.42s cubic-bezier(0.22, 1, 0.36, 1);
  user-select: none;
}
.nf-book-backdrop.is-open .nf-book-stage {
  transform: translateY(0) scale(1);
}

/* Physical colored cloth / cardstock index tabs protruding from right cover edge */
.nf-book-tabs {
  position: absolute;
  top: 44px;
  right: -28px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 1;
}
.nf-book-idx-tab {
  position: relative;
  width: 34px;
  height: 70px;
  padding: 6px 4px 6px 9px;
  border: 1px solid rgba(25, 20, 15, 0.62);
  border-left: none;
  border-radius: 0 5px 5px 0;
  color: rgba(232, 224, 208, 0.82);
  font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STZhongsong", Georgia, "Microsoft YaHei UI", serif;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.14em;
  writing-mode: vertical-rl;
  text-orientation: upright;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 3px 4px 10px rgba(0, 0, 0, 0.56), inset 3px 0 6px rgba(0, 0, 0, 0.32);
  transition: transform 0.22s ease, filter 0.22s ease, color 0.22s ease;
  outline: none;
}
.nf-book-idx-tab:hover {
  transform: translateX(3px);
  filter: brightness(1.12);
  color: #f0e8d6;
}
.nf-book-idx-tab.is-active {
  transform: translateX(5px);
  filter: brightness(1.18);
  color: #f4ecdc;
  box-shadow: 4px 5px 12px rgba(0, 0, 0, 0.64), inset 2px 0 4px rgba(0, 0, 0, 0.22);
}
.nf-book-idx-tab[data-tab-tone="voyage"] {
  background: linear-gradient(90deg, #5d3827 0%, #7d4c36 32%, #6d412e 100%);
}
.nf-book-idx-tab[data-tab-tone="craft"] {
  background: linear-gradient(90deg, #2d4237 0%, #3f5c4d 32%, #354e41 100%);
}
.nf-book-idx-tab[data-tab-tone="jovian"] {
  background: linear-gradient(90deg, #2f3b4c 0%, #415168 32%, #374559 100%);
}
.nf-book-idx-tab[data-tab-tone="signals"] {
  background: linear-gradient(90deg, #5b4b2a 0%, #786339 32%, #675531 100%);
}
.nf-book-tab-dot {
  position: absolute;
  top: 6px;
  right: 5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #67d095;
  box-shadow: 0 0 5px rgba(103, 208, 149, 0.85);
  opacity: 0;
  transition: opacity 0.25s ease;
}
.nf-book-idx-tab.has-new .nf-book-tab-dot {
  opacity: 1;
}

/* Worn charcoal-linen / dark leather hard cover */
.nf-book-cover {
  position: relative;
  width: 100%;
  height: 100%;
  padding: 8px 9px 10px 9px;
  border-radius: 7px;
  background:
    radial-gradient(ellipse at 50% 0%, rgba(215, 185, 140, 0.08), transparent 62%),
    repeating-linear-gradient(45deg, rgba(255, 245, 225, 0.015) 0px, rgba(255, 245, 225, 0.015) 1px, transparent 1px, transparent 4px),
    repeating-linear-gradient(-45deg, rgba(0, 0, 0, 0.12) 0px, rgba(0, 0, 0, 0.12) 1px, transparent 1px, transparent 4px),
    linear-gradient(180deg, #25211d 0%, #1b1815 48%, #141210 100%);
  border: 1px solid rgba(118, 102, 82, 0.28);
  box-shadow:
    0 30px 76px rgba(0, 0, 0, 0.84),
    0 10px 24px rgba(0, 0, 0, 0.66),
    inset 0 1px 0 rgba(210, 190, 158, 0.14),
    inset 0 -2px 5px rgba(0, 0, 0, 0.7);
  display: flex;
  z-index: 2;
}

/* Subtle cloth headband peeks at spine top/bottom & burgundy ribbon bookmark */
.nf-book-cover::before,
.nf-book-cover::after {
  content: '';
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: 24px;
  height: 5px;
  background: linear-gradient(90deg, #161310 0%, #4b3d30 50%, #161310 100%);
  border-radius: 2px;
  pointer-events: none;
  z-index: 6;
}
.nf-book-cover::before {
  top: 2px;
}
.nf-book-cover::after {
  bottom: 2px;
}

.nf-book-ribbon {
  position: absolute;
  left: calc(50% + 2px);
  bottom: -20px;
  width: 11px;
  height: 26px;
  background: linear-gradient(90deg, #541d18 0%, #7d2f27 48%, #4d1914 100%);
  clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 76%, 0 100%);
  box-shadow: 0 6px 10px rgba(0, 0, 0, 0.55);
  pointer-events: none;
  z-index: 1;
}

/* Discreet hard-cover corner close button */
.nf-book-close-btn {
  position: absolute;
  top: -13px;
  right: -13px;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid rgba(164, 146, 120, 0.34);
  background: rgba(18, 16, 14, 0.92);
  color: rgba(208, 196, 174, 0.68);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 12;
  outline: none;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65);
  transition: color 0.2s ease, border-color 0.2s ease, background 0.2s ease;
}
.nf-book-close-btn:hover {
  color: #efe5d1;
  border-color: rgba(214, 190, 152, 0.65);
  background: rgba(30, 26, 22, 0.96);
}

/* Stacked layered paper fore-edges on left & right */
.nf-page-stack {
  height: 100%;
  flex-shrink: 0;
  transition: width 0.3s ease;
}
.nf-page-stack-left {
  width: 6px;
  border-radius: 2px 0 0 2px;
  background:
    linear-gradient(180deg, rgba(46, 38, 28, 0.32) 0%, transparent 9%, transparent 90%, rgba(36, 28, 20, 0.42) 100%),
    repeating-linear-gradient(90deg, #8b7e68 0px, #afa38b 1px, #7b6f5b 2px);
  box-shadow: inset 1px 0 2px rgba(0, 0, 0, 0.45);
}
.nf-page-stack-right {
  width: 8px;
  border-radius: 0 2px 2px 0;
  background:
    linear-gradient(180deg, rgba(46, 38, 28, 0.32) 0%, transparent 9%, transparent 90%, rgba(36, 28, 20, 0.42) 100%),
    repeating-linear-gradient(90deg, #7b6f5b 0px, #b0a38b 1px, #8c7f69 2px);
  box-shadow: inset -1px 0 2px rgba(0, 0, 0, 0.45);
}

/* Open two-page paper spread */
.nf-book-spread-wrap {
  position: relative;
  flex: 1;
  height: 100%;
  display: flex;
  overflow: hidden;
  border-radius: 2px;
  background: #a59880;
  box-shadow: inset 0 0 0 1px rgba(68, 58, 44, 0.42);
}

/* Paper fiber turbulence overlay + central stitched spine */
.nf-paper-grain-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  background-size: 256px 256px;
  opacity: 0.16;
  mix-blend-mode: multiply;
  z-index: 8;
}

.nf-book-spine-stitch {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  background: linear-gradient(
    180deg,
    rgba(32, 26, 20, 0.82) 0%,
    rgba(42, 34, 26, 0.56) 14%,
    rgba(42, 34, 26, 0.52) 86%,
    rgba(28, 22, 16, 0.85) 100%
  );
  pointer-events: none;
  z-index: 9;
}
.nf-book-spine-stitch::after {
  content: '';
  position: absolute;
  top: 12%;
  bottom: 12%;
  left: 0;
  width: 2px;
  background: repeating-linear-gradient(
    180deg,
    transparent 0px,
    transparent 34px,
    rgba(205, 190, 162, 0.42) 34px,
    rgba(205, 190, 162, 0.42) 48px,
    transparent 48px,
    transparent 88px
  );
}

/* Individual open spreads (only active spread shown) */
.nf-spread {
  display: none;
  width: 100%;
  height: 100%;
  grid-template-columns: 1fr 1fr;
}
.nf-spread.is-active {
  display: grid;
}
.nf-spread.anim-next {
  animation: nf-turn-next 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.nf-spread.anim-prev {
  animation: nf-turn-prev 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes nf-turn-next {
  from { opacity: 0.45; transform: translateX(8px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes nf-turn-prev {
  from { opacity: 0.45; transform: translateX(-8px); }
  to { opacity: 1; transform: translateX(0); }
}

/* Left & Right physical paper pages under dim warm cockpit lamp */
.nf-page {
  position: relative;
  height: 100%;
  padding: 20px 26px 32px 26px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: #1d1a16;
  font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STZhongsong", Georgia, "Microsoft YaHei UI", serif;
}
.nf-page-left {
  padding-right: 30px;
  background:
    radial-gradient(ellipse 96% 86% at 64% 38%, rgba(224, 214, 194, 0.36), transparent 72%),
    linear-gradient(180deg, rgba(64, 54, 40, 0.14) 0%, transparent 9%, transparent 89%, rgba(50, 42, 30, 0.18) 100%),
    linear-gradient(90deg, #b3a78e 0%, #c6baa3 5%, #cfc4ae 48%, #c3b7a0 83%, #9e917a 94%, #6f6350 98.4%, #4f4537 100%);
}
.nf-page-right {
  padding-left: 30px;
  background:
    radial-gradient(ellipse 96% 86% at 36% 38%, rgba(224, 214, 194, 0.36), transparent 72%),
    linear-gradient(180deg, rgba(64, 54, 40, 0.14) 0%, transparent 9%, transparent 89%, rgba(50, 42, 30, 0.18) 100%),
    linear-gradient(90deg, #4f4537 0%, #756956 1.8%, #a79a83 6.5%, #c6baa3 18%, #cfc4ae 54%, #c4b8a1 93%, #ada189 100%);
}

/* Faint lined prose paper vs faint engineering drafting grid paper */
.nf-page.is-ruled::before {
  content: '';
  position: absolute;
  inset: 44px 24px 36px 24px;
  background-image: repeating-linear-gradient(
    180deg,
    transparent 0px,
    transparent 23px,
    rgba(88, 78, 62, 0.12) 23px,
    rgba(88, 78, 62, 0.12) 24px
  );
  pointer-events: none;
}
.nf-page.is-grid::before {
  content: '';
  position: absolute;
  inset: 42px 22px 36px 22px;
  background-image:
    linear-gradient(rgba(78, 70, 58, 0.095) 1px, transparent 1px),
    linear-gradient(90deg, rgba(78, 70, 58, 0.095) 1px, transparent 1px);
  background-size: 16px 16px;
  pointer-events: none;
}

.nf-page-head {
  position: relative;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding-bottom: 6px;
  margin-bottom: 10px;
  border-bottom: 1px solid rgba(54, 46, 36, 0.28);
  flex-shrink: 0;
  z-index: 2;
}
.nf-page-kicker {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
  color: #362f26;
}
.nf-page-code {
  font-family: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9.5px;
  letter-spacing: 0.1em;
  color: #5b5245;
}

.nf-page-content {
  position: relative;
  flex: 1;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-behavior: smooth;
  padding-right: 3px;
  padding-bottom: 6px;
  z-index: 2;
  scrollbar-width: thin;
  scrollbar-color: rgba(82, 72, 58, 0.36) transparent;
}
.nf-page-content::-webkit-scrollbar {
  width: 3px;
}
.nf-page-content::-webkit-scrollbar-thumb {
  background: rgba(82, 72, 58, 0.34);
  border-radius: 2px;
}

/* Ink prose entries */
.nf-nb-entry {
  margin-bottom: 11px;
}
.nf-nb-entry:last-child {
  margin-bottom: 0;
}
.nf-nb-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 3px;
}
.nf-nb-heading {
  font-size: 12.8px;
  font-weight: 700;
  letter-spacing: 0.1em;
  color: #1a1713;
}
.nf-nb-date {
  font-family: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: #655b4d;
}
.nf-nb-date.is-radar {
  color: #245a3d;
  font-weight: 600;
}
.nf-nb-p {
  font-size: 12.4px;
  line-height: 1.82;
  color: #221e19;
  text-align: justify;
}

.nf-nb-margin-note {
  margin-top: 8px;
  padding: 5px 9px;
  border-left: 2px solid #883124;
  background: rgba(136, 49, 36, 0.065);
  font-size: 10.8px;
  line-height: 1.62;
  color: #6b261c;
}
.nf-nb-pencil-note {
  margin-top: 8px;
  font-size: 11px;
  line-height: 1.65;
  color: #4a443b;
}

/* Ink & graphite schematic frame */
.nf-sketch-frame {
  width: 100%;
  border: 1px solid rgba(58, 50, 40, 0.22);
  background: rgba(190, 178, 155, 0.18);
  padding: 5px;
  margin-bottom: 6px;
}
.nf-sketch-frame svg {
  width: 100%;
  height: auto;
  display: block;
}

/* Control field-notes list */
.nf-ctrl-list {
  display: flex;
  flex-direction: column;
  gap: 4.5px;
  margin-bottom: 8px;
}
.nf-ctrl-row {
  display: grid;
  grid-template-columns: 126px 1fr;
  gap: 8px;
  align-items: baseline;
  padding-bottom: 4px;
  border-bottom: 1px dashed rgba(68, 60, 48, 0.22);
}
.nf-ctrl-row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.nf-ctrl-key {
  font-family: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.2px;
  font-weight: 600;
  color: #1c1814;
  padding: 1px 6px;
  border: 1px solid rgba(52, 45, 36, 0.42);
  border-radius: 2px;
  background: rgba(255, 250, 238, 0.26);
  justify-self: start;
  line-height: 1.42;
  white-space: nowrap;
}
.nf-ctrl-desc {
  font-size: 11.2px;
  line-height: 1.45;
  color: #28231d;
}
.nf-ctrl-desc strong {
  color: #181410;
  font-weight: 700;
}
.nf-ctrl-desc .nf-ink-red {
  color: #883124;
  font-weight: 600;
}

.nf-ink-legend {
  padding: 6px 9px;
  border: 1px solid rgba(54, 46, 36, 0.24);
  background: rgba(176, 164, 142, 0.18);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nf-ink-legend-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10.8px;
  line-height: 1.42;
  color: #3a342c;
}
.nf-ink-sym {
  font-family: "Cascadia Mono", Consolas, monospace;
  font-size: 12px;
  font-weight: 700;
  width: 24px;
  text-align: center;
  flex-shrink: 0;
}

/* Live field telemetry stamp inside Jovian Notes right page */
.nf-live-card {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  margin-bottom: 12px;
  padding: 8px 9px;
  border: 1px solid rgba(54, 46, 36, 0.34);
  background: rgba(170, 158, 136, 0.22);
}
.nf-live-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nf-live-lbl {
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: #544c40;
}
.nf-live-val {
  font-family: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.6px;
  font-weight: 700;
  color: #1c1915;
  white-space: nowrap;
}
.nf-live-val.is-warn {
  color: #8e241b;
}
.nf-live-val.is-calm {
  color: #1f5e3e;
}
.nf-live-bar {
  margin-top: 3px;
  height: 4px;
  border: 1px solid rgba(52, 45, 36, 0.38);
  background: rgba(255, 250, 238, 0.18);
}
.nf-live-bar-fill {
  height: 100%;
  width: 0%;
  background: #245a3d;
  transition: width 0.18s linear, background-color 0.25s ease;
}

/* Oscillograph strip chart & intercept slots */
.nf-strip-chart {
  width: 100%;
  border: 1px solid rgba(54, 46, 36, 0.36);
  background:
    linear-gradient(rgba(136, 49, 36, 0.1) 1px, transparent 1px),
    linear-gradient(90deg, rgba(136, 49, 36, 0.09) 1px, transparent 1px),
    rgba(218, 208, 188, 0.42);
  background-size: 11px 11px;
  padding: 6px 6px 4px 6px;
  margin-bottom: 11px;
}
.nf-strip-chart svg {
  width: 100%;
  height: auto;
  display: block;
}

.nf-slot-card {
  padding: 9px 10px;
  margin-bottom: 10px;
  border: 1px solid rgba(56, 48, 38, 0.28);
  background: rgba(188, 176, 154, 0.16);
}
.nf-slot-card:last-child {
  margin-bottom: 0;
}
.nf-slot-card.is-blank {
  border-style: dashed;
  border-color: rgba(74, 66, 54, 0.3);
  background: transparent;
  min-height: 84px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
.nf-slot-blank-lines {
  height: 38px;
  background-image: repeating-linear-gradient(
    180deg,
    transparent 0px,
    transparent 12px,
    rgba(78, 70, 58, 0.16) 12px,
    rgba(78, 70, 58, 0.16) 13px
  );
  margin: 3px 0;
}
.nf-slot-blank-status {
  font-family: "Cascadia Mono", Consolas, monospace;
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: #6b6152;
  text-align: right;
}
.nf-slot-wave {
  width: 100%;
  height: 22px;
  display: block;
  margin: 4px 0 6px 0;
}

/* Outer bottom page numbers (centered cleanly away from corner page-turn buttons) */
.nf-page-foot {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 30px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 24px;
  pointer-events: none;
  z-index: 4;
}
.nf-page-num {
  font-family: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  letter-spacing: 0.16em;
  color: #554c3f;
}

.nf-page-turn-btn {
  position: absolute;
  bottom: 0;
  height: 34px;
  padding: 0 14px;
  border: none;
  background: transparent;
  color: #4d4539;
  font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STZhongsong", Georgia, "Microsoft YaHei UI", serif;
  font-size: 11px;
  letter-spacing: 0.1em;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 5px;
  z-index: 10;
  transition: color 0.2s ease, background 0.24s ease;
  outline: none;
}
.nf-page-turn-prev {
  left: 0;
  padding-left: 16px;
  background: linear-gradient(45deg, rgba(72, 62, 48, 0.15) 0%, rgba(72, 62, 48, 0.04) 42%, transparent 64%);
}
.nf-page-turn-prev:hover {
  color: #1a1612;
  background: linear-gradient(45deg, rgba(58, 48, 36, 0.3) 0%, rgba(196, 184, 160, 0.35) 36%, transparent 66%);
}
.nf-page-turn-next {
  right: 0;
  padding-right: 16px;
  background: linear-gradient(315deg, rgba(72, 62, 48, 0.15) 0%, rgba(72, 62, 48, 0.04) 42%, transparent 64%);
}
.nf-page-turn-next:hover {
  color: #1a1612;
  background: linear-gradient(315deg, rgba(58, 48, 36, 0.3) 0%, rgba(196, 184, 160, 0.35) 36%, transparent 66%);
}
.nf-page-turn-btn.is-disabled {
  display: none;
}

/* Restrained Hard-Sci-Fi Hull Implosion / Signal-Lost Recovery Overlay */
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
  border: 1px solid rgba(79, 168, 118, 0.36);
  border-radius: 3px;
  background: rgba(8, 14, 12, 0.78);
  color: rgba(188, 224, 200, 0.86);
  font-family: inherit;
  font-size: 12px;
  letter-spacing: 0.16em;
  cursor: pointer;
  outline: none;
  transition: border-color 0.24s ease, color 0.24s ease, background 0.24s ease;
}
.nf-imp-btn:hover {
  border-color: rgba(96, 198, 142, 0.78);
  color: #cef0db;
  background: rgba(79, 168, 118, 0.14);
}
.nf-imp-btn.is-secondary {
  border-color: rgba(154, 150, 142, 0.26);
  background: rgba(10, 12, 16, 0.76);
  color: rgba(188, 184, 176, 0.76);
}
.nf-imp-btn.is-secondary:hover {
  border-color: rgba(196, 190, 180, 0.56);
  color: rgba(230, 226, 218, 0.94);
  background: rgba(165, 160, 152, 0.1);
}
`;

/** Paper, a small piece that repeats: made once, since a live filter would hold up the first opening. */
function paperGrain(): string {
  const n = 256;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  const im = g.createImageData(n, n);
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const layers = [4, 2, 1].map((cell) => {
    const m = n / cell;
    const v = Float32Array.from({ length: m * m }, rand);
    return (x: number, y: number) => {
      const u = x / cell;
      const w = y / cell;
      const [i, j] = [Math.floor(u), Math.floor(w)];
      const [f, h] = [u - i, w - j];
      const at = (a: number, b: number) => v[((b + m) % m) * m + ((a + m) % m)];
      return (at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - h) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * h;
    };
  });
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const v = layers[0](x, y) * 0.4 + layers[1](x, y) * 0.33 + layers[2](x, y) * 0.27;
      const o = (y * n + x) * 4;
      im.data.set([255 * (0.32 * v + 0.25), 255 * (0.28 * v + 0.21), 255 * (0.22 * v + 0.16), 255 * Math.min(1, Math.max(0, (v - 0.25) * 0.9))], o);
    }
  }
  g.putImageData(im, 0, 0);
  return c.toDataURL();
}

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
 * Maps real planetary altitude (+250,000 km -> -60,000 km) onto the hand-drafted SVG Jovian cross-section Y axis [20..340].
 */
function altitudeToDiagramY(altKm: number): number {
  if (altKm >= 96) {
    // Exosphere & Rings: y 20..56
    const u = Math.log10(1 + Math.max(0, altKm - 96)) / Math.log10(250000);
    return 56 - clamp(u, 0, 1) * 36;
  }
  if (altKm >= 34) {
    // Ammonia Supercells: y 56..96
    return 56 + ((96 - altKm) / (96 - 34)) * 40;
  }
  if (altKm >= -28) {
    // NH4SH Chasm: y 96..136
    return 96 + ((34 - altKm) / (34 - -28)) * 40;
  }
  if (altKm >= -140) {
    // Deep Water-Ice Storms: y 136..182 (Galileo -65 km lands at ~151)
    return 136 + ((-28 - altKm) / (-28 - -140)) * 46;
  }
  if (altKm >= -12000) {
    // Supercritical H2 Ocean: y 182..234 (log depth)
    const u = Math.log(-altKm / 140) / Math.log(12000 / 140);
    return 182 + clamp(u, 0, 1) * 52;
  }
  if (altKm >= -48000) {
    // Liquid Metallic Hydrogen: y 234..296 (warning line -41,000 km lands at y ~= 284)
    const u = (-altKm - 12000) / (48000 - 12000);
    return 234 + clamp(u, 0, 1) * 62;
  }
  // Core Boundary & Critical Crush Zone: y 296..340 (-53,000 km lands at y ~= 314)
  const u = (-altKm - 48000) / 12000;
  return 296 + clamp(u, 0, 1) * 44;
}

export class PersonalLogbook {
  private styleEl: HTMLStyleElement;
  private tabBtn: HTMLButtonElement;
  private backdropEl: HTMLElement;
  private bookStageEl: HTMLElement;
  private leftStackEl: HTMLElement;
  private rightStackEl: HTMLElement;
  private prevTurnBtn: HTMLButtonElement;
  private nextTurnBtn: HTMLButtonElement;
  private idxButtons: Map<LogbookTab, HTMLButtonElement> = new Map();
  private spreadEls: Map<LogbookTab, HTMLElement> = new Map();
  private extraSignalsContainer: HTMLElement;

  // Live depth & telemetry elements (only updated while book is open & on Spread 3 · 巨星)
  private depthMarkerEl: SVGGElement;
  private depthLineEl: SVGLineElement;
  private depthRingEl: SVGCircleElement;
  private depthDotEl: SVGCircleElement;
  private altValEl: HTMLElement;
  private presValEl: HTMLElement;
  private shieldValEl: HTMLElement;
  private shieldBarEl: HTMLElement;

  // Implosion recovery overlay elements
  private impOverlayEl: HTMLElement;
  private impFlashEl: HTMLElement;
  private impCracksEl: SVGSVGElement;
  private impContentEl: HTMLElement;
  private impSafeBtn: HTMLButtonElement;
  private impOrbitBtn: HTMLButtonElement;

  private open = false;
  private activeTab: LogbookTab = 'voyage';
  private pageTurnSeq = 0;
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

    // 1. Text-free bottom-right notebook bookmark glyph (opacity 0.16 idle -> 0.72 hover)
    this.tabBtn = document.createElement('button');
    this.tabBtn.type = 'button';
    this.tabBtn.className = 'nf-lb-tab-btn';
    this.tabBtn.setAttribute('aria-label', '翻开航行手记');
    this.tabBtn.innerHTML = `
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M4.6 3.5H14.6C15.15 3.5 15.6 3.95 15.6 4.5V16.5H5.5C4.67 16.5 4 15.83 4 15V4.5C4 3.95 4.25 3.5 4.6 3.5Z" stroke="#c8b698" stroke-width="1.2"/>
        <line x1="7" y1="3.8" x2="7" y2="16.2" stroke="#c8b698" stroke-width="1" stroke-opacity="0.65"/>
        <line x1="9.2" y1="7.5" x2="13.2" y2="7.5" stroke="#c8b698" stroke-width="1" stroke-opacity="0.72"/>
        <line x1="9.2" y1="10.5" x2="12.5" y2="10.5" stroke="#4fa876" stroke-width="1" stroke-opacity="0.78"/>
      </svg>
      <span class="nf-lb-unread-dot" aria-hidden="true"></span>
    `;
    this.tabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggle();
    });

    // 2. Centered open physical hardbound expedition notebook
    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'nf-book-backdrop';
    this.backdropEl.setAttribute('aria-hidden', 'true');
    this.backdropEl.innerHTML = this.buildBookHtml();

    this.bookStageEl = this.backdropEl.querySelector('[data-nf-stage]') as HTMLElement;
    this.leftStackEl = this.backdropEl.querySelector('[data-nf-stack-l]') as HTMLElement;
    this.rightStackEl = this.backdropEl.querySelector('[data-nf-stack-r]') as HTMLElement;
    this.prevTurnBtn = this.backdropEl.querySelector('[data-nf-prev]') as HTMLButtonElement;
    this.nextTurnBtn = this.backdropEl.querySelector('[data-nf-next]') as HTMLButtonElement;
    this.extraSignalsContainer = this.backdropEl.querySelector('[data-nf-signals-extra]') as HTMLElement;

    this.depthMarkerEl = this.backdropEl.querySelector('#nf-depth-marker') as SVGGElement;
    this.depthLineEl = this.backdropEl.querySelector('#nf-depth-line') as SVGLineElement;
    this.depthRingEl = this.backdropEl.querySelector('#nf-depth-ring') as SVGCircleElement;
    this.depthDotEl = this.backdropEl.querySelector('#nf-depth-dot') as SVGCircleElement;
    this.altValEl = this.backdropEl.querySelector('[data-nf-alt]') as HTMLElement;
    this.presValEl = this.backdropEl.querySelector('[data-nf-pres]') as HTMLElement;
    this.shieldValEl = this.backdropEl.querySelector('[data-nf-shield]') as HTMLElement;
    this.shieldBarEl = this.backdropEl.querySelector('[data-nf-shield-bar]') as HTMLElement;

    for (const tab of SPREAD_ORDER) {
      const btn = this.backdropEl.querySelector(`[data-nf-tab="${tab}"]`) as HTMLButtonElement;
      const spread = this.backdropEl.querySelector(`[data-nf-spread="${tab}"]`) as HTMLElement;
      this.idxButtons.set(tab, btn);
      this.spreadEls.set(tab, spread);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectTab(tab);
      });
    }

    const closeBtn = this.backdropEl.querySelector('[data-nf-close]') as HTMLButtonElement;
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setOpen(false);
    });

    this.prevTurnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stepSpread(-1);
    });
    this.nextTurnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stepSpread(1);
    });

    // Clicking outside the physical book on the dark backdrop closes it cleanly.
    this.backdropEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.target === this.backdropEl) {
        this.setOpen(false);
      }
    });

    this.boundStopProp = (e: Event) => e.stopPropagation();
    this.bookStageEl.addEventListener('pointerdown', this.boundStopProp);
    this.bookStageEl.addEventListener('dblclick', this.boundStopProp);
    this.bookStageEl.addEventListener('wheel', this.boundStopProp);

    this.renderExtraSignals();
    this.syncTurnControls();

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
          <circle cx="24" cy="24" r="17" stroke="#4fa876" stroke-opacity="0.46" stroke-width="1.2" stroke-dasharray="9 5 3 6"/>
          <path d="M12 24 H18 L21 17 L25 31 L28 24 H36" stroke="#b84038" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
          <line x1="9" y1="39" x2="39" y2="9" stroke="#c8b698" stroke-opacity="0.28" stroke-width="1"/>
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

    this.boundKeyDown = (e: KeyboardEvent) => {
      if (this.implosionActive) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.code === 'Tab' || e.code === 'KeyL') && !e.repeat) {
        e.preventDefault();
        this.toggle();
      } else if (e.code === 'Escape' && this.open) {
        e.preventDefault();
        this.setOpen(false);
      } else if (this.open && (e.code === 'ArrowLeft' || e.code === 'KeyA') && !e.repeat) {
        e.preventDefault();
        this.stepSpread(-1);
      } else if (this.open && (e.code === 'ArrowRight' || e.code === 'KeyD') && !e.repeat) {
        e.preventDefault();
        this.stepSpread(1);
      }
    };
    window.addEventListener('keydown', this.boundKeyDown);

    document.body.appendChild(this.tabBtn);
    document.body.appendChild(this.backdropEl);
    document.body.appendChild(this.impOverlayEl);

    // Its type and paper are drawn once behind the black of the beginning, so that nothing stutters when it
    // is first opened.
    const { style } = this.backdropEl;
    Object.assign(style, { transition: 'none', visibility: 'visible', opacity: '0.004' });
    let frames = 4;
    const settle = () => {
      if (--frames > 0) requestAnimationFrame(settle);
      else Object.assign(style, { transition: '', visibility: '', opacity: '' });
    };
    requestAnimationFrame(settle);
  }

  toggle(): void {
    if (this.implosionActive) return;
    this.setOpen(!this.open);
  }

  setOpen(open: boolean): void {
    if (this.implosionActive && open) return;
    this.open = open;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.backdropEl.classList.toggle('is-open', open);
    this.backdropEl.setAttribute('aria-hidden', open ? 'false' : 'true');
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

  getPageTurnSeq(): number {
    return this.pageTurnSeq;
  }

  unlockEntry(id: string): void {
    const cleanId = id.trim();
    if (!cleanId || this.unlockedSet.has(cleanId)) return;
    // Prevent duplicate display for equivalent alias IDs.
    if (
      (cleanId === 'beacon_lin' && this.unlockedSet.has('beacon_lijun')) ||
      (cleanId === 'beacon_lijun' && this.unlockedSet.has('beacon_lin')) ||
      (cleanId === 'abyss_origin' && this.unlockedSet.has('abyss_source')) ||
      (cleanId === 'abyss_source' && this.unlockedSet.has('abyss_origin'))
    ) {
      this.unlockedSet.add(cleanId);
      return;
    }
    this.unlockedSet.add(cleanId);
    this.unlockedOrder.push(cleanId);
    this.renderExtraSignals();

    if (!this.open || this.activeTab !== 'signals') {
      this.hasUnreadSignal = true;
      this.tabBtn.classList.add('has-unread');
      this.idxButtons.get('signals')?.classList.add('has-new');
    }
  }

  update(telemetry: ShipTelemetry, onRebootSafe: () => void, onRebootOrbit: () => void): void {
    this.onRebootSafeCb = onRebootSafe;
    this.onRebootOrbitCb = onRebootOrbit;

    const p = telemetry.pressure;

    // 1. Handle hull implosion / signal-lost sequence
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
      if (t < 0.28) {
        const flashAmt = Math.pow(clamp(1.0 - t / 0.25, 0.0, 1.0), 1.65);
        const crackAmt = clamp(1.0 - t / 0.27, 0.0, 1.0);
        this.impFlashEl.style.opacity = flashAmt.toFixed(3);
        this.impCracksEl.style.opacity = crackAmt.toFixed(3);
      } else if (this.impFlashEl.style.opacity !== '0') {
        this.impFlashEl.style.opacity = '0';
        this.impCracksEl.style.opacity = '0';
      }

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

    // 2. Zero per-frame DOM work while closed or outside Spread 3 (Jovian Notes)
    if (!this.open || this.activeTab !== 'jovian') return;

    const distort = telemetry.instrumentDistortion ?? 0;
    const syncIntervalMs = distort > 0.55 ? 70 : 95;
    const nowMs = performance.now();
    if (nowMs - this.lastUiSyncMs < syncIntervalMs) return;
    this.lastUiSyncMs = nowMs;

    const isCalm = p.inCalmAnomalyPocket;
    const isWarn = p.warningLevel > 0.04;
    const baseY = altitudeToDiagramY(telemetry.altKm);
    let markerY = baseY;
    if (isCalm && distort > 0.72) {
      markerY = clamp(baseY + Math.sin(telemetry.time * 3.9) * 5.5, 20, 340);
    } else if (distort > 0.55) {
      markerY = clamp(baseY + Math.sin(telemetry.time * 27.3) * 8.5 * distort, 20, 340);
    }
    this.depthMarkerEl.setAttribute('transform', `translate(0 ${markerY.toFixed(1)})`);

    const pencilColor = isCalm ? '#1f5e3e' : isWarn || distort > 0.55 ? '#8e241b' : '#2f2922';
    this.depthLineEl.setAttribute('stroke', pencilColor);
    this.depthRingEl.setAttribute('stroke', pencilColor);
    this.depthDotEl.setAttribute('fill', pencilColor);

    if (isCalm) {
      this.altValEl.textContent = distort > 0.72 ? 'ERR // 失锁' : `${formatAltitude(telemetry.altKm)} ?`;
      this.altValEl.className = distort > 0.72 ? 'nf-live-val is-warn' : 'nf-live-val is-calm';
      this.presValEl.textContent = `${p.pressureBar.toFixed(1)} bar (异常静压)`;
      this.presValEl.className = 'nf-live-val is-calm';
      this.shieldValEl.textContent = '--- %';
      this.shieldValEl.className = 'nf-live-val is-calm';
      this.shieldBarEl.style.width = '4%';
      this.shieldBarEl.style.backgroundColor = '#1f5e3e';
      return;
    }

    if (distort > 0.55) {
      const glitchWave =
        Math.sin(telemetry.time * 11.3) * 0.5 +
        Math.sin(telemetry.time * 23.7 + 1.9) * 0.35 +
        Math.cos(telemetry.time * 37.1) * 0.25;
      const dropOut = distort > 0.82 || glitchWave > 0.65 - (distort - 0.55) * 1.45;
      if (dropOut) {
        this.altValEl.textContent = glitchWave > 0.2 ? 'ERR // ---' : 'ERR // 失锁';
        this.altValEl.className = 'nf-live-val is-warn';
        this.presValEl.textContent = '--- bar';
        this.presValEl.className = 'nf-live-val is-warn';
        this.shieldValEl.textContent = '--- %';
        this.shieldValEl.className = 'nf-live-val is-warn';
        this.shieldBarEl.style.width = '0%';
        return;
      }
      this.altValEl.textContent = `${formatAltitude(telemetry.altKm)} ?`;
      this.altValEl.className = 'nf-live-val is-warn';
      this.presValEl.textContent = formatPressure(p.pressureBar);
      this.presValEl.className = 'nf-live-val';
    } else {
      this.altValEl.textContent = formatAltitude(telemetry.altKm);
      this.altValEl.className = 'nf-live-val';
      this.presValEl.textContent = formatPressure(p.pressureBar);
      this.presValEl.className = 'nf-live-val';
    }

    const loadPct = Math.round(p.shieldLoad * 100);
    this.shieldValEl.textContent = `${loadPct}%`;
    this.shieldValEl.className = isWarn ? 'nf-live-val is-warn' : 'nf-live-val';
    this.shieldBarEl.style.width = `${Math.round(clamp((p.shieldLoad / 1.45) * 100, 0, 100))}%`;
    this.shieldBarEl.style.backgroundColor = isWarn
      ? '#8e241b'
      : p.shieldLoad > 0.72
        ? '#7c4c24'
        : '#245a3d';
  }

  dispose(): void {
    window.removeEventListener('keydown', this.boundKeyDown);
    this.bookStageEl.removeEventListener('pointerdown', this.boundStopProp);
    this.bookStageEl.removeEventListener('dblclick', this.boundStopProp);
    this.bookStageEl.removeEventListener('wheel', this.boundStopProp);
    this.tabBtn.remove();
    this.backdropEl.remove();
    this.impOverlayEl.remove();
    this.styleEl.remove();
  }

  private stepSpread(delta: number): void {
    const idx = SPREAD_ORDER.indexOf(this.activeTab);
    const nextIdx = clamp(idx + delta, 0, SPREAD_ORDER.length - 1);
    if (nextIdx === idx) return;
    this.selectTab(SPREAD_ORDER[nextIdx], delta > 0 ? 'next' : 'prev');
  }

  private selectTab(tab: LogbookTab, dir?: 'next' | 'prev'): void {
    if (tab === this.activeTab) return;
    const prevIdx = SPREAD_ORDER.indexOf(this.activeTab);
    const nextIdx = SPREAD_ORDER.indexOf(tab);
    const turnDir = dir ?? (nextIdx >= prevIdx ? 'next' : 'prev');

    if (this.open) {
      this.pageTurnSeq++;
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.activeTab = tab;
    for (const [k, btn] of this.idxButtons) {
      btn.classList.toggle('is-active', k === tab);
    }
    for (const [k, spread] of this.spreadEls) {
      spread.classList.remove('is-active', 'anim-next', 'anim-prev');
      if (k === tab) {
        spread.classList.add('is-active', turnDir === 'next' ? 'anim-next' : 'anim-prev');
      }
    }

    this.syncTurnControls();
    if (tab === 'signals') {
      this.clearUnreadFlag();
    }
    if (tab === 'jovian') {
      this.lastUiSyncMs = 0;
    }
  }

  private syncTurnControls(): void {
    const idx = SPREAD_ORDER.indexOf(this.activeTab);
    this.prevTurnBtn.classList.toggle('is-disabled', idx <= 0);
    this.nextTurnBtn.classList.toggle('is-disabled', idx >= SPREAD_ORDER.length - 1);

    // Subtle physical page-block thickness balance shifts as you flip deeper into the notebook.
    const leftWidths = ['4px', '6px', '7px', '9px'];
    const rightWidths = ['9px', '7px', '6px', '4px'];
    this.leftStackEl.style.width = leftWidths[idx] ?? '6px';
    this.rightStackEl.style.width = rightWidths[idx] ?? '6px';
  }

  private clearUnreadFlag(): void {
    if (!this.hasUnreadSignal) return;
    this.hasUnreadSignal = false;
    this.tabBtn.classList.remove('has-unread');
    this.idxButtons.get('signals')?.classList.remove('has-new');
  }

  private renderExtraSignals(): void {
    const extraIds = this.unlockedOrder.filter((id) => id !== 'sig_01');
    let maxCodeNum = 1;
    const unlockedHtml = extraIds
      .map((id, idx) => {
        const entry = KNOWN_INTERCEPTS[id] ?? {
          id,
          code: String(Math.max(idx + 2, maxCodeNum + 1)).padStart(2, '0'),
          title: `未归类截获信号 · ${id}`,
          tag: '新记录',
          body: '被动接收阵列捕获到一段无法匹配已知自然频谱的孤立调制脉冲，原始波形已并入航行缓存。',
          wavePath: 'M 2 14 L 46 14 L 50 7 L 54 20 L 58 14 L 124 14 L 128 9 L 132 18 L 136 14 L 182 14',
        };
        const parsed = Number.parseInt(entry.code, 10);
        if (Number.isFinite(parsed) && parsed > maxCodeNum) {
          maxCodeNum = parsed;
        }
        return `
          <div class="nf-slot-card">
            <div class="nf-nb-meta">
              <span class="nf-nb-heading">#${entry.code} · ${entry.title}</span>
              <span class="nf-nb-date is-radar">${entry.tag}</span>
            </div>
            <svg class="nf-slot-wave" viewBox="0 0 184 28" fill="none" aria-hidden="true">
              <line x1="0" y1="14" x2="184" y2="14" stroke="rgba(76,66,54,0.28)" stroke-width="0.7" stroke-dasharray="2 3"/>
              <path d="${entry.wavePath}" stroke="#245a3d" stroke-width="1.25" stroke-linejoin="round"/>
            </svg>
            <p class="nf-nb-p" style="font-size:11.6px;line-height:1.72;">${entry.body}</p>
          </div>
        `;
      })
      .join('');

    const hasOrigin =
      this.unlockedSet.has('abyss_source') || this.unlockedSet.has('abyss_origin');
    const totalBlankSlots = hasOrigin
      ? 0
      : extraIds.length === 0
        ? 3
        : extraIds.length < 3
          ? 3 - extraIds.length
          : 1;
    const baseSlotNum = Math.max(extraIds.length + 2, maxCodeNum + 1);
    const blankSlotsHtml = Array.from({ length: totalBlankSlots }, (_, i) => {
      const slotNum = String(baseSlotNum + i).padStart(2, '0');
      return `
        <div class="nf-slot-card is-blank">
          <div class="nf-nb-meta">
            <span class="nf-nb-heading" style="color:#5b5346;font-size:11.5px;">#${slotNum} · 待记录回波</span>
            <span class="nf-nb-date">FIELD SLOT</span>
          </div>
          <div class="nf-slot-blank-lines"></div>
          <div class="nf-slot-blank-status">被动长波监听中 · 等待深层截获</div>
        </div>
      `;
    }).join('');

    this.extraSignalsContainer.innerHTML = `${unlockedHtml}${blankSlotsHtml}`;
  }

  private buildBookHtml(): string {
    const entry01 = KNOWN_INTERCEPTS.sig_01;

    return `
      <div class="nf-book-stage" data-nf-stage>
        <!-- Physical protruding cloth/cardstock index tabs -->
        <div class="nf-book-tabs" role="tablist">
          <button type="button" class="nf-book-idx-tab is-active" data-nf-tab="voyage" data-tab-tone="voyage">航志</button>
          <button type="button" class="nf-book-idx-tab" data-nf-tab="craft" data-tab-tone="craft">操控</button>
          <button type="button" class="nf-book-idx-tab" data-nf-tab="jovian" data-tab-tone="jovian">巨星</button>
          <button type="button" class="nf-book-idx-tab" data-nf-tab="signals" data-tab-tone="signals">信号<span class="nf-book-tab-dot"></span></button>
        </div>

        <div class="nf-book-ribbon" aria-hidden="true"></div>

        <!-- Worn dark leather / charcoal-linen hard cover -->
        <div class="nf-book-cover">
          <button type="button" class="nf-book-close-btn" data-nf-close aria-label="合上手记">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <line x1="2.2" y1="2.2" x2="9.8" y2="9.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>
              <line x1="9.8" y1="2.2" x2="2.2" y2="9.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>
            </svg>
          </button>

          <div class="nf-page-stack nf-page-stack-left" data-nf-stack-l aria-hidden="true"></div>

          <div class="nf-book-spread-wrap">
            <div class="nf-paper-grain-overlay" style="background-image:url(${paperGrain()})" aria-hidden="true"></div>

            <div class="nf-book-spine-stitch" aria-hidden="true"></div>

            <!-- ================= SPREAD 1 · 航志 (Pages 01-02) ================= -->
            <div class="nf-spread is-active" data-nf-spread="voyage">
              <article class="nf-page nf-page-left is-ruled">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">航行手记 · 星系 A</span>
                  <span class="nf-page-code">OUTPOST A-III</span>
                </header>
                <div class="nf-page-content">
                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">一 · A-III 营地</span>
                      <span class="nf-nb-date">DAY 214</span>
                    </div>
                    <p class="nf-nb-p">探索队在星系 A 的第三颗类地行星刚立稳营地。所有人都在测绘浅海、矿脉与薄大气，没人急着去碰外轨那颗巨型气态行星。晴夜抬头时，它沉沉悬在星海一侧，暗得近乎吞光，只有云渊深处偶有大陆尺度的闪电无声跳动。</p>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">二 · 李君的最后航迹</span>
                      <span class="nf-nb-date">DAY 219</span>
                    </div>
                    <p class="nf-nb-p">三天前，李君独自调走了二号球形引力舱，只留下一组上层氨冰云带的折返坐标。按原计划，他只切入风暴顶层采集静电场样本，四小时内便会拉升返航。中继站等了十九个小时。最后一段回传里没有求救，只有三十秒沉重气流声，和一声不像雷鸣的低频闷响。</p>
                  </div>

                  <div class="nf-nb-margin-note">
                    ※ 二号舱最后信标坐标：氨冰云顶 +62 km 附近，随后回波失锁，未再拉升。
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 01 —</span>
                </footer>
              </article>

              <article class="nf-page nf-page-right is-ruled">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">深渊来信 · 启程</span>
                  <span class="nf-page-code">POD-03</span>
                </header>
                <div class="nf-page-content">
                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">三 · 深渊脉冲</span>
                      <span class="nf-nb-date">DAY 221</span>
                    </div>
                    <p class="nf-nb-p">营地搁置搜救后的第二个夜里，长波监听阵列截获了一道来自巨星夜面深处的周期脉冲。频谱既不像自然射电暴，也不属于我们的信标协议——可调制尾端偏偏挂着一段二号舱的短促应答尾音。站里倾向于将它记作电离层折射伪回波。</p>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">四 · 独自下潜</span>
                      <span class="nf-nb-date">出发前</span>
                    </div>
                    <p class="nf-nb-p">我复核了三号球舱的引力护壳与立体雷达，没有向主控台报备。一旦越过巨星外层稀薄大气，便没有任何拖曳、救援或兜底方案。如果那道信号只是仪器在寂静中制造的错觉，至少我要亲自看清它停在哪一片云海之下。</p>
                  </div>

                  <!-- Hand-sketched graphite margin doodle -->
                  <div style="margin-top:8px;">
                    <svg viewBox="0 0 320 96" fill="none" style="width:100%;height:auto;display:block;" aria-hidden="true">
                      <!-- Sketchy planet & tilted ring -->
                      <circle cx="232" cy="52" r="31" stroke="#3c352d" stroke-width="1.15" stroke-dasharray="1 0"/>
                      <path d="M214 27 C226 36 244 36 256 29" stroke="#5a5145" stroke-width="0.8"/>
                      <path d="M203 45 C222 53 246 53 262 45" stroke="#5a5145" stroke-width="0.9"/>
                      <path d="M204 61 C224 68 246 67 260 59" stroke="#5a5145" stroke-width="0.8"/>
                      <!-- Night-side graphite cross-hatching -->
                      <path d="M236 22 L254 40 M228 24 L260 56 M224 30 L258 64 M222 39 L253 70 M224 51 L246 73" stroke="#4a443b" stroke-opacity="0.34" stroke-width="0.7"/>
                      <ellipse cx="232" cy="52" rx="52" ry="11" transform="rotate(-17 232 52)" stroke="#4a443b" stroke-width="0.95" stroke-dasharray="4 2"/>
                      <!-- Approach trajectory from A-III -->
                      <circle cx="34" cy="30" r="3" fill="#4a443b"/>
                      <text x="16" y="47" fill="#4a443b" font-size="9.5" font-family="monospace">A-III</text>
                      <path d="M39 30 Q124 22 198 46 Q216 52 225 57" stroke="#2f2922" stroke-width="1" stroke-dasharray="4 3"/>
                      <path d="M189 39 L197 45 L188 47" stroke="#2f2922" stroke-width="1"/>
                      <!-- Deep rust-red pencil mark for Li Jun's signal -->
                      <circle cx="226" cy="58" r="5.5" stroke="#883124" stroke-width="1.1"/>
                      <line x1="223" y1="55" x2="229" y2="61" stroke="#883124" stroke-width="1"/>
                      <line x1="229" y1="55" x2="223" y2="61" stroke="#883124" stroke-width="1"/>
                      <line x1="158" y1="74" x2="219" y2="61" stroke="#883124" stroke-opacity="0.7" stroke-width="0.8"/>
                      <text x="58" y="79" fill="#7c2d22" font-size="10" font-family="serif">李君二号舱信号？(4.2s 脉冲)</text>
                    </svg>
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 02 —</span>
                </footer>
              </article>
            </div>

            <!-- ================= SPREAD 2 · 操控 (Pages 03-04) ================= -->
            <div class="nf-spread" data-nf-spread="craft">
              <article class="nf-page nf-page-left is-grid">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">三号球形引力舱 · 工程草图</span>
                  <span class="nf-page-code">6-DOF INERTIAL</span>
                </header>
                <div class="nf-page-content">
                  <div class="nf-sketch-frame">
                    <svg viewBox="0 0 330 340" fill="none" aria-hidden="true">
                      <!-- Part A: Pod Side Elevation -->
                      <text x="6" y="13" fill="#4a443b" font-size="9.5" font-family="monospace">FIG.1 — 球形玻璃泡舱体与 3D 雷达</text>
                      <circle cx="88" cy="86" r="52" stroke="#1d1a16" stroke-width="1.25"/>
                      <circle cx="88" cy="86" r="48.5" stroke="#4a443b" stroke-opacity="0.45" stroke-width="0.7" stroke-dasharray="4 3"/>
                      <!-- Faceted matte pedestal -->
                      <path d="M51 121 L63 116 L114 116 L125 121 L117 132 L59 132 Z" fill="rgba(45,40,34,0.16)" stroke="#1d1a16" stroke-width="1.1"/>
                      <!-- Recessed gravity core -->
                      <rect x="75" y="122" width="26" height="6" rx="1.5" fill="rgba(136,49,36,0.18)" stroke="#883124" stroke-width="0.9"/>
                      <!-- Pilot seat & outline -->
                      <path d="M72 115 L74 88 Q82 84 90 89 L94 115" stroke="#4a443b" stroke-width="1"/>
                      <circle cx="82" cy="75" r="6" stroke="#4a443b" stroke-width="1"/>
                      <!-- Radar-green 3D Planetary Map hovering above console -->
                      <circle cx="111" cy="83" r="13.5" stroke="#245a3d" stroke-width="1.15"/>
                      <ellipse cx="111" cy="83" rx="21" ry="5" transform="rotate(-17 111 83)" stroke="#245a3d" stroke-opacity="0.72" stroke-width="0.85"/>
                      <circle cx="107" cy="79" r="1.8" fill="#245a3d"/>
                      <line x1="107" y1="79" x2="115" y2="75" stroke="#245a3d" stroke-width="1"/>
                      <!-- Mechanical throttle lever -->
                      <line x1="107" y1="116" x2="116" y2="103" stroke="#1d1a16" stroke-width="1.35"/>
                      <rect x="113" y="99" width="6" height="4" stroke="#1d1a16" fill="#cfc4ae" stroke-width="1"/>

                      <!-- Callouts -->
                      <line x1="127" y1="73" x2="164" y2="48" stroke="#245a3d" stroke-width="0.85"/>
                      <text x="167" y="48" fill="#1f5337" font-size="10.2" font-weight="600" font-family="serif">3D 雷达绿立体星图</text>
                      <text x="167" y="61" fill="#4a443b" font-size="8.6" font-family="serif">点击放大 · 滚轮缩放 · 左下微缩定位球</text>

                      <line x1="119" y1="101" x2="164" y2="94" stroke="#4a443b" stroke-width="0.8"/>
                      <text x="167" y="94" fill="#1d1a16" font-size="10" font-family="serif">机械速度摇杆与底座</text>
                      <text x="167" y="106" fill="#4a443b" font-size="8.7" font-family="serif">支持鼠标上下拖拽推拉 · 滚花导轨</text>

                      <line x1="101" y1="126" x2="164" y2="132" stroke="#883124" stroke-width="0.8"/>
                      <text x="167" y="133" fill="#7c2d22" font-size="10" font-family="serif">底层引力核 / 承压护壳</text>
                      <text x="167" y="145" fill="#4a443b" font-size="8.7" font-family="serif">超压转暗红脉动 · 雷击可能断电</text>

                      <!-- Divider -->
                      <line x1="6" y1="164" x2="324" y2="164" stroke="#4a443b" stroke-opacity="0.32" stroke-width="0.8" stroke-dasharray="3 3"/>

                      <!-- Part B: Outer Wilds Newtonian Inertial Decoupling Diagram -->
                      <text x="6" y="182" fill="#4a443b" font-size="9.5" font-family="monospace">FIG.2 — 惯性解耦与地平翼标 (朝向 ≠ 惯性速度)</text>

                      <!-- Craft circle at center-left + subtle outer horizon bank wings -->
                      <circle cx="116" cy="256" r="19" stroke="#1d1a16" stroke-width="1.2"/>
                      <circle cx="116" cy="256" r="2.2" fill="#1d1a16"/>
                      <line x1="87" y1="259" x2="95" y2="258" stroke="#245a3d" stroke-width="1.2"/>
                      <line x1="137" y1="254" x2="145" y2="253" stroke="#245a3d" stroke-width="1.2"/>

                      <!-- Craft Heading vector (dashed graphite, angled up-right) -->
                      <line x1="129" y1="242" x2="184" y2="196" stroke="#1d1a16" stroke-width="1.2" stroke-dasharray="4 2.5"/>
                      <polygon points="187,193 177,196 183,202" fill="#1d1a16"/>
                      <text x="191" y="198" fill="#1d1a16" font-size="9.8" font-family="serif">船头朝向 (左键拖拽)</text>
                      <text x="191" y="210" fill="#4a443b" font-size="8.8" font-family="serif">仅转动舱体，不改航向</text>

                      <!-- Inertial Velocity vector (solid radar-green, pointing right-down) -->
                      <line x1="135" y1="260" x2="226" y2="277" stroke="#245a3d" stroke-width="1.5"/>
                      <polygon points="231,278 221,272 220,280" fill="#245a3d"/>

                      <!-- Prograde reticle ⊕ -->
                      <circle cx="246" cy="281" r="7.5" stroke="#245a3d" stroke-width="1.25"/>
                      <line x1="246" y1="271" x2="246" y2="291" stroke="#245a3d" stroke-width="1"/>
                      <line x1="236" y1="281" x2="256" y2="281" stroke="#245a3d" stroke-width="1"/>
                      <text x="180" y="303" fill="#1f5337" font-size="9.6" font-weight="600" font-family="serif">惯性速度矢量 · 顺行 ⊕</text>

                      <!-- Retrograde reticle ⊗ & X braking -->
                      <line x1="97" y1="252" x2="54" y2="244" stroke="#883124" stroke-width="1.15" stroke-dasharray="2.5 2"/>
                      <polygon points="49,243 58,248 59,241" fill="#883124"/>
                      <circle cx="35" cy="240" r="7.5" stroke="#245a3d" stroke-width="1.15"/>
                      <line x1="29.5" y1="234.5" x2="40.5" y2="245.5" stroke="#245a3d" stroke-width="1.1"/>
                      <line x1="40.5" y1="234.5" x2="29.5" y2="245.5" stroke="#245a3d" stroke-width="1.1"/>
                      <text x="12" y="266" fill="#7c2d22" font-size="9.2" font-family="serif">逆行 ⊗ / X 惯性制动</text>
                      <text x="12" y="278" fill="#4a443b" font-size="8.6" font-family="serif">匹配行星相对速度悬停</text>

                      <!-- Angle arc between heading and velocity -->
                      <path d="M148 232 A 44 44 0 0 1 157 264" stroke="#4a443b" stroke-width="0.9" stroke-dasharray="2 2"/>
                      <text x="12" y="328" fill="#4a443b" font-size="9.1" font-family="serif">※ F 键一键对齐巨星地平线回平姿态，不改变船头指向与惯性航向。</text>
                    </svg>
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 03 —</span>
                </footer>
              </article>

              <article class="nf-page nf-page-right is-grid">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">驾驶与星图速记</span>
                  <span class="nf-page-code">PILOT GUIDE</span>
                </header>
                <div class="nf-page-content">
                  <div class="nf-ctrl-list">
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">左键拖拽</span>
                      <span class="nf-ctrl-desc">转动飞行器 3D 朝向（无万向锁，<strong>不改变</strong>当前惯性航向）</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">右键 / Alt+左键</span>
                      <span class="nf-ctrl-desc">360° 舱内自由环视（松手停驻，双击或 <strong>R</strong> 平滑回正）</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">WASD · 升降键</span>
                      <span class="nf-ctrl-desc">六自由度引力推进（<strong>Space</strong> 上升 / <strong>Shift</strong> 下潜）</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">Q/E · 中键 · F</span>
                      <span class="nf-ctrl-desc">自由滚转调整舱体姿态；<strong>F 键一键对齐行星地平线</strong>（不改船头指向与速度）</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">X · 右侧推杆</span>
                      <span class="nf-ctrl-desc"><strong>X 惯性制动</strong>至相对行星悬停；<strong>鼠标拖拽右侧实体推杆</strong>或滚轮调速</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">G 键</span>
                      <span class="nf-ctrl-desc">切换自动导航（<strong>W/S</strong> 调速，手动操控即自然接管）</span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">点击 3D 星图</span>
                      <span class="nf-ctrl-desc">放大后拖拽旋转、滚轮缩放；云层内左下同步显示<strong>全局七万公里行星微缩定位球</strong></span>
                    </div>
                    <div class="nf-ctrl-row">
                      <span class="nf-ctrl-key">Tab/L · M</span>
                      <span class="nf-ctrl-desc">翻开/合上手记（<strong>A/D</strong> 或 <strong>←/→</strong> 翻页）；<strong>M</strong> 静音切换</span>
                    </div>
                  </div>

                  <div class="nf-ink-legend">
                    <div class="nf-ink-legend-row">
                      <span class="nf-ink-sym" style="color:#245a3d;">⊕ ⊗</span>
                      <span>顺/逆行矢量准星；外缘地平线翼标 <strong>— —</strong> 指示相对巨星横滚角</span>
                    </div>
                    <div class="nf-ink-legend-row">
                      <span class="nf-ink-sym" style="color:#245a3d;">✦→</span>
                      <span>雷达绿微小标点：自身实时位置与速度箭头（含左下全局微缩球）</span>
                    </div>
                    <div class="nf-ink-legend-row">
                      <span class="nf-ink-sym" style="color:#883124;">◌ !</span>
                      <span>暗红壳层脉动与玻璃裂纹：超压警报区，继续下潜将导致内爆</span>
                    </div>
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 04 —</span>
                </footer>
              </article>
            </div>

            <!-- ================= SPREAD 3 · 巨星 (Pages 05-06) ================= -->
            <div class="nf-spread" data-nf-spread="jovian">
              <article class="nf-page nf-page-left is-grid">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">巨型气态行星 · 理论剖面</span>
                  <span class="nf-page-code">R = 70,000 KM</span>
                </header>
                <div class="nf-page-content">
                  <div class="nf-sketch-frame" style="margin-bottom:0;">
                    <svg viewBox="0 0 330 358" fill="none" aria-hidden="true">
                      <defs>
                        <linearGradient id="nf-ink-col" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stop-color="rgba(56,64,74,0.12)"/>
                          <stop offset="18%" stop-color="rgba(96,86,70,0.18)"/>
                          <stop offset="35%" stop-color="rgba(122,82,56,0.24)"/>
                          <stop offset="52%" stop-color="rgba(54,78,104,0.24)"/>
                          <stop offset="72%" stop-color="rgba(64,62,84,0.28)"/>
                          <stop offset="88%" stop-color="rgba(126,56,46,0.30)"/>
                          <stop offset="100%" stop-color="rgba(148,42,32,0.42)"/>
                        </linearGradient>
                        <pattern id="nf-ink-crush" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
                          <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(136,49,36,0.48)" stroke-width="1.15"/>
                        </pattern>
                      </defs>

                      <!-- Radial depth column -->
                      <rect x="20" y="20" width="68" height="320" fill="url(#nf-ink-col)" stroke="#2b251e" stroke-width="1.1"/>

                      <!-- Layer boundaries -->
                      <line x1="20" y1="56" x2="88" y2="56" stroke="#3a332a" stroke-width="0.85"/>
                      <line x1="20" y1="96" x2="88" y2="96" stroke="#3a332a" stroke-width="0.85"/>
                      <line x1="20" y1="136" x2="88" y2="136" stroke="#3a332a" stroke-width="0.85"/>
                      <line x1="20" y1="182" x2="88" y2="182" stroke="#3a332a" stroke-width="0.9"/>
                      <line x1="20" y1="234" x2="88" y2="234" stroke="#3a332a" stroke-width="0.95"/>
                      <line x1="20" y1="296" x2="88" y2="296" stroke="#7c2d22" stroke-width="1"/>

                      <!-- Galileo 22.7 bar mark at -65 km (~y=151) -->
                      <line x1="20" y1="151" x2="88" y2="151" stroke="#4a443b" stroke-width="0.8" stroke-dasharray="2 2"/>

                      <!-- Shield warning boundary -41,000 km / 1.8 Mbar (~y=284) -->
                      <line x1="14" y1="284" x2="322" y2="284" stroke="#883124" stroke-width="1" stroke-dasharray="3.5 2"/>

                      <!-- Critical crush band < -53,000 km (y=314..340) -->
                      <rect x="20" y="314" width="68" height="26" fill="url(#nf-ink-crush)"/>
                      <line x1="20" y1="314" x2="88" y2="314" stroke="#883124" stroke-width="1.15"/>

                      <!-- Ink layer annotations -->
                      <text x="98" y="40" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">外逸层与星环</text>
                      <text x="322" y="40" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">&gt;+96km · &lt;0.3b</text>

                      <text x="98" y="79" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">氨冰超级风暴带</text>
                      <text x="322" y="79" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">+34km · 0.3–2.2b</text>

                      <text x="98" y="119" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">硫氢化铵云峡</text>
                      <text x="322" y="119" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">-28km · 2.2–8.5b</text>

                      <text x="98" y="154" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">深层水冰雷暴层</text>
                      <text x="322" y="154" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">-140km · 65bar</text>
                      <text x="98" y="168" fill="#5a5042" font-size="8.6" font-family="serif">↑ 常规探测器极限 ~22.7 bar (-65km)</text>

                      <text x="98" y="211" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">超临界流体氢深海</text>
                      <text x="322" y="211" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">-12k km · 0.45Mb</text>

                      <text x="98" y="262" fill="#1d1a16" font-size="10.2" font-weight="600" font-family="serif">液态金属氢过渡带</text>
                      <text x="322" y="262" text-anchor="end" fill="#524a3e" font-size="8.8" font-family="monospace">-48k km · 2.4Mb</text>
                      <text x="98" y="279" fill="#883124" font-size="8.8" font-weight="600" font-family="serif">护壳警报线 -41,000 km · 1.8 Mbar</text>

                      <text x="98" y="309" fill="#7c2d22" font-size="10.2" font-weight="600" font-family="serif">行星内核外缘</text>
                      <text x="322" y="309" text-anchor="end" fill="#883124" font-size="8.8" font-family="monospace">&gt; 2.4 Mbar</text>
                      <text x="98" y="331" fill="#883124" font-size="9" font-weight="600" font-family="serif">临界摧毁带 (&lt; -53,000 km · 内爆)</text>

                      <!-- Live pencil-circle altitude marker (updated only while open on Spread 3) -->
                      <g id="nf-depth-marker" transform="translate(0 24)">
                        <line id="nf-depth-line" x1="10" y1="0" x2="92" y2="0" stroke="#2f2922" stroke-width="1" stroke-dasharray="2 1.5"/>
                        <circle id="nf-depth-ring" cx="54" cy="0" r="6.8" stroke="#2f2922" stroke-width="1.25" stroke-dasharray="18 3"/>
                        <circle id="nf-depth-dot" cx="54" cy="0" r="2.2" fill="#2f2922"/>
                      </g>
                    </svg>
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 05 —</span>
                </footer>
              </article>

              <article class="nf-page nf-page-right is-ruled">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">承压记录与护壳极限</span>
                  <span class="nf-page-code">PRESSURE NOTES</span>
                </header>
                <div class="nf-page-content">
                  <!-- Live subtle telemetry stamp visible ONLY inside open notebook page -->
                  <div class="nf-live-card">
                    <div class="nf-live-cell">
                      <span class="nf-live-lbl">当前高度/深度</span>
                      <span class="nf-live-val" data-nf-alt>+230,600 km</span>
                    </div>
                    <div class="nf-live-cell">
                      <span class="nf-live-lbl">推算环境气压</span>
                      <span class="nf-live-val" data-nf-pres>0 bar</span>
                    </div>
                    <div class="nf-live-cell">
                      <span class="nf-live-lbl">引力护壳负载</span>
                      <span class="nf-live-val" data-nf-shield>0%</span>
                      <div class="nf-live-bar"><div class="nf-live-bar-fill" data-nf-shield-bar></div></div>
                    </div>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">常规探测极限 · 22.7 bar</span>
                      <span class="nf-nb-date">GALILEO REF</span>
                    </div>
                    <p class="nf-nb-p">行星无固态地表。参照旧太阳系伽利略号大气探测器实测，常规耐压壳仅在水冰风暴带上部（约 -65 km、22.7 bar）便会因高温高压熔毁失联。</p>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">主动引力护壳 · 1.8 Mbar 上限</span>
                      <span class="nf-nb-date">SHIELD SPEC</span>
                    </div>
                    <p class="nf-nb-p">三号球舱凭借底层引力核心在玻璃外围维持封闭斥压场，可一路穿越超临界流体氢深海，在液态金属氢过渡带内安全运行至约 -41,000 km（1.8 Mbar）。</p>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">警报区与临界摧毁</span>
                      <span class="nf-nb-date" style="color:#883124;">&lt; -53,000 KM</span>
                    </div>
                    <p class="nf-nb-p">越过警报线后，球壳将持续承受形变并伴随结构低沉吱嘎与边缘微裂纹；强行突破 -53,000 km 临界深度，引力护壳将在数秒内崩解内爆。</p>
                  </div>

                  <div class="nf-nb-margin-note">
                    手记批注：若深渊实测气压违背常规静水曲线骤然归零，切勿盲信读数——那是仪器已失去参照的征兆。
                  </div>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 06 —</span>
                </footer>
              </article>
            </div>

            <!-- ================= SPREAD 4 · 信号 (Pages 07-08) ================= -->
            <div class="nf-spread" data-nf-spread="signals">
              <article class="nf-page nf-page-left is-ruled">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">长波截获 · 波形拓写</span>
                  <span class="nf-page-code">INTERCEPT #01</span>
                </header>
                <div class="nf-page-content">
                  <!-- Hand-traced oscillograph strip chart -->
                  <div class="nf-strip-chart">
                    <svg viewBox="0 0 280 78" fill="none" aria-hidden="true">
                      <line x1="2" y1="22" x2="278" y2="22" stroke="rgba(45,40,34,0.34)" stroke-width="0.7" stroke-dasharray="2 2"/>
                      <path d="${entry01.wavePath}" stroke="#1d1a16" stroke-width="1.35" stroke-linejoin="round"/>
                      <!-- Period & tail annotations in graphite / rust-red pencil -->
                      <line x1="31" y1="45" x2="159" y2="45" stroke="#245a3d" stroke-width="0.85"/>
                      <line x1="31" y1="41" x2="31" y2="49" stroke="#245a3d" stroke-width="0.85"/>
                      <line x1="159" y1="41" x2="159" y2="49" stroke="#245a3d" stroke-width="0.85"/>
                      <text x="95" y="56" text-anchor="middle" fill="#1f5337" font-size="9" font-family="monospace">T = 4.20 s (恒定相位)</text>

                      <!-- Circled Pod-02 response tail -->
                      <ellipse cx="85" cy="22" rx="11" ry="8" stroke="#883124" stroke-width="1" stroke-dasharray="3 1.5"/>
                      <line x1="94" y1="28" x2="148" y2="67" stroke="#883124" stroke-opacity="0.75" stroke-width="0.8"/>
                      <text x="152" y="71" fill="#7c2d22" font-size="9.2" font-family="serif">← 李君二号舱应答尾音</text>
                    </svg>
                  </div>

                  <div class="nf-nb-entry">
                    <div class="nf-nb-meta">
                      <span class="nf-nb-heading">#${entry01.code} · ${entry01.title}</span>
                      <span class="nf-nb-date is-radar">${entry01.tag}</span>
                    </div>
                    <p class="nf-nb-p">${entry01.body}</p>
                  </div>

                  <p class="nf-nb-pencil-note">
                    自动导航航线与 3D 立体雷达标靶已锚定该信号方位。接近至上层氨冰风暴峡谷深处后，预计可截获更清晰的短程黑匣子或中继残段。
                  </p>
                </div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 07 —</span>
                </footer>
              </article>

              <article class="nf-page nf-page-right is-ruled">
                <header class="nf-page-head">
                  <span class="nf-page-kicker">后续截获记录栏</span>
                  <span class="nf-page-code">PASSIVE LOG</span>
                </header>
                <div class="nf-page-content" data-nf-signals-extra></div>
                <footer class="nf-page-foot">
                  <span class="nf-page-num">— 08 —</span>
                </footer>
              </article>
            </div>

            <!-- Tactile outer bottom page-turn corners -->
            <button type="button" class="nf-page-turn-btn nf-page-turn-prev" data-nf-prev>← 上一页</button>
            <button type="button" class="nf-page-turn-btn nf-page-turn-next" data-nf-next>下一页 →</button>
          </div>

          <div class="nf-page-stack nf-page-stack-right" data-nf-stack-r aria-hidden="true"></div>
        </div>
      </div>
    `;
  }
}
