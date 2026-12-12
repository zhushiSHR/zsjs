# ZSjs 架构说明

本文记录 ZSjs 的设计取舍，以及核心链路的实际实现。目标是让后续维护者知道：
**为什么这样写**，以及修改某个数值会带来什么影响。

## 1. 设计目标与边界

ZSjs 建立在 Three.js 之上，不替代 Three.js 的场景图、材质和几何体。它聚焦四件事：

1. **减少每帧工作量**：实例化、分块剔除、按需绘制、不可见时暂停。
2. **让工作量与设备匹配**：质量档位、动态分辨率和帧率上限。
3. **让时间预算稳定**：基于 deadline 的帧调度，而不是简单比较上一帧间隔。
4. **让组件可被安全销毁**：WebGL 上下文、observer、事件、GPU 缓冲都有明确的所有者。

不在范围内：模型格式、物理、动画混合器、编辑器、后处理链、阴影自动配置。
这些由 Three.js 生态或业务层负责。

## 2. 分层

```text
┌─────────────────────────────────────────────────────┐
│ 产品代码 / 框架组件 / 业务场景                       │
├───────────────────────────┬─────────────────────────┤
│ <zs-viewer> Web Component │ ZSOrbitControls         │
│                           │ ZSInstancedField        │
├───────────────────────────┴─────────────────────────┤
│ ZSViewer                                            │
│  · renderer / camera / scene                        │
│  · frame pacer     · adaptive resolution            │
│  · visibility      · stats / events                 │
│  · lifecycle       · context loss                   │
├─────────────────────────────────────────────────────┤
│ Three.js (WebGLRenderer, Scene, InstancedMesh, ...) │
└─────────────────────────────────────────────────────┘
```

`src/index.ts` 只导出稳定 API；核心实现位于 `src/core`。Web Component 是薄封装，
不会改变核心的渲染语义。所有模块都不在导入时访问 `document`、`window` 或 WebGL，
因此在 Node / SSR 过程中导入是安全的；实例化和 `defineZSViewer()` 才需要浏览器。

## 3. 一帧的生命周期

```text
pointer / resize / data change / rAF
                │
                ▼
          ZSViewer.invalidate()
                │
          running && visible ?
                │
                ▼
        requestAnimationFrame
                │
        ZSFramePacer.shouldRender()
          ├── 未到 deadline → 继续排下一帧，不绘制
          └── 到点
                │
        onBeforeRender handlers
                │
        renderer.info.reset()
        renderer.render(scene, camera)
                │
        pacer.markRendered()
        adaptive.sample(interval)
        stats window / 事件（约 500ms）
                │
        continuous ? 继续 : dirty ? 继续 : 停止
```

关键点：

- `_dirty` 只清除一次，而且是在回调执行前清除。这样回调内部再次 `invalidate()` 不会被本轮清掉。
- 渲染循环使用 `requestAnimationFrame` 的 timestamp，和 pacer / adaptive 共用同一时钟。
- 每帧 `renderer.info.reset()` 后再渲染，保证 `drawCalls` / `triangles` 是当前帧而不是累计值。
- 统计事件最多约 500ms 一次，**统计对象不在每帧热路径分配**。

## 4. Frame Pacer：为什么不是简单限帧

一个常见的限帧实现是：

```ts
if (now - lastRender < 1000 / targetFps) return; // 有问题
lastRender = now;
```

在 144Hz 屏幕上请求 60fps：

- rAF tick 间隔约 6.94ms；
- 1000 / 60 ≈ 16.67ms；
- 第一次满足条件在 20.83ms（第 3 个 tick），而不是 16.67ms；
- 结果恒定为 48fps。

`ZSFramePacer` 维护一个**理想 deadline**：

```ts
if (now + tolerance < nextFrameAt) skip;
else render;

markRendered(now):
  nextFrameAt += 1000 / targetFps
```

deadline 按理想间隔推进，实际渲染落在“deadline 后的第一个可用 tick”上。
在 144Hz/60fps 下，间隔序列会在 3、2、3、2、2… 个 tick 之间自然分布，
长期平均收敛到 60fps。渲染晚于一个完整 interval 时（例如长任务、标签页恢复）
deadline 会重新基于当前时间对齐，避免爆发式补帧。

`1ms` 的容差用于吸收 rAF 时间戳抖动，避免刚好卡在 deadline 前一点点时白等一整个刷新周期。

## 5. 自适应分辨率

`src/core/quality.ts` 的 `ZSAdaptiveResolution` 是一个很小的状态机：

```
每帧 interval ──► EMA(0.16)
                   │
       samples < 14 / 冷却中 ──► 不动
                   │
         EMA > budget × 1.16 + 1ms
                   ├── 严重超时 → scale -= 0.09
                   └── 超时     → scale -= 0.05
                   │
         EMA ≤ budget × 1.04
         且稳定 > 2.4s 且 scale < 1
                   └── scale += 0.04
```

- `budget = 1000 / targetFps`。
- 降低分辨率要快，提高要慢，避免清晰度振荡。
- 每次变化后清空 EMA、冷却 650ms，再重新观察。
- 采样间隔超过 250ms 时直接忽略，避免切标签页/长任务误判。
- **只有 `continuous` 模式才会采样**；`on-demand` 下帧间隔反映的是用户操作频率，
  不是 GPU 负载，喂给自适应会得出错误结论。
- 设备探测只使用低成本的粗粒度信号，不做 GPU 指纹：

```text
Save-Data / 2G      → eco
移动端               → eco 或 balanced
<=4 核 / <=4GB       → eco
>=8 核 / >=8GB       -> high
其余                 → balanced
```

移动端通过 UA、Client Hints 与 iPadOS 桌面 UA 识别。Chromium 之外的浏览器通常没有
`deviceMemory`，此时按“未知”处理，不会因为缺少字段而被误判为低端机。

这些是**起点**，不是承诺。真实负载由自适应分辨率修正。

## 6. 分块实例化

`ZSInstancedField` 用 `InstancedMesh` 组织同类对象，但不会把 100 万个实例塞进一个 buffer：

```text
user index 0..N
   │
   ├── chunk 0 (capacity = chunkSize) ── InstancedMesh 0
   ├── chunk 1                        ── InstancedMesh 1
   └── ...
```

### 为什么要分块

Three.js 的 `InstancedMesh` 只有一个总包围球。如果 10 万个实例分布在整个城市，
包围球会覆盖全世界，视锥剔除永远不会生效。分块后，每个 `InstancedMesh` 独立计算
包围球，相机看不到的区块不提交 draw call。

### 写入 / 提交分离

`setMatrixAt()` / `setColorAt()` 只写入 CPU 端的 typed array，并标记 dirty chunk。
`commit()` 才做：

1. 更新每个 chunk 的 `count` / `visible`；
2. 标记 `instanceMatrix.needsUpdate` / `instanceColor.needsUpdate`；
3. 仅对 dirty chunk 调用 `computeBoundingSphere()`。

因此批量创建 1 万个实例不会触发 1 万次 GPU 上传或包围球重算。

### 空间顺序

块级剔除的效果取决于实例在 chunk 中的空间分布。调用方应在写入前按瓦片/区块排序：
把相邻对象放进同一个 chunk，让每个包围球更紧。这是 ZSjs 不替用户自动排序的取舍：
自动排序需要额外的索引映射与生命周期语义，而大多数高密度场景本来就有空间生成顺序。

### 动态实例

- `dynamic: true` 时使用 `DynamicDrawUsage`；否则使用 `StaticDrawUsage`。
- 频繁改矩阵时应只更新真正变化的 chunk，并避免每帧对所有实例重算包围球；
  更高阶的用法可以托管 geometry/material 并在外部做局部失效。
- ZSjs 不把对象池、空间索引和渲染管线绑死；它只提供一块可预测的 GPU 数据面。

## 7. 可见性与生命周期

`ZSViewer` 组合了三个独立的暂停条件：

```text
running (业务层 start/stop)
  && !document.hidden
  && onScreen (IntersectionObserver)
  && !contextLost
```

任一条件不满足时取消当前 rAF；恢复时重置 pacer、计时和自适应采样，避免暂停期间的时间差
影响恢复后的第一帧/统计。

销毁流程：

```text
ZSViewer.dispose()
  ├── 取消 rAF / ResizeObserver / IntersectionObserver / 文档监听
  ├── renderer.dispose()
  ├── forceContextLoss()
  ├── 移除 canvas
  └── 清空事件订阅
```

**场景资源不由 viewer 自动释放**。场景可能被多个 viewer 共享，材质可能被外部引用。
使用 `disposeScene(scene)` 或手动释放。Web Component 的 `disconnectedCallback` 会调用
`viewer.dispose()`，因此把组件从 DOM 移除即释放 GPU 上下文。

## 8. Web Component 桥接

`<zs-viewer>` 生命周期：

```text
constructor       attachShadow + stage（不读取属性，不建 WebGL）
connectedCallback → 读取属性 → new ZSViewer(stage, options)
                    → resolve ready → dispatch zs-ready
disconnectedCallback → viewer.dispose() → resolve/reject pending ready
attributeChanged  → 仅在 viewer 存在时应用变更
```

异常（例如 WebGL2 不可用）会显示内置 fallback，并派发 `zs-error`。
`ready` 是每次连接生命周期对应的 Promise；断开后再次连接会重新创建 viewer。

## 9. 资源所有权

| 资源 | 创建者 | 释放者 |
| --- | --- | --- |
| WebGLRenderer / canvas | `ZSViewer` | `ZSViewer.dispose()` |
| scene / camera | 调用方或 viewer 默认 | 调用方；默认对象随 viewer 失联 |
| geometry / material / texture | 调用方 | 调用方，或 `disposeScene`（按选项） |
| instanced buffer | `ZSInstancedField` | `field.dispose()` |
| DOM / listeners | `ZSViewer` / controls | 对应 `dispose()` |

这个划分牺牲了一点便利，换来共享资源的安全：库不会擅自释放它没有创建的东西。

## 10. 已做的验证

- 13 个 Node 单元测试：
  - quality 覆盖与 clamp、自适应降/升、暂停间隔、禁用模式；
  - frame pacer 在 60/144Hz 上收敛到目标帧率、force/reset；
  - instanced field 的 chunk、包围球、count、颜色、边界与释放；
  - `disposeScene` 的去重与共享资源保护。
- 真实浏览器 CDP 烟测：
  - `<zs-viewer>` ready；
  - 画质切换（auto → eco，DPR 上限与 30fps 生效）；
  - 暂停/恢复；
  - 指针轨道旋转；
  - on-demand 停帧、`invalidate()` 单帧唤醒；
  - 无未捕获异常、无失败网络请求。
- 1440×900 与 390×844/DPR2 的视觉截图检查。

开发环境基准只用于回归，不等于所有设备表现。演示场景与浏览器环境记录在 README。

## 11. 后续方向

- WebGPU 作为可选动态路径：保持 WebGL2 包体不膨胀，失败自动回退；
- OffscreenCanvas / Worker：把渲染从主线程移走，降低 UI 抖动；
- 实例 LOD / GPU 遮挡查询；
- 资源引用计数与 scoped disposal；
- 可选的轻量后处理（FXAA / Bloom），按画质档位启停。

任何新特性都必须满足两个前提：**可观测的收益**与**可关闭的开关**。
低占用不是一个宣传词，而是不能被默认功能破坏的约束。
