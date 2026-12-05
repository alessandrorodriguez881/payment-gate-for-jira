// Checks a file for the bank against its Payment Gate signature, without the app, without Jira and
// without a network (Node 20 or later, no packages):
//
//   node scripts/verify-bank-file.mjs <bank file> <signature file> [--fingerprint "ABCD 1234 EF56 7890"]
//
// The signature file is the text that "Sign for the bank" shows under a signed file. The check passes
// only when the statement was signed by the key in that file and the bank file is exactly the one the
// statement names (same SHA-256 as in the app: BOM, line endings and outer blank lines do not count).
// Anyone can make a key, so compare the key with the one your Payment Gate shows (or pass --fingerprint).
// Exit code 0: upload it. 1: do not upload it. 2: wrong arguments.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LF = (text) => text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
export const canonicalFile = (text) => LF(text).trim();

/** The first 16 hex digits of the public key's SHA-256, in groups of 4, as the app shows them. */
export function fingerprintOf(key) {
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g).join(' ');
}

const block = (text, name) => text.match(new RegExp(`-----BEGIN ${name}-----\\n([\\s\\S]*?)\\n-----END ${name}-----`))?.[1];
const plain = (fp) => fp.replace(/[^0-9a-f]/gi, '').toUpperCase();

/** { ok, fingerprint, statement, reason }: the whole check, so tests and other tools can call it. */
export function verifyBankFile(fileText, signatureText, expectedFingerprint) {
  const sig = LF(signatureText);
  const statement = block(sig, 'PAYMENT GATE STATEMENT');
  const signature = block(sig, 'ED25519 SIGNATURE \\(BASE64\\)')?.trim();
  const pem = sig.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/)?.[0];
  if (!statement || !signature || !pem) {
    return { ok: false, reason: 'This is not a Payment Gate signature file: the statement, the signature or the public key is missing.' };
  }
  let key;
  try { key = createPublicKey(pem); } catch { return { ok: false, reason: 'The public key in the signature file cannot be read.' }; }
  if (key.asymmetricKeyType !== 'ed25519') return { ok: false, reason: 'The public key in the signature file is not an Ed25519 key.' };
  const fingerprint = fingerprintOf(key);
  let sound = false;
  try { sound = verify(null, Buffer.from(statement, 'utf8'), key, Buffer.from(signature, 'base64')); } catch { sound = false; }
  if (!sound) {
    return { ok: false, fingerprint, reason: 'The signature is not valid: the statement was changed after it was signed, or another key signed it.' };
  }
  const named = statement.match(/with its key Ed25519 ([0-9A-F]{4}(?: [0-9A-F]{4}){3})\.$/m)?.[1];
  if (!named || plain(named) !== plain(fingerprint)) {
    return { ok: false, fingerprint, reason: `The statement names the key ${named ?? '(none)'}, but another key signed it (${fingerprint}).` };
  }
  if (expectedFingerprint && plain(expectedFingerprint) !== plain(fingerprint)) {
    return { ok: false, fingerprint, reason: `Another key signed this (${fingerprint}), not your Payment Gate's (${expectedFingerprint.trim()}).` };
  }
  const sha256 = createHash('sha256').update(canonicalFile(fileText), 'utf8').digest('hex');
  if (statement.match(/SHA-256 ([0-9a-f]{64})/)?.[1] !== sha256) {
    return {
      ok: false, fingerprint, statement,
      reason: 'This is not the signed file: its SHA-256 is not the one in the statement. Paste it in "Verify before upload" to see which line changed.',
    };
  }
  return { ok: true, fingerprint, statement, sha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--fingerprint');
  const expected = at >= 0 ? args.splice(at, 2)[1] : undefined;
  if (args.length !== 2 || (at >= 0 && !expected)) {
    console.error('Usage: node scripts/verify-bank-file.mjs <bank file> <signature file> [--fingerprint "ABCD 1234 EF56 7890"]');
    process.exit(2);
  }
  const r = verifyBankFile(readFileSync(args[0], 'utf8'), readFileSync(args[1], 'utf8'), expected);
  if (!r.ok) {
    console.error(`DO NOT UPLOAD: ${r.reason}`);
    if (r.fingerprint) console.error(`Key in the signature file: Ed25519 ${r.fingerprint}`);
    process.exit(1);
  }
  console.log('OK: this is exactly the file that two people approved and Payment Gate signed.');
  console.log(`Key: Ed25519 ${r.fingerprint}${expected ? ', the one you expected.' : ''}`);
  if (!expected) console.log('Check that this is the key your Payment Gate shows at the bottom of "Sign for the bank", or pass --fingerprint.');
  console.log(`\n${r.statement}`);
}
