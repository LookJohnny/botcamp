/* global process, Buffer, fetch, AbortSignal, console */
// Invoked by private.sh inside the disposable API container only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const phase = process.argv[2];
assert(['seed', 'snapshot', 'restore', 'restart', 'original'].includes(phase));
const restored = phase === 'restore' || phase === 'restart';
assert.equal(process.platform, 'linux');
assert.match(process.argv[3], /^\d+\.\d+\.\d+(?:-(?:preview|rc)\.\d+)?$/);
assert.equal(process.env.BOTCAMP_VERIFY_PRIVATE_ARCHIVE, process.argv[3]);
assert.equal(process.env.BOTCAMP_DEPLOYMENT_MODE, 'private');
assert.equal(process.env.BOTCAMP_EXTERNAL_SAAS_SYNC, 'false');
assert.equal(process.env.BOTCAMP_PUBLIC_DIRECTORY_ENABLED, 'false');
assert.equal(process.env.BOTCAMP_DISABLE_DEMO_SEED, 'true');
const root = path.resolve('.botcamp-data');
const db = path.join(root, restored ? 'restored/botcamp.sqlite' : 'live/platform.sqlite');
assert.equal(process.env.BOTCAMP_PLATFORM_DB_PATH, db);
assert(fs.existsSync(db));
const fixture = path.join(root, 'qa-only.json');
const snapshot = path.join(root, 'snapshot');
const target = path.join(root, 'restored');
const digest = data => createHash('sha256').update(data).digest('hex');
const bytes = Buffer.alloc(65536, 0x4c);
const initial = ['Private QA 消息一', '附件校验'];
const extra = '恢复后新写入';
const headers = {};
async function request(route, body, expected = 200, binary = false) {
  const response = await fetch('http://127.0.0.1:4020' + route, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(response.status, expected, phase + ' HTTP ' + response.status);
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}
function backup(action, dir) {
  const result = spawnSync(process.execPath, ['services/api/dist/cli.js', action, dir], {
    timeout: 30000, encoding: 'utf8',
  });
  assert.equal(result.status, 0, action + ' failed');
  const info = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(info.ok, true);
  assert.equal(info.manifest.blob_count, 1);
  assert.match(info.manifest.db_sha256, /^[0-9a-f]{64}$/);
  console.log(JSON.stringify({ phase, event: info.event, blob_count: 1, db_sha256: info.manifest.db_sha256 }));
  return info.manifest.db_sha256;
}

const health = await request('/healthz');
const ready = await request('/readyz');
assert(health.ok && ready.ready);
assert.equal(health.deployment_mode, 'private');
assert.equal(ready.deployment_mode, 'private');
assert.equal(health.external_cloud_phone_home, false);
assert.equal(health.server_instance_id, ready.server_instance_id);
assert.deepEqual(await request('/v1/regions/info'), { region: null });
await request('/v1/regions/exchange', {}, 404);
const creating = phase === 'seed';
if (creating) assert(!fs.existsSync(fixture));
const state = creating
  ? { handle: 'qa_' + randomUUID().slice(0, 8), password: randomUUID(), ids: [] }
  : JSON.parse(fs.readFileSync(fixture, 'utf8'));
const account = await request('/v1/platform/auth/' + (creating ? 'register' : 'login'), {
  handle: state.handle, password: state.password, ...(creating ? { display_name: '隔离测试' } : {}),
}, creating ? 201 : 200);
assert(account.session_token);
headers.authorization = 'Bearer ' + account.session_token;
const { thread } = await request('/v1/platform/im/saved');
if (creating) {
  state.owner = account.actor.actor_id;
  state.thread = thread.thread_id;
  const { upload } = await request('/v1/platform/uploads', {
    filename: 'fixture.bin', mime_type: 'application/octet-stream', content_base64: bytes.toString('base64'),
  }, 201);
  assert.equal(upload.sha256, digest(bytes));
  state.upload = upload.upload_id;
}
assert.equal(state.owner, account.actor.actor_id);
assert.equal(state.thread, thread.thread_id);
const route = '/v1/platform/im/threads/' + state.thread + '/messages';
async function write(body, file = false) {
  const { message } = await request(route, {
    body, ...(file ? { attachments: [{ kind: 'file', title: 'fixture.bin', upload_id: state.upload }] } : {}),
  }, 201);
  state.ids.push(message.message_id);
}
async function check(expected) {
  const { messages } = await request(route);
  assert.deepEqual(messages.map(m => m.body), expected);
  for (const [index, message] of messages.entries()) {
    assert.equal(message.seq, index + 1);
    assert.equal(message.sender.actor_id, state.owner);
    assert.equal(message.message_id, state.ids[index]);
  }
  assert.equal(messages[1].attachments[0].upload_id, state.upload);
  const content = await request('/v1/platform/uploads/' + state.upload + '/raw', undefined, 200, true);
  assert.equal(content.length, bytes.length);
  assert.equal(digest(content), digest(bytes));
  console.log(JSON.stringify({
    phase, deployment: 'private', ready: true, ordered_messages: messages.length,
    owner_verified: true, attachment_bytes: content.length, attachment_sha256: digest(content),
  }));
}
if (creating) {
  await write(initial[0]);
  await write(initial[1], true);
  fs.writeFileSync(fixture, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
}
await check(phase === 'restart' ? [...initial, extra] : initial);
if (phase === 'snapshot') {
  assert(!fs.existsSync(snapshot) && !fs.existsSync(target));
  const hash = backup('--backup-dir', snapshot);
  assert.equal(backup('--verify-backup-dir', snapshot), hash);
  fs.cpSync(snapshot, target, { recursive: true, errorOnExist: true, force: false });
  for (const file of fs.readdirSync(snapshot, { recursive: true })) {
    const src = fs.statSync(path.join(snapshot, file));
    if (src.isFile()) assert.notEqual(fs.statSync(path.join(target, file)).ino, src.ino);
  }
  assert.equal(backup('--verify-backup-dir', target), hash);
  state.hash = hash;
  fs.writeFileSync(fixture, JSON.stringify(state));
}
if (phase === 'restore') {
  await write(extra);
  await check([...initial, extra]);
  fs.writeFileSync(fixture, JSON.stringify(state));
}
if (phase === 'restart' || phase === 'original') {
  assert.equal(backup('--verify-backup-dir', snapshot), state.hash);
}
