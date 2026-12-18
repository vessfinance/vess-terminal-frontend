import { AbiCoder, parseUnits, keccak256, TypedDataEncoder } from 'ethers';
import { OPTV } from './optvenues.js';

const decimal = (x) => parseUnits(String(x), 18);
const abi = AbiCoder.defaultAbiCoder();
const moduleAddress = '0x9371352CCef6f5b36EfDFE90942fFE622Ab77F1D';

export function checkLegs(requested, priced) {
  if (
    priced?.length !== 3 ||
    requested.length !== 3 ||
    new Set(requested.map((l) => l.instrument_name)).size !== 3
  )
    throw Error('Expected three distinct instruments.');
  for (const leg of requested) {
    const match = priced.find((l) => l.instrument_name === leg.instrument_name);
    if (
      !match ||
      match.direction !== leg.direction ||
      decimal(match.amount) !== decimal(leg.amount) ||
      decimal(match.amount) <= 0n ||
      decimal(match.price) <= 0n
    )
      throw Error('Quote does not match the requested instruments, sides and sizes.');
  }
}

// Derive signs the maker's opposite quantities for a taker buying the requested package.
export function verifiedAction(params, instruments, preview) {
  if (params.direction !== 'buy' || params.legs.length !== 3) throw Error('Unsupported quote direction.');
  const legs = params.legs.map((l) => {
    const i = instruments.find((i) => i.instrument_name === l.instrument_name);
    if (!i?.is_active) throw Error('Inactive or unknown contract.');
    return [
      i.base_asset_address,
      i.base_asset_sub_id,
      decimal(l.price),
      decimal(l.amount) * (l.direction === 'buy' ? -1n : 1n),
    ];
  });
  const legsHash = keccak256(abi.encode(['tuple(address,uint256,uint256,int256)[]'], [legs]));
  const data = abi.encode(['bytes32', 'uint256'], [legsHash, decimal(params.max_fee)]);
  const action = {
    subaccountId: params.subaccount_id,
    nonce: params.nonce,
    module: moduleAddress,
    data,
    expiry: params.signature_expiry_sec,
    owner: params.signer,
    signer: params.signer,
  };
  if (
    preview.legs_hash !== legsHash ||
    preview.encoded_data !== data ||
    preview.typed_data_hash !== TypedDataEncoder.hash(OPTV.DERIVE.domain, OPTV.DERIVE.types, action)
  )
    throw Error('Derive preview differs from the reviewed order.');
  return action;
}
