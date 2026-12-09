export const VERSION = 1;
export const ITERATIONS = 600_000;
export const MODES = Object.freeze({ demo: '合成演示账本', 'sync-test': '合成联调账本', personal: '个人正式账本' });

const utf8 = new TextEncoder();
export function envelopeAAD({ version, cipher, kdf, iterations, salt, iv }) {
  return utf8.encode(JSON.stringify(['personal-finance-mobile', version, cipher, kdf, iterations, salt, iv]));
}

function bytes(value) {
  if (typeof value !== 'string' || value.length % 4 || /[^A-Za-z0-9+/=]/u.test(value) ||
      (value.endsWith('==') && !/[AQgw]==$/u.test(value)) ||
      (value.endsWith('=') && !value.endsWith('==') && !/[AEIMQUYcgkosw048]=$/u.test(value))) throw new TypeError();
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export async function decryptVault(header, passphrase, subtle = globalThis.crypto?.subtle) {
  if (!header || header.version !== VERSION || header.cipher !== 'AES-256-GCM' ||
      header.kdf !== 'PBKDF2-SHA256' || header.iterations !== ITERATIONS || Object.keys(header).length !== 7 ||
      !['salt', 'iv', 'ciphertext'].every(field => Object.hasOwn(header, field))) throw new TypeError();
  const salt = bytes(header.salt);
  const iv = bytes(header.iv);
  const ciphertext = bytes(header.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16 || !subtle) throw new TypeError();
  const secret = utf8.encode(passphrase);
  let material;
  try {
    material = await subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveKey']);
  } finally {
    secret.fill(0);
  }
  const key = await subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: header.iterations }, material,
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plaintext = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: envelopeAAD(header), tagLength: 128 }, key, ciphertext));
  try {
    const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    if (snapshot?.version !== VERSION || !Object.hasOwn(MODES, snapshot.mode) || !Array.isArray(snapshot.months) ||
        !snapshot.months.length || !Number.isFinite(Date.parse(snapshot.generatedAt))) throw new TypeError();
    return snapshot;
  } finally {
    plaintext.fill(0);
  }
}
