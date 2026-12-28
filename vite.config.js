import { localTacit } from './scripts/tacitOrigin.mjs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function serveTerminal(server) {
  server.middlewares.use((req, _res, next) => {
    const [path] = req.url.split('?');
    if (path === '/' || path === '/index.html') req.url = '/terminal.html' + req.url.slice(path.length);
    next();
  });
}
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VESS_');
  const proxy = { '/api': { target: env.VESS_API_URL || 'http://127.0.0.1:3000', changeOrigin: true } };
  return {
    worker: { format: 'es' },
    resolve: { alias: { assert: 'assert/', stream: 'readable-stream' } },
    plugins: [
      react(),
      localTacit(),
      tailwindcss(),
      { name: 'terminal-entry', configureServer: serveTerminal, configurePreviewServer: serveTerminal },
    ],
    server: { proxy, port: 5173, strictPort: true },
    preview: { proxy, port: 4173, strictPort: true },
    build: {
      rolldownOptions: {
        input: 'terminal.html',
        output: {
          codeSplitting: { groups: [{ name: 'ethers', test: /node_modules\/(ethers|@noble|@adraffy)\// }] },
        },
      },
    },
  };
});
