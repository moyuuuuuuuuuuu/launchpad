import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)), '@styles': fileURLToPath(new URL('./src/assets/styles', import.meta.url)) } },
  server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8080' } },
  build: { rollupOptions: { output: { manualChunks: { element: ['element-plus'], vue: ['vue', 'vue-router', 'pinia'] } } } },
  css: { preprocessorOptions: { scss: { additionalData: '@use "@styles/core/mixin.scss" as *;', quietDeps: true } } },
});
