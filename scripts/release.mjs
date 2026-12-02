// Writes and checks the release's latest.json, the file installed copies of Lintel read to
// find updates, and prints the release notes from CHANGELOG.md. Uses Node's built-ins only,
// so the signing job installs nothing else.
// Run: node scripts/release.mjs updaters | manifest <dir> | check <dir> | check-signer <dir> | notes [<version>]
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = 'robgaskell/lintel';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONF = join(ROOT, 'src-tauri', 'tauri.conf.json');
const CHANGELOG = join(ROOT, 'CHANGELOG.md');

/** The files the build jobs produce for `version`, as the bundler names them. */
export function assetNames(version) {
  return {
    dmg: `Lintel_${version}_universal.dmg`,
    mac: `Lintel_${version}_universal.app.tar.gz`,
    windows: `Lintel_${version}_x64-setup.exe`,
    debX64: `Lintel_${version}_amd64.deb`,
    rpmX64: `Lintel-${version}-1.x86_64.rpm`,
    debArm: `Lintel_${version}_arm64.deb`,
    rpmArm: `Lintel-${version}-1.aarch64.rpm`,
  };
}

// The updater looks up `{os}-{arch}-{installer}` first, then `{os}-{arch}`.
export const UPDATER_KEYS = {
  'darwin-universal': 'mac',
  'darwin-aarch64': 'mac',
  'darwin-x86_64': 'mac',
  'windows-x86_64': 'windows',
  'linux-x86_64': 'debX64',
  'linux-x86_64-deb': 'debX64',
  'linux-x86_64-rpm': 'rpmX64',
  'linux-aarch64': 'debArm',
  'linux-aarch64-deb': 'debArm',
  'linux-aarch64-rpm': 'rpmArm',
};

/** The files an installed Lintel downloads as an update; each gets a .sig. */
export function updaterFiles(version) {
  const names = assetNames(version);
  return [...new Set(Object.values(UPDATER_KEYS))].map((asset) => names[asset]);
}

export function releaseFiles(version) {
  const updaters = updaterFiles(version);
  return [assetNames(version).dmg, ...updaters, ...updaters.map((f) => `${f}.sig`), 'latest.json'];
}

function assetUrl(version, file) {
  return `https://github.com/${REPO}/releases/download/v${version}/${file}`;
}

/** latest.json for the signed files in `dir`. Throws when a signature is missing. */
export function buildManifest({ dir, version, pubDate = new Date().toISOString() }) {
  const names = assetNames(version);
  const platforms = {};
  for (const [key, asset] of Object.entries(UPDATER_KEYS)) {
    const sigFile = join(dir, `${names[asset]}.sig`);
    if (!existsSync(sigFile)) throw new Error(`missing signature ${names[asset]}.sig`);
    platforms[key] = { signature: readFileSync(sigFile, 'utf8').trim(), url: assetUrl(version, names[asset]) };
  }
  return {
    version,
    notes: 'See the README for install steps on each system.',
    pub_date: pubDate,
    platforms,
  };
}

const decode = (base64) => Buffer.from(base64.trim(), 'base64').toString('utf8');
// minisign prints a key id as the little-endian number in hex.
const keyIdText = (bytes) => Buffer.from(bytes).reverse().toString('hex').toUpperCase();

/**
 * Checks a Tauri updater signature (a base64 minisign signature) as the updater does,
 * including the version the Tauri signer writes into the signed comment.
 */
export function verifySignature(data, signatureB64, pubkeyB64, version) {
  const pub = Buffer.from(decode(pubkeyB64).split('\n')[1], 'base64');
  const [, sigLine, commentLine, globalLine] = decode(signatureB64).split('\n');
  const sig = Buffer.from(sigLine, 'base64');
  const pubId = keyIdText(pub.subarray(2, 10));
  const sigId = keyIdText(sig.subarray(2, 10));
  if (pubId !== sigId) throw new Error(`signed with key ${sigId}, not the expected key ${pubId}`);
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub.subarray(10).toString('base64url') }, format: 'jwk' });
  const alg = sig.subarray(0, 2).toString();
  const signed = alg === 'ED' ? createHash('blake2b512').update(data).digest() : data;
  if (!verify(null, signed, key, sig.subarray(10))) throw new Error('signature does not match the file');
  const comment = commentLine.replace(/^trusted comment: /, '');
  if (!verify(null, Buffer.concat([sig.subarray(10), Buffer.from(comment)]), key, Buffer.from(globalLine, 'base64'))) {
    throw new Error('signed comment does not match its signature');
  }
  const signedVersion = comment.split('\t').find((f) => f.startsWith('version:'))?.slice('version:'.length);
  if (signedVersion === undefined) throw new Error('signature names no version');
  if (signedVersion !== version) throw new Error(`signed for version ${signedVersion}, not ${version}`);
}

/** Problems with the release in `dir`: its files, latest.json, and every signature. */
export function checkRelease({ dir, version, pubkey }) {
  const problems = [];
  const expected = releaseFiles(version);
  for (const file of expected) if (!existsSync(join(dir, file))) problems.push(`missing ${file}`);
  for (const file of readdirSync(dir)) if (!expected.includes(file)) problems.push(`unexpected file ${file}`);
  if (!existsSync(join(dir, 'latest.json'))) return problems;

  const manifest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
  if (manifest.version !== version) problems.push(`latest.json version is ${manifest.version}, not ${version}`);
  const names = assetNames(version);
  for (const [key, asset] of Object.entries(UPDATER_KEYS)) {
    const entry = manifest.platforms?.[key];
    if (!entry) {
      problems.push(`${key}: missing from latest.json`);
      continue;
    }
    const url = assetUrl(version, names[asset]);
    if (entry.url !== url) problems.push(`${key}: URL is ${entry.url}, not ${url}`);
    if (!entry.signature) {
      problems.push(`${key}: no signature`);
      continue;
    }
    const file = join(dir, names[asset]);
    if (!existsSync(file)) continue;
    try {
      verifySignature(readFileSync(file), entry.signature, pubkey, version);
    } catch (err) {
      problems.push(`${key}: ${names[asset]} ${err.message}`);
    }
  }
  return problems;
}

// Ruling 348: the install holds these two packages and nothing else.
const SIGNER_PACKAGES = ['@tauri-apps/cli', '@tauri-apps/cli-linux-x64-gnu'];
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Problems with the signer npm installed in `dir`. npm checks each download against the
 * integrity it records, so matching pnpm-lock.yaml's means the locked bytes were installed.
 */
export function checkSigner({ dir, lock, version }) {
  const problems = [];
  const installed = JSON.parse(readFileSync(join(dir, 'node_modules', '.package-lock.json'), 'utf8')).packages;
  const names = Object.keys(installed)
    .filter((path) => path.startsWith('node_modules/'))
    .map((path) => path.slice('node_modules/'.length));
  for (const name of SIGNER_PACKAGES) {
    if (!names.includes(name)) problems.push(`no ${name} installed`);
  }
  for (const name of names) {
    const { version: got, integrity } = installed[`node_modules/${name}`];
    const id = `${name}@${got}`;
    if (!SIGNER_PACKAGES.includes(name)) {
      problems.push(`${id} is not one of the signer's packages`);
      continue;
    }
    const locked = lock.match(new RegExp(`\\n  '${escapeRegExp(id)}':\\n    resolution: \\{integrity: (sha512-[^}]+)\\}`));
    if (!locked) problems.push(`${id} is not in pnpm-lock.yaml`);
    else if (got !== version) problems.push(`${id} is not version ${version}`);
    else if (integrity !== locked[1]) problems.push(`${id} integrity ${integrity} is not pnpm-lock.yaml's ${locked[1]}`);
  }
  return problems;
}

const VERSION_HEADING = /^## \[([^\]]+)\](.*)$/;
// The link references Keep a Changelog puts after the last section.
const VERSION_LINK = /^\[(Unreleased|\d[^\]]*)\]: /;

/** The text under `## [version] - YYYY-MM-DD` in CHANGELOG.md. Throws when it is missing, undated or empty. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.match(VERSION_HEADING)?.[1] === version);
  if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}`);
  if (!/^ - \d{4}-\d{2}-\d{2}\s*$/.test(lines[start].match(VERSION_HEADING)[2])) {
    throw new Error(`the ${version} heading has no date: write it as ## [${version}] - YYYY-MM-DD`);
  }
  const end = lines.findIndex((line, i) => i > start && (VERSION_HEADING.test(line) || VERSION_LINK.test(line)));
  const section = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
  if (section.replace(/^#+ .*$/gm, '').trim() === '') throw new Error(`the ${version} section is empty`);
  return section;
}

/** The draft release's notes: the version's section, then the install, known-issues, signing-policy and compare links. */
export function releaseNotes(text, version) {
  const section = changelogSection(text, version);
  const versions = text.split(/\r?\n/).map((line) => line.match(VERSION_HEADING)?.[1]).filter(Boolean);
  // Newest first, so the next heading is the version before.
  const previous = versions[versions.indexOf(version) + 1];
  const links = [
    `Install steps for each system are in the [README](https://github.com/${REPO}#readme). ` +
      `Known issues: [docs/known-issues.md](https://github.com/${REPO}/blob/main/docs/known-issues.md). ` +
      `Code signing policy: [CODE_SIGNING_POLICY.md](https://github.com/${REPO}/blob/main/CODE_SIGNING_POLICY.md).`,
  ];
  if (previous) links.push(`**Full changelog:** https://github.com/${REPO}/compare/v${previous}...v${version}`);
  return `${[section, ...links].join('\n\n')}\n`;
}

function main(args) {
  const [command, dir] = args;
  const conf = JSON.parse(readFileSync(CONF, 'utf8'));
  const version = conf.version;
  if (command === 'updaters') {
    console.log(updaterFiles(version).join('\n'));
  } else if (command === 'manifest') {
    writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(buildManifest({ dir, version }), null, 2)}\n`);
  } else if (command === 'check') {
    // A manual run of release.yml signs with a throwaway key and names its .pub file here.
    const options = args.slice(2);
    if (options.length !== 0 && !(options.length === 2 && options[0] === '--pubkey-file')) return usage();
    const pubkey = options.length ? readFileSync(options[1], 'utf8').trim() : conf.plugins.updater.pubkey;
    const problems = checkRelease({ dir, version, pubkey });
    for (const p of problems) console.error(`release: ${p}`);
    if (problems.length > 0) return 1;
    console.log(`release: ${releaseFiles(version).length} files and ${Object.keys(UPDATER_KEYS).length} latest.json keys check out for v${version}.`);
  } else if (command === 'check-signer') {
    const lock = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
    const cli = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).devDependencies['@tauri-apps/cli'];
    const problems = checkSigner({ dir, lock, version: cli });
    for (const p of problems) console.error(`release: ${p}`);
    if (problems.length > 0) return 1;
    console.log(`release: the Tauri signer ${cli} matches pnpm-lock.yaml.`);
  } else if (command === 'notes') {
    try {
      process.stdout.write(releaseNotes(readFileSync(CHANGELOG, 'utf8'), args[1] ?? version));
    } catch (err) {
      console.error(`release: ${err.message}`);
      return 1;
    }
  } else {
    return usage();
  }
  return 0;
}

function usage() {
  console.error(
    'usage: node scripts/release.mjs updaters | manifest <dir> | check <dir> [--pubkey-file <file>] | check-signer <dir> | notes [<version>]',
  );
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
