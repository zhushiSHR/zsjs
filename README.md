<div align="center">

<img src="docs/preview.webp" alt="ZSjs 高性能实例化城市演示" width="100%" />

# ZSjs

**下一代 Web 3D 组件 · 为低占用而生的 Three.js 运行时**

WebGL2 · TypeScript · 分块实例化 · 自适应分辨率 · 按需渲染 · MIT

### demo: https://zsjs.shihaoran.cn
</div>

---

## 为什么是 ZSjs？

Three.js 给了我们完整的 3D 能力，但在真实产品里，真正昂贵的往往不是“画一个模型”，而是：

- 每帧重复提交大量 draw call；
- 高 DPR 屏幕上无意义的像素填充；
- 页面不可见、组件滚出视口时还在空转；
- 自适应画质要么缺失，要么剧烈抖动；
- 组件销毁后 GPU 资源和上下文残留。

ZSjs 是建立在这些问题之上的一个轻量运行时。它不重写 Three.js，也不强迫你使用一套新的材质系统，而是补上**预算、调度与生命周期**：

| 能力 | ZSjs 的做法 |
| --- | --- |
| 海量重复对象 | 带空间分块、块级视锥剔除的 `ZSInstancedField` |
| 稳定帧率 | 基于 deadline 的帧调度；144Hz 屏幕上也能准确限制到 60fps |
| 低端设备 | `auto` 画质探测 + 动态分辨率 + 可降到 30fps 的节能预设 |
| 静态场景零空转 | `on-demand` 模式只在 `invalidate()` 时绘制 |
| 后台与离屏 | 自动监听页面可见性和 `IntersectionObserver`，暂停渲染 |
| 组件化 | 原生 `<zs-viewer>` Web Component + 框架无关的 `ZSViewer` 类 |
| GPU 资源回收 | `disposeScene()` 去重释放，Web Component 断开时自动销毁上下文 |
| 体积 | 核心 ESM **≈14.6KB gzip**（Three.js 作为 peer 依赖，不重复打包） |

> 不是“把模型放进场景”的模板，而是一层可以交付给生产环境的 3D 基础设施。
> 实现细节、调度公式与资源所有权约定见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 演示

```bash
npm install
npm run build
npm run preview
# 打开 http://127.0.0.1:4173
```

演示页面包含 **2,037 座建筑 / 4,556 个实例 / 31 次绘制 / 64,986 个三角形**，
场景动画全部在 GPU shader 中完成，CPU 不需要每帧更新粒子缓冲。

<div align="center">
  <img src="docs/preview-mobile.webp" alt="移动端自适应布局" width="300" />
</div>

## 核心能力

### 1. 自适应像素预算

ZSjs 会根据 `hardwareConcurrency`、`deviceMemory`、移动端/省流量信号选择初始档位，
再根据真实渲染间隔的 EMA 动态调整渲染分辨率：

- 过载时降低像素数，而不是粗暴丢模型；
- 稳定 2.4 秒后才缓慢回升，避免清晰度来回抖动；
- 帧调度与分辨率都只调整“绘制”，不破坏场景图；
- 质量档位、设备探测与自适应分辨率的阈值集中在 `src/core/quality.ts`；
  帧调度策略在 `src/core/frame-pacer.ts`，两者可独立调校。

### 2. 分块实例化

`ZSInstancedField` 把实例按 `chunkSize` 切成多个 `InstancedMesh`：

- 每个块拥有独立的包围球和视锥剔除；
- 一次 `commit()` 才上传脏缓冲、重算包围球；
- 支持静态 / 动态 buffer usage；
- 支持实例颜色、任意矩阵、Y 轴旋转快捷变换；
- 按空间顺序填充实例时，块级剔除最有效。

### 3. 精确帧调度

许多“60fps 限制”实现在 144Hz 屏幕上会掉到 48fps。ZSjs 使用 deadline 调度器：
渲染目标间隔被累计到理想时间线上，自动在 2 个和 3 个刷新 tick 之间交替，
在不超频、不插帧的前提下得到真正的平均 60fps。

### 4. 按需渲染

```ts
const viewer = new ZSViewer('#scene', { renderMode: 'on-demand' });
// 修改场景后：
viewer.invalidate();
```

需要动画时切回 `continuous` 并设置目标帧率即可。静置页面的 GPU 占用会降到接近空载。

## 快速开始

### 在现有应用中使用

本项目当前以源码/本地包形式交付。先在本仓库执行 `npm run build` 生成 `dist/`，再把仓库作为本地依赖安装，或使用 `npm pack` 产物：

```bash
npm install three
npm install -D @types/three   # TypeScript 项目需要
npm install ../zs3d           # 或 npm install ./zsjs-0.1.0.tgz
```

```html
<div id="scene" style="width:100%;height:100vh"></div>
```

```ts
import type { PerspectiveCamera } from 'three';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import { ZSOrbitControls, ZSViewer } from 'zsjs';

const viewer = new ZSViewer('#scene', {
  quality: 'auto',
  renderMode: 'continuous',
  maxPixelRatio: 1.75,
  pauseWhenHidden: true,
  pauseWhenOffscreen: true,
});

const camera = viewer.camera as PerspectiveCamera;
camera.position.set(6, 4, 8);
camera.lookAt(0, 1, 0);

const cube = new Mesh(
  new BoxGeometry(1.5, 1.5, 1.5),
  new MeshStandardMaterial({ color: 0x74ffe1, roughness: 0.35 }),
);
cube.position.y = 1;
viewer.scene.add(cube);

const controls = new ZSOrbitControls(camera, viewer.domElement, {
  target: { x: 0, y: 1, z: 0 },
});
controls.onChange(() => viewer.invalidate());
viewer.onBeforeRender((dt) => controls.update(dt));
```

容器必须拥有明确尺寸。`ZSViewer` 会把 canvas 的 CSS 宽高设为容器的 100%，但不会替容器创建布局。

### 高密度对象

```ts
import { BoxGeometry, Matrix4, MeshLambertMaterial } from 'three';
import { ZSInstancedField } from 'zsjs';

const geometry = new BoxGeometry(1, 1, 1);
geometry.translate(0, 0.5, 0);
const material = new MeshLambertMaterial({ color: 0xffffff });

const field = new ZSInstancedField({
  geometry,
  material,
  capacity: 100_000,
  chunkSize: 384,
  name: 'city:towers',
});

const matrix = new Matrix4();
for (let i = 0; i < 100_000; i++) {
  // 高密度场景请按空间顺序（例如瓦片坐标）生成，保证每个 chunk 的包围球足够紧
  matrix.makeTranslation((i % 100) * 2, 0, Math.floor(i / 100) * 2);
  field.addInstance(matrix, i % 2 ? 0x39d8c3 : 0xffbc76);
}
field.commit();

viewer.scene.add(field);

// 销毁时：field 只释放自身的 instanced buffer，不拥有 geometry / material
field.dispose();
geometry.dispose();
material.dispose();
```

### Web Component

```html
<zs-viewer
  id="viewer"
  quality="auto"
  render-mode="continuous"
  background="#04080a"
  style="display:block;width:100vw;height:100vh"
></zs-viewer>

<script type="module">
  import { defineZSViewer } from 'zsjs';

  defineZSViewer();
  const element = document.querySelector('#viewer');
  const viewer = await element.ready;

  // 从这里访问 viewer.scene / viewer.camera
  element.paused = false;
</script>
```

| 属性 | 取值 | 说明 |
| --- | --- | --- |
| `quality` | `auto` / `eco` / `balanced` / `high` | 质量档位，可运行时修改 |
| `render-mode` | `continuous` / `on-demand` | 渲染调度模式 |
| `max-fps` | 数字字符串 | 覆盖档位帧率，范围 15–240 |
| `paused` | 布尔属性 | 暂停 / 恢复，释放 rAF |
| `background` | CSS 颜色 | 场景背景色 |

暴露属性：`viewer`、`ready`、`quality`、`paused`、`renderMode`。  
事件：`zs-ready`（`detail.viewer`）、`zs-error`（`detail.error`）。  
组件从 DOM 断开时会销毁 `ZSViewer`、WebGL 上下文和渲染器资源；重新连接会创建新的 viewer。

## API 概览

### `ZSViewer`

```ts
new ZSViewer(container: HTMLElement | string, options?: ZSViewerOptions)
```

常用构造参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `quality` | `'auto'` | 质量档位 |
| `renderMode` | `'continuous'` | 或 `'on-demand'` |
| `targetFps` | 档位值（30/60） | 显式帧率上限，优先级高于档位 |
| `maxPixelRatio` | 档位值 | 显式 DPR 上限，优先级高于档位 |
| `minResolutionScale` | 档位值 | 自适应分辨率下限 |
| `adaptiveResolution` | `true` | 是否动态调整分辨率 |
| `pauseWhenHidden` | `true` | 页面隐藏时暂停 |
| `pauseWhenOffscreen` | `true` | 容器离开视口时暂停 |
| `shadows` | `false` | 启用 shadow map（仍需按 Three.js 方式配置灯光和物体） |
| `renderer` | `{}` | 直接传给 `WebGLRenderer` 的构造参数 |
| `scene` / `camera` | 自动创建 | 可注入已有场景/相机 |
| `background` | 黑色 | 场景背景色 |
| `autoStart` | `true` | 构造后立即启动 |

默认渲染器参数偏向低占用：`antialias: false`、`stencil: false`、无阴影、`powerPreference: 'high-performance'`。
需要更高质量时显式覆盖即可：

```ts
new ZSViewer('#scene', {
  renderer: { antialias: true },
  shadows: true,
});
```

方法：

| 方法 | 说明 |
| --- | --- |
| `start()` / `stop()` | 启动/暂停调度，不销毁资源 |
| `invalidate()` | 请求一帧，按需渲染模式的核心入口 |
| `renderNow()` | 同步渲染一帧，适合截图/导出 |
| `setQuality(preset)` | 运行时切换画质并重置自适应缩放 |
| `setTargetFps(fps)` | 修改帧率上限 |
| `setRenderMode(mode)` | `continuous` / `on-demand` |
| `setBackground(color \| null)` | 修改场景背景 |
| `onBeforeRender(fn)` | 注册每帧回调 `(dt, viewer) => void`，返回取消函数 |
| `on(event, fn)` | 订阅事件，返回取消函数 |
| `dispose()` | 释放 renderer、WebGL 上下文和监听器；不会自动销毁场景资源 |

事件：`stats`、`resize`、`quality`、`visibility`、`contextlost`、`contextrestored`、`error`、`disposed`。

`stats` 事件每约 500ms 发一次，包含 `fps`、`cpuMs`、`drawCalls`、`triangles`、`geometries`、`textures`、`pixelRatio`、`resolutionScale` 等字段。
注意：`on-demand` 模式下的 `fps` 表示**实际绘制频率**，不是 GPU 性能上限。

### 质量档位

| 预设 | DPR 上限 | 分辨率下限 | 目标帧率 | 适用 |
| --- | --- | --- | --- | --- |
| `eco` | 1.0 | 0.60 | 30 | 低端设备 / 电池模式 |
| `balanced` | 1.5 | 0.70 | 60 | 大多数桌面与移动端 |
| `high` | 2.0 | 0.80 | 60 | 高性能台式机 |
| `auto` | 依设备 | 依档位 | 依档位 | 默认，启动时探测一次 |

显式传入 `maxPixelRatio`、`minResolutionScale`、`targetFps` 会覆盖档位值，并在后续切换档位时保留。

### `ZSInstancedField`

| 成员 | 说明 |
| --- | --- |
| `addInstance(matrix, color?)` | 追加一个实例，返回索引；调用 `commit()` 后生效 |
| `setMatrixAt(index, matrix)` | 更新实例矩阵 |
| `setTransformAt(index, position, scale?, rotationY?)` | 位置 + 尺寸 + Y 轴旋转快捷写入 |
| `setColorAt(index, color)` | 写入实例颜色 |
| `getMatrixAt(index, target)` | 读取实例矩阵 |
| `setCount(count)` | 控制可见实例数 |
| `commit()` | 上传脏数据、更新 count 和块级包围球 |
| `dispose()` | 释放 InstancedMesh 缓冲并从场景树移除 |

`ZSInstancedField` 继承 `Group`，可直接 `scene.add(field)`。它**不拥有** geometry 和 material；这两者可能被共享，请由调用方释放。

### `ZSOrbitControls`

轻量、面向按需渲染的透视相机轨道控制器：

- 鼠标 / 触摸拖拽旋转，滚轮 / 双指缩放，右键 / Shift+左键平移；
- 可选阻尼、自动巡航、极角/距离限制；
- 事件：`onChange`、`onStart`、`onEnd`；
- 在每帧回调里调用 `update(dt)`；
- `onChange(() => viewer.invalidate())` 即可无缝接入按需渲染。

### 资源释放

```ts
import { disposeScene } from 'zsjs';

// 释放场景中所有 geometry、material、texture（共享资源自动去重）
disposeScene(viewer.scene);

// 共享资源场景可逐类关闭
disposeScene(viewer.scene, { geometries: false, materials: false });

viewer.dispose();
```

## 性能实践

1. **相似对象超过几百个就考虑实例化**，而不是 `Mesh` 数组。
2. **保持每个 chunk 的空间局部性**：按瓦片、区块或 Morton 顺序写入实例；否则包围球过大，块级剔除形同虚设。
3. **静态场景用 `on-demand`**，不要为了“看起来在动”而空转 rAF。
4. **能用 shader 动画就不要每帧改实例矩阵**。示例中的粒子和核心动画都在 GPU 上完成。
5. **合理限制 DPR**。高 DPI 屏幕上，像素数增长是平方级的，`maxPixelRatio: 1.5` 往往就能兼顾清晰与成本。
6. **关闭不必要的特性**：默认无阴影、无 MSAA；需要时再打开。
7. **复用几何体/材质/贴图**，销毁时使用 `disposeScene`。
8. **页面隐藏或组件离屏时不要继续渲染**，ZSjs 默认已经处理。
9. 低电量/低端设备可以直接把质量切到 `eco`：30fps + DPR 1 + 自适应下限 0.6。

## 当前实测

以下数据来自开发机上的真实运行，不是跨设备性能承诺：

| 指标 | 数值 |
| --- | --- |
| 演示建筑 | 2,037 |
| GPU 实例 | 4,556（建筑 / 基座 / 顶灯 / 天线） |
| Draw call | 31 |
| 三角形 | 64,986 |
| 粒子 | 2,100，GPU 顶点动画 |
| 视口 | 1440×900，DPR 1.0 |
| 帧率 | 60fps，自适应分辨率保持 1.0 |
| 浏览器 / GPU | Edge 159 headless / RTX 5060（ANGLE D3D11） |

构建体积：

| 产物 | Raw | Gzip |
| --- | --- | --- |
| 核心 ESM（不含 three） | 63.8 KB | **14.6 KB** |
| Demo（含 three） | 595.6 KB | 145.2 KB |
| Demo CSS | 13.4 KB | 3.6 KB |

验证状态：

- `npm test`：13 个单元测试通过；
- `npm run smoke`：真实浏览器中验证了画质切换、暂停/恢复、指针轨道旋转、`on-demand` 停止绘制与 `invalidate()` 单帧唤醒；
- 桌面与 390px 移动端均完成视觉截图检查。

## 项目结构

```text
.
├── src/
│   ├── core/
│   │   ├── ZSViewer.ts        # 渲染器、生命周期、可见性、统计
│   │   ├── frame-pacer.ts     # deadline 帧调度
│   │   ├── quality.ts         # 档位、设备探测、自适应分辨率
│   │   ├── types.ts
│   │   └── emitter.ts
│   ├── instancing/
│   │   └── ZSInstancedField.ts
│   ├── controls/
│   │   └── ZSOrbitControls.ts
│   ├── elements/
│   │   └── ZSViewerElement.ts
│   ├── utils/
│   │   └── dispose.ts
│   └── index.ts
├── demo/                      # 可运行的展示页
├── tests/                     # Node 原生测试
├── scripts/                   # 构建、静态服务器、浏览器烟测
├── docs/
├── README.md
├── ARCHITECTURE.md
└── LICENSE
```

## 开发与验证

```bash
npm run typecheck   # 严格 TypeScript 检查
npm test            # 单元测试（TS 编译后由 Node 原生 runner 执行）
npm run build       # 构建核心库 + 生产 demo
npm run preview     # 本地静态服务
```

浏览器烟雾测试需要一个开启 CDP 的 Chromium（本仓库不自动下载浏览器；脚本使用 Node 内置 WebSocket，需 Node 22+）：

```bash
msedge --headless=new --remote-debugging-port=9333 \
  --remote-allow-origins=* --window-size=1440,900 \
  --enable-unsafe-swiftshader about:blank

# 另一个终端
npm run preview
npm run smoke
```

`scripts/cdp-capture.mjs` 也提供了截图与运行时诊断能力，用于视觉回归检查。

## 限制与路线

**当前限制**

- 仅支持 WebGL2（Three.js r187 已不再支持 WebGL1）；
- `ZSOrbitControls` 面向透视相机；
- 实例级视锥剔除是块级的，不是逐实例的；
- 不内置后处理、阴影管理、场景编辑器或模型加载器；
- 核心库为 ESM，不提供 UMD/CJS 产物；
- `on-demand` 下的 `fps` 是绘制频率，不要当作 GPU 压力指标；
- Web Component 当前在断开连接时销毁并重建 viewer，不适合把它当作必须保留 GPU 上下文的离屏缓存。

**路线图**

- 可选 WebGPU 渲染路径（动态加载，不增加 WebGL 包体）；
- OffscreenCanvas / Worker 渲染；
- 实例 LOD 与 GPU 驱动的遮挡剔除；
- 更细粒度的资源引用计数；
- 轻量后处理链（Bloom / FXAA，按需启用）。

## 致谢

Three.js 提供了 Web 3D 的地基。  
ZSjs 的目标是让这层地基在真实产品里**更省、更稳、更容易收尾**。

## License

[MIT](LICENSE)。Demo 打包了 Three.js，第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
