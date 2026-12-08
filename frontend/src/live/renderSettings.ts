import * as Cesium from 'cesium'

/**
 * Rendering settings shared by every Cesium view (2026-12-08 performance fix).
 *
 * Measured on the development laptop: the browser draws on the integrated Intel UHD GPU, and Cesium's default
 * 4x MSAA halved the frame rate (21 fps -> 44 fps without it). FXAA gives smooth edges for a fraction of the cost,
 * and `powerPreference: 'high-performance'` asks the browser for the discrete GPU (RTX 3050) where it can.
 */
export const VIEWER_PERFORMANCE_OPTIONS = {
  msaaSamples: 1,
  contextOptions: { webgl: { powerPreference: 'high-performance' as const, antialias: false } },
}

export function applyRenderQuality(viewer: Cesium.Viewer): void {
  if (viewer.isDestroyed()) return
  viewer.scene.postProcessStages.fxaa.enabled = true
}
