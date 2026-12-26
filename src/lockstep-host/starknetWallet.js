// Vess doesn't offer Starknet wallets (Ready, Braavos). Paradex accounts come from the connected Ethereum wallet, so
// none is ever listed and Lockstep's panels show only that way in.
const off = async () => {
  throw Error('Connect with your Ethereum wallet.');
};
export const starknetWallets = () => [];
export const walletName = (w) => w.name || w.id;
export const connectStarknet = off;
export const signTypedData = off;
export const accountSupport = off;
