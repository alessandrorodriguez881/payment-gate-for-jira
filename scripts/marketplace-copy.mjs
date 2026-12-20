// The Marketplace copy: the judges' build (no `dev-check`) under a second app id.
// Atlassian: "Once you've listed an app on the Marketplace, you won't be able to distribute the app
// via the developer console". So the listed app is a copy, and the app in manifest.yml (the one the
// judges install from its link) is never listed. The copy's id is kept in marketplace-app.json.
//
//   node scripts/marketplace-copy.mjs --register <developer-space-id>   once, by the app's owner
//   node scripts/marketplace-copy.mjs --lint                            the copy's manifest through `forge lint`
//   node scripts/marketplace-copy.mjs --deploy [flags]                  to the copy's PRODUCTION (flags go to `forge deploy`)
// manifest.yml always keeps the judges' app id and `dev-check`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeManifest } from './judge-manifest.mjs';

export const COPY_NAME = 'Payment Gate for Jira';
const ID_FILE = 'marketplace-app.json';
const ARI = /ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const APP_ID_LINE = new RegExp(`^( +id: *)(${ARI.source})( *\\r?)$`, 'gm');

/** The app id in a manifest; refuses anything but exactly one. */
export function appId(text) {
  const ids = [...text.matchAll(APP_ID_LINE)].map((m) => m[2]);
  if (ids.length !== 1) throw new Error(`expected one app id in the manifest, found ${ids.length}`);
  return ids[0];
}

/** The judges' build with the copy's app id; every other line is kept as it was. */
export function marketplaceManifest(text, copyId) {
  if (!new RegExp(`^${ARI.source}$`).test(copyId)) throw new Error(`not an app id: ${copyId}`);
  if (copyId === appId(text)) throw new Error("the copy must not use the judges' app id: a listed app loses its install link");
  return judgeManifest(text).replace(APP_ID_LINE, (_, head, _id, tail) => `${head}${copyId}${tail}`);
}

function forge(args) {
  const r = spawnSync('cmd', ['/c', 'forge', ...args], { stdio: 'inherit' });
  return r.status ?? 1;
}

function savedCopyId() {
  if (!existsSync(ID_FILE)) throw new Error(`${ID_FILE} is missing: register the copy first (--register)`);
  return JSON.parse(readFileSync(ID_FILE, 'utf8')).id;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [mode, spaceId] = process.argv.slice(2);
  const original = readFileSync('manifest.yml', 'utf8');
  const judgesId = appId(original);
  let status = 2;
  if (mode === '--register') {
    if (existsSync(ID_FILE)) throw new Error(`the copy is already registered: ${savedCopyId()}`);
    if (!spaceId) throw new Error('Usage: --register <developer-space-id>');
    // `forge register` writes the new id into manifest.yml; the repo keeps the judges' id, so it is put back.
    let found = [];
    try {
      status = forge(['register', COPY_NAME, '--developer-space-id', spaceId, '--accept-terms']);
      found = [...new Set(readFileSync('manifest.yml', 'utf8').match(new RegExp(ARI.source, 'g')) ?? [])];
    } finally {
      writeFileSync('manifest.yml', original);
      console.log("manifest.yml restored (judges' app id kept).");
    }
    if (status === 0) {
      const id = found.length === 1 ? found[0] : undefined;
      if (!id || id === judgesId) throw new Error(`forge register gave no new app id (found: ${found.join(', ') || 'none'})`);
      writeFileSync(ID_FILE, `${JSON.stringify({ id, name: COPY_NAME, registeredOn: new Date().toISOString().slice(0, 10) }, null, 2)}\n`);
      console.log(`Marketplace copy registered: ${id} (saved in ${ID_FILE}).`);
    }
  } else if (mode === '--lint' || mode === '--deploy') {
    const copy = marketplaceManifest(original, savedCopyId());
    try {
      writeFileSync('manifest.yml', copy);
      // Extra flags go to `forge deploy`, e.g. `--approve MAJOR_VERSION_RULE` for a new scope (20-dec).
      status = forge(mode === '--lint' ? ['lint'] : ['deploy', '--non-interactive', '-e', 'production', ...process.argv.slice(3)]);
    } finally {
      writeFileSync('manifest.yml', original);
      console.log("manifest.yml restored (judges' app id and dev-check kept).");
    }
  } else {
    console.error('Usage: node scripts/marketplace-copy.mjs --register <developer-space-id> | --lint | --deploy');
  }
  process.exit(status);
}
