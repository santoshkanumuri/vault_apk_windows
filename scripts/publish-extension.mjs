// Uploads the browser extension to the Chrome Web Store or Firefox Add-ons (addons.mozilla.org)
// and submits it for review. One-time setup: docs/PUBLISHING-STORES.md.
//
//   node scripts/publish-extension.mjs chrome  [--zip <file>] [--check]
//   node scripts/publish-extension.mjs firefox [--zip <file>] [--check] [--notes "<release notes>"]
//
// --check signs in and prints the store's current version; it uploads nothing.
// The default zip is the one scripts/package-extension.ps1 makes for extension/manifest.json's
// version (-Store for Chrome, -Firefox for Firefox). Keys come from a file outside the repository:
// %USERPROFILE%\.private-vault-signing\store-publishing.json, or NUVORI_PUBLISHING_FILE.
// No dependencies: Node 18 or newer (fetch, FormData, Blob).

import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Chrome Web Store item (chromewebstore.google.com/detail/<id>) and the Firefox add-on ID
// (scripts/package-extension.ps1 $FirefoxId). Neither can change.
const CHROME_ITEM_ID = 'lpohaakdindhljdhpofnfmggbfllgdil';
const FIREFOX_ADDON_ID = 'password-fill@nuvori.santoshkanumuri.com';

const CHROME_API = 'https://chromewebstore.googleapis.com';
const AMO_API = 'https://addons.mozilla.org/api/v5';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const [store, ...rest] = argv;
  if (store !== 'chrome' && store !== 'firefox') fail('the first argument must be "chrome" or "firefox".');
  const options = { store, check: false, zip: null, notes: null };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--check') options.check = true;
    else if (rest[i] === '--zip') options.zip = rest[++i];
    else if (rest[i] === '--notes') options.notes = rest[++i];
    else fail(`unknown option ${rest[i]}`);
  }
  return options;
}

function readKeys(store) {
  const file = process.env.NUVORI_PUBLISHING_FILE || join(homedir(), '.private-vault-signing', 'store-publishing.json');
  if (!existsSync(file)) fail(`no store keys at ${file}. See docs/PUBLISHING-STORES.md.`);
  const keys = JSON.parse(readFileSync(file, 'utf8'))[store];
  const needed = store === 'chrome' ? ['clientId', 'clientSecret', 'refreshToken', 'publisherId'] : ['apiKey', 'apiSecret'];
  const missing = needed.filter((name) => !keys?.[name]);
  if (missing.length) fail(`${file} has no "${store}" ${missing.join(', ')}.`);
  return keys;
}

function manifestVersion() {
  return JSON.parse(readFileSync(join(root, 'extension', 'manifest.json'), 'utf8')).version;
}

function packagePath(store, given) {
  const version = manifestVersion();
  const zip = given ? resolve(given) : join(root, 'artifacts', `Nuvori_extension_${version}_${store === 'chrome' ? 'chrome_web_store' : 'firefox'}.zip`);
  if (!existsSync(zip)) fail(`no package at ${zip}. Run scripts\\package-extension.ps1 ${store === 'chrome' ? '-Store' : '-Firefox'} first.`);
  return { zip, version };
}

async function json(response, what) {
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!response.ok) fail(`${what}: HTTP ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---- Chrome Web Store API v2 ----

async function chromeToken(keys) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: keys.clientId,
      client_secret: keys.clientSecret,
      refresh_token: keys.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  return (await json(response, 'Google sign-in')).access_token;
}

function chromeItem(keys) {
  return `publishers/${keys.publisherId}/items/${CHROME_ITEM_ID}`;
}

async function chromeStatus(keys, token) {
  const response = await fetch(`${CHROME_API}/v2/${chromeItem(keys)}:fetchStatus`, { headers: { Authorization: `Bearer ${token}` } });
  return json(response, 'Chrome Web Store status');
}

function describeChrome(status) {
  const line = (label, revision) => revision
    ? `${label}: ${revision.state} ${(revision.distributionChannels || []).map((c) => `${c.crxVersion} (${c.deployPercentage}%)`).join(', ')}`
    : `${label}: none`;
  return [line('Published', status.publishedItemRevisionStatus), line('Submitted', status.submittedItemRevisionStatus)].join('\n');
}

async function publishChrome(options) {
  const keys = readKeys('chrome');
  const token = await chromeToken(keys);
  if (options.check) {
    console.log(describeChrome(await chromeStatus(keys, token)));
    return;
  }
  const { zip, version } = packagePath('chrome', options.zip);
  console.log(`Uploading ${zip} to the Chrome Web Store`);
  const uploadResponse = await fetch(`${CHROME_API}/upload/v2/${chromeItem(keys)}:upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/zip' },
    body: readFileSync(zip),
  });
  let upload = await json(uploadResponse, 'Chrome Web Store upload');
  let state = upload.uploadState;
  for (let i = 0; state === 'IN_PROGRESS' && i < 60; i++) {
    await sleep(5000);
    state = (await chromeStatus(keys, token)).lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') fail(`upload ended as ${state}: ${JSON.stringify(upload)}`);
  if (upload.crxVersion && upload.crxVersion !== version) fail(`the store read version ${upload.crxVersion}, expected ${version}.`);
  console.log(`Uploaded version ${upload.crxVersion || version}. Submitting for review.`);
  const publishResponse = await fetch(`${CHROME_API}/v2/${chromeItem(keys)}:publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
  });
  const published = await json(publishResponse, 'Chrome Web Store submit');
  for (const warning of published.warningInfo?.warnings || []) console.log(`warning: ${warning.reason}: ${warning.description}`);
  console.log(`Chrome Web Store: ${published.state}. It goes live by itself when the review passes.`);
}

// ---- Firefox Add-ons (AMO) API v5 ----

function amoToken(keys) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  // AMO accepts a token for at most 5 minutes after iat.
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iss: keys.apiKey, jti: randomUUID(), iat: now, exp: now + 240 })}`;
  return `${unsigned}.${createHmac('sha256', keys.apiSecret).update(unsigned).digest('base64url')}`;
}

function amoFetch(keys, path, init = {}) {
  return fetch(`${AMO_API}${path}`, { ...init, headers: { ...init.headers, Authorization: `JWT ${amoToken(keys)}` } });
}

async function publishFirefox(options) {
  const keys = readKeys('firefox');
  const addonPath = `/addons/addon/${encodeURIComponent(FIREFOX_ADDON_ID)}/`;
  if (options.check) {
    const addon = await json(await amoFetch(keys, addonPath), 'Firefox Add-ons status');
    console.log(`Add-on: ${addon.slug}, status ${addon.status}, current version ${addon.current_version?.version ?? 'none'}`);
    return;
  }
  const { zip, version } = packagePath('firefox', options.zip);
  console.log(`Uploading ${zip} to Firefox Add-ons`);
  const form = new FormData();
  form.append('upload', new Blob([readFileSync(zip)], { type: 'application/zip' }), zip.split(/[\\/]/).pop());
  form.append('channel', 'listed');
  let upload = await json(await amoFetch(keys, '/addons/upload/', { method: 'POST', body: form }), 'Firefox Add-ons upload');
  for (let i = 0; !upload.processed && i < 120; i++) {
    await sleep(5000);
    upload = await json(await amoFetch(keys, `/addons/upload/${upload.uuid}/`), 'Firefox Add-ons validation');
  }
  if (!upload.processed) fail('the validator did not finish in 10 minutes. Check the Developer Hub.');
  const messages = upload.validation?.messages || [];
  for (const message of messages.filter((m) => m.type === 'error' || m.type === 'warning')) {
    console.log(`${message.type}: ${message.message}${message.file ? ` (${message.file})` : ''}`);
  }
  if (!upload.valid) fail('the validator rejected the package; see the errors above.');
  if (upload.version && upload.version !== version) fail(`the validator read version ${upload.version}, expected ${version}.`);
  console.log(`Validated version ${upload.version || version}. Creating the listed version.`);
  const body = { upload: upload.uuid };
  if (options.notes) body.release_notes = { 'en-US': options.notes };
  const created = await json(await amoFetch(keys, `${addonPath}versions/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), 'Firefox Add-ons version');
  console.log(`Firefox Add-ons: version ${created.version}, file ${created.file?.status ?? 'submitted'}. It goes live when the review passes.`);
}

const options = parseArgs(process.argv.slice(2));
await (options.store === 'chrome' ? publishChrome(options) : publishFirefox(options));
