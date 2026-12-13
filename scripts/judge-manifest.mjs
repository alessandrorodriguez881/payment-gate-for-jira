// The judges' build: the same app without the `dev-check` web trigger.
// `dev-check` is an unauthenticated URL we use on our own test site to check the app from a
// terminal; it can read the demo data and reset the demo, so it must not ship to anyone else,
// and while it is in the manifest the app is not eligible for "Runs on Atlassian".
//
//   node scripts/judge-manifest.mjs --lint     strip it, run `forge lint`, put manifest.yml back
//   node scripts/judge-manifest.mjs --deploy   strip it, deploy to PRODUCTION, put it back
//                                              (only with Alessandro's yes: it is what judges get)
//                                              Extra flags go to `forge deploy`, e.g. `--approve MAJOR_VERSION_RULE`
//                                              when new scopes make it a major version (13-dec).
// manifest.yml in the repo always keeps `dev-check`, so the development site stays checkable.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TRIGGER_KEY = 'dev-check';
const FUNCTION_KEY = 'dev-check-fn';

/** Removes the `webtrigger:` module and the `dev-check-fn` function; everything else is kept byte for byte. */
export function judgeManifest(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const out = [];
  const indent = (l) => l.length - l.trimStart().length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 1) the whole `webtrigger:` module (2 spaces in, under `modules:`)
    if (/^ {2}webtrigger:\s*$/.test(line)) {
      const block = [];
      let j = i + 1;
      while (j < lines.length && (lines[j].trim() === '' || indent(lines[j]) > 2)) block.push(lines[j++]);
      const keys = block.filter((l) => /^\s*- key:/.test(l)).map((l) => l.split('key:')[1].trim());
      if (keys.length !== 1 || keys[0] !== TRIGGER_KEY) throw new Error(`webtrigger module has ${keys.join(', ') || 'no keys'}; expected only ${TRIGGER_KEY}`);
      i = j - 1;
      continue;
    }
    // 2) the `- key: dev-check-fn` entry of `function:` (its item and the lines indented under it)
    if (new RegExp(`^ {4}- key: ${FUNCTION_KEY}\\s*$`).test(line)) {
      let j = i + 1;
      while (j < lines.length && indent(lines[j]) > 4 && !/^\s*- /.test(lines[j])) j++;
      i = j - 1;
      continue;
    }
    out.push(line);
  }
  const result = out.join(eol);
  if (result.includes(TRIGGER_KEY)) throw new Error(`${TRIGGER_KEY} is still in the judges' manifest`);
  return result;
}

function forge(args) {
  const r = spawnSync('cmd', ['/c', 'forge', ...args], { stdio: 'inherit' });
  return r.status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mode = process.argv[2];
  if (mode !== '--lint' && mode !== '--deploy') {
    console.error('Usage: node scripts/judge-manifest.mjs --lint | --deploy');
    process.exit(2);
  }
  const original = readFileSync('manifest.yml', 'utf8');
  let status = 1;
  try {
    writeFileSync('manifest.yml', judgeManifest(original));
    status = mode === '--lint'
      ? forge(['lint'])
      : forge(['deploy', '--non-interactive', '-e', 'production', ...process.argv.slice(3)]);
  } finally {
    writeFileSync('manifest.yml', original);
    console.log('manifest.yml restored (dev-check kept for the development site).');
  }
  process.exit(status);
}
