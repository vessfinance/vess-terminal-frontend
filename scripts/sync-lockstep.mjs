// Regenerates src/lockstep from a checkout of github.com/cakewinner/lockstep, so Vess opens, closes and prices funding
// positions with exactly the code Lockstep runs. Never edit src/lockstep by hand: change Lockstep, then run
//   node scripts/sync-lockstep.mjs ../lockstep
// What Vess supplies instead (wallet, routing, assets, analytics) lives in src/lockstep-host.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';

const source = process.argv[2];
if (!source || !existsSync(join(source, 'src/lib/execution.ts'))) {
  console.error('Usage: node scripts/sync-lockstep.mjs <path to a lockstep checkout>');
  process.exit(1);
}
const git = (...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--', 'src', 'public')) throw Error('The Lockstep checkout has local changes.');

const entries = [
  'components/OpenPositionModal.tsx',
  'components/OrderDock.tsx',
  'components/Portfolio.tsx',
  'components/useStrategy.ts',
  'lib/protectClient.ts',
  'lib/carryOver.ts',
];
// module → its replacement in src/lockstep-host
const replaced = {
  'lib/walletMemory': 'walletMemory.js',
  'lib/analytics': 'analytics.js',
  'components/ExploreGrid': 'markets.js',
  'components/PortfolioVaults': 'vaults.js',
  'components/ShareCard': 'pieces.jsx',
  'components/TopMarkets': 'pieces.jsx',
  'components/MarketCard': 'pieces.jsx',
  'components/Nav': 'pieces.jsx',
  // Paradex signs in with the Ethereum wallet only
  'lib/starknetWallet': 'starknetWallet.js',
  'lib/starknetAccount': 'starknetWallet.js',
  'next/link': 'link.jsx',
  'next/image': 'image.jsx',
  'posthog-js': 'analytics.js',
};
const packages = [
  'react',
  'react-dom',
  'ethers',
  'starknet',
  '@derivexyz/derive-ts',
  '@derivexyz/derive-ts/codecs',
];
// Lockstep's Portfolio page is a section of Vess's Home, which already shows the wallet, vaults and net worth.
const patches = {
  'components/VenueExecutePanel.tsx': [
    ['Two signatures, no gas. Ethereum, or Starknet (Ready, Braavos). The', 'Two signatures, no gas. The'],
  ],
  'components/Portfolio.tsx': [
    ['gap-4 pt-10 pb-8">', 'gap-4 pb-6">'],
    [
      '<h1 className="text-[44px] leading-none tracking-[-0.05em]">Portfolio</h1>',
      '<h2 className="text-[26px] tracking-[-0.04em]">Funding positions</h2>',
    ],
    [
      '<p className="mt-3 text-text-2">Your positions on',
      '<p className="mt-1 text-sm text-muted">Your positions on',
    ],
    [
      /<span className="flex items-center gap-2 rounded-full border border-line bg-panel py-2[^]*?<\/span>\s*(?=\{anyLoaded \?)/,
      '',
    ],
    [/<Summary loads=.*\/>/, '{forwards.length > 0 && $&}'],
    [' Ready or Braavos reads the Paradex account derived from that Starknet wallet.', ''],
    [/\{wallets\.length === 0 && <p .*Install Ready or Braavos.*<\/p>\}/, ''],
    ['<main className="mx-auto w-full max-w-[1320px] px-4 pb-24 sm:px-8">', '<main>'],
    // Home shows the total, so this card keeps the returns and matches the panels around it
    [/<p className="text-sm text-white\/60">Total value<\/p>\s*<p .*<\/p>\s*/, ''],
    ['mt-8 grid grid-cols-2 gap-4 border-t border-white/10 pt-5', 'grid grid-cols-2 gap-4'],
    ['text-white/50">{k}', 'text-muted">{k}'],
    [
      /function Summary\([^]*?(?=\n\/\*\* "Updated)/,
      (part) =>
        part
          .replace(/rounded-\[28px\] bg-\S+ p-7 text-white sm:p-9/, 'card p-7')
          .replace(/<div className="pointer-events-none[^]*?\/>\s*/, '')
          .replace(/\btext-white\b/g, 'text-text')
          .replace(/\b(bg|border)-white\b/g, '$1-muted')
          .replace(/text-mint/g, 'text-good')
          .replace(/text-\[#ff8a8d\]/g, 'text-bad'),
    ],
    [
      '<SectionTitle title="Open positions" count={forwards.length} />',
      '{forwards.length > 0 && <SectionTitle title="Open positions" count={forwards.length} note="Auto-close shows as on only for positions set up in this browser on Vess. One you opened on lockstep.fund can read as off here while it is still on there." />}',
    ],
    ['The markets paying the most right now are below. Anything you open', 'Anything you open from Yield'],
    [/<div className="mt-5">\s*<TopMarkets \/>\s*<\/div>/, ''],
  ],
};
const target = 'src/lockstep';
rmSync(target, { recursive: true, force: true });

const done = new Set(),
  queue = [...entries];
while (queue.length) {
  const file = queue.pop();
  if (done.has(file)) continue;
  done.add(file);
  const host = '../../lockstep-host/';
  let code = readFileSync(join(source, 'src', file), 'utf8');
  for (const [from, to] of patches[file] || []) {
    const next = code.replace(from, to);
    if (next === code) throw Error(`${file} changed: update the patch for ${from}`);
    code = next;
  }

  code = code.replace(/((?:from|import)\s*\(?\s*)(["'])([@\w./-]+)\2/g, (all, lead, _quote, spec) => {
    const local = spec.startsWith('@/')
      ? spec.slice(2)
      : spec.startsWith('.')
        ? normalize(join(dirname(file), spec))
        : null;
    const stand = replaced[local || spec];
    if (stand) return `${lead}"${host}${stand}"`;
    if (!local) {
      if (!packages.includes(spec)) throw Error(`${file} imports ${spec}: add it to packages or replaced`);
      return all;
    }
    const found = ['.ts', '.tsx'].map((x) => local + x).find((x) => existsSync(join(source, 'src', x)));
    if (!found) throw Error(`${file}: can't resolve ${spec}`);
    queue.push(found);
    return `${lead}"../${local}"`;
  });

  const uses = [];
  const swap = (pattern, to, name) => {
    const next = code.replace(pattern, to);
    if (next !== code && name && !uses.includes(name)) uses.push(name);
    code = next;
  };
  swap(/window\.ethereum/g, 'hostEthereum', 'hostEthereum');
  swap(/process\.env\./g, 'hostEnv.', 'hostEnv');
  // modals render into a container that carries the scoped styles
  swap(/document\.body,\n/g, 'hostPortal(),\n', 'hostPortal');
  swap(/(["'`])\/(venues|vaults)\/(?=[^"'`]*\.(?:png|svg|\$))/g, '$1/lockstep/$2/');
  swap(/(["'`])\/api\/margin\1/g, '"/api/yield/margin"');
  if (file.endsWith('.tsx')) {
    // Lockstep is light, Vess is dark: "ink" surfaces keep readable text on them in either
    swap(/\b(text|bg|border)-white\b/g, '$1-onink');
    swap(/\bbg-text\b/g, 'bg-ink');
    swap(/\bbg-black\/85\b/g, 'bg-ink/85');
    swap(/#ff8a8d/g, '#a01f27');
  }
  if (uses.length) {
    const line = `import { ${uses.join(', ')} } from "${host}host.js";\n`;
    code = /^"use client";/.test(code) ? code.replace(/^"use client";\n/, line) : line + code;
  }
  const outFile = join(target, file);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `// Generated by scripts/sync-lockstep.mjs. Do not edit.\n${code}`);
}
for (const dir of ['venues', 'vaults']) {
  rmSync(join('public/lockstep', dir), { recursive: true, force: true });
  cpSync(join(source, 'public', dir), join('public/lockstep', dir), { recursive: true });
}
const commit = git('rev-parse', 'HEAD');
writeFileSync(join(target, 'COMMIT'), `${commit} ${git('log', '-1', '--format=%cI')}\n`);
console.log(`${done.size} modules from ${basename(source)} ${commit.slice(0, 7)}`);
