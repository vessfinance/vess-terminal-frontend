import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview } from 'vite';

export const revision = '1ec457e8892b094577ce0128a0e6800ca30bc08d';
export const outDir = resolve('tacit-dist', revision + '-vess4');

// Development only. A production terminal requires its own HTTPS signing origin.
export function localTacit() {
  const marker = outDir + '/vess-ready.js';
  const prepared = existsSync(marker);
  return {
    name: 'local-tacit',
    apply: 'serve',
    config: () =>
      prepared
        ? { define: { 'import.meta.env.VITE_TACIT_ORIGIN': JSON.stringify('http://127.0.0.1:5195') } }
        : undefined,
    async configureServer(server) {
      if (!prepared) {
        // The wallet can be prepared after Vite has started.
        server.watcher.add(marker);
        server.watcher.on('add', (file) => {
          if (file === marker) void server.restart();
        });
        return;
      }
      const wallet = await preview({
        configFile: false,
        publicDir: false,
        appType: 'mpa',
        build: { outDir },
        preview: {
          host: '127.0.0.1',
          port: 5195,
          strictPort: true,
          cors: false,
          headers: {
            'Content-Security-Policy': 'frame-ancestors http://127.0.0.1:5173 http://localhost:5173',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      });
      server.httpServer?.once('close', () => wallet.httpServer.close());
    },
  };
}
