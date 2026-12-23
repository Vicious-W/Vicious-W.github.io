# 开发者手册（有剧透，M. A 不必看）

先读 `GEMINI.md`（和 M. A 定下的设计）和 `PROGRESS.md`（现状）。这里是代码怎么分工、怎么检查、哪些事踩过坑。

## 没有写给 M. A 的设计

- **源头是一个出口**（`src/world/gate.ts`）。它的球面里看到的是旅程起点的真实星空，每帧现画。自动导航只停在 29 公里外；自己飞进去，会从起点那片星空出来，朝向和速度都连续。60 公里以外它一直悄悄转向来者（`facing`），所以不管从哪个方向进去，里面看到的、出来面对的都是巨行星。起点背后其实一直有另一个出口，开头几秒回头能看见。
- 每穿过一次，`director.turns` 加一：前方多出一盏总在更低处的琥珀色灯；李君的空球舱旁边多一只绿灯的空球舱（最多三只）；手记多出「同一片星空」「另一只球舱」。
- **每次来都不同**（`director.expect()`、`src/world/weather.ts`）。第一次（手记空白、没穿过源头）：天气是照着航线定好的那一种，光球、大气里的东西、三角、雷击都会来，只是早几秒晚几秒。以后每一次（关掉网页再打开，或穿过源头）：
  - 云换一种：只挪动造云的噪声（`chart.weather`），峡谷、风眼、竖井还在原处，云壁全是另外的。14 种都一一看过，停靠的地方通透；`?sky=1` 到 `?sky=14`。
  - 光球约四分之一的时候已经等在中继旁边，四分之一不来，其余随时来；大气里的东西、三角约三分之一不来。
  - 雷击约三分之二会来。穿过源头之后再也不来：约三分之二在 500–2600 公里深处无声地断一次电，其余一次也不断。
  - 带 `hold=1` 时全部固定，好比较；`?turns=N` 用第 N 种天气。`hold=play` 只停住时钟，其余和真的玩一样（`tools/player` 用它）。
- 调试：`?event=pod&turns=2`。

- 光环近处是几十米厚的冰块场，能停在里面：`?site=-74330.1085,-83842.8751,44063.2189&over=50400&head=60&tilt=-35`。
- 两极各有一圈气旋：`?site=0.25,0.25,0.93&over=14000&tilt=-60`。

汇报时不要说破，让 M. A 自己发现。

## 代码地图

| 位置 | 内容 |
| --- | --- |
| `src/main.ts` | 网址参数、每帧顺序：`simulate`（飞行→导演→闪电→压力→裂纹、电晕）→ `present`（画、问云、声音、手记）；`window.__NF` 给工具用 |
| `src/world/chart.ts` | 云的平面图只在极点附近有效，所以人飞到哪里就把整个空间转到极点（新的极点取在将要落下去的地方）；`place()`/`where()` 在行星坐标和当前坐标之间换算；`shift` 是云的花纹平面上的位置，换图时接着用，所以周围的云不变、各地的云都不同。换图时画面、闪电、旁边的东西都跟着转（各处的 `turnMap`），人看不出来；飞回下潜点时云会不一样，那道缝由 `seam()` 藏起来。昼夜的主光也在这里 |
| `src/world/nearby.ts` | 身边有什么（中继、球舱、雪茄），离它们的外壳多远：慢下来、停住、碰到、照亮都靠它 |
| `src/world/cloudField.ts` | 云的形状：离云边的距离场（峡谷、空洞、云柱、竖井、气旋） |
| `src/render/atmospherePass.ts` | 云的体积、光照体积、步进（近处的云里还有稀薄处和空腔，`hollows`）、时间重建、读回探针 |
| `src/render/cloudTops.ts` | 飞船周围 8000 公里的云顶高度图（和体积云同一个云场）：远处和低轨道的云由它给步进用 |
| `src/render/skyPass.ts`、`src/world/planetPaint.ts` | 星空、光环（远看）、从外面看的巨行星；两极的气旋圈 |
| `src/world/rings.ts`、`src/render/ringPass.ts` | 光环的疏密、近处的冰块；飞船接近时自动慢下来 |
| `src/render/abyssPass.ts` | 云层以下的氢；花纹大小跟着速度变 |
| `src/render/entityPass.ts`、`gateSky.ts` | 异常体、空球舱、源头 |
| `src/world/explorationDirector.ts` | 什么时候发生什么 |
| `src/world/weather.ts`、`src/world/memory.ts` | 每次来换一种的天气；关掉网页也留着的手记、找到的地方、穿过几次、上次的天气 |
| `src/world/lightningSystem.ts`、`src/render/boltPass.ts` | 闪电从探针确认过的云里起落；通道一次长成、直接交给显卡，先有先驱再有回击 |
| `src/world/corona.ts`、`cracks.ts`、`src/render/coronaPass.ts`、`cracksPass.ts`、`glassWeatherPass.ts` | 玻璃上的电晕、裂纹、水 |
| `src/render/cockpitPass.ts`、`holoGlobePass.ts`、`mapRelief.ts` | 座舱、立体星图、星图放大后的真实云海地形 |
| `src/render/compositePass.ts` | 合成、泛光、调色；玻璃碎裂的一瞬（`breaking`） |
| `src/audio/` | `craftSound.ts` 音频线程上的持续声音；`forge.ts` 后台合成的单个声音；`soundEngine.ts` 决定何时、从哪边响 |

`craftSound.ts` 和 `forge.ts` 的主函数会把自己的源码交给别的线程运行，里面不能引用外面的任何东西。

## 检查工具（先 `npm run dev`；输出在 `captures/`，不提交）

| 命令 | 用途 |
| --- | --- |
| `node tools/hand.mjs serve --query="layer=storm"`（放后台），再 `node tools/hand.mjs "turn 300 -80 1; hold KeyW 3; wait 5" --every=1` | **亲手玩**：真实的键鼠，两次动作之间时间停住，可以看图再决定下一步。大多数问题只有这样才看得到 |
| `node tools/fly.mjs 名字 "event=beacon" "wait 5; hold KeyD 3"` | 按写好的动作飞一段，列出真实的速度、离身边东西多远、自动导航去哪；几个可以同时跑 |
| `node tools/look.mjs captures/x.jpg "名字" "__NF.visit([0,1,0],800,20,-28)" ...` | 用一行代码摆好一个场面，拍下来拼成一张；`window.__dev` 里有飞船、画面、导演、闪电、手记（只在开发服务器里有） |
| `node tools/player/host.mjs --folder=空文件夹`（放后台） | **请一个不知情的 agent 试玩**：给它一个文件夹（说明、按键工具、封起来的操作表），它只能按键、动鼠标、看画面；真实状态记在 `captures/player/log.txt`，它说的「第几步」都能对上。第一次的反馈在 `docs/playtest-1.md` |
| `node tools/chaos.mjs --seconds=48` | 几个地方同时乱按乱拖，报告异常，留一张总览图 |
| `node tools/ground.mjs --over=8000,3000,900,300 --sites=dive,red,day,polar` | 从不同高度看行星各处 |
| `node tools/journey.mjs` | 整段旅程连续播放、每帧都画，每隔几秒一张，附事件时间表（约两分钟，放后台） |
| `node tools/tour.mjs --query="layer=abyss" --from=0 --to=60 --every=4` | 某一段，多个浏览器并行 |
| `node tools/views.mjs 名字 "at=x,高度,z&head=度&tilt=度" ... --extra=""` | 任意位置的静止画面 |
| `node tools/play.mjs --query="event=blackout" --at=1.6,1.7` | 固定步长到某个时刻 |
| `node tools/bench.mjs "layer=storm"` / `node tools/pace.mjs "layer=storm"` | 每帧耗时（无窗口）/ 在笔记本屏上开窗实测（会弹出窗口） |
| `node tools/hitches.mjs` | 整段旅程逐帧计时，列出突然变慢的帧（几分钟，放后台） |
| `node tools/flashes.mjs "layer=abyss" --seconds=40` | 整个画面每秒闪几次、多亮；一秒超过三四次就伤眼睛 |
| `node tools/listen.mjs 名字 "layer=storm"` | 录音、频谱图、各频段响度 |
| `node tools/forge.mjs thunder:2:1 crack:0.8` / `node tools/craft.mjs 名字 "air=.8,rough=.5"` | 单独试一个声音 |
| `node tools/steps.mjs`、`lab.mjs` | 步进次数热图、噪声和云形的实验页 |

`NF_URL=http://127.0.0.1:5181/` 可以让所有工具改看另一个服务器（比如 `vite preview` 的正式构建）。

## 踩过的坑

- 行星的弧度：离极点 r 公里处地面低 r²/140000 公里，高度 = y **加** 这个数。正负号写反时，远处的云会低两倍，地平线变成硬边，从高空下来先看见一圈圈描边，每次换图云都整个换掉；极点附近却一点看不出来。
- 斜着看一张面时，边缘的坡度要用正弦还是正切要想清楚；从陡处看，两者差得很远（光环从下面看会整个消失）。
- 细花纹跟着粗花纹弯折时，弯折的梯度不能超过细花纹自己的频率，否则花纹会被拉成一片一片带直边的玻璃；放大后要用三次样条取样，显卡自带的线性插值会露出方格。
- 竖直的墙从侧面看就是门和井，云洞要上宽下窄、歪着长。
- 只在屏幕里取样的折射（源头周围弯曲的光），取到屏幕外的地方要淡掉，不能夹在边上，否则满是直线。
- 时间重建里不能把「历史减去历史的模糊」加回去：每帧放大一点高频，几帧后长出花纹。闪电变亮时只加「两帧原始画面之差」。
- 行星表面的闪电按三维格子取随机数；下潜点正好在极点，格子边界会恰好和地面重合，那里就永远不亮。取格要错开半格。
- 自动导航接近目标时，跟随物（光球）要先随飞船平移再收拢间距，否则永远落后一大截。
- 声音的共振器要按 `sin(频率)` 归一，不然低频会大上几十分贝。
- 可见窗口必须在最前面，否则 Chrome 把动画限到每秒一两帧。
- 自动导航走得漂亮不等于好玩：离开航线的地方（行星别处、光环、两极、手动接近中继）都要亲手去一遍。
- 顶点落在眼睛后面时要整段剔除，不能只挪走一个顶点，否则三角形会横穿画面。
- 环光是很宽的灯：夜面的云不能有硬浮雕，否则像树皮、像岩石。
- 深处的速度和行星半径是同一个量级，直线飞几秒，「下」就换了方向。手动飞行时云层以下要让速度和船身跟着当地的竖直方向一起转（`flightController.hang`）；太空里不能这样，星星会跟着转。
- 厚云里光是均匀的，只改浓淡看不出任何东西，要让光也跟着变（`inner`）；闪电也要落在同一团云里（`within`），否则照不进来。
- 自动导航在深处每秒一两千公里，途经点的判定半径要跟着深度放大，否则会冲过头再掉头。
- `?t=秒` 用大步长预演航线，限速靠 `speedKmS`，所以每步都要更新它。
- 长步子穿过晴空时，光要按整段来算（`flashLight` 的 `stride`），只在起点取一次会出现弧形接缝。
- 着色器第一次真正用来画的时候还会再停几百毫秒，所以第二帧（还是黑屏）把所有东西各画一个像素（`rehearse`、`everyone`）。云的体积从 1100 公里高度起每帧填一点。
- 着色器在启动时一起提交编译（`early`/`startPrograms`），新增着色器记得登记，否则首次启动会慢几秒。
