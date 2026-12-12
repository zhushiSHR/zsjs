# Changelog

All notable changes are recorded here. The project follows semantic versioning once published.

## 0.1.0 — 2026-12-12

Initial release.

### Runtime

- `ZSViewer` WebGL2 runtime built on Three.js.
- Continuous and on-demand rendering.
- Deadline-based frame pacer; 60fps cap works on 60/120/144Hz displays.
- Automatic `document.hidden` and `IntersectionObserver` suspension.
- Adaptive resolution with overload EMA, cooldown and slow upscaling.
- Device-hint quality presets: `auto`, `eco`, `balanced`, `high`.
- Runtime stats: FPS, CPU render time, draw calls, triangles, geometries, textures, programs.
- WebGL context-loss/restore handling and explicit disposal.

### Components

- `<zs-viewer>` Web Component with reactive attributes, `ready` promise and fallback UI.
- `ZSOrbitControls` with mouse/touch rotate, zoom, pan, damping and optional auto-rotate.
- `ZSInstancedField` with chunked frustum culling, lazy chunks, instance colors and dirty commits.

### Tooling

- TypeScript declarations and single-file ESM build.
- Dependency-free demo server.
- Production demo with a 2,037-building, 4,556-instance scene.
- Node unit tests and a CDP browser smoke test.
- Desktop and mobile visual verification.

### Known limits

- WebGL2 only.
- ESM-only distribution.
- Chunk-level (not per-instance) culling.
- Orbit controls target perspective cameras.
