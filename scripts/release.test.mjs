import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  assetNames,
  buildManifest,
  changelogSection,
  checkRelease,
  checkSigner,
  releaseFiles,
  releaseNotes,
  UPDATER_KEYS,
  verifySignature,
} from './release.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/release/', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./release.mjs', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url));
const CONF = JSON.parse(readFileSync(fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url)), 'utf8'));
const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

// The fixture was signed by `tauri signer sign --app-version 9.9.9` with a throwaway key.
const fixture = {
  data: readFileSync(join(FIXTURES, 'Lintel_9.9.9_amd64.deb')),
  signature: readFileSync(join(FIXTURES, 'Lintel_9.9.9_amd64.deb.sig'), 'utf8'),
  pubkey: readFileSync(join(FIXTURES, 'test-key.pub'), 'utf8').trim(),
};

test('verifySignature accepts a file signed by the Tauri signer for its version', () => {
  verifySignature(fixture.data, fixture.signature, fixture.pubkey, '9.9.9');
});

test('verifySignature rejects a file whose bytes changed after signing', () => {
  const changed = Buffer.concat([fixture.data, Buffer.from('x')]);
  assert.throws(() => verifySignature(changed, fixture.signature, fixture.pubkey, '9.9.9'), /does not match the file/);
});

test('verifySignature rejects another key and names both key ids (Ruling 342 L3)', () => {
  assert.throws(
    () => verifySignature(fixture.data, fixture.signature, CONF.plugins.updater.pubkey, '9.9.9'),
    /FF174E1AEFD35E6F.*7D003332D294B971/,
  );
});

test('verifySignature rejects a signature bound to another version', () => {
  assert.throws(() => verifySignature(fixture.data, fixture.signature, fixture.pubkey, '9.9.10'), /version 9\.9\.9, not 9\.9\.10/);
});

test('verifySignature rejects a version edited into the signed comment', () => {
  const text = Buffer.from(fixture.signature, 'base64').toString('utf8').replace('version:9.9.9', 'version:9.9.10');
  assert.throws(
    () => verifySignature(fixture.data, Buffer.from(text).toString('base64'), fixture.pubkey, '9.9.10'),
    /signed comment does not match/,
  );
});

/** Signs as the Tauri signer does: minisign, prehashed, with the version in the trusted comment. */
function testKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('0123456789abcdef', 'hex');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const pubText = `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64')}\n`;
  return {
    pubkey: Buffer.from(pubText).toString('base64'),
    sign(data, file, version, comment = `timestamp:1\tfile:${file}\tversion:${version}`) {
      const sig = sign(null, createHash('blake2b512').update(data).digest(), privateKey);
      const global = sign(null, Buffer.concat([sig, Buffer.from(comment)]), privateKey);
      const text = `untrusted comment: test\n${Buffer.concat([Buffer.from('ED'), keyId, sig]).toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`;
      return Buffer.from(text).toString('base64');
    },
  };
}

test('verifySignature rejects a signature that names no version (J20)', () => {
  const key = testKey();
  const data = Buffer.from('update');
  const unbound = key.sign(data, 'f', null, 'timestamp:1\tfile:f');
  assert.throws(() => verifySignature(data, unbound, key.pubkey, '1.2.3'), /names no version/);
});

/** A release folder with every asset signed, and its latest.json. */
function signedRelease(version = '1.2.3') {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  temps.push(dir);
  const key = testKey();
  for (const file of Object.values(assetNames(version))) {
    const data = Buffer.from(`bytes of ${file}`);
    writeFileSync(join(dir, file), data);
    if (!file.endsWith('.dmg')) writeFileSync(join(dir, `${file}.sig`), key.sign(data, file, version));
  }
  const manifest = buildManifest({ dir, version, pubDate: '2026-11-27T00:00:00.000Z' });
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest));
  return { dir, key, manifest, version };
}

test('buildManifest writes all 10 platform keys, each with its .sig text and its asset URL', () => {
  const { dir, manifest } = signedRelease();
  assert.deepEqual(Object.keys(manifest.platforms).sort(), [
    'darwin-aarch64',
    'darwin-universal',
    'darwin-x86_64',
    'linux-aarch64',
    'linux-aarch64-deb',
    'linux-aarch64-rpm',
    'linux-x86_64',
    'linux-x86_64-deb',
    'linux-x86_64-rpm',
    'windows-x86_64',
  ]);
  assert.equal(manifest.version, '1.2.3');
  const base = 'https://github.com/robgaskell/lintel/releases/download/v1.2.3';
  assert.deepEqual(manifest.platforms['linux-aarch64-rpm'], {
    signature: readFileSync(join(dir, 'Lintel-1.2.3-1.aarch64.rpm.sig'), 'utf8'),
    url: `${base}/Lintel-1.2.3-1.aarch64.rpm`,
  });
  assert.equal(manifest.platforms['linux-x86_64'].url, `${base}/Lintel_1.2.3_amd64.deb`);
  assert.equal(manifest.platforms['darwin-x86_64'].url, `${base}/Lintel_1.2.3_universal.app.tar.gz`);
  assert.equal(manifest.platforms['windows-x86_64'].url, `${base}/Lintel_1.2.3_x64-setup.exe`);
});

test('buildManifest throws, naming the file, when a .sig is missing', () => {
  const { dir, version } = signedRelease();
  rmSync(join(dir, `${assetNames(version).rpmX64}.sig`));
  assert.throws(() => buildManifest({ dir, version }), /Lintel-1\.2\.3-1\.x86_64\.rpm\.sig/);
});

test('checkRelease finds no problems in a complete, correctly signed release', () => {
  const { dir, key, version } = signedRelease();
  assert.deepEqual(checkRelease({ dir, version, pubkey: key.pubkey }), []);
});

test('checkRelease reports a missing key, an empty signature, a wrong URL and changed bytes', () => {
  const { dir, key, manifest, version } = signedRelease();
  delete manifest.platforms['linux-aarch64'];
  manifest.platforms['windows-x86_64'].signature = '';
  manifest.platforms['darwin-universal'].url = 'https://example.com/Lintel_1.2.3_universal.app.tar.gz';
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, assetNames(version).rpmX64), 'changed');
  const problems = checkRelease({ dir, version, pubkey: key.pubkey }).join('\n');
  assert.match(problems, /linux-aarch64: missing/);
  assert.match(problems, /windows-x86_64: no signature/);
  assert.match(problems, /darwin-universal: URL is https:\/\/example\.com/);
  assert.match(problems, /linux-x86_64-rpm: .*does not match the file/);
});

test('checkRelease reports a latest.json version that is not the app version (J09)', () => {
  const { dir, key, manifest, version } = signedRelease();
  writeFileSync(join(dir, 'latest.json'), JSON.stringify({ ...manifest, version: '1.2.4' }));
  assert.match(checkRelease({ dir, version, pubkey: key.pubkey }).join('\n'), /latest\.json version is 1\.2\.4, not 1\.2\.3/);
});

test('the check command exits 1 and prints its problems for a bad release folder (J14)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  temps.push(dir);
  writeFileSync(join(dir, 'stray.txt'), 'x');
  const run = spawnSync(process.execPath, [SCRIPT, 'check', dir], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /release: missing latest\.json/);
  assert.match(run.stderr, /release: unexpected file stray\.txt/);
});

// M2.3: a manual run checks against its throwaway key, named on the command line.
test('the check command verifies against --pubkey-file when given, and tauri.conf.json otherwise', () => {
  const { dir, key } = signedRelease(CONF.version);
  const pubkeyFile = join(mkdtempSync(join(tmpdir(), 'key-')), 'key.pub');
  temps.push(dirname(pubkeyFile));
  writeFileSync(pubkeyFile, `${key.pubkey}\n`);
  const own = spawnSync(process.execPath, [SCRIPT, 'check', dir, '--pubkey-file', pubkeyFile], { encoding: 'utf8' });
  assert.equal(own.status, 0, own.stderr);
  const conf = spawnSync(process.execPath, [SCRIPT, 'check', dir], { encoding: 'utf8' });
  assert.equal(conf.status, 1);
  assert.match(conf.stderr, /signed with key EFCDAB8967452301/);
});

test('the check command rejects any other argument after the folder', () => {
  const { dir } = signedRelease(CONF.version);
  for (const extra of [['--pubkey'], ['--pubkey-file'], ['x']]) {
    const run = spawnSync(process.execPath, [SCRIPT, 'check', dir, ...extra], { encoding: 'utf8' });
    assert.equal(run.status, 2, extra.join(' '));
    assert.match(run.stderr, /usage: .*check <dir> \[--pubkey-file <file>\]/);
  }
});

test('checkRelease reports a missing asset and an unexpected file', () => {
  const { dir, key, version } = signedRelease();
  rmSync(join(dir, assetNames(version).dmg));
  copyFileSync(join(FIXTURES, 'test-key.pub'), join(dir, 'stray.txt'));
  const problems = checkRelease({ dir, version, pubkey: key.pubkey }).join('\n');
  assert.match(problems, /missing Lintel_1\.2\.3_universal\.dmg/);
  assert.match(problems, /unexpected file stray\.txt/);
});

test('releaseFiles lists the .dmg, six updaters, their .sig files and latest.json', () => {
  assert.deepEqual(releaseFiles('1.2.3').sort(), [
    'Lintel-1.2.3-1.aarch64.rpm',
    'Lintel-1.2.3-1.aarch64.rpm.sig',
    'Lintel-1.2.3-1.x86_64.rpm',
    'Lintel-1.2.3-1.x86_64.rpm.sig',
    'Lintel_1.2.3_amd64.deb',
    'Lintel_1.2.3_amd64.deb.sig',
    'Lintel_1.2.3_arm64.deb',
    'Lintel_1.2.3_arm64.deb.sig',
    'Lintel_1.2.3_universal.app.tar.gz',
    'Lintel_1.2.3_universal.app.tar.gz.sig',
    'Lintel_1.2.3_universal.dmg',
    'Lintel_1.2.3_x64-setup.exe',
    'Lintel_1.2.3_x64-setup.exe.sig',
    'latest.json',
  ]);
  assert.equal(Object.keys(UPDATER_KEYS).length, 10);
});

const LOCK = readFileSync(fileURLToPath(new URL('../pnpm-lock.yaml', import.meta.url)), 'utf8');
const CLI_VERSION = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).devDependencies['@tauri-apps/cli'];
const lockIntegrity = (name) => LOCK.match(new RegExp(`'${name}@${CLI_VERSION}':\\n    resolution: \\{integrity: (sha512-[^}]+)\\}`))[1];

/** An npm install folder as npm leaves it, with these packages and integrities. */
function signerInstall(packages, versions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'signer-'));
  temps.push(dir);
  mkdirSync(join(dir, 'node_modules'));
  const entries = Object.fromEntries(
    Object.entries(packages).map(([name, integrity]) => [`node_modules/${name}`, { version: versions[name] ?? CLI_VERSION, integrity }]),
  );
  writeFileSync(join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: entries }));
  return dir;
}

const lockedSigner = () => ({
  '@tauri-apps/cli': lockIntegrity('@tauri-apps/cli'),
  '@tauri-apps/cli-linux-x64-gnu': lockIntegrity('@tauri-apps/cli-linux-x64-gnu'),
});

test('checkSigner accepts the signer packages npm installed with pnpm-lock.yaml integrities', () => {
  assert.deepEqual(checkSigner({ dir: signerInstall(lockedSigner()), lock: LOCK, version: CLI_VERSION }), []);
});

test('checkSigner rejects a signer package whose integrity differs from pnpm-lock.yaml', () => {
  const dir = signerInstall({ ...lockedSigner(), '@tauri-apps/cli-linux-x64-gnu': 'sha512-AAAA' });
  assert.match(checkSigner({ dir, lock: LOCK, version: CLI_VERSION }).join('\n'), /@tauri-apps\/cli-linux-x64-gnu@.* integrity sha512-AAAA is not pnpm-lock\.yaml's/);
});

test('checkSigner rejects an unnamed package and reports the missing native binary', () => {
  const dir = signerInstall({ '@tauri-apps/cli': lockIntegrity('@tauri-apps/cli'), 'left-pad': 'sha512-BBBB' });
  const problems = checkSigner({ dir, lock: LOCK, version: CLI_VERSION }).join('\n');
  assert.match(problems, /left-pad@.* is not one of the signer's packages/);
  assert.match(problems, /no @tauri-apps\/cli-linux-x64-gnu/);
});

test('checkSigner rejects a signer package at a version pnpm-lock.yaml does not have', () => {
  const dir = signerInstall(lockedSigner(), { '@tauri-apps/cli': '0.0.1' });
  assert.match(checkSigner({ dir, lock: LOCK, version: CLI_VERSION }).join('\n'), /@tauri-apps\/cli@0\.0\.1 is not in pnpm-lock\.yaml/);
});

test('checkSigner rejects a locked package that is not one of the two signer packages (R348)', () => {
  const darwin = '@tauri-apps/cli-darwin-arm64';
  const dir = signerInstall({ ...lockedSigner(), [darwin]: lockIntegrity(darwin) });
  assert.match(
    checkSigner({ dir, lock: LOCK, version: CLI_VERSION }).join('\n'),
    /@tauri-apps\/cli-darwin-arm64@.* is not one of the signer's packages/,
  );
});

test('the check-signer command exits 0 for the locked install and 1 for a tampered one (R348)', () => {
  const good = spawnSync(process.execPath, [SCRIPT, 'check-signer', signerInstall(lockedSigner())], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  const tampered = signerInstall({ ...lockedSigner(), '@tauri-apps/cli': 'sha512-CCCC' });
  const bad = spawnSync(process.execPath, [SCRIPT, 'check-signer', tampered], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /release: @tauri-apps\/cli@.* integrity sha512-CCCC/);
});

// Ruling 342 (M1, M2, L1, L2, L4): the key and a write token never meet build code.
const workflow = parse(readFileSync(WORKFLOW, 'utf8'));
const jobText = (job) => JSON.stringify(workflow.jobs[job]);
const steps = (job) => workflow.jobs[job].steps;
const stepIndex = (job, pattern) => steps(job).findIndex((s) => pattern.test(s.run ?? ''));
const runOf = (job, pattern) => steps(job)[stepIndex(job, pattern)];
// Any use of the secrets context: dot or index form, any spacing or case, in ${{ }} or not.
const SECRET = /\bsecrets\b/i;
const namesSecret = (value) => SECRET.test(JSON.stringify(value));
// A run on a v* tag is a real release, whether a push or tag.yml's dispatch started it.
const TAG = "startsWith(github.ref, 'refs/tags/v')";
// YAML reads a bare leading ! as a tag, so the negation needs ${{ }}.
const NOT_TAG = `\${{ !${TAG} }}`;

test('the secret matcher catches every way a workflow can name a secret (M2.3 fix 1)', () => {
  const leaks = [
    '${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}',
    "${{ secrets['TAURI_SIGNING_PRIVATE_KEY'] }}",
    '${{ secrets["TAURI_SIGNING_PRIVATE_KEY"] }}',
    "${{secrets [ 'TAURI_SIGNING_PRIVATE_KEY' ]}}",
    '${{ toJSON(secrets) }}',
    '${{ SECRETS.TAURI_SIGNING_PRIVATE_KEY }}',
    'echo secrets.TAURI_SIGNING_PRIVATE_KEY',
  ];
  for (const leak of leaks) assert.ok(namesSecret({ env: { LEAK: leak } }), leak);
  assert.ok(!namesSecret({ name: 'Sign the updates with a throwaway key', env: { TAURI_SIGNING_PRIVATE_KEY_PATH: 'key' } }));
});

test('release.yml triggers on v* tag pushes and by hand only, with no path filter', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.push, { tags: ['v*'] });
});

test('release.yml queues runs of the same tag, and cancels only older dry runs of the same branch', () => {
  assert.equal(workflow.concurrency.group, 'release-${{ github.ref }}');
  assert.equal(workflow.concurrency['cancel-in-progress'], NOT_TAG);
});

test('no step is switched off or allowed to fail: each if is one of the per-OS or tag/manual conditions', () => {
  const allowed = [
    "runner.os == 'Linux'",
    "runner.os == 'macOS'",
    "runner.os != 'macOS'",
    "runner.os == 'Windows'",
    TAG,
    NOT_TAG,
  ];
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job['continue-on-error'], undefined, name);
    for (const step of job.steps) {
      assert.equal(step['continue-on-error'], undefined, `${name}: ${step.name ?? step.run ?? step.uses}`);
      if (step.if !== undefined) assert.ok(allowed.includes(step.if), `${name}: if ${step.if}`);
    }
  }
  assert.ok(steps('publish').every((s) => s.if === undefined), 'every publish step runs');
});

test('release.yml pins every action by a full commit SHA', () => {
  for (const [name, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps) {
      if (step.uses) assert.match(step.uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${name}: ${step.uses}`);
    }
  }
});

test('every checkout in release.yml keeps no credentials', () => {
  for (const [name, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps.filter((s) => s.uses?.startsWith('actions/checkout@'))) {
      assert.equal(step.with?.['persist-credentials'], false, name);
    }
  }
});

test('only the publish job has any permission beyond read', () => {
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'publish') continue;
    for (const [scope, level] of Object.entries(job.permissions ?? {})) {
      assert.ok(['read', 'none'].includes(level), `${name}: ${scope}: ${level}`);
    }
    assert.doesNotMatch(jobText(name), /gh release|github\.token|GITHUB_TOKEN/, name);
  }
  assert.deepEqual(workflow.jobs.publish.permissions, { contents: 'write', actions: 'read' });
});

test('the publish job runs only on a v* tag, after signing, for that tag', () => {
  const publish = workflow.jobs.publish;
  assert.equal(publish.if, TAG);
  assert.equal(publish.needs, 'sign');
  assert.equal(publish.env.TAG, '${{ github.ref_name }}');
  assert.ok(!namesSecret(workflow.jobs.publish));
  assert.doesNotMatch(jobText('publish'), /pnpm|tauri build|signer/);
});

test('publish checks CI on the commit and the signed files before it creates one draft with --draft --verify-tag', () => {
  const ci = stepIndex('publish', /actions\/workflows\/ci\.yml\/runs\?head_sha=\$GITHUB_SHA&status=success/);
  const check = stepIndex('publish', /^node scripts\/release\.mjs check release$/m);
  const creates = steps('publish').filter((s) => /gh release create/.test(s.run ?? ''));
  assert.equal(creates.length, 1);
  const create = stepIndex('publish', /gh release create/);
  assert.ok(ci === 0 && check > ci && create > check, `${ci} ${check} ${create}`);
  assert.match(steps('publish')[ci].run, /test "\$passed" -gt 0 \|\| \{[^}]*exit 1; \}/);
  assert.match(creates[0].run, /gh release view "\$TAG"[^\n]*\n\s*echo "A release for \$TAG already exists"\n\s*exit 1/);
  assert.match(creates[0].run, /gh release create "\$TAG" [^\n]*--draft[^\n]*--verify-tag/);
  // M1.4: the notes come from CHANGELOG.md, written by the notes command just before.
  assert.match(
    creates[0].run,
    /node scripts\/release\.mjs notes > "\$RUNNER_TEMP\/notes\.md"\n\s*gh release create "\$TAG" [^\n]*--notes-file "\$RUNNER_TEMP\/notes\.md"/,
  );
  assert.doesNotMatch(creates[0].run, /--notes /);
});

test('after creating it, publish checks there is exactly one release for the tag, a draft, whose files verify', () => {
  const verify = runOf('publish', /gh release download/);
  assert.ok(stepIndex('publish', /gh release download/) > stepIndex('publish', /gh release create/));
  assert.match(verify.run, /select\(\.tag_name == \\"\$TAG\\"\)/);
  assert.match(verify.run, /test "\$count" = 1/);
  assert.match(verify.run, /--json isDraft --jq \.isDraft\)" = true/);
  assert.match(verify.run, /gh release download "\$TAG" [^\n]*--dir uploaded\n\s*node scripts\/release\.mjs check uploaded/);
});

test('the check job fails a tag run whose tag is not v<app version>', () => {
  const step = runOf('check', /GITHUB_REF_NAME/);
  assert.equal(step.if, TAG);
  assert.match(step.run, /version=\$\(node -p "require\('\.\/src-tauri\/tauri\.conf\.json'\)\.version"\)/);
  assert.match(step.run, /test "\$GITHUB_REF_NAME" = "v\$version" \|\| \{[^}]*exit 1; \}/);
  assert.ok(stepIndex('check', /^node scripts\/notices\.mjs --check$/m) >= 0);
});

test('the check job fails a tag run whose commit is not on main', () => {
  const step = runOf('check', /merge-base --is-ancestor/);
  assert.equal(step.if, TAG);
  assert.equal(step.env, undefined, 'no token');
  assert.match(step.run, /^git fetch --no-tags --filter=tree:0 origin main$/m);
  assert.match(step.run, /git merge-base --is-ancestor "\$GITHUB_SHA" FETCH_HEAD \|\| \{[^}]*exit 1; \}/);
  assert.ok(stepIndex('check', /merge-base/) < stepIndex('check', /^node scripts\/release\.mjs notes$/m), 'before any build');
});

test('build jobs build without updater signing: --no-sign, or no updater artifacts on macOS', () => {
  assert.equal(runOf('build', /pnpm tauri build --no-sign$/m).if, "runner.os != 'macOS'");
  const mac = runOf('build', /--target universal-apple-darwin/);
  assert.equal(mac.if, "runner.os == 'macOS'");
  assert.match(mac.run, /--config '\{"bundle":\{"createUpdaterArtifacts":false\}\}'/);
  assert.equal(steps('build').filter((s) => /tauri build/.test(s.run ?? '')).length, 2);
});

test('no job, step or workflow env outside the signer step names a secret', () => {
  assert.ok(!namesSecret(workflow.env ?? {}));
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const { steps: jobSteps, ...rest } = job;
    assert.ok(!namesSecret(rest), `${name} job level`);
    for (const step of jobSteps) {
      if (!namesSecret(step)) continue;
      assert.equal(name, 'sign');
      assert.equal(step.if, TAG);
      assert.match(step.run, /^\s*while read -r file; do\n\s*"\$RUNNER_TEMP\/signer\/node_modules\/\.bin\/tauri" signer sign --app-version "\$VERSION" "release\/\$file"\n\s*done < "\$RUNNER_TEMP\/updaters\.txt"\s*$/);
      assert.deepEqual(Object.keys(step.env).sort(), ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']);
    }
  }
  assert.equal(steps('sign').filter(namesSecret).length, 1);
});

test('the sign job builds nothing and checks the bundles and the signer before signing', () => {
  assert.equal(workflow.jobs.sign.needs, 'build');
  assert.doesNotMatch(jobText('sign'), /pnpm[ /]|tauri build|cargo/);
  assert.ok(steps('sign').every((s) => !s.with?.cache), 'no restored cache');
  const sums = stepIndex('sign', /^sha256sum -c SHA256SUMS-\*$/m);
  const lock = stepIndex('sign', /node scripts\/release\.mjs check-signer/);
  const manifest = stepIndex('sign', /node scripts\/release\.mjs manifest release/);
  // The tag run signs and checks with the real key, a manual run with the throwaway one.
  const paths = [
    [stepIndex('sign', /signer sign/), stepIndex('sign', /^node scripts\/release\.mjs check release >/m)],
    [stepIndex('sign', /signer generate/), stepIndex('sign', /^node scripts\/release\.mjs check release --pubkey-file/m)],
  ];
  for (const [signer, check] of paths) {
    assert.ok(sums >= 0 && sums < signer, 'checksums before signing');
    assert.ok(lock >= 0 && lock < signer, 'signer integrity before signing');
    assert.ok(signer < manifest && manifest < check, 'latest.json written then checked');
  }
});

test('only a tag run uses the release environment, for the sign job (M2.3, Ruling 22)', () => {
  assert.equal(workflow.jobs.sign.environment, `\${{ ${TAG} && 'release' || '' }}`);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name !== 'sign') assert.equal(job.environment, undefined, name);
  }
});

test('a manual run signs with a throwaway key, checks against it, and names no secret (M2.3, Ruling 4)', () => {
  for (const [name, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps.filter((s) => s.if !== TAG)) {
      assert.ok(!namesSecret(step), `${name}: ${step.name ?? step.run ?? step.uses}`);
    }
  }
  const throwaway = runOf('sign', /signer generate/);
  assert.equal(throwaway.if, NOT_TAG);
  assert.equal(throwaway.env, undefined);
  assert.match(
    throwaway.run,
    /"\$signer" signer generate --ci -p "" -w "\$RUNNER_TEMP\/dry-run-key\/key"\n\s*export TAURI_SIGNING_PRIVATE_KEY_PATH="\$RUNNER_TEMP\/dry-run-key\/key" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=\n\s*while read -r file; do\n\s*"\$signer" signer sign --app-version "\$VERSION" "release\/\$file"\n\s*done < "\$RUNNER_TEMP\/updaters\.txt"/,
  );
  const check = runOf('sign', /--pubkey-file/);
  assert.equal(check.if, NOT_TAG);
  assert.match(check.run, /^node scripts\/release\.mjs check release --pubkey-file "\$RUNNER_TEMP\/dry-run-key\/key\.pub" > report\/verification\.txt$/m);
  // A tag run keeps tauri.conf.json's key.
  const tagCheck = runOf('sign', /^node scripts\/release\.mjs check release >/m);
  assert.equal(tagCheck.if, TAG);
  assert.doesNotMatch(tagCheck.run, /--pubkey-file|dry-run-key/);
  assert.doesNotMatch(jobText('publish'), /--pubkey-file|dry-run-key/);
});

test('the sign job installs the signer with --ignore-scripts, then runs check-signer on it unchanged (R348)', () => {
  const install = runOf('sign', /npm install/);
  const installs = install.run.split('\n').filter((line) => /\bnpm (install|i|ci)\b|npx|pnpm/.test(line));
  assert.deepEqual(installs, ['npm install --ignore-scripts --no-audit --no-fund "@tauri-apps/cli@$version"']);
  assert.equal(steps('sign').filter((s) => /\bnpm (install|i|ci)\b|npx/.test(s.run ?? '')).length, 1);
  assert.equal(runOf('sign', /check-signer/).run, 'node scripts/release.mjs check-signer "$RUNNER_TEMP/signer"');
});

test('a manual run uploads only latest.json and the verification report, never signed files', () => {
  const uploads = steps('sign').filter((s) => s.uses?.startsWith('actions/upload-artifact@'));
  const signed = uploads.find((s) => s.with.path === 'release/');
  assert.equal(signed.if, TAG);
  const report = uploads.find((s) => s !== signed);
  assert.equal(report.if, NOT_TAG);
  assert.equal(report.with.path, 'report/');
  const writes = runOf('sign', /--pubkey-file/).run;
  assert.match(writes, /cp release\/latest\.json report\//);
  assert.doesNotMatch(writes, /\.sig|cp release\/\*|cp -r release/);
  assert.equal(uploads.length, 2);
});

const WORKFLOWS = fileURLToPath(new URL('../.github/workflows/', import.meta.url));
const loadWorkflow = (file) => parse(readFileSync(join(WORKFLOWS, file), 'utf8'));
const runText = (job) => job.steps.map((s) => s.run ?? '').join('\n');
// A guard is an if whose body ends the step: one message line, then the exit.
const guard = (condition, exit) => new RegExp(`${condition}; then\\n\\s*echo [^\\n]*\\n\\s*exit ${exit}\\n\\s*fi\\n`);
const shellFunction = (text, name) => text.match(new RegExp(`^\\s*${name}\\(\\) \\{\\n[\\s\\S]*?^\\s*\\}$`, 'm'))?.[0];

test('no run: block in any workflow puts ${{ }} in the shell; values go through env', () => {
  for (const file of readdirSync(WORKFLOWS).filter((f) => f.endsWith('.yml'))) {
    for (const [name, job] of Object.entries(loadWorkflow(file).jobs)) {
      for (const step of job.steps ?? []) assert.doesNotMatch(step.run ?? '', /\$\{\{/, `${file} ${name}: ${step.name ?? step.run}`);
    }
  }
});

test('tag.yml and rerun.yml name the CI and Release workflows by their real names', () => {
  assert.equal(loadWorkflow('ci.yml').name, 'CI');
  assert.equal(workflow.name, 'Release');
  assert.deepEqual(loadWorkflow('rerun.yml').on.workflow_run.workflows, ['CI', 'Release']);
  const tagRun = runText(loadWorkflow('tag.yml').jobs.tag);
  assert.match(tagRun, /actions\/workflows\/ci\.yml\/runs" \\\n\s*-f head_sha="\$SHA" -f branch=main -f event=push/);
});

test('tag.yml runs on a push to main that changes tauri.conf.json, or by hand on main, one run at a time', () => {
  const tag = loadWorkflow('tag.yml');
  assert.deepEqual(tag.on, { push: { branches: ['main'], paths: ['src-tauri/tauri.conf.json'] }, workflow_dispatch: null });
  assert.equal(tag.jobs.tag.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(tag.concurrency, { group: 'tag', 'cancel-in-progress': false });
  assert.deepEqual(tag.permissions, {});
  assert.deepEqual(tag.jobs.tag.permissions, { contents: 'write', actions: 'write', checks: 'read' });
  assert.match(tag.jobs.tag['runs-on'], /^ubuntu-/);
  assert.equal(tag.jobs.tag.env.SHA, '${{ github.sha }}');
});

test('tag.yml runs no code from the commit, and stops at once if the version is tagged already', () => {
  const job = loadWorkflow('tag.yml').jobs.tag;
  assert.ok(job.steps.every((s) => s.uses === undefined), 'no action, so no checkout');
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|pnpm|node |npm /);
  const find = job.steps[0].run;
  assert.match(find, /contents\/src-tauri\/tauri\.conf\.json\?ref=\$SHA/);
  assert.ok(find.includes(String.raw`[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || {`));
  assert.ok(find.includes(String.raw`git/matching-refs/tags/$tag" --jq "map(select(.ref == \"refs/tags/$tag\")) | length")`));
  assert.match(find, /if \[ "\$found" = 0 \]; then\n\s*echo "EXISTS=false" >> "\$GITHUB_ENV"\n\s*else\n\s*echo "EXISTS=true" >> "\$GITHUB_ENV"/);
  assert.equal(job.steps[0].if, undefined);
  assert.deepEqual(job.steps.slice(1).map((s) => s.if), Array(3).fill("env.EXISTS == 'false'"));
});

test('tag.yml tags only after CI passes, re-runs no-runner failures at most twice, and fails on anything else', () => {
  const [, wait, tagStep, start] = loadWorkflow('tag.yml').jobs.tag.steps;
  assert.match(wait.run, guard('if \\[ "\\$conclusion" = success \\]', 0));
  assert.match(
    wait.run,
    /if \[ "\$reruns" -lt 2 \] && no_runner "\$id" "\$attempt" && is_newest "\$id" ci\.yml main push; then\n(?:[^\n]*\n){3}\s*gh run rerun "\$id" --failed [^\n]*\n\s*else\n\s*echo "::error::[^\n]*\n\s*exit 1\n/,
  );
  assert.equal(wait.run.match(/gh run rerun/g).length, 1);
  assert.match(wait.run, /\[ "\$attempt" -gt "\$seen_attempt" \]/);
  assert.match(wait.run, /-ge 5400 \]; then\n\s*echo "::error::[^\n]*\n\s*exit 1\n/);
  assert.match(wait.run, /\n\s*sleep 60\n\s*done\n/);
  assert.match(tagStep.run, guard('if \\[ "\\$branches" != 0 \\]', 1));
  assert.match(tagStep.run, /fi\n\s*gh api "repos\/\$GITHUB_REPOSITORY\/git\/refs" -f ref="refs\/tags\/\$TAG" -f sha="\$SHA" --silent\n/);
  assert.match(start.run, /^gh workflow run release\.yml --ref "\$TAG"$/m);
});

test('rerun.yml retries a failed CI or Release run once, and only when no runner took a job', () => {
  const rerun = loadWorkflow('rerun.yml');
  assert.deepEqual(rerun.on, { workflow_run: { workflows: ['CI', 'Release'], types: ['completed'] } });
  const job = rerun.jobs.rerun;
  assert.equal(
    job.if,
    "github.event.workflow_run.run_attempt == 1 && (github.event.workflow_run.conclusion == 'failure' || github.event.workflow_run.conclusion == 'cancelled')",
  );
  assert.deepEqual(rerun.permissions, {});
  assert.deepEqual(job.permissions, { actions: 'write', checks: 'read', contents: 'read' });
  assert.ok(job.steps.every((s) => s.uses === undefined), 'no action, so no checkout');
  const run = runText(job);
  const runner = run.search(guard('if ! no_runner "\\$RUN_ID" 1', 0));
  const version = run.search(guard('if \\[ "\\$\\(version_at "\\$SHA"\\)" != "\\$\\(version_at "\\$parent"\\)" \\]', 0));
  const newest = run.search(guard('if ! is_newest "\\$RUN_ID" "\\$WORKFLOW_ID" "\\$BRANCH" "\\$EVENT"', 0));
  assert.ok(runner > 0 && version > runner && newest > version, `${runner} ${version} ${newest}`);
  // Nothing may run between the newest-run check and the re-run.
  assert.match(run, new RegExp(`${guard('if ! is_newest "\\$RUN_ID" "\\$WORKFLOW_ID" "\\$BRANCH" "\\$EVENT"', 0).source}\\s*gh run rerun "\\$RUN_ID" --failed\\n`));
  assert.equal(run.match(/gh run rerun/g).length, 1);
  assert.match(run, /if \[ "\$WORKFLOW_NAME" = CI \] && \[ "\$EVENT" = push \] && \[ "\$BRANCH" = main \]; then/);
});

test('tag.yml and rerun.yml share one no-runner check, which needs the annotation on every failed job', () => {
  const tagRun = runText(loadWorkflow('tag.yml').jobs.tag);
  const rerunRun = runText(loadWorkflow('rerun.yml').jobs.rerun);
  for (const name of ['no_runner', 'is_newest']) {
    assert.ok(shellFunction(tagRun, name), name);
    assert.equal(shellFunction(tagRun, name), shellFunction(rerunRun, name), name);
  }
  const check = shellFunction(rerunRun, 'no_runner');
  assert.match(check, /select\(\.conclusion == "failure" or \.conclusion == "cancelled" or \.conclusion == "timed_out"\)/);
  assert.match(check, /\[ -n "\$failed" \] \|\| return 1\n/);
  assert.match(check, /grep -q 'was not acquired by Runner' <<< "\$messages" \|\| return 1\n/);
  assert.match(shellFunction(rerunRun, 'is_newest'), /--jq '\.workflow_runs\[0\]\.id'\)" = "\$1" \]/);
});

// M1.4: release notes come from CHANGELOG.md.
const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- Something new.

## [1.1.0] - 2026-02-01

A summary line.

### Added

- **Feature.** It does a thing.

### Fixed

- A bug.

## [1.0.1] - 2026-01-15

### Changed

## [1.0.0] - 2026-01-01

### Added

- First release.

[Unreleased]: https://github.com/robgaskell/lintel/compare/v1.1.0...HEAD
[1.0.0]: https://github.com/robgaskell/lintel/releases/tag/v1.0.0
`;
const LINKS =
  'Install steps for each system are in the [README](https://github.com/robgaskell/lintel#readme). ' +
  'Known issues: [docs/known-issues.md](https://github.com/robgaskell/lintel/blob/main/docs/known-issues.md). ' +
  'Code signing policy: [CODE_SIGNING_POLICY.md](https://github.com/robgaskell/lintel/blob/main/CODE_SIGNING_POLICY.md).';

test("changelogSection gives a version's text, without its heading or the next section", () => {
  assert.equal(
    changelogSection(CHANGELOG, '1.1.0'),
    'A summary line.\n\n### Added\n\n- **Feature.** It does a thing.\n\n### Fixed\n\n- A bug.',
  );
});

test('changelogSection stops the last section before the link references', () => {
  assert.equal(changelogSection(CHANGELOG, '1.0.0'), '### Added\n\n- First release.');
});

test('changelogSection reads a file with CRLF line endings', () => {
  assert.equal(changelogSection(CHANGELOG.replaceAll('\n', '\r\n'), '1.0.0'), '### Added\n\n- First release.');
});

test('changelogSection throws for a missing version, an empty section or a heading with no date', () => {
  assert.throws(() => changelogSection(CHANGELOG, '1.2.0'), /CHANGELOG\.md has no section for 1\.2\.0/);
  assert.throws(() => changelogSection(CHANGELOG, '1.0.1'), /the 1\.0\.1 section is empty/);
  assert.throws(() => changelogSection(CHANGELOG, '1.0'), /no section for 1\.0$/);
  const undated = CHANGELOG.replace('## [1.1.0] - 2026-02-01', '## [1.1.0]');
  assert.throws(() => changelogSection(undated, '1.1.0'), /the 1\.1\.0 heading has no date/);
});

test('releaseNotes adds the README, known-issues, signing-policy and compare links to the section', () => {
  assert.equal(
    releaseNotes(CHANGELOG, '1.1.0'),
    `${changelogSection(CHANGELOG, '1.1.0')}\n\n${LINKS}\n\n` +
      '**Full changelog:** https://github.com/robgaskell/lintel/compare/v1.0.1...v1.1.0\n',
  );
});

test('releaseNotes gives the first version no compare link', () => {
  assert.equal(releaseNotes(CHANGELOG, '1.0.0'), `### Added\n\n- First release.\n\n${LINKS}\n`);
});

test("the notes command prints the app version's notes from CHANGELOG.md", () => {
  const run = spawnSync(process.execPath, [SCRIPT, 'notes'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
  assert.equal(run.stdout, releaseNotes(changelog, CONF.version));
});

test('the notes command exits 1 for a version with no section, so a tag with no notes stops', () => {
  const run = spawnSync(process.execPath, [SCRIPT, 'notes', '9.9.9'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /release: CHANGELOG\.md has no section for 9\.9\.9/);
});

test('the check job checks the notes for the app version on every run, before any build', () => {
  const step = runOf('check', /^node scripts\/release\.mjs notes$/m);
  assert.ok(step, 'a notes step in the check job');
  assert.equal(step.if, undefined, 'runs on a tag push and on a manual run');
  assert.equal(workflow.jobs.build.needs, 'check');
  assert.ok(stepIndex('check', /pnpm install/) < stepIndex('check', /release\.mjs notes/));
});
