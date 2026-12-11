import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig({
  plugins: [vue()],
  server: { port: 5174, proxy: { '/api': { target: 'http://127.0.0.1:7194', changeOrigin: true,
    configure(proxy) { proxy.on('proxyReq', request => request.setHeader('Origin', 'http://127.0.0.1:7194')); } } } },
  build: { rollupOptions: { output: { entryFileNames: 'assets/admin.js', assetFileNames: 'assets/admin[extname]', inlineDynamicImports: true } } },
});
