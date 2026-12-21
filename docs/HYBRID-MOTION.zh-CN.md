# 运动画质、动态材质与几何

[流光蝶](../webgpu/sample/prism-wing.ts) 用 Three.js r187 的 `SkinnedMesh` 驱动四片翅膀。两个形变目标同时改变外形、顶点颜色和透明度，湖面也有形变。相机移动时，水面倒影来自硬件反射。场景只从 `three/webgpu`、`three/tsl` 和 Three 官方扩展导入，未修改 Three 源码。

![流光蝶在水面上的倒影。720p 平衡档原生程序第 12 帧。](images/hybrid-prism-wing.png)

## 本地运行

在已有构建依赖的 Windows x64 开发机上，从仓库根目录执行。`--out` 可指向其他目录。

```powershell
node tools/build.ts --renderer hybrid --entry webgpu/sample/prism-wing.ts --out out/prism-wing --quality medium --render-scale 1 --reflection-samples 4 --ray-sampling sobol --denoiser temporal --reflection-mode hardware --effects world --bounces 1
.\out\prism-wing\threert-hybrid.exe
```

按 F6 对比纯光栅和混合画面，P 暂停，空格点亮翅膀，左右键移动视角，R 复位。F7 切换射线分辨率，F8 切换反射方式，F9 切换采样方式。程序按帧推进。镜头静止后，可观察上一姿态的位移是否还在挪动倒影。缺少硬件光线查询时自动回退到光栅。

## 哪些历史能继续用

[运动表](../packages/three/src/hybrid-temporal.ts)按对象、实例和材质组保存上次的变换与身份。预绘制输出世界法线和运动表索引。时域滤波把当前可见点投到前一帧，检查身份、法线、深度、平面距离和视口。被遮挡后重新出现的像素重新开始积累。切换场景、相机、渲染目标或尺寸会重置视图。使用同一相机瞬移时，游戏也可显式调用 `resetHistory()`。

| 输入发生的变化 | 历史帧处理 |
| --- | --- |
| 刚体移动或刚停止 | 用前后两帧的物体变换重投影。停止后的第一帧清除上次运动，保持身份 |
| 骨骼、形变、位移贴图或可翻译的 `positionNode` 发生变化 | GPU 在覆盖位置前保存旧位置与新位置的差值。插值到表面，先补局部变形，再应用上一帧的刚体变换。停下时禁用上次的位移 |
| 重建几何、替换源数据、跳过一帧或缺少可用位移 | 保守地拒绝该对象的旧身份。首次加入动态网格时，已有物体的历史可以继续积累 |
| 颜色、自发光、顶点颜色、法线、贴图和 UV 变换有变化 | 请求颜色复用或自适应采样时检查外观。重新验证材质组，实例颜色或颜色形变权重只使对应实例失效。不会为一次普通颜色修改重建几何 |
| 雾或局部体积存在 | 禁用旧主视图颜色，其后的第一帧也不复用有介质的颜色。由硬件路径查询 |
| 镜头切换、渲染出错 | 重置视图。预编译不推进历史 |

[镜面历史](../packages/three/src/hybrid-history.ts)还会根据表面曲率、反射距离、法线与相机运动估算虚像位置。通过验证后对邻近的历史样本插值，避免缓慢横移时总取整到同一侧。只从同一接收面、法线和距离相近的邻居读值。极光滑的镜面从命中变为未命中时丢弃旧轮廓。对高速变化的信号降低旧样本权重。

[颜色历史](../packages/three/src/hybrid-reconstruction.ts)和时域降噪各有用途。默认 `hardware` 的反射仍逐帧追踪，可以开时域降噪。`screen-first` 和 `hit-reuse` 才尝试读取上次视图的线性颜色。可保留自带深度纹理的 RGBA16F 目标，也支持多附件里唯一名为 `output` 的已解析线性 RGBA16F 输出。缺少安全的源时回到硬件查询。`reflectionHistoryReason` 及其他诊断字段见[接口说明](HYBRID-API.zh-CN.md#运动历史与动态几何)。

## 姿态怎么传给 GPU

1. [姿态输入](../packages/three/src/hybrid-pose.ts)把静态位置、法线、关节索引、权重和形变目标留在 GPU。常规四权重骨骼每次姿态变化只写绑定矩阵、骨骼矩阵和形变权重。计算时直接读取本帧骨骼的世界矩阵，画外物体也能及时更新。骨骼世界矩阵仍需由应用或 Three 正常更新。
2. [顶点计算](../packages/three/src/hybrid-deform.ts)依次组合形变、蒙皮、位移与可转换的顶点程序。`positionGeometry` 保留原始输入，`positionLocal` 读取当前形状。位置输出供加速结构使用，法线、切线、顶点色及覆盖数据供光线命中和遮挡使用。光栅仍遵循 Three 的材质与顶点语义。
3. [实例权重](../packages/three/src/hybrid-instance-vertices.ts)支持 `InstancedMesh.setMorphAt`、相对和绝对位置目标，以及对应的法线和 RGB/RGBA 目标。批量修改后按 Three 用法设置 `mesh.morphTexture.needsUpdate = true`。[渲染器内部视图](../packages/three/src/hybrid-morph-view.ts)处理单实例和绝对目标，保留原对象、回调身份、原始权重与几何。实例的基础颜色先受 `instanceColor` 调制，再参与形变。可以从多实例缩到一份再增加。绝对目标会缓存与基础属性的差值。修改基础位置、法线或颜色后，按 Three 的约定设置对应属性的 `needsUpdate`，渲染器会重算差值。
4. 形变输入不变时复用已有结果。在 Vulkan 上，固定拓扑的标准蒙皮、Morph 或通过范围检查的 `positionNode` 只改顶点时可以[就地更新底层加速结构](HYBRID-REFIT.zh-CN.md)（BLAS）。索引、几何分段或不透明标志改变时重建。只移动一个完整角色时可以复用 BLAS。动态顶点和自定义阴影采样位置可以同时写入预绘制的不同附件。

### 主要开销与边界

- 需要追踪顶点运动时，额外位置差值为每个展开后的顶点 12 字节，预绘制还需一个每像素 8 字节的 RGBA16F 附件。1080p 下该附件约 15.8 MiB。没有这类接收面时不分配它。缓冲大小不足时优先保留姿态，改用保守的历史拒绝。
- 可读的标准属性和相同数量的位置目标是当前形变路径的前提。实例需要标准的单通道浮点权重纹理。自定义骨骼变换或无法放进存储缓冲的普通网格可能使用 [CPU 准备路径](../packages/three/src/hybrid-geometry.ts)。纯 GPU 间接绘制、任意裁剪空间 `vertexNode`、不可读数据和非标准实例布局仍可能被诊断为缺失。形变目标首次使用后按 Three 的约定保持不变，替换目标时创建新几何。
- 位移表示主视图可见表面的运动。反射中的物体还会独立运动，尤其是镜外物体、多层透明、快速粒子和突变照明，无法仅凭可见表面的速度求出所有二次命中的轨迹。高光和细边缘仍可能闪烁或拖尾。复杂时间驱动 TSL 也未必能通过材质版本发现变化。
- 标准姿态的计算量和内存用量随顶点数与实例副本数增加。大量不同姿态仍要分别变形。`deformationUploadBytes` 不包含 Three 自己的主画面上传、运动表、光追材质表或 GPU 内部写入。

## 实测结果

Windows x64，RTX 5070 Laptop GPU，Vulkan 硬件光线查询，wgpu 31。该机的 DX12 后端报告硬件查询不可用，自动回退与显式光栅第 12 帧的 PNG 完全一致。前后两组使用同一份原生 release 宿主，基线是本轮改动前的本地渲染器包。真实场景的应用、相机和动画一致。以下帧时来自独立无窗口进程，`--fps 1000`，不录图，不开分析器，不含显示器呈现和首次编译。每种配置运行两轮，每轮预热 32 帧并取随后 96 帧。比较改前、改后时交换执行顺序。所有结果仅代表这台机器和这些镜头。

### 运动质量

使用 1280 × 720 主画面、640 × 360 射线网格、4 个反射样本、一次反射、硬件查询、Sobol 和时域降噪。使用改动前的渲染器生成固定参考序列，采用 1280 × 720 全分辨率射线网格、32 个样本、关闭降噪。三组按相同帧号取文件 `00010.png` 到 `00029.png`，另读 `00009.png` 作为前一帧。

直接读取原始 PNG 的码值。记测试图与参考图的 RGB 差为 `E(t)`。单帧误差为 `max(abs(E(t)))`，帧间变化误差为 `max(abs(E(t) - E(t-1)))`，最大值取 RGB 三通道，再对取样区和帧取平均。这样，静止画面漏掉的真实运动也计入误差。参考本身有噪声，数值受模糊、采样和运动的共同影响。

| 场景 | 全屏单帧误差 | 全屏帧间变化误差 | 帧间降幅 | 画面下部帧间变化误差 |
| --- | ---: | ---: | ---: | ---: |
| [星潮鲸](../webgpu/sample/astral-tide.ts) | 5.986 → 5.579 | 3.085 → 2.518 | 18.4% | 4.817 → 4.083 |
| [夜航 04](../webgpu/sample/nightline.ts) | 7.223 → 6.792 | 5.344 → 4.806 | 10.1% | 8.574 → 7.563 |
| [冰火与闪电](../webgpu/sample/frostfire.ts) | 4.727 → 4.607 | 3.658 → 3.543 | 3.2% | 7.476 → 7.188 |

最后一列按高度的 58%、48%、60% 向下取整后开始取样，左右和底部留 5 像素。这些区域含有倒影和其他物体。全屏和局部的结果都可以用[序列对照工具](../tools/compare-hybrid-motion.ts)从原图复算。

| 同一画质配置 | P50 帧时，毫秒 | P95 帧时，毫秒 | 批量数据直接读取中位数，毫秒 |
| --- | ---: | ---: | ---: |
| 星潮鲸 | 7.897 → 8.155 | 9.434 → 9.511 | 0.100 → 0.100 |
| 夜航 04 | 14.917 → 15.268 | 18.953 → 19.932 | 0.228 → 0.224 |
| 冰火与闪电 | 26.275 → 26.680 | 28.668 → 28.550 | 0.196 → 0.205 |

反射历史有额外采样与校验，三个镜头中位帧时增加 0.258 到 0.405 毫秒。数据读取列由独立分析器进程测得，只含原生侧读取批量数据的时间。打包、JS 场景整理、原生提交、GPU 上传与执行另算。

### 流光蝶

| 配置 | 反射网格与样本 | P50 毫秒 | P95 毫秒 |
| --- | --- | ---: | ---: |
| 1080p 纯光栅 | 关闭 | 1.935 | 2.564 |
| 720p 混合平衡档 | 640 × 360，4 样本 | 6.687 | 8.087 |
| 1080p 混合质量档 | 1920 × 1080，8 样本 | 13.253 | 15.040 |

这组早期录像使用全量构建。典型动画帧有 72,709 个变形顶点，变形输入写入 2,080 字节，重建 5 个 BLAS。当前版本会将 `blasBuilds` 细分为 `blasRefits` 和 `blasRebuilds`，详见[新测量](HYBRID-REFIT.zh-CN.md)。所有光追几何共 181,372 个三角形。程序里的实时帧时独立于影片的播放帧率。

### 单网格蒙皮压力测试

[测试网格](../webgpu/sample/skin-motion-test.ts)放在镜头外，包含 65,536 个顶点、4 根骨骼和一个相对形变目标。720p 全分辨率单样本硬件反射，关闭降噪。每个版本累计 384 帧常规测量和 384 帧独立插桩。仅用于隔离蒙皮成本，收益不能外推到完整游戏。

| 指标 | 改前 | 改后 |
| --- | ---: | ---: |
| 常规帧时 P50 / P95，毫秒 | 46.240 / 54.583 | 1.781 / 2.192 |
| JS 场景准备 P50，毫秒 | 22.415 | 0.132 |
| 运行时批量写入 P50，字节 | 2,869,056 | 2,368 |
| 已计量的批量数据总量 P50，字节 | 2,870,140 | 3,576 |
| 原生侧直接读取 P50，毫秒 | 0.171 | 0.014 |

大幅下降来自省去逐顶点 CPU 变换及重写几何等工作。原生读取本身只占插桩帧约 0.36% 和 0.74%。各阶段中位数不能直接相加，也不包括所有 JS 调用或显存访问。

## 如何验证

```powershell
node tools/build.ts --renderer hybrid --out out/hybrid
node tools/check-hybrid.ts --out out/hybrid --require-rt
node tools/profile-hybrid-cpu.ts --skin --out out/hybrid --size 1280x720 --require-rt --frames 96 --warmup 32
node tools/check-hybrid.ts --app out/prism-wing --size 1280x720 --frames 12 --require-rt
```

- [动态材质对照](../webgpu/sample/animated-surface-test.ts)使用独立烘焙的几何和颜色作参考，覆盖共享几何不同权重、相对与绝对目标、透明度裁剪、单实例和实例数 4 → 1 → 3。分别比较主视图与画外倒影。在修改绝对目标的基础颜色和透明度后，主视图与倒影的 PNG 各自与独立烘焙结果逐字节一致。
- [姿态历史](../webgpu/sample/pose-history-test.ts)用骨骼、普通形变和实例形变重现等价的刚体运动，检查开始移动、停止、重新移动和源属性变化。停住时不重复提交变形或重建 BLAS。
- [镜面重投影](../webgpu/sample/history-reprojection-test.ts)覆盖 Sobol、自适应、全分辨率与半分辨率、平移和重置。[反射颜色](../webgpu/sample/reflections-test.ts)和[自定义阴影](../webgpu/sample/shadow-api-test.ts)检查纹理与材质更改、多附件、介质和同时使用阴影采样偏移与顶点运动。

要重拍改前和改后序列，先在两个版本分别使用同一条构建命令输出独立目录。以下以星潮鲸为例。保留第一次构建的 `out/old-whale`，第二次将命令中的输出目录改为 `out/new-whale`。基线必须来自改前版本，重复构建当前版本只能做重复性检查。

```powershell
node tools/build.ts --renderer hybrid --entry webgpu/sample/astral-tide.ts --out out/old-whale --render-scale 1 --effects world
$common = @('--frames','30','--size','1280x720','--mode','hybrid','--quality','high','--upscaler','off','--reflection-mode','hardware','--ray-sampling','sobol','--bounces','1')
$test = @('--ray-scale','0.5','--reflection-samples','4','--denoiser','temporal')
.\out\old-whale\threert-hybrid.exe @common @test --sequence out/old-frames
.\out\new-whale\threert-hybrid.exe @common @test --sequence out/new-frames
.\out\old-whale\threert-hybrid.exe @common --ray-scale 1 --reflection-samples 32 --denoiser off --sequence out/ref-frames
node tools/compare-hybrid-motion.ts --before out/old-frames --after out/new-frames --reference out/ref-frames --start 10 --frames 20
node tools/compare-hybrid-motion.ts --before out/old-frames --after out/new-frames --reference out/ref-frames --start 10 --frames 20 --from-y 0.58 --margin 5
```
