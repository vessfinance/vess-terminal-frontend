import { Buffer } from 'buffer';
import process from 'process';
import { ed25519 } from '@noble/curves/ed25519';

// Only the note builder needs Node globals. Keep them out of the terminal and wallet.
Object.assign(globalThis, { Buffer, process, global: globalThis });
self.onmessage = async ({ data: { address, amount, token, chainId } }) => {
  try {
    const { RailgunEngine, ShieldNoteERC20, ByteUtils } = await import('@railgun-community/engine');
    const recipient = RailgunEngine.decodeAddress(address);
    const { chain, masterPublicKey, viewingPublicKey } = recipient;
    if (
      RailgunEngine.encodeAddress(recipient) !== address ||
      (chain && (chain.type !== 0 || chain.id !== chainId)) ||
      masterPublicKey <= 0n ||
      masterPublicKey >= 21888242871839275222246405745257275088548364400416034343698204186575808495617n
    )
      throw Error();
    const point = ed25519.ExtendedPoint.fromHex(viewingPublicKey);
    if (point.isSmallOrder() || !point.isTorsionFree()) throw Error();
    if (amount === undefined) return self.postMessage(true);
    const note = new ShieldNoteERC20(masterPublicKey, ByteUtils.randomHex(16), amount, token);
    self.postMessage(await note.serialize(crypto.getRandomValues(new Uint8Array(32)), viewingPublicKey));
  } catch {
    self.postMessage(null);
  }
};
