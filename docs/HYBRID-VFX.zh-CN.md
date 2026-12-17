# ThreeRT 混合渲染中的粒子和体积

[冰火交锋](../webgpu/sample/frostfire.ts) 是一个可独立构建的 Three.js r187 场景。原始游戏入口只使用 `three/webgpu`、`three/tsl` 与 Three 附加模块。示例中的材质、粒子模拟、相机和后处理都留在应用层。渲染器按绘制类型和节点输入选择光追表达，不识别游戏名、着色器字符串或技能名。

![硬件光追主画面，左侧为火焰，右侧为冰晶，水中有闪电倒影](images/hybrid-frostfire.webp)

## 直接运行

在仓库根目录构建 Windows 桌面版。硬件验证使用支持 Vulkan Ray Query 的显卡。如果设备缺少光追扩展，主画面仍可走 Three 的 WebGPU 光栅路径。启动日志中的 `hardware ray queries: true` 表示设备能力，另查主视图输出的 `active` 和实际倒影确认当前画面确实用了光追。

```powershell
node cli/threert.ts build webgpu/sample/frostfire.ts --renderer hybrid --effects world --quality balanced --reflection-samples 4 --ray-sampling sobol --reflection-mode hardware --denoiser off --render-scale 1 --out out/frostfire
./out/frostfire/threert-hybrid.exe --window --size 1280x720
```

| 按键 | 操作 |
| --- | --- |
| `0` | 自动巡览，每 60 个动画帧换一次机位 |
| `1` 至 `5` | 全景、火焰、冰霜、交锋、倒影 |
| 空格 | 触发爆发 |
| `P` / `R` | 暂停或继续 / 从第一帧重新播放 |
| `H` | 切换热扭曲 |

保持 `--effects world`，用 `--mode raster` 查看纯光栅。用相同命令把 `world` 改为 `marked`，输出到另一个目录，就能比较同一场景中只有实体进入光追时的结果。第 5 个机位让主体离开取景框。下图保留两侧的实体倒影，可以单独观察加入粒子、光带与体积的影响。

| 只追实体 | 特效参与硬件光追 |
| --- | --- |
| ![只追踪实体的水面](images/hybrid-frostfire-solid.webp) | ![有屏幕外特效倒影的水面](images/hybrid-frostfire-water.webp) |

## 接入已有游戏

构建入口默认使用 `--effects marked`。已有光栅特效维持原样，按需让精灵、点、线、体积材质与加法发光网格进入光追。`--effects world` 自动收集支持的世界空间绘制，仍检查深度测试、写色、混合与材质输入。普通网格的既有光追规则单独处理。HUD、全屏滤镜和深度关闭的叠加层不应作为世界几何。

```ts
// marked 模式下的局部选择。对象级设置优先于材质设置。
mist.userData.threeRTEffect = true;
dust.userData.threeRTEffect = { batch: true, diameter: 0.025 };

// world 模式下排除某个发射器。显式合成标记始终优先。
sparks.userData.threeRTEffect = false;
labels.userData.threeRTComposite = true;
```

直接使用库时在已有渲染器上创建通道。以下示例假设游戏已完成 `renderer.init()`，并且没有同时安装自动接管绘制的适配器。

```ts
import { createHybridPass } from "@threert/three/hybrid";

const lighting = createHybridPass(renderer, {
  effects: "world",
  reflectionMode: "hardware",
  diagnostics: true,
});
await lighting.compileAsync(scene, camera);
renderer.setAnimationLoop(() => {
  renderer.compute(simulation);
  lighting.render(scene, camera);
});
```

如果放置数据只存在于 GPU，先让 Three 创建并初始化对应的存储缓冲或纹理。主视图继续执行原有材质。渲染器在同一设备、同一队列读取更新后的数据，按批构建二次射线可命中的三角形。在 `renderer.compute` 可能写入的情况下，不能单凭 JS 的 `attribute.version` 判定缓冲未变。纯 CPU 数据按 Three 的更新约定设置 `needsUpdate`。应用仍应维护相机裁剪使用的包围体。

`secondaryDistance` 以世界单位限制反射、漫反射及软粒子后方查询的距离，支持范围 0.001 至 100,000,000。未指定时沿用显式 `shadowDistance`，两者均省略时取 1,000 与相机有限远裁剪距离的较大值。相机到镜面和镜面到物体的距离可相差很大。若物体仍未出现，先排查实际光程、相机层、可见性和诊断结果。

## 光追命中能重算哪些输入

| 场景写法 | 二次射线使用的数据 | 边界 |
| --- | --- | --- |
| `SpriteNodeMaterial`、`PointsNodeMaterial` 的面片绘制 | 中心、缩放、旋转、尺寸、纹理与 TSL 颜色、透明度、序列帧 | 使用主相机的朝向。侧看会变薄。默认面片允许从背面命中。自定义顶点着色器没有通用逆变换 |
| `THREE.Points` | 索引、绘制范围、位置、颜色及受支持的顶点输入 | r187 WebGPU 点列表对应一个物理像素。可变大小请使用精灵面片。`diameter` 只放大二次射线中的表达 |
| `MeshBasicNodeMaterial` 的 `billboarding()` | 面片朝向、明确的世界中心或从 `positionGeometry + offset` 得出的中心 | 需要完整的矩形和标准 UV。任意裁剪空间代码不能据此还原 |
| 同一未受光网格的多份平移副本 | `Mesh.count` 或 `InstancedBufferGeometry`，共用原几何的法线和 UV。为每份副本读取浮点位移及着色属性 | 要求完整三角形、刚性平移和单材质。蒙皮、逐实例任意形变、混合顶点色不走此分支 |
| GPU 粒子 | `instancedArray` 的 `toAttribute()` 或当前实例索引的 `element(instanceIndex)`，也支持点列表中适用的顶点索引 | 支持同一设备的浮点存储属性。任意跨粒子随机读取、整数存储布局、未提供有效几何的数据不能自动转成该路径 |
| 普通线段与 `Line2` | 端点、线宽、顶点色、虚线长度、间隔、缩放和偏移 | 射线命中有宽度的条带。线帽、接缝、导数抗锯齿和覆盖率与主画面可能不同 |
| 软粒子、贴花与透明层 | 能识别的 r187 软粒子图取反射方向后续不透明命中的距离。支持普通透明、加法、预乘条件下的乘法或减法。自定义 RGB 加、减、反减方程需要能写成颜色加背景的线性组合 | `maxTransparentLayers` 和 `--transparent-layers` 可设 1 到 16 层，达到上限后跳过更深的薄片。依赖任意屏幕深度和目标颜色的表达不保证可重算 |
| `VolumeNodeMaterial` | 球或箱内的 `scatteringNode`、`scatteringEmissiveNode`、可求值的 `offsetNode`，位置相关散射、自发光与光程衰减 | 一个视图共享至多八个有效体积。按入射和出射距离分段，同时求值重叠体积。单段采样上限为 64 步。点光和聚光可参与遮挡查询。屏幕抖动回退到步长中点。自定义深度、多次散射和任意边界仍有限制 |
| `texture3D` | 可过滤的 `Data3DTexture` 和 `Storage3DTexture`，沿 XYZ 采样，支持明确的 mip 层级、寻址模式和读写纹理轮换 | 最多八张三维纹理，还受每材质纹理槽和设备剩余可采样纹理、采样器预算限制。未加载的贴图等下一帧重试。三维纹理整数加载和任意渲染目标没有通用映射 |

[实例顶点变形](HYBRID-PATHS.zh-CN.md) 适用于普通 `InstancedMesh`。它能组合实例属性、[绝对或相对 morph 和颜色动画](HYBRID-MOTION.zh-CN.md)、不同材质组的 `positionNode` 和位移贴图。上表中 `Mesh.count` 共用原几何的平移路径有单独的适用条件。

热扭曲、辉光、镜头滤镜与 UI 作用于主视图完成后的像素。离开视口后，单靠这张图无法推导完整场景。想让光晕的来源出现在屏幕外倒影中，可以保留它对应的世界空间发光体。水面里的光亮仍可在最后一步触发同一套辉光。

### 一批粒子的成本

[放置与命中](../packages/three/src/hybrid-particles.ts) 复用 [TSL 编译器](../packages/three/src/tsl.ts) 的节点、参数和实例输入。计算通道为面片写入三角形，另存中心、实例号和命中时需要的属性。几何加速结构称为 BLAS，场景顶层实例结构称为 TLAS。一批动态粒子占一份 BLAS 和一个 TLAS 实例。静态批次在布局、数据、相机与参数不变时复用。移动的面片仍要更新几何。小批次不保证比直接上传更快。

[线条](../packages/three/src/hybrid-lines.ts)、[体积图](../packages/three/src/hybrid-volumes.ts)和[三维纹理](../packages/three/src/hybrid-fields.ts)使用同一套材质表与诊断。着色器按程序结构复用，材质自己的参数和纹理逐帧绑定。阴影、环境遮蔽和软粒子深度查询可按遮挡类型过滤候选对象，减少无关的透明材质求值。长路径经过的介质与透明层越多，需要的光线查询和着色也越多。

| 统计字段 | 如何解读 |
| --- | --- |
| `effectInstances` / `particleBatches` | 纳入场景的粒子、线段数量和批次数。旧式经典精灵代理也会计入前者 |
| `computedParticles` / `particleUploadBytes` | 本帧重算的数量和粒子准备阶段 CPU 写入的字节。没有计入原始 Three 主通道、其他网格、BLAS 和 GPU 内部读取 |
| `volumes` / `volumeTextures` / `skippedVolumes` | 体积数量、已绑定三维纹理数与跳过的体积数 |
| `sampledTextures` / `textureCopies` / `skippedTextures` | 已采样纹理总数、纹理打包拷贝数与跳过的纹理数 |
| `partialMaterials` / `fallbackMaterials` | 需要核对的近似或降级。开 `diagnostics: true` 可进一步看每个绘制的 `issues`、`compiled` 和 `role` |

一个典型动画帧有 47,840 个光追三角形、102 个顶层实例、11 批共 1,903 个粒子与线段、两条共 510 个顶点的变形光带以及一个局部体积。粒子准备每帧写入 16,624 字节，其中 12,928 字节来自 CPU 更新的 202 条电弧线段，其余为 11 批参数。镜中火焰包含面片和局部体积，冰晶使用实体几何。演示的主画面模拟、辉光和屏幕扭曲仍由 Three 执行。

## 运行数据

测试设备为 NVIDIA GeForce RTX 5070 Laptop GPU，Windows x64，Vulkan，wgpu 31。分辨率 1280 × 720，平衡档光线网格 640 × 360，4 个反射样本，Sobol 采样，硬件反射，关闭降噪。相同入口、动画与机位，预热 60 帧，每轮记录 180 帧，共两轮。无窗口逐帧等待 GPU。整帧时间取不插桩的对照运行，JS 指标取插桩运行，GPU 时间戳另测。各列的中位数来自独立样本，区间有重叠。

| 模式 | 整帧 P50 | 整帧 P95 | GPU P50 | GPU 查询与命中着色 | GPU 加速结构 | JS 批量传输 | 传输占插桩帧的比例 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 纯光栅 | 2.01 ms | 2.48 ms | 0.61 ms | — | — | 0.1255 ms | 5.71% |
| 只追实体 | 6.90 ms | 9.055 ms | 3.07 ms | 1.69 ms | 0.15 ms | 0.283 ms | 3.93% |
| 含特效光追 | 18.23 ms | 21.39 ms | 11.50 ms | 9.69 ms | 0.26 ms | 0.323 ms | 1.84% |

[CPU 计时](../tools/profile-hybrid-cpu.ts) 中，批量传输包含跨运行时调用、参数检查及原生端读取，扣除已单独计量的原生构建与提交工作。含特效时，单独的输入读取为 0.142 毫秒，约占 0.81%，已经包含在 0.323 毫秒内。每帧批量输入中位数为 75,976 字节。游戏更新、Three 的场景遍历、GPU 内的复制和等待分别计量。瓶颈集中于光线查询、透明命中和体积着色。发射器数量、透明覆盖面积和射线穿过的层数都可能改变结果。

空应用管线缓存下，启动并完成前两帧共用 10.69 秒。复用应用缓存后两次分别用 0.62 和 0.60 秒。驱动自身的缓存可能已经存在。`compileAsync` 可将编译安排在载入阶段，首次遇到新图或预算变化仍可能产生停顿。高清录像使用 1920 × 1080、全分辨率光线网格与时域降噪，逐帧输出后按每秒 30 帧播放。

### 扩展到 65,536 个粒子

[规模测试](../webgpu/sample/vfx-scale-test.ts) 只放一个发射器与一个镜面。每种配置预热 12 帧，统计后续 40 帧，重复三轮，表中取各轮中位数的中位数。640 × 400，整帧包含位置更新和 GPU 等待。字节是额外的光追准备写入。

| 粒子数 | CPU 更新时写入 | GPU 共享时写入 | CPU 更新帧时 | GPU 共享帧时 | 静态对照 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 256 | 4,432 B | 336 B | 2.165 ms | 2.395 ms | 2.135 ms |
| 4,096 | 65,872 B | 336 B | 3.125 ms | 2.876 ms | 1.941 ms |
| 16,384 | 262,480 B | 336 B | 3.206 ms | 2.699 ms | 2.137 ms |
| 65,536 | 1,048,912 B | 336 B | 6.751 ms | 3.463 ms | 2.125 ms |

两条动态路径均更新一份 BLAS。静态对照每帧更新 0 份 BLAS、写入 0 字节。上述结果反映这一台机器和一个批次。小批次执行计算调度会产生固定成本。一个有很多发射器、材质变化或高分辨率烟雾的场景，不能直接套用这组数据。

### 与 Three.js 官方示例交叉检查

下列链接为 r187 原始示例。独立测试副本移除 Inspector 调试界面，等待初始化完成，保留目标材质和计算逻辑。软粒子用几何遮挡物替代外部模型，雨景保留碰撞箱与地面，省去外部模型。雪花示例省去网页样式并把指针监听移到窗口。镜面测试令相机背向原视野，另放一面镜子，分别启用 `marked` 和 `world`。目标数排除帮助线和控件。

| 示例 | 目标数 | 验证项 |
| --- | ---: | --- |
| [GPU 粒子](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_compute_particles.html) | 200,000 | 同一设备的计算缓冲与面片 |
| [引力场](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_tsl_compute_attractors_particles.html) | 262,144 | GPU 位置与颜色 |
| [雨滴与水花](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_compute_particles_rain.html) | 50,000 | 25,000 张绕竖轴旋转的雨滴面片和 25,000 组平移的复合水花 |
| [实例雪花](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_instance_sprites.html) | 10,000 | 贴图、透明度与实例精灵 |
| [粒子火焰与烟雾](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_particles.html) | 3,000 | 网格上使用精灵材质 |
| [软粒子](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_particles_soft.html) | 50 | 遮挡与交界处的透明度 |
| [程序火焰](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_tsl_vfx_flames.html) | 2 | TSL 图和朝向相机的面片 |

七个对照都观察到变化。随机状态、计时和辅助几何也会影响图像，不能只靠变化像素数推断每一颗粒子是否正确。三维纹理轮换另用确定性测试验证。没有将完整的流体模拟与全部多通道后处理计作已兼容。

## 可复现验证

```powershell
node --test packages/three/test/hybrid-vfx.test.ts packages/three/test/hybrid-models.test.ts
node tools/build.ts --renderer hybrid
node tools/check-hybrid.ts --require-rt --window --dx12
node tools/check-hybrid.ts --app out/frostfire --size 1280x720 --frames 8 --require-rt --window
node tools/profile-hybrid-cpu.ts --app out/frostfire --size 1280x720 --warmup 60 --frames 180
node tools/profile-hybrid.ts --app out/frostfire --size 1280x720 --warmup 60 --frames 180
```

- [基本特效](../webgpu/sample/vfx-test.ts) 将同一组物体从镜前移到相机背后。14 个固定状态比较原始 Three、混合主视图和镜中结果。主视图在这些隔离额外照明的状态下逐像素一致。镜中结果另外校验亮度、边缘误差和动态变化。原生点与放大后的射线代理分别检查。
- [软粒子](../webgpu/sample/vfx-soft-test.ts) 检查遮挡距离、对比度、全遮挡、放大 400 倍的场景与显式距离截断。
- [程序体积](../webgpu/sample/vfx-volume-test.ts) 区分独立发光、受光散射、部分遮挡、全遮挡和屏幕抖动回退。
- [三维纹理](../webgpu/sample/vfx-fields-test.ts) 检查 XYZ、同一缓冲更新、异步加载、纹理数量变化和两个可写纹理之间的切换。改变密度不重建加速结构。
- [节点材质清单](../packages/three/test/hybrid-models.test.ts) 在对应上下文中测试粒子、线和体积额外的八个去重节点字段。字段存在、图能编译和所有场景的画面一致是三个不同的判断。

构建命令再加 `--analyze-frames 360` 会输出 `compatibility.html`、`compatibility.json` 和 `coverage.png`。上面的冰火场景在默认机位连续 360 帧均为 89 个完整覆盖、14 个部分近似、0 个仅光栅、0 个需检查。近似项对应 11 批粒子与线段、2 条透明变形光带和 1 个体积。雨街、夜航、材质展厅、潮汐庭院和光谱绽放五个原有场景共采样 2,166 帧，逐帧兼容性分类计数与改动前一致。分类计数只反映所采样状态和输入是否被识别，不能代替图像验证。
