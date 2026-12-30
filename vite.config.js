import { defineConfig } from 'vite';

const API = 'http://127.0.0.1:3001';

// Open the page only when the server is ready. After 30 seconds it opens anyway and shows what is wrong.
const waitForServer = {
  name: 'wait-for-server',
  apply: 'serve',
  async configureServer() {
    for (let i = 0; i < 120; i++) {
      if (await fetch(`${API}/api/health`).then((res) => res.ok, () => false)) return;
      await new Promise((resolve) => { setTimeout(resolve, 250); });
    }
  },
};

export default defineConfig({
  root: 'src',
  plugins: [waitForServer],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
      },
    },
  },
});
