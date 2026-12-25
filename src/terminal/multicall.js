import { ethers } from 'ethers';

// Reading every market on a network takes hundreds of calls, and public endpoints limit them. This wraps a provider so
// contract reads made at the same moment go out together through Multicall3, which has one address on every network.
const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const abi = new ethers.Interface([
  'function aggregate3((address target,bool allowFailure,bytes callData)[]) view returns ((bool success,bytes returnData)[])',
]);
const SIZE = 120;

// size: how many reads go in one call. Tiny ones can go together in bigger groups.
export function batched(p, size = SIZE) {
  if (p.batched) return p;
  let queue = [];
  async function run(jobs) {
    let results;
    try {
      if (jobs.length === 1) throw 0;
      const data = abi.encodeFunctionData('aggregate3', [jobs.map(({ tx }) => [tx.to, true, tx.data])]);
      [results] = abi.decodeFunctionResult('aggregate3', await p.call({ to: MULTICALL, data }));
      if (results.length !== jobs.length) throw 0;
    } catch {
      // No Multicall3 here, or one odd call: ask one by one.
      return void jobs.forEach(({ tx, resolve, reject }) => p.call(tx).then(resolve, reject));
    }
    results.forEach(({ success, returnData }, i) =>
      success ? jobs[i].resolve(returnData) : jobs[i].reject(Error('Call failed')),
    );
  }
  function flush() {
    const jobs = queue;
    queue = [];
    for (let i = 0; i < jobs.length; i += size) run(jobs.slice(i, i + size));
  }
  return {
    batched: true,
    provider: p,
    call: (tx) =>
      new Promise((resolve, reject) => {
        if (!queue.length) setTimeout(flush, 5);
        queue.push({ tx, resolve, reject });
      }),
    resolveName: (name) => p.resolveName(name),
    getNetwork: () => p.getNetwork(),
    getBalance: (a) => p.getBalance(a),
  };
}
