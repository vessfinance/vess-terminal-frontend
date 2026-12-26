// Where each asset's logo lives. Generated on 25 Dec 2026 by loading every listed market's image and keeping the first
// source that answered. The first letter names the host. Anything not listed follows the rule in logoOf below, and a
// logo that fails to load leaves the first letter of the name.
const HOSTS = {
  h: ['https://app.hyperliquid.xyz/coins/', '.svg'],
  t: ['https://s3-symbol-logo.tradingview.com/', '--big.svg'],
  f: ['https://financialmodelingprep.com/image-stock/', '.png'],
  m: ['https://cdn.morpho.org/assets/logos/', '.svg'],
  b: ['https://bin.bnbstatic.com/static/assets/logos/', '.png'],
  c: ['https://coin-images.coingecko.com/coins/images/', ''],
  p: ['https://storage.googleapis.com/prod-pendle-bucket-a/images/uploads/', '.svg'],
};
const full = (code) => {
  if (!code || code[0] === '/') return code;
  const [start, end] = HOSTS[code[0]];
  return start + code.slice(1) + end;
};
// Tokens in Credit, Options, Yield and the wallet.
const ASSETS = {
  BTCB: 'c14108/large/Binance-bitcoin.png',
  WBNB: 'c12591/large/binance-coin-logo.png',
  slisBNB: 'c31101/large/slisBNB_200x200.png',
  asBNB: 'c54129/large/asBNB.png',
  wBETH: 'c30061/large/wbeth-icon.png',
  U: 'c71157/large/united-stables-logo.jpg',
  lisUSD: 'c26947/large/Coingecko_profile_lisUSD_200x200_%281%29.png',
  USDx: 'pc6288164-ac79-49c9-90c7-20a01b09addc',
  sUSDx: 'p27948588-f8dc-438c-8904-cfc19cfe84d0',
  USDfr: 'p54950861-e9f3-42a4-a45d-1cf52729bd2c',
  aptUSD: 'p2348f80c-3308-476c-b839-3f0e2a7759e9',
  GHO: 'c30663/large/gho-token-logo.png',
  'USD₮0': 'musdt0',
  sUSDE: 'msusde',
  USDat: 'c102172645/large/usdat.png',
  USDai: 'c55857/large/USDai_Token_Full_Glyph.png',
  srUSDe: 'mpt-srusde',
  'mF-ONE': 'c66975/large/mfone-logo.png',
  AA_FalconXUSDC: 'maafalconxusdc',
  LHYPE: 'hHYPE',
  UPUMP: 'hPUMP',
  SP500: 'tindices/s-and-p-500',
  WAVAX: 'hAVAX',
  sAVAX: 'hAVAX',
  WPOL: 'hPOL',
  WTI: 'tcrude-oil',
  ETH: '/coin-eth.png',
  BTC: 'hBTC',
  SOL: 'hSOL',
  HYPE: 'hHYPE',
  ENA: 'hENA',
  MORPHO: 'hMORPHO',
  SYRUP: 'hSYRUP',
  ZEC: 'hZEC',
  VVV: 'hVVV',
  XRP: 'hXRP',
  PUMP: 'hPUMP',
  LIT: 'hLIT',
  AAVE: 'hAAVE',
  LINK: 'hLINK',
  PURR: 'hPURR',
  UNI: 'hUNI',
  NVDA: 'hxyz:NVDA',
  GOOGL: 'hxyz:GOOGL',
  SNDK: 'hxyz:SNDK',
  TSLA: 'hxyz:TSLA',
  USDC: '/coin-usdc.png',
  ADA: 'hADA',
  US500: 'tindices/s-and-p-500',
  US100: 'tindices/nasdaq-100',
  ANT: 'tanthropic',
  DRV: 'c52889/large/Token_Logo.png',
  CL: 'tcrude-oil',
  XAU: 'tmetal/gold',
  CC: 'hCC',
};
// Marks without a background of their own. Pale ones get a dark disc and dark ones a light disc, the same in both themes.
const discs = (codes) => codes.split(' ').map(full);
const ON_DARK = new Set(
  discs(
    'hHYPE hIO hSTABLE hSOPH hS hSAGA hXPL hACE hGAS hWLFI fAPP fLMT fBA fQQQ fMARA fV fDIS fUBER fONDS fFLNC fSNAP fAMZN fGME fSPY c55484/large/ICNT_token_%281%29_%281%29.png',
  ),
);
const ON_LIGHT = new Set(
  discs(
    'hCFX hXRP hWLD hNEAR hONDO hDYM hAR hXLM hGALA hMEGA hNIL hBIGTIME hSEI hADA fU fNVO fNU fJPM fQCOM fXBI fPYPL fBE c3014/large/AVA_Logo_160x160px_Black.png c17753/large/RARE.png c69339/large/Layer_1_%284%29.png c752/large/numeraire.png c37869/large/New_Logo_SQD_Icon.png',
  ),
);
export const discOf = (src) => (ON_DARK.has(src) ? 'dark' : ON_LIGHT.has(src) ? 'light' : undefined);
// Perp markets where the plain rule does not find the logo.
// prettier-ignore
const MARKETS = {"ETH":"/coin-eth.png","4":"c69728/large/4-logo.jpg","XYZ100":"tindices/nasdaq-100","XAU":"tmetal/gold","XAG":"tmetal/silver","CL":"tcrude-oil","COPPER":"tmetal/copper","NATGAS":"tnatural-gas","SMSN":"tsamsung","XPT":"tmetal/platinum","URNM":"fURNM","XPD":"tmetal/palladium","SOFTBANK":"tsoftbank","HYUNDAI":"thyundai","BRENTOIL":"tcrude-oil","US500":"tindices/s-and-p-500","PURRDAT":"hPURR_USDC","BIRD":"fBIRD","EBAY":"fEBAY","ARM":"fARM","EWT":"fEWT","QNT":"c3370/large/5ZOu7brX_400x400.jpg","AVGO":"hpara:AVGO","BE":"fBE","QCOM":"fQCOM","BOT":"fBOT","IBIDEN":"tibiden","KSTR":"fKSTR","MRNA":"fMRNA","XBI":"fXBI","ACN":"fACN","ANT":"tanthropic","NU":"fNU","MELI":"fMELI","TENCENT":"ttencent","APP":"fAPP","ADVANTEST":"tadvantest","OPENAI":"topenai","U":"fU","ANDURIL":"tanduril","PEPE":"hPEPE","SHIB":"hSHIB","BONK":"hBONK","LUNC":"hLUNC","PEOPLE":"c20612/large/GN_UVm3d_400x400.jpg","FLOKI":"hFLOKI","NEIRO":"hNEIRO","ANTH":"tanthropic","IONQ":"fIONQ","TCNT":"fTCNT","PRL":"c102172470/large/Symbol_-_Mango_%281%29.png","XIAOMI":"txiaomi","NVDL":"fNVDL","LMT":"fLMT","BA":"fBA","10Y":"tcountry/US","30Y":"tcountry/US","2Y":"tcountry/US","IGV":"fIGV","SOFI":"fSOFI","CIFR":"fCIFR","TREAD":"c102174405/large/TREAD_token_mark_500x500_black.png","DRV":"c52889/large/Token_Logo.png","GDX":"fGDX","VAR":"fVAR","DOLO":"c54710/large/DOLO-small.png","SPX6900":"c31401/large/centeredcoin_%281%29.png","CRO":"c7310/large/CRO.png","OKB":"c4463/large/WeChat_Image_20220118095654.png","XAUT.V2":"tmetal/gold","WTIOIL":"tcrude-oil","US100":"tindices/nasdaq-100","BAT":"c677/large/basic-attention-token.png","USD/JPY":"tcountry/JP","USD/CAD":"tcountry/CA","XTZ":"c976/large/Tezos-logo.png","GOOGL_1":"fGOOGL","GME_1":"fGME","AMZN_1":"fAMZN","TSLA_1":"fTSLA","DIA":"tindices/dow-30","USD/CNH":"tcountry/CN","USD/SGD":"tcountry/SG","EUR/AUD":"tcountry/EU","GBP/CAD":"tcountry/GB","GBP/JPY":"tcountry/GB","BTCDEGEN":"hBTC","ETHDEGEN":"/coin-eth.png","SOLDEGEN":"hSOL","XRPDEGEN":"hXRP","BNBDEGEN":"hBNB","BANANAS31":"c52230/large/Banana_token_image.png","B":"c55974/large/T7asvmCb_400x400.jpg","FLUID":"c14688/large/Frame_1686566116_%281%29_%281%29.png","NFLX_1":"fNFLX","HYPEDEGEN":"hHYPE","XDC":"c2912/large/xdc-icon.png","DOGEDEGEN":"hDOGE","BTC1000":"hBTC","ETH1000":"/coin-eth.png","POLDEGEN":"hPOL","FOLKS":"c70268/large/1000331462.png","DATA":"c54035/large/CMC_%281%29.png","USDCAD":"tcountry/CA","NIGHT":"c71015/large/midnight.png","AUDUSD":"tcountry/AU","RAY":"c13928/large/PSigc4ie_400x400.jpg","RAIL":"c16840/large/railgun.jpeg","NZDUSD":"tcountry/NZ","USDCHF":"tcountry/CH","CTR":"c102173169/large/CTR.png","GBPUSD":"tcountry/GB","EVAA":"c69601/large/evaa.png","HYUNDAIUSD":"thyundai","CAP":"c102174107/large/cap.jpg","XCU":"tmetal/copper","ARC":"c52701/large/u312bPNA_400x400.jpg","STONK":"c102175239/large/tscmgapqpfx5j4hu8gbs3aj85s7a.","USDKRW":"tcountry/KR","RIVER":"c69318/large/river-token.png","USDJPY":"tcountry/JP","US10Y":"tcountry/US","NMR":"c752/large/numeraire.png","EURUSD":"tcountry/EU","SAMSUNGUSD":"tsamsung","FF":"c69121/large/ff.png","WEN":"fWEN","FUN":"c761/large/FUN.png","BR":"c54908/large/BR_200px.png","NVO":"fNVO","BLUAI":"c70201/large/bluwhale.png","哈基米":"c69928/large/zcslpjiz4jgzaot9e2f7ltpvgge9.","ENJ":"c1102/large/Symbol_Only_-_Purple.png","ALCH":"c52302/large/small-logo.png","GTC":"c15810/large/gitcoin.png","ONDS":"fONDS","ATH":"c36179/large/logogram_circle_dark_green_vb_green_%281%29.png","DUSK":"c5217/large/image_widget_biddfvxd454b1.png","ZCAT":"c102176753/large/zcat.webp","FLOCK":"c53178/large/FLock_Token_Logo.png","ONT":"c3447/large/ONT.png","SI":"c102178943/large/q628w8jis4oj4kojo982rwo68rje.","ONG":"c5716/large/ONG_logo.png","DNA":"c102179566/large/dna.png","ASTS":"fASTS","SENT":"c70508/large/SENTIENT-Icon-BlushForce-L.png","M":"c53247/large/square-bg-transparent.png","TA":"c67453/large/trusta.jpg","USD1":"c54977/large/USD1_1000x1000_transparent.png","BSB":"c102172257/large/bsb_400x400.jpg","BARD":"c68404/large/bard.png","BICO":"c21061/large/biconomy_logo.jpg","BASED":"c71361/large/based-logo-200x200.png","SKYAI":"c55294/large/1.png","THETA":"c2538/large/theta-token-logo.png","ON":"c70231/large/orochi_network.png","MVLL":"fMVLL","NAORIS":"c67595/large/naoris.jpg","SXT":"c55424/large/sxt-token_circle.jpg","TRADOOR":"c68862/large/tradoor.png","AIOT":"c55349/large/okzoo.jpg","STO":"bSTO","UBER":"fUBER","SHELL":"c54374/large/myshell.jpg","YFI":"c11849/large/yearn.jpg","TOSHI":"c31126/large/Toshi_Logo_-_Circular.png","RONIN":"c20009/large/photo_2024-04-06_22-52-24.jpg","SPK":"c38637/large/Spark-Logomark-RGB.png","LIGHT":"c69521/large/bitlight.png","H":"c66811/large/H_tokenLogo_original.png","BANK":"c55250/large/lorenzo.jpg","MTL":"c763/large/Metal.png","PROS":"c102172947/large/pharos_400x400.jpg","KUAISHOU":"tkuaishou-technology","BILL":"c68464/large/billions.png","RARE":"c17753/large/RARE.png","THE":"bTHE","ZKC":"bZKC","ARIA":"c68392/large/aria.png","BMT":"c52778/large/background-square.png","ARX":"c54948/large/Arcium_Logomark_04_400x400_circle.png","AVA":"c3014/large/AVA_Logo_160x160px_Black.png","KNC":"c14899/large/RwdVsGcw_400x400.jpg","COLLECT":"c71291/large/collect.png","AXTI":"fAXTI","CLANKER":"c51440/large/CLANKER.png","SAHARA":"c66681/large/Token_Logo_3x.png","BAN":"c51100/large/ban.jpg","RE":"c102173708/large/RE-Token.png","ORCA":"c17547/large/Orca_Logo.png","MMT":"c69899/large/4_icon_PFP_RGB.png","UVXY":"fUVXY","TUT":"c54299/large/image_2025-02-08_18-56-13.png","VERONA":"c102174064/large/verona_logo.jpg","ENSO":"bENSO","ELSA":"c71623/large/Red_circle_white_logo_512x512_%281%29.png","GWEI":"c71375/large/ethgas_token_200.png","COTI":"c2962/large/Coti.png","MARSCOIN":"c102175246/large/1000299474.png","SLX":"c71128/large/slx.png","TOWNS":"bTOWNS","MANA":"c878/large/decentraland-mana.png","G":"c39200/large/gravity.jpg","SIGN":"c55303/large/sign.jpg","AIGENSYN":"bAIGENSYN","LUNA2":"c25767/large/01_Luna_color.png","UP":"c71531/large/Logo_Mark_200.png","LPT":"c7137/large/badge-logo-circuit-green.png","O":"c102173974/large/o1.png","PIEVERSE":"c68773/large/pieverse.png","HPE":"fHPE","RAVE":"c70544/large/coin.jpeg","ADBE":"fADBE","TURTLE":"bTURTLE","ICNT":"c55484/large/ICNT_token_%281%29_%281%29.png","SYN":"c18024/large/synapse_social_icon.png","V":"fV","RIF":"c7460/large/8befc44a46c247e8a3f7fc8abba586b1_%283%29.png","XPIN":"c68422/large/xpin.png","MANTRA":"c102172151/large/OM_Token_Primary-1K.png","BAS":"c67419/large/bas.jpg","PAYP":"fPAYP","币安人生":"c69848/large/%E5%B8%81%E5%AE%89%E4%BA%BA%E7%94%9F.png","FIDA":"c13395/large/bonfida.png","AIN":"c67034/large/ain.jpg","COW":"c24384/large/CoW-token_logo.png","KITE":"c70426/large/KITE-ICON.png","LUMIA":"c50867/large/lumia.jpg","GIGGLE":"c69414/large/giggle-fund.jpg","BLESS":"c69339/large/Layer_1_%284%29.png","XAN":"c69380/large/Anoma_CG2_-_200x200.png","ONE":"c67058/large/Group.png","STRN":"c102180591/large/Frame_2147225000.png","ALLO":"c70609/large/allo-token.png","IDOL":"c66490/large/meet48.jpg","ZBT":"c69446/large/zbt.png","LAB":"c70014/large/lab.png","ZAMA":"c70921/large/zama.png","GPS":"c53686/large/Separate_logo%EF%BC%88green%EF%BC%89.png","PHA":"c12451/large/phala.png","TAG":"c53206/large/IMG_3196.png","TREE":"c33727/large/circle_green.png","ESP":"c67626/large/espresso.jpg","PLUME":"c53623/large/PLUME_%281%29.png","APR":"c70220/large/capricorn.jpg","JASMY":"c13876/large/JASMY200x200.jpg","MEITUAN":"tmeituan","IOTX":"c3334/large/20250731-171811.png","B2":"c55433/large/bsquared.jpg","EUL":"c26149/large/Coingecko_logo_%281%29.png","OPG":"c102172863/large/coingecko_logo.png","WMT":"fWMT","LSK":"c385/large/LSK-logo.png","XNY":"c66837/large/xny-social-avatar.png","PREDICT":"c102179849/large/predict_fun.png","BREV":"c71219/large/brevis-circle_200x200.png","AUCTION":"c13860/large/1_KtgpRIJzuwfHe0Rl0avP_g.jpeg","BEL":"bBEL","MUBARAK":"c54857/large/DKjv3dc6_400x400.jpg","TLM":"bTLM","BEAT":"c70428/large/audiera.png","CFG":"c55913/large/centrifuge.jpg","IOST":"c2523/large/IOST.png","ZEST":"c102173294/large/zest.jpg","BROCCOLI714":"bBROCCOLI714","SAMSUNG":"tsamsung","WET":"c70397/large/720oatTU_400x400.jpg","POWR":"c1104/large/Powerledger_Token_logo_%281%29.png","EDGE":"c102172616/large/edgex.png","龙虾":"c102172215/large/bvnt2zqtx33e6at5pm5marta4070.","POWER":"c70944/large/power.png","EDEN":"c68283/large/eden.png","ERA":"c54475/large/Token_Logo.png","F":"c52186/large/synfutures_f_token_light_200.png","TRUTH":"c69599/large/truth.png","FLUX":"c5163/large/Flux_symbol_blue-white.png","ARPA":"c8506/large/9u0a23XY_400x400.jpg","EDU":"c29948/large/EDU_Logo.png","GENIUS":"c71660/large/genius.png","CHEEMS":"c30376/large/Hg4_Lhbg_400x400.jpg","ARKM":"c30929/large/Arkham_Logo_CG.png","C":"c67281/large/chainbase.jpg","TAC":"c102180330/large/tac-logo.png","AXL":"c27277/large/V-65_xQ1_400x400.jpeg","GUN":"bGUN","KGEN":"c69816/large/kgen.png","PEARL":"c102173580/large/pearl.png","SQQQ":"fSQQQ","XEC":"c16646/large/Logo_final-22.png","AT":"c70222/large/apro.png","BRKB":"fBRKB","KOMA":"c50902/large/IMG_7580.jpeg","RED":"c53640/large/RedStone_Logo_New_White.png","AKE":"c68410/large/akedo.png","API3":"c13256/large/Api3-Token.png","TAIKO":"c38058/large/icon.png","Q":"c68793/large/quack_ai.png","RLC":"c646/large/pL1VuXm.png","PROM":"c8825/large/Ticker.png","PORTAL":"c35436/large/portal.jpeg","BIRB":"c69732/large/birb-logo.jpg","VANA":"c51404/large/vana-logo-200x200.png","DIS":"fDIS","XDP":"c102175227/large/03_Doppler_Symbol_Gradient_onDark_withBG.png","DEXE":"c12713/large/DEXE_token_logo.png","ROSE":"c13162/large/200x200_%28Rounded%29.png","ALICE":"c14375/large/alice_logo.jpg","SPACE":"c68297/large/download.png","RPL":"c2090/large/rocket_pool_%28RPL%29.png","TAKE":"c68577/large/overtake.png","FRAX":"c13422/large/LFRAX.png","CLO":"c69987/large/clovis_logo_200x200.png","HOLO":"c68845/large/holo.png","HUMA":"c29215/large/huma.png","SOMI":"c68061/large/somi-token-roundel-1.png","CRM":"fCRM","AEVO":"c35893/large/aevo.png","OPEN":"c67482/large/open.png","VELVET":"c67194/large/velvet.jpg","CARDS":"c68728/large/cards-logo.jpeg","FIGHT":"c70650/large/FIGHT_Token_Icon_200x200.png","SLP":"c10366/large/SLP.png","AWE":"c8713/large/awe-network.jpg","CAT":"c39765/large/Dv9GheV0_400x400.jpg","牛来":"c102175567/large/niulai.webp","ID":"c29468/large/sid_token_logo_%28green2%29.png","FLOW":"c13446/large/5f6294c0c7a8cda55cb1c936_Flow_Wordmark.png","SOON":"c55124/large/red_2.PNG","AXIS":"c102178869/large/axisrobotics.png","GRVT":"c102172513/large/grvt_400x400.jpg","STAR":"c102173394/large/starpower.png","TRUST":"c55976/large/intuition_trust.jpg","HOME":"c54873/large/defi-app.png","OPN":"bOPN","CSCO":"fCSCO","METIS":"c15595/large/Metis_Black_Bg.png","SAPIEN":"c68423/large/logo.png","PIPPIN":"c51589/large/pippin_logo.png","JCT":"c70608/large/janction.png","UB":"c69108/large/unibase.png","WAL":"c54914/large/Walrus_Token_Full_Color_200x200.png","KAT":"c70225/large/800x800_mark_blue.png","DOS":"c102175433/large/DOS.png","COAI":"c69447/large/coai.png","ACU":"c34367/large/Acurast-symbol-dark-bg.png","FORM":"c54912/large/four.jpg","STEEM":"c398/large/steem.png","UAI":"c70521/large/uai.png","SIREN":"c54479/large/siren.png","BTCDOM":"c1/large/bitcoin.png","HD":"fHD","CT":"c102178899/large/CT.png","ZIL":"c2687/large/Zilliqa-logo.png","LA":"c55550/large/Lagrange-logo-png-gradient.png","SOLV":"c27987/large/solv.jpg","IRYS":"c70808/large/irys.png","JELLYJELLY":"c54087/large/jellyjelly-logo.webp","BTR":"c55177/large/App_Logo.png","STXX":"bSTX","YB":"c54871/large/yieldbasis_400x400.png","PARTI":"bPARTI","BTW":"c71205/large/BTW_Token_200x200.png","SQD":"c37869/large/New_Logo_SQD_Icon.png","FLNC":"fFLNC","MAGMA":"c71100/large/magma.png"};

export const assetLogo = (symbol) => {
  if (!symbol) return null;
  const name = symbol.replace(/^PT-/, '').replace(/-\d{1,2}[A-Z]{3}\d{4}$/, '');
  return full(ASSETS[name] || 'm' + name.toLowerCase());
};
// The places people use through Vess.
const PROTOCOLS = {
  Orchard: '/lockstep/vaults/orchard.svg',
  Lagoon: '/lockstep/vaults/lockstepUSDC.svg',
  T3tris: '/lockstep/vaults/lockstepUSDC.svg',
  Derive: '/lockstep/venues/derive.png',
  Aave: 'aave.png',
  'Aave v4': 'aave.png',
  Spark: 'spark.jpg',
  Sky: 'sky.jpg',
  Morpho: 'morpho.png',
  Compound: 'compound.png',
  Fluid: 'fluid.png',
  Euler: 'euler-v2.png',
  Venus: 'venus.jpg',
  Curve: 'curve.png',
  Liquity: 'liquity.jpg',
  Lista: 'lista-dao.png',
  Pendle: 'pendle.jpg',
  'DeFi Saver': 'defi-saver.jpg',
  Hyperliquid: 'hyperliquid.png',
  GMX: 'gmx.png',
  gTrade: 'gains-network.png',
  Rysk: 'rysk-finance.jpg',
  KyberSwap: 'kyberswap.png',
  Relay: 'relay.jpg',
  Across: 'across.png',
};
export const protocolLogo = (name) => {
  const file = PROTOCOLS[name];
  return !file || file[0] === '/' ? file || null : 'https://icons.llama.fi/' + file;
};
// rows: every venue's listing of one market.
export function marketLogo(symbol, rows = []) {
  if (MARKETS[symbol]) return full(MARKETS[symbol]);
  const hl = rows.find((r) => r.v === 'hl');
  const crypto = !rows.length || rows[0].c === 'crypto';
  return full(hl ? 'h' + hl.id : (crypto ? 'h' : 'f') + symbol);
}
// For the lists that are written as text. A broken image is removed, which uncovers the letter.
export function marketIcon(symbol, rows) {
  const src = marketLogo(symbol, rows),
    disc = discOf(src);
  return `<span class="av asset-logo" aria-hidden="true" data-l="${symbol[0]}"${disc ? ` data-disc="${disc}"` : ''}><img src="${src}" alt="" loading="lazy" referrerpolicy="no-referrer" data-token-logo></span>`;
}
