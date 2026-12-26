import { useState } from 'react';
import { assetLogo, discOf } from '../terminal/logos.js';

// An asset's logo. A missing or broken one leaves the first letter.
// `src` overrides the lookup. Wallet tokens pass theirs, matched by contract, because anyone can name a token USDC.
export default function Coin({ symbol, src: given }) {
  const [broken, setBroken] = useState(false);
  const src = given === undefined ? assetLogo(symbol) : given;
  return (
    <span
      className="av asset-logo"
      aria-hidden="true"
      data-disc={discOf(src)}
      data-l={broken || !src ? symbol?.replace(/^PT-/, '')[0]?.toUpperCase() : ''}
    >
      {src && !broken && <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
    </span>
  );
}
