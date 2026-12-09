import * as THREE from "three";
import type { OfficeWorld } from "./office-scene.js";
import type { OfficeTexturePack } from "./office-textures.js";

// ─── Renderer wrapper (browser only) ───────────────────────────────────────

export interface OfficeRenderer {
  readonly world: OfficeWorld;
  invalidate(): void;
  resize(): void;
  dispose(): void;
}

/**
 * Thermal-conscious adaptive renderer:
 * - Low-power WebGL context, DPR capped at 1.5, zero runtime shadow maps.
 * - Runs at smooth 30fps while camera is zooming/panning or tasks are active,
 *   steps down to gentle 18fps for ambient office life, and pauses completely
 *   (0fps) when document.hidden is true.
 */
export function createOfficeRenderer(
  canvas: HTMLCanvasElement,
  container: HTMLElement,
  world: OfficeWorld,
  onFrame: (viewW: number, viewH: number) => void,
  textures?: OfficeTexturePack | null,
): OfficeRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "low-power",
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  let viewW = 1;
  let viewH = 1;
  let dirty = true;
  let wasCameraMoving = false;
  let rafId = 0;
  let timerId = 0;
  let disposed = false;
  let contextLost = false;
  let last = performance.now();
  let lastDraw = 0;
  const start = last;

  const scheduleNext = (delayMs: number): void => {
    if (disposed || contextLost || document.hidden) return;
    if (rafId !== 0 || timerId !== 0) return;
    if (delayMs <= 4) {
      rafId = window.requestAnimationFrame(frame);
    } else {
      timerId = window.setTimeout(() => {
        timerId = 0;
        if (!disposed && !contextLost && !document.hidden && rafId === 0) {
          rafId = window.requestAnimationFrame(frame);
        }
      }, delayMs);
    }
  };

  const frame = (now: number): void => {
    rafId = 0;
    if (disposed || contextLost || document.hidden) return;
    const animating = world.isAnimating();
    const highMotion = dirty || world.isCameraMoving();
    const minGap = highMotion ? 1000 / 30 : 1000 / 18;
    if (animating && now - lastDraw < minGap && !dirty) {
      scheduleNext(Math.max(0, minGap - (now - lastDraw)));
      return;
    }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const stillMoving = world.tick(dt, (now - start) / 1000);
    renderer.render(world.scene, world.camera);
    lastDraw = now;
    const nowCameraMoving = world.isCameraMoving();
    if (dirty || nowCameraMoving || wasCameraMoving) {
      onFrame(viewW, viewH);
    }
    wasCameraMoving = nowCameraMoving;
    dirty = false;
    if (stillMoving) {
      const nextHighMotion = world.isCameraMoving();
      const gap = nextHighMotion ? 1000 / 30 : 1000 / 18;
      const elapsed = performance.now() - now;
      scheduleNext(nextHighMotion ? 0 : Math.max(0, gap - elapsed));
    }
  };

  const invalidate = (): void => {
    if (disposed || contextLost) return;
    dirty = true;
    if (timerId !== 0) {
      window.clearTimeout(timerId);
      timerId = 0;
    }
    if (rafId === 0 && !document.hidden) {
      last = performance.now();
      rafId = window.requestAnimationFrame(frame);
    }
  };

  const resize = (): void => {
    if (disposed) return;
    viewW = Math.max(1, container.clientWidth);
    viewH = Math.max(1, container.clientHeight);
    renderer.setSize(viewW, viewH, false);
    world.fit(viewW, viewH);
    invalidate();
  };

  const onVisibility = (): void => {
    if (!document.hidden && !contextLost) invalidate();
  };
  const onContextLost = (ev: Event): void => {
    ev.preventDefault();
    contextLost = true;
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId !== 0) {
      window.clearTimeout(timerId);
      timerId = 0;
    }
  };
  const onContextRestored = (): void => {
    if (disposed) return;
    contextLost = false;
    if (textures) {
      textures.floor.needsUpdate = true;
      textures.wallBack.needsUpdate = true;
      textures.wallLeft.needsUpdate = true;
      textures.kanban.needsUpdate = true;
      textures.skyline.morning.needsUpdate = true;
      textures.skyline.dusk.needsUpdate = true;
      textures.skyline.night.needsUpdate = true;
      textures.screen.idle.needsUpdate = true;
      textures.screen.working.needsUpdate = true;
      textures.screen.needs_you.needsUpdate = true;
      textures.softShadow.needsUpdate = true;
      textures.lampGlow.needsUpdate = true;
      textures.sunShaft.needsUpdate = true;
    }
    resize();
  };

  let ro: ResizeObserver | null = null;
  try {
    document.addEventListener("visibilitychange", onVisibility);
    canvas.addEventListener("webglcontextlost", onContextLost, false);
    canvas.addEventListener("webglcontextrestored", onContextRestored, false);
    ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(container);
    resize();
  } catch (err) {
    disposed = true;
    if (rafId !== 0) window.cancelAnimationFrame(rafId);
    if (timerId !== 0) window.clearTimeout(timerId);
    ro?.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    canvas.removeEventListener("webglcontextlost", onContextLost, false);
    canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
    renderer.dispose();
    throw err;
  }

  return {
    world,
    invalidate,
    resize,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timerId !== 0) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onContextLost, false);
      canvas.removeEventListener("webglcontextrestored", onContextRestored, false);
      world.dispose();
      textures?.dispose();
      renderer.dispose();
      if (!contextLost) {
        try {
          renderer.forceContextLoss();
        } catch {
          // ignore if context was already released by browser
        }
      }
    },
  };
}
