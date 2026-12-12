import { defineConfig } from 'vite';

export default defineConfig({
  server: { proxy: { '/api': { target: 'http://127.0.0.1:5175', changeOrigin: true } } },
  preview: { proxy: { '/api': { target: 'http://127.0.0.1:5175', changeOrigin: true } } },
});
