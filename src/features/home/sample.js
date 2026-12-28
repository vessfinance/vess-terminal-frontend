import history from './history.sample.json';

// What Home looks like once money is in it. Shown until a wallet is connected.
export const sample = {
  net: 28724.3,
  change: history.net.at(-1) - history.net[0],
  profit: 174.15,
  profitNote: 'Past month',
  history: history.net,
  dates: history.net.map((_, i, all) => Date.now() - (all.length - 1 - i) * 864e5),
  groups: [
    {
      key: 'Yield',
      summary: '2 strategies',
      value: 2638.41,
      profit: 63.08,
      trend: history.Yield,
      items: [
        {
          icon: 'ETH',
          name: 'ETH strategy',
          detail: '−$88.40 options, +$89.50 perp, +$17.30 funding',
          value: 1138.4,
          profit: 18.4,
        },
        { name: 'Orchard vault', detail: 'Stocks, indices and oil', value: 1500.01, profit: 44.68 },
      ],
    },
    {
      key: 'Credit',
      summary: '1 deposit, 1 loan, 1 multiplied',
      value: 7919.38,
      profit: 21.73,
      trend: history.Credit,
      items: [
        { icon: 'USDC', name: 'Lending 5,000 USDC', detail: 'Morpho on Base, 4.30%', value: 5000, profit: 17.67 },
        {
          icon: 'USDC',
          name: 'Borrowing 2,000 USDC',
          detail: 'Aave on Arbitrum, 4.33%, against 2.5 ETH',
          value: 1919.38,
          profit: -7.12,
        },
        {
          icon: 'siUSD',
          name: 'PT-siUSD, multiplied',
          detail: 'Morpho on Ethereum, 13.60%',
          value: 1000,
          profit: 11.18,
        },
      ],
    },
    {
      key: 'Perps',
      summary: '2 positions',
      value: 1408.26,
      profit: 39.89,
      trend: history.Perps,
      items: [
        { icon: 'BTC', name: 'Long BTC, 5×', detail: '0.0424 BTC on Hyperliquid', value: 456.46, profit: 56.88 },
        { icon: 'ETH', name: 'Short ETH, 3×', detail: '0.64 ETH on Hyperliquid', value: 311.8, profit: -16.99 },
        { icon: 'USDC', name: 'Free USDC', detail: 'On Hyperliquid, ready to trade', value: 640 },
      ],
    },
    {
      key: 'Options',
      summary: '3 positions',
      value: 1923.7,
      profit: 49.45,
      trend: history.Options,
      items: [
        { icon: 'ETH', name: 'ETH above $1,800', detail: 'Bought call, ends 26 Feb', value: 184.7, profit: 16.3 },
        {
          icon: 'BTC',
          name: 'BTC below $44,000',
          detail: 'Bought put, ends 29 Jan',
          value: 171.25,
          profit: -19.25,
        },
        {
          icon: 'ETH',
          name: 'Sell 1 ETH at $1,700',
          detail: 'Covered call, ends 29 Jan',
          value: 1567.75,
          profit: 52.4,
        },
      ],
    },
    {
      key: 'Wallet',
      summary: '5 tokens',
      value: 14834.55,
      trend: history.Wallet,
      items: [
        { icon: 'USDC', name: '4,000 USDC', detail: 'On Base', value: 4000 },
        { icon: 'ETH', name: '3.2 ETH', detail: 'On Ethereum', value: 5016.8 },
        { icon: 'USDC', name: '2,400 USDC', detail: 'On Ethereum', value: 2400 },
        { icon: 'USDT', name: '1,850 USDT', detail: 'On Arbitrum', value: 1850 },
        { icon: 'ETH', name: '1 ETH', detail: 'On Base', value: 1567.75 },
      ],
    },
  ],
};
