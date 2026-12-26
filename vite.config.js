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
// The trading modules hold the wallet session, open orders and timers. Swapping one of them into a running page would
// leave two copies, and the second one has no wallet. Reload the page instead. Components and styles still update in place.
const reloadTerminal = {
  name: 'reload-terminal-modules',
  hotUpdate({ file }) {
    if (this.environment.name !== 'client' || !/\/src\/terminal\//.test(file)) return;
    this.environment.hot.send({ type: 'full-reload' });
    return [];
  },
};
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VESS_');
  const backend = { target: env.VESS_API_URL || 'http://127.0.0.1:3000', changeOrigin: true };
  const proxy = { '/api': backend, '/health': backend };
  return {
    plugins: [
      react(),
      tailwindcss(),
      reloadTerminal,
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
