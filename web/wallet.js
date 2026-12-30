// Wallet glue: MetaMask (EVM) and Phantom (Solana). Keys never leave the wallet.
const evm = new Map();
const solana = [];
addEventListener('eip6963:announceProvider', (e) => { if (e.detail?.info?.rdns) evm.set(e.detail.info.rdns, e.detail.provider); });
dispatchEvent(new Event('eip6963:requestProvider'));
const door = { register: (...w) => { solana.push(...w); return () => {}; } };
addEventListener('wallet-standard:register-wallet', (e) => e.detail(door));
dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: door }));

const metamask = () => evm.get('io.metamask') || evm.get('io.metamask.mobile')
  || (window.ethereum?.isMetaMask && !window.ethereum.isPhantom ? window.ethereum : null);
const phantom = () => solana.find((w) => w.name === 'Phantom' && w.features['solana:signMessage'] && w.features['solana:signAndSendTransaction']);

export const NAMES = { evm: 'MetaMask', solana: 'Phantom' };
export const installed = (kind) => Boolean(kind === 'evm' ? metamask() : phantom());
export const addressOf = (a) => (typeof a === 'string' ? a : a?.address);

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(b) {
  let n = 0n, s = '';
  for (const x of b) n = n * 256n + BigInt(x);
  while (n) { s = ABC[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; }
  return s;
}

const plain = (e) => {
  if (e?.code === 4001 || /reject|denied|cancel|declin/i.test(e?.message || '')) return new Error('You cancelled it in your wallet.');
  if (e?.code === -32002) return new Error('Your wallet is already asking you something. Open it.');
  return new Error(e?.message || 'Your wallet did not answer. Try again.');
};
const ask = async (fn) => { try { return await fn(); } catch (e) { throw plain(e); } };

async function account(kind) {
  if (kind === 'evm') return (await metamask().request({ method: 'eth_requestAccounts' }))[0];
  const w = phantom();
  const { accounts } = await w.features['standard:connect'].connect();
  return (accounts.length ? accounts : w.accounts).find((a) => a.chains.some((c) => c.startsWith('solana:')));
}

export async function login(kind, api) {
  if (!installed(kind)) throw new Error(`Install ${NAMES[kind]} first.`);
  const who = await ask(() => account(kind));
  if (!who) throw new Error('No account found in your wallet.');
  const address = addressOf(who);
  const { nonce, message } = await api('/login/start', { kind, address });
  const text = new TextEncoder().encode(message);
  const signature = await ask(async () => (kind === 'evm'
    ? metamask().request({
        method: 'personal_sign',
        params: ['0x' + [...text].map((x) => x.toString(16).padStart(2, '0')).join(''), address],
      })
    : base64((await phantom().features['solana:signMessage'].signMessage({ account: who, message: text }))[0].signature)));
  return (await api('/login', { nonce, signature })).me;
}

export async function pay(me, orderId, api) {
  const kind = me.kind;
  if (!installed(kind)) throw new Error(`Open this page where ${NAMES[kind]} is installed.`);
  const who = await ask(() => account(kind));
  if (addressOf(who).toLowerCase() !== me.address.toLowerCase()) {
    throw new Error(`Switch ${NAMES[kind]} to ${me.address}, the wallet you logged in with.`);
  }
  if (kind === 'evm') {
    const base = { chainId: '0x2105', chainName: 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] };
    await ask(async () => {
      const m = metamask();
      try { await m.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: base.chainId }] }); }
      catch (e) {
        if (e?.code !== 4902 && e?.data?.originalError?.code !== 4902) throw e;
        await m.request({ method: 'wallet_addEthereumChain', params: [base] });
      }
    });
    const r = await api(`/orders/${orderId}/pay`, {});
    return ask(() => metamask().request({
      method: 'eth_sendTransaction',
      params: [{ from: r.from, to: r.to, data: r.data, value: '0x0' }],
    }));
  }
  const r = await api(`/orders/${orderId}/pay`, {});
  return ask(async () => base58((await phantom().features['solana:signAndSendTransaction']
    .signAndSendTransaction({ account: who, transaction: bytes(r.transaction), chain: 'solana:mainnet' }))[0].signature));
}

async function solanaAccount(me) {
  if (!installed('solana')) throw new Error('Open this page where Phantom is installed.');
  if (!me || me.kind !== 'solana') throw new Error('Connect Phantom first.');
  const who = await ask(() => account('solana'));
  if (!who) throw new Error('No account found in your wallet.');
  if (addressOf(who) !== me.address) throw new Error(`Switch Phantom to ${me.address}, the wallet you logged in with.`);
  return who;
}

/** Sign and send a base64 transaction in Phantom; resolves with its base58 signature. */
export async function sendSolana(me, transactionBase64) {
  const who = await solanaAccount(me);
  return ask(async () => base58((await phantom().features['solana:signAndSendTransaction']
    .signAndSendTransaction({ account: who, transaction: bytes(transactionBase64), chain: 'solana:mainnet' }))[0].signature));
}

/**
 * Sign a (possibly partially signed) base64 transaction in Phantom without sending it.
 * Returns { transaction: base64 } when Phantom exposes signTransaction, else { signature } via signAndSendTransaction.
 */
export async function signSolanaTx(me, transactionBase64) {
  const who = await solanaAccount(me);
  const w = phantom();
  const feature = w.features['solana:signTransaction'];
  if (!feature) {
    const signature = await ask(async () => base58((await w.features['solana:signAndSendTransaction']
      .signAndSendTransaction({ account: who, transaction: bytes(transactionBase64), chain: 'solana:mainnet' }))[0].signature));
    return { signature };
  }
  return ask(async () => {
    const out = await feature.signTransaction({ account: who, transaction: bytes(transactionBase64), chain: 'solana:mainnet' });
    const signed = out?.[0]?.signedTransaction;
    if (!signed) throw new Error('Phantom did not return the signed transaction.');
    let bin = '';
    for (const b of signed) bin += String.fromCharCode(b);
    return { transaction: btoa(bin) };
  });
}
