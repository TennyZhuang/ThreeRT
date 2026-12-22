# Three.js 混合渲染实测

本页保留 r187 的原始测试数据。[Meshlet 接入](#threejs-r188-的-meshlet)使用 r188。

[星潮鲸](../webgpu/sample/astral-tide.ts) 是一个只导入 `three/webgpu`、`three/tsl` 和官方扩展的应用。主相机交给 Three，倒影通过 wgpu 31 硬件光线查询读取场景，最后由同一套后处理合成。按 F6 可以原位切换光栅和混合画面。鲸身用顶点波和线框，鱼群用多材质实例，星芒用片元裁剪和自定义混合。海面没有反射平面或预制倒影。

[流光蝶与运动画质实测](HYBRID-MOTION.zh-CN.md) 记录逐顶点运动、材质变化、三组场景改前改后的帧间误差和蒙皮开销。

## 本地运行

在已安装仓库依赖和原生编译工具的 Windows 开发机上，从仓库根目录运行。

```powershell
node cli/threert.ts build webgpu/sample/astral-tide.ts --renderer hybrid --out out/astral --quality medium --render-scale 1 --reflection-samples 4 --ray-sampling sobol --reflection-mode hardware --denoiser temporal --effects world
out/astral/threert-hybrid.exe --window --size 1280x720
```

按 1 至 3 切换远景、近景和低机位，左右方向键调整视角，空格触发发光脉冲，P 暂停，R 复位。F7 改变光线分辨率，F8 切换反射策略，F9 切换采样。没有可用的硬件查询时保留 Three 光栅画面。验收时要核对日志中的 `hardware ray queries: true` 和应用的 `"active":true`。

固定帧适合检查遮挡和倒影。两条命令运行同一个包，应用按帧号驱动动画。采用真实时间或随机输入的游戏需要自己的确定性回放。

```powershell
out/astral/threert-hybrid.exe --mode raster --size 1600x900 --frames 53 --shot out/astral/raster.png
out/astral/threert-hybrid.exe --mode hybrid --size 1600x900 --frames 53 --quality high --ray-scale 1 --render-scale 1 --reflection-samples 6 --shot out/astral/hybrid.png
```

## 画面对照

本地验收对照了 9 组同帧原图，并从连续 480 帧的星潮鲸视频中抽看 8 帧，包括相邻亮度变化最大的一对。两种模式用相同输入和同一帧号分别截图。星潮鲸的远岸灯点和日环会映入水面，细线与波纹交叠处仍有噪点。雨街已有平面反射，比较时要同时看车身、路缘和原有倒影。霓虹赛道截图在应用外把动画时钟固定为 60 Hz。

另对 8 段应用回放自动分析 3,126 帧。没有出现主视图回退、仅光栅或高风险绘制。此结果包含近似绘制和独立界面合成，不能保证所有材质和像素都一致。材质目录和参数反例单独统计。

- [覆盖与混合](../webgpu/sample/material-compat-test.ts) 在相机背后放置网格。单样本、粗糙度 0.025 的反射改用中心方向并修正开放边缘后，7 条水平线均连续。普通混合和自定义混合往返切换后复用已编译的管线，画面与初始图逐像素一致。
- [体积遮挡](../webgpu/sample/vfx-volume-test.ts) 让挡板与观察方向平行，只切换投影开关。雾体左部测点的蓝通道由 196 降到 7，右部保持 161，旁边的自发光球保持原色。另有正面挡板检查射线提前终止。
- [动态顶点](../webgpu/sample/vertex-stack-test.ts) 用 Three 的 CPU 顶点访问方法独立计算参考图。对比相对实例形变叠加顶点程序，以及多材质共享顶点却采用不同顶点程序的情况。

## 材质与特效

[材质目录](../webgpu/tests/entries/material-catalog.ts) 覆盖 29 种 r187 WebGPU 具体材质。开启 `--effects world` 后，去掉参考地面，15 种在该配置下没有诊断，14 种有近似，0 种被标为高风险。14 种包含默认 Toon 两种、Shadow 两种、线和点及精灵九种、体积一种。测试只代表构造出的参数组合。`ShaderMaterial`、`RawShaderMaterial`、`MeshDepthMaterial`、`MeshDistanceMaterial` 没有按这 29 种正常相机材质验收。

[参数测试](../webgpu/tests/entries/material-parameters.ts) 刻意加入反例。含地面 33 次绘制，21 次无提示，9 次近似，3 次高风险。两个反例在二次命中需要屏幕 UV，一个改写相机深度。它们在原相机可以有结果，离屏反射没有唯一对应的屏幕像素。需要给出世界空间表达，或将相关部分留在主视图。可用 `--analyze-frames 48` 查看每次绘制的原因。

| 项目 | 已验证的行为 | 仍有限制 |
| --- | --- | --- |
| 投影与遮罩 | 隐式 `materialReference` 绑定源材质。遮罩、投影颜色和投影位置独立求值 | 使用 r187 渲染器实例的内部投影接口，升级 Three 需要复测 |
| 覆盖与混合 | 线框按边距判定，`alphaHash` 估算物体空间足迹，`alphaToCoverage` 按射线覆盖近似。支持可写成常量加权背景的 RGB 加、减、反减 | MSAA 样本位置、独立目标 Alpha、Min/Max 方程和任意屏幕排序无法照搬。自定义世界特效需要标记或 `--effects world` |
| 命中着色 | Normal 按视线编码法线，Shadow 按灯可见度输出遮罩。`outputNode` 可对 `output` 做光照后处理。支持内联及带布局的 TSL `Discard` | 原生 WGSL 辅助函数中的片元专属指令会使依赖该函数的槽降级。矩形灯按投影立体角估算，与主视图 LTC 可有差异 |
| 动态顶点 | `positionGeometry` 读取原始位置，`positionLocal` 读取形变和实例放置后的输入。多材质组可以有不同位置和投影程序 | 标准蒙皮和 morph 由 GPU 计算，非标准数据可能走 CPU。展开变形实例会消耗与副本数和顶点数成比例的显存。任意裁剪空间程序不能重建唯一的世界三角形 |
| 实例 morph | `setMorphAt` 支持单个或多个实例、绝对或相对位置及可选法线和 RGB/RGBA 目标。设置 `morphTexture.needsUpdate` 后上传权重，静止时复用 | 需要可读的标准权重纹理及对应位置目标。绝对目标的光栅适配会缓存相对差值 |
| 体积和透明 | 按路径顺序切分至多八个体积，在重叠区合并消光与源项。体积可用点光、聚光遮挡和自发光 | 采样段最多 64 步，维持球或箱边界近似。多次散射、焦散和任意体积着色器超出范围 |

光追几何来自 Three 可读取的三角形和绘制组。应用自行提交的任意间接绘制仍会报告 `indirect-draw`。

### Three.js r188 的 Meshlet

`HybridRenderer` 默认沿用标准绘制。要启用 Meshlet，在 `await renderer.init()` 前设置 `renderer.drawingPipeline = new MeshletDrawingPipeline()` 即可。Three.js 会逐步准备几何。需要首帧完成准备时，可在场景加载后调用 `await renderer.compileAsync(scene, camera)`。

颜色与辅助绘制共用一次分簇选择和剔除结果。显式 `THREE.LOD` 使用主相机选中的层级，光追结构在视锥剔除前收集几何，保留屏幕外的遮挡和反射。蒙皮、自定义遮罩以及在颜色或透明度计算中调用 `Discard()` 的物体单独走普通绘制。

应用请求名为 `velocity` 的 MRT 输出时，刚体运动历史按相机、源物体和实例下标匹配，跨批次重排与普通绘制切换保留。应用自行设置绘制回调或使用未知绘制管线时，当前视图暂停光追。单独销毁混合通道会释放其私有批次，应用仍可继续使用原来的绘制管线。

自动简化只改变光栅表面。光追仍使用该物体的原始三角形。有多个简化层级时，每个着色采样点可能需要一次短射线查询，用实例标识和正反面限制起点修正，范围为一个输入像素。通常要额外保存一个 R32F 通道。极薄表面、材质组接缝以及掠射角仍需按场景检查。对照原始几何时，把 Three.js 的 `lodThreshold` 和 `coarseScreenRadius` 都设为零，即可省去专用的实例标识通道。只关闭前者时，小物体仍可能按屏幕半径使用最粗层级。

## 路径预算

| API | 构建和运行参数 | 范围 | low / medium / high / ultra |
| --- | --- | --- | --- |
| `reflectionBounces` | `--bounces` | 1 至 4 | 1 / 1 / 1 / 2 |
| `maxTransparentLayers` | `--transparent-layers` | 1 至 16 | 4 / 4 / 8 / 12 |
| `maxTransmissionCrossings` | `--transmission-crossings` | 1 至 16 | 4 / 4 / 8 / 8 |

透明薄片和玻璃界面各计一次，独立于镜面段数。预算耗尽后跳过对应类型，继续找不透明背景。透过能量很小时提前结束。光源遮挡、贴花和漫反射有自己的限制。`compileAsync` 可以准备查询、粒子和形变管线。查询缓存保留当前组合和三个最近组合，预编译仍有资源上传和新组合的首次成本。

[受控测试](../webgpu/sample/path-budget-test.ts) 在相机背后各布置六层红色薄片、六个玻璃界面。641 × 401，单样本，初始反射光线固定为 257,041 条。

| 薄片上限 | 玻璃上限 | 实际路径查询 |
| ---: | ---: | ---: |
| 1 | 2 | 581,941 |
| 6 | 2 | 1,123,441 |
| 1 | 6 | 1,015,141 |
| 6 | 6 | 1,556,641 |
| 12 | 12 | 1,556,641 |

用 `reflectionCounters: true` 和 `await pass.readReflectionCounters()` 诊断。`hardwareQueries` 只计首段硬件查询，`pathQueries` 包含后续镜面段、透明层、玻璃和色散追加路径。`transparentLayers`、`transmissionCrossings`、`reflectedSegments`、`spectralRays` 和 `attenuatedStops` 可定位增长来源。计数有原子操作和回读开销，计时时关闭。

## 实机耗时

Windows x64，RTX 5070 Laptop，Vulkan，1280 × 720，balanced，主画面比例 1，光线 640 × 360，硬件查询，Sobol，反射 4 样本，世界特效。星潮鲸使用时域降噪，冰火沿用上版基准的关闭降噪配置。每种模式两轮、次序相反，每轮跳过 35 帧取 100 帧。整帧是离屏等待 GPU 完成的正常运行时间。CPU 埋点和 GPU 时间戳另跑，列之间不能相加。

| 应用和模式 | 整帧 P50 / P95 ms | GPU P50 ms | 查询通道 ms | 场景整理 ms | 批量调用 ms / 占帧 | 其中读取数组 ms | 光追记录字节 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 星潮鲸光栅 | 1.34 / 1.70 | 0.34 | — | — | 0.079 / 5.08% | 0.034 | 0 |
| 星潮鲸混合 | 5.92 / 7.86 | 2.47 | 0.84 | 0.73 | 0.158 / 2.60% | 0.069 | 23,684 |
| 冰火光栅 | 2.18 / 2.59 | 0.60 | — | — | 0.128 / 5.45% | 0.049 | 0 |
| 冰火混合 | 17.71 / 19.86 | 11.62 | 9.97 | 0.99 | 0.326 / 1.81% | 0.143 | 7,316 |

批量调用是 JS 到宿主接收命令、缓冲和光追数据的耗时估计，包含数组读取，不能据此推算 PCIe 带宽。星潮鲸和冰火的光追记录接收耗时中位数分别为 0.0040 和 0.0035 ms。场景整理另计。

为比较改动的开销，用相同的宿主和运行库交替运行三个冰火包。每项运行四轮，每轮预热 40 帧再取 120 帧，正序和倒序各两轮。计时与上表独立。

| 冰火应用包 | 整帧 P50 / P95 ms | GPU P50 ms | 查询通道 P50 ms |
| --- | ---: | ---: | ---: |
| 上版 | 17.91 / 21.72 | 11.66 | 9.93 |
| 体积与材质扩展后 | 19.11 / 22.23 | 12.56 | 10.84 |
| 再按需启用自定义混合 | 18.35 / 22.53 | 11.88 | 9.99 |

单体积无需处理其他体积的边界，纯发光体积省去无效的光照查询。对没有自定义混合的场景，编译时让相关分支恒为假。相对上版，最终整帧中位数增加约 0.44 ms，P95 增加约 0.81 ms。不能用单个场景推算所有游戏的开销，机器负载和运行频率也会影响数据。

[时域测试](../webgpu/sample/history-motion-test.ts) 让镜外半透明条纹跳变，以 32 样本图为参考，去掉四周 20 像素。每像素取红、蓝通道绝对误差的较大值后平均。Sobol 跳变帧从 18.76 降到 8.43，静态帧间差异仍为 0.95。自适应采样从 17.29 降到 9.28，静态帧间差异从 1.29 略升至 1.32。移动的反射内容仍可能有噪声。

复测时对自己的应用目录运行以下命令。冷启动、硬件计数和窗口呈现需要单独测量。

```powershell
node tools/profile-hybrid-cpu.ts --app out/astral --size 1280x720 --warmup 35 --frames 100 --require-rt
node tools/profile-hybrid.ts --app out/astral --size 1280x720 --warmup 35 --frames 100 --require-rt
node tools/build.ts --renderer hybrid
node tools/check-hybrid.ts --out out/hybrid --require-rt --window --dx12
```

更多细节见[接入与预热](HYBRID-API.zh-CN.md)、[材质与几何](HYBRID-MATERIALS.zh-CN.md)、[世界特效](HYBRID-VFX.zh-CN.md)和[采样成本](HYBRID-SAMPLING.zh-CN.md)。
