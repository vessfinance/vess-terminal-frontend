import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

import { outDir, revision } from './tacitOrigin.mjs';
const digest = 'fc64cf6bcc310501aa441f0c2837378dad9c36f1645e652af7bc6c36ed84654a';

const parent = new URL(process.env.VESS_TERMINAL_ORIGIN || 'http://127.0.0.1:5173');
if (parent.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(parent.hostname))
  throw Error('HTTPS required');
const headers = {
  'Content-Security-Policy': 'frame-ancestors ' + parent.origin,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

if (!existsSync(outDir)) {
  const temp = mkdtempSync(resolve('tacit-dist.tmp-'));
  try {
    const archive = temp + '/source.tgz';
    if (process.env.TACIT_ARCHIVE) {
      copyFileSync(process.env.TACIT_ARCHIVE, archive);
    } else
      execFileSync('curl', [
        '-fsSL',
        '--proto',
        '=https',
        '--retry',
        '2',
        'https://codeload.github.com/z0r0z/tacit/tar.gz/' + revision,
        '-o',
        archive,
      ]);
    if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== digest)
      throw Error('Unverified Tacit archive');
    const source = temp + '/tacit-' + revision;
    execFileSync('tar', [
      '-xzf',
      archive,
      '-C',
      temp,
      'tacit-' + revision + '/dapp',
      'tacit-' + revision + '/LICENSE',
    ]);
    renameSync(source + '/LICENSE', source + '/dapp/LICENSE');
    // A wallet identity must never fall back to unencrypted session storage.
    const key = source + '/dapp/tab-key.js';
    writeFileSync(
      key,
      readFileSync(key, 'utf8') + "\nif (!CAN_SEAL) throw Error('Secure wallet storage required');\n",
    );
    const root = source + '/dapp';
    // Require a connected wallet on this origin. Never offer key paste or create a site-bound passkey.
    const picker = root + '/trade/sign-in.js';
    writeFileSync(
      picker,
      readFileSync(picker, 'utf8')
        .replace('const pk = session.passkeyAvailable()', 'const pk = false')
        .replace("canPaste = typeof session.open.key === 'function'", 'canPaste = false'),
    );
    const main = root + '/front/main.js';
    writeFileSync(main, readFileSync(main, 'utf8').replaceAll('type="password"', 'type="password" disabled'));
    for (const file of ['/vault/index.html', '/starfish/index.html', '/index.html']) {
      const html = root + file;
      const page = readFileSync(html, 'utf8');
      const app = page.match(
        /<script type="module" src="(\/(?:vault\/app|starfish\/card|front\/main)\.js\?cb=\w+)"><\/script>/,
      );
      if (!app) throw Error('Unrecognized Tacit entry');
      writeFileSync(
        html,
        page
          .replace(
            '</head>',
            `<style>
        [data-in="paste"],[data-in="key"],[data-in="new"],[data-in="passkey"],#ws-paste,header.top .sn,nav.bn,footer,.top .brand { display:none!important }
        .top { justify-content:flex-end!important }
        body{--orange:#87daba}
      </style></head>`,
          )
          .replace('</body>', '<script type="module" src="/vess-ready.js"></script></body>'),
      );
    }
    writeFileSync(
      root + '/vess-ready.js',
      `
      const app = document.querySelector('script[type="module"][src^="/vault/app.js?"],script[type="module"][src^="/starfish/card.js?"],script[type="module"][src^="/front/main.js?"]');
      await import(app.src);
      window.parent.postMessage('tacit-wallet-ready','*');
    `,
    );
    mkdirSync('tacit-dist', { recursive: true });
    renameSync(source + '/dapp', outDir);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
writeFileSync(
  outDir + '/_headers',
  '/*\n' +
    Object.entries(headers)
      .map(([k, v]) => '  ' + k + ': ' + v)
      .join('\n') +
    '\n',
);
console.log('Tacit wallet build', outDir);
