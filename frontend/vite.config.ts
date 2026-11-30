import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const cesiumBuild = 'node_modules/cesium/Build/Cesium'

export default defineConfig({
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        { src: `${cesiumBuild}/Assets`, dest: 'cesium' },
        { src: `${cesiumBuild}/Workers`, dest: 'cesium' },
        { src: `${cesiumBuild}/ThirdParty`, dest: 'cesium' },
        { src: `${cesiumBuild}/Widgets`, dest: 'cesium' },
      ],
    }),
  ],
  server: {
    // pinned to IPv4 loopback + strict port: 'localhost' can resolve to ::1, where another dev server may listen
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:8001' },
  },
  build: {
    chunkSizeWarningLimit: 3000,
  },
})
