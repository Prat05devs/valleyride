import { createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from 'node:crypto';
import { env } from '../../config/env';

/**
 * The "Digitally signed by Admin – Valley Ride" seal: an Ed25519 signature over a slip's key facts, checked by the
 * public page behind the slip's QR code. A printout with a changed deposit, date or number plate no longer matches.
 * The private key never leaves the server (SLIP_SIGNING_KEY, or derived from JWT_ACCESS_SECRET).
 */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

let keys: { privateKey: KeyObject; publicKey: KeyObject } | undefined;
function keyPair() {
  if (keys) return keys;
  const seed = env.SLIP_SIGNING_KEY
    ? Buffer.from(env.SLIP_SIGNING_KEY, 'base64')
    : Buffer.from(hkdfSync('sha256', env.JWT_ACCESS_SECRET, 'valleyride', 'rental-slip-seal-v1', 32));
  if (seed.length !== 32) throw new Error('SLIP_SIGNING_KEY must be 32 bytes, base64 (openssl rand -base64 32)');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  return (keys = { privateKey, publicKey: createPublicKey(privateKey) });
}

/** The stage a printed slip was issued at; each stage seals the facts known by then. */
export const SLIP_STAGES = ['PAID', 'SIGNED', 'RETURNED'] as const;
export type SlipStage = (typeof SLIP_STAGES)[number];

/** Canonical text of the sealed facts. The order is part of the format: change it only with a new version prefix. */
export const sealMessage = (stage: SlipStage, facts: (string | number | null)[]) => ['VRS1', stage, ...facts.map((f) => f ?? '')].join('|');

export const sealOf = (stage: SlipStage, facts: (string | number | null)[]) =>
  sign(null, Buffer.from(sealMessage(stage, facts)), keyPair().privateKey).toString('base64url');

export function sealMatches(stage: SlipStage, facts: (string | number | null)[], seal: string) {
  try { return verify(null, Buffer.from(sealMessage(stage, facts)), keyPair().publicKey, Buffer.from(seal, 'base64url')); } catch { return false; }
}

/** Short, readable seal ID printed on the slip ("a91f-3c07-e2b4"). */
export const sealId = (seal: string) => Buffer.from(seal, 'base64url').subarray(0, 6).toString('hex').replace(/(.{4})(?=.)/g, '$1-');
