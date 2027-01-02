/**
 * 模擬環境（Firebase の emulator）で確かめる（2026-12-04）。本物の企画には触らない（demo- の企画は模擬環境だけで動く）。
 *
 *   npm run test:emu
 *   （= npx --yes firebase-tools@15.16.0 emulators:exec --only firestore,database,auth --project demo-kyudo "node --test test/emu.test.mjs"）
 *
 * ・控えを取る → 全部消す → 戻す で、Firestore（型まで）と RTDB が元どおりになり、照合（verify-exact）も通る
 * ・--only で一部だけ戻す・戻す先の守り（模擬環境と本番だけ・片方だけ本物に書かない・形 2 だけ）
 * ・期限を過ぎた不具合の便りと、消した団体の写し（下の集まりごと）だけを消す・多すぎたら消さずに止める
 * ・今夜の結果を unei/backup に足していく・ほかの文書には触らない（2026-12-24）
 * 決まり（2026-12-03 深夜 ⑨ 本人）：戻す台本を試すのは手元の模擬環境だけ。本番のデータを検証環境に上げない
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { generateKeyPairSync } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, GeoPoint, DocumentReference } from 'firebase-admin/firestore';
import { getDatabase } from 'firebase-admin/database';
import { getAuth } from 'firebase-admin/auth';

const 根 = join(dirname(fileURLToPath(import.meta.url)), '..');
const 企画 = process.env.GCLOUD_PROJECT || '';
const 模擬がある =
  !!process.env.FIRESTORE_EMULATOR_HOST && !!process.env.FIREBASE_DATABASE_EMULATOR_HOST && !!process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!模擬がある || !企画.startsWith('demo-')) {
  throw new Error('模擬環境の中で流してください（npm run test:emu）。本物の企画には流しません');
}

const app = initializeApp({ projectId: 企画, databaseURL: 'https://kyudoscoremanager-default-rtdb.firebaseio.com' });
const db = getFirestore(app);
const rtdb = getDatabase(app);
const auth = getAuth(app);

// 台本に渡す偽の鍵（模擬環境だけで使う。本物の鍵ではない）
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const 偽の鍵 = (企画の名 = 企画) =>
  JSON.stringify({
    type: 'service_account',
    project_id: 企画の名,
    private_key_id: 'emu',
    private_key: privateKey,
    client_email: `emu@${企画の名}.iam.gserviceaccount.com`,
    client_id: '1',
    token_uri: 'https://oauth2.googleapis.com/token',
  });

/** 台本を子で動かす。env の値を null にすると、その変数を外す */
function 動かす(台本, 引数 = [], { 作業場 = tmpdir(), env = {} } = {}) {
  const 環境 = { ...process.env, FIREBASE_SERVICE_ACCOUNT_JSON: 偽の鍵() };
  for (const [k, v] of Object.entries(env)) {
    if (v === null) delete 環境[k];
    else 環境[k] = v;
  }
  const r = spawnSync(process.execPath, [join(根, 'scripts', 台本), ...引数], {
    cwd: 作業場,
    env: 環境,
    encoding: 'utf8',
    timeout: 180_000,
  });
  return { 終わり: r.status, 出: `${r.stdout || ''}${r.stderr || ''}` };
}

async function 全部消す() {
  const r = await fetch(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${企画}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  assert.ok(r.ok, 'Firestore の模擬環境を空にできない');
  await rtdb.ref('/').remove();
}

/** Firestore を型つきで写す（比べるため）。除く は根の集まりの名前 */
async function 型つきで写す(除く = []) {
  const 値 = (v) => {
    if (v instanceof Timestamp) return { 日時: v.toMillis() };
    if (v instanceof DocumentReference) return { 参照: v.path };
    if (v instanceof GeoPoint) return { 位置: [v.latitude, v.longitude] };
    if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { バイト列: Buffer.from(v).toString('base64') };
    if (Array.isArray(v)) return v.map(値);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, 値(x)]));
    return v;
  };
  const 出 = {};
  const たどる = async (集まり) => {
    for (const 参照 of await 集まり.listDocuments()) {
      const 文書 = await 参照.get();
      出[参照.path] = 文書.exists ? 値(文書.data()) : '(中身なし)';
      for (const 下 of await 参照.listCollections()) await たどる(下);
    }
  };
  for (const 集まり of await db.listCollections()) if (!除く.includes(集まり.id)) await たどる(集まり);
  return 出;
}

const 日 = 86_400_000;
const 前の日時 = (日数) => Timestamp.fromMillis(Math.floor((Date.now() - 日数 * 日) / 1000) * 1000 + 123);

async function 種をまく() {
  await db.doc('groups/g1').set({
    name: '試しの部',
    createdAt: Timestamp.fromMillis(1764000000123),
    count: 3,
    ratio: 0.5,
    flag: true,
    none: null,
    tags: ['#正規練習'],
    nested: { a: [1, { b: Timestamp.fromMillis(1764000000456) }], c: { d: '字' } },
    ref: db.doc('groups/g2'),
    geo: new GeoPoint(35.6, 139.7),
    bytes: Buffer.from('abc'),
    dateOnly: '2026-01-01',
    isoNoMs: '2026-01-01T00:00:00Z',
  });
  await db.doc('groups/g1/sessions/s1').set({
    date: Timestamp.fromMillis(1764100000000),
    marks: ['○', '×', ''],
    lastModified: Timestamp.fromMillis(1764100000789),
  });
  // g2 は中身の無い文書（下の集まりだけがある）
  await db.doc('groups/g2/members/m1').set({ name: '部員1', grade: 2 });
  await db.doc('errorReports/r1').set({ message: 'a', createdAt: 前の日時(100), expireAt: 前の日時(10) });
  await db.doc('errorReports/r2').set({ message: 'b', createdAt: 前の日時(5), expireAt: 前の日時(-85) });
  await db.doc('errorReports/r3').set({ message: 'c', createdAt: 前の日時(100) }); // expireAt の無い古い便り
  await db.doc('errorReports/r4').set({ message: 'd', createdAt: 前の日時(10) });
  await db.doc('deleted_accounts/d1').set({ deletedAt: Date.now() - 40 * 日, expireAt: Date.now() - 10 * 日 });
  await db.doc('deleted_accounts/d1/sessions/x').set({ a: 1 });
  await db.doc('deleted_accounts/d1/members/y').set({ b: 2 });
  await db.doc('deleted_accounts/d2').set({ deletedAt: Date.now() - 5 * 日, expireAt: Date.now() + 25 * 日 });
  await db.doc('deleted_accounts/d2/sessions/z').set({ c: 3 });
  await db.doc('disposable_domains/example.com').set({ d: 1 });
  await db.doc('rate_limits/u1').set({ reportAt: 前の日時(1) });
  await rtdb.ref('/').set({ live_sessions: { 枝: { ライブ: { state: { status: 'finished' } } } }, other: { x: 1 } });
  await auth.createUser({ uid: 'u1', email: 'emu-test@example.com' }).catch(() => {});
}

/** 控えを取って、控えのファイルの道を返す */
function 控えを取る(作業場) {
  const r = 動かす('backup-firestore.mjs', [], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
  const 名 = readdirSync(join(作業場, 'backup-output')).find((f) => f.endsWith('.json.gz'));
  assert.ok(名, '控えのファイルが無い');
  return join(作業場, 'backup-output', 名);
}

test('控えを取り、全部消して戻すと、型まで元どおり・照合も通る', async () => {
  await 全部消す();
  await 種をまく();
  const 作業場 = mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-'));
  const 控えの道 = 控えを取る(作業場);
  const 控え = JSON.parse(gunzipSync(readFileSync(控えの道)).toString('utf8'));
  assert.equal(控え.format, 2);
  assert.ok(!('deleted_accounts' in 控え.firestore), '消した団体の写しは控えない');
  assert.equal(控え.skippedCollections.deleted_accounts.count, 2);
  assert.equal(控え.skippedCollections.disposable_domains.count, 1);
  assert.ok(控え.firestore.groups && 控え.firestore.errorReports);

  let r = 動かす('verify-exact.mjs', [], { 作業場 });
  assert.equal(r.終わり, 0, r.出);

  const 前 = await 型つきで写す(['deleted_accounts', 'disposable_domains']);
  const 前の_rtdb = (await rtdb.ref('/').once('value')).val();
  assert.ok(Object.keys(前).length >= 8);
  await 全部消す();

  // 数えるだけ（既定）：何も書かない
  r = 動かす('restore-firestore.mjs', [控えの道, '--with-rtdb'], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
  assert.match(r.出, /数えるだけ/);
  assert.deepEqual(await 型つきで写す(), {});
  assert.equal((await rtdb.ref('/').once('value')).val(), null);

  r = 動かす('restore-firestore.mjs', [控えの道, '--execute', '--with-rtdb'], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
  assert.deepEqual(await 型つきで写す(), 前);
  assert.deepEqual((await rtdb.ref('/').once('value')).val(), 前の_rtdb);
  // 日時の形の字でも、ミリ秒の無いもの・日付だけのものは字のまま
  const g1 = (await db.doc('groups/g1').get()).data();
  assert.equal(g1.isoNoMs, '2026-01-01T00:00:00Z');
  assert.equal(g1.dateOnly, '2026-01-01');
  assert.ok(g1.createdAt instanceof Timestamp);

  r = 動かす('verify-exact.mjs', [], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
  assert.match(r.出, /完全に一致/);
});

// 照合が「いつも一致」と言うだけになっていても、上の検査は通る。1 か所だけ変えて、そのたびに見つけるかを見る（2027-01-02）
test('照合は、控えと 1 か所でも違えば失敗で知らせる。団体 ID・文書の ID・中身はログに出さない', async () => {
  await 全部消す();
  await 種をまく();
  const 作業場 = mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-'));
  控えを取る(作業場);
  const s1 = db.doc('groups/g1/sessions/s1');
  const 元 = (await s1.get()).data();
  const 違い = [
    ['項目の値', () => s1.update({ marks: ['×', '×', ''] }), () => s1.set(元)],
    ['日時の 1 ミリ秒', () => s1.update({ lastModified: Timestamp.fromMillis(元.lastModified.toMillis() + 1) }), () => s1.set(元)],
    ['項目が増えた', () => s1.update({ ひみつのメモ: 'ひみつの中身' }), () => s1.set(元)],
    ['項目が減った', () => s1.set({ date: 元.date, marks: 元.marks }), () => s1.set(元)],
    ['文書が消えた', () => s1.delete(), () => s1.set(元)],
    ['文書が増えた', () => db.doc('groups/g1/sessions/himitsu-id').set({ a: 1 }), () => db.doc('groups/g1/sessions/himitsu-id').delete()],
    ['集まりが増えた', () => db.doc('groups/g1/atarashii/x').set({ a: 1 }), () => db.doc('groups/g1/atarashii/x').delete()],
    ['便りの数', () => db.doc('errorReports/r9').set({ a: 1 }), () => db.doc('errorReports/r9').delete()],
    ['ライブ', () => rtdb.ref('/other/x').set(2), () => rtdb.ref('/other/x').set(1)],
    ['口座', () => auth.createUser({ uid: 'u2', email: 'himitsu@example.com' }), () => auth.deleteUser('u2')],
  ];
  for (const [名, 変える, 戻す] of 違い) {
    await 変える();
    const r = 動かす('verify-exact.mjs', [], { 作業場 });
    await 戻す();
    assert.equal(r.終わり, 1, `${名}：見つけていない\n${r.出}`);
    assert.match(r.出, /件の問題が検出されました/, 名);
    assert.doesNotMatch(r.出, /himitsu|ひみつの中身|groups\/g1/, 名);
  }
  const r = 動かす('verify-exact.mjs', [], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
});

test('--only で一部だけ戻す', async () => {
  await 全部消す();
  await 種をまく();
  const 作業場 = mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-'));
  const 控えの道 = 控えを取る(作業場);
  await 全部消す();
  const r = 動かす('restore-firestore.mjs', [控えの道, '--execute', '--only', 'groups/g1'], { 作業場 });
  assert.equal(r.終わり, 0, r.出);
  assert.deepEqual(Object.keys(await 型つきで写す()).sort(), ['groups/g1', 'groups/g1/sessions/s1']);
  assert.equal((await rtdb.ref('/').once('value')).val(), null, '--with-rtdb が無ければ RTDB は書かない');
});

test('戻す先の守り：模擬環境と本番だけ・片方だけ本物に書かない・形 2 だけ', async () => {
  const 作業場 = mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-'));
  const 空の控え = join(作業場, '空.json.gz');
  writeFileSync(空の控え, gzipSync(JSON.stringify({ format: 2, exportedAt: 'x', firestore: {}, rtdb: {} })));
  const 本物 = { FIRESTORE_EMULATOR_HOST: null, FIREBASE_DATABASE_EMULATOR_HOST: null, FIREBASE_AUTH_EMULATOR_HOST: null };

  // 検証環境ほか、本番でない企画には書かない（本番のデータを検証環境に上げない）
  let r = 動かす('restore-firestore.mjs', [空の控え, '--execute', '--allow-prod'], {
    作業場,
    env: { ...本物, FIREBASE_SERVICE_ACCOUNT_JSON: 偽の鍵('kyudoscoremanager-stg') },
  });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /本番（kyudoscoremanager）の鍵ではありません/);
  // 本番は --allow-prod が要る（ここで止まり、本番へは何も送らない）
  r = 動かす('restore-firestore.mjs', [空の控え, '--execute'], {
    作業場,
    env: { ...本物, FIREBASE_SERVICE_ACCOUNT_JSON: 偽の鍵('kyudoscoremanager') },
  });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /--allow-prod が要ります/);
  // Firestore は模擬環境なのに RTDB だけ本物、は断る
  r = 動かす('restore-firestore.mjs', [空の控え, '--execute', '--with-rtdb'], {
    作業場,
    env: { FIREBASE_DATABASE_EMULATOR_HOST: null },
  });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /RTDB だけ本物に書かない/);
  // 形 2 でない控えは断る
  const 形1 = join(作業場, '形1.json');
  writeFileSync(形1, JSON.stringify({ format: 1, firestore: {} }));
  r = 動かす('restore-firestore.mjs', [形1], { 作業場 });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /形が 2 ではありません/);
  // 絞る印と RTDB は一緒に使えない（RTDB は全部の団体が置き換わる）
  r = 動かす('restore-firestore.mjs', [空の控え, '--execute', '--only', 'groups/g1', '--with-rtdb'], { 作業場 });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /一緒に使えません/);
  // 控えを取る台本は、本番でない鍵では動かない（ここで止まり、どこへもつながない）
  r = 動かす('backup-firestore.mjs', [], {
    作業場,
    env: { ...本物, FIREBASE_SERVICE_ACCOUNT_JSON: 偽の鍵('kyudoscoremanager-stg') },
  });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /本番（kyudoscoremanager）の鍵ではありません/);
  // 知らない引数は断る
  r = 動かす('restore-firestore.mjs', [空の控え, '--force'], { 作業場 });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /知らない引数/);
});

test('期限を過ぎた不具合の便りと、消した団体の写し（下の集まりごと）だけを消す', async () => {
  await 全部消す();
  await 種をまく();
  const 便り = async () => (await db.collection('errorReports').listDocuments()).map((d) => d.id).sort();
  const 写し = async () => (await db.collection('deleted_accounts').listDocuments()).map((d) => d.id).sort();

  let r = 動かす('prune-expired.mjs', ['--dry-run']);
  assert.equal(r.終わり, 0, r.出);
  assert.match(r.出, /期限を過ぎたもの 2 件/);
  assert.deepEqual(await 便り(), ['r1', 'r2', 'r3', 'r4'], '数えるだけでは消さない');
  assert.deepEqual(await 写し(), ['d1', 'd2']);

  r = 動かす('prune-expired.mjs');
  assert.equal(r.終わり, 0, r.出);
  assert.deepEqual(await 便り(), ['r2', 'r4']);
  assert.deepEqual(await 写し(), ['d2']);
  assert.deepEqual((await db.doc('deleted_accounts/d1').listCollections()).length, 0, '下の集まりも消える');
  assert.ok((await db.doc('deleted_accounts/d2/sessions/z').get()).exists, '期限前の写しは下も残る');
  // ほかの集まりには触らない
  assert.ok((await db.doc('groups/g1').get()).exists);
  assert.ok((await db.doc('rate_limits/u1').get()).exists);
  assert.ok((await db.doc('disposable_domains/example.com').get()).exists);
});

test('消す数が多すぎたら、何も消さずに失敗で止める・本番でない鍵では消さない', async () => {
  await 全部消す();
  for (let i = 0; i < 21; i++) await db.doc(`deleted_accounts/x${i}`).set({ expireAt: Date.now() - 日 });
  let r = 動かす('prune-expired.mjs');
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /多すぎます/);
  assert.equal((await db.collection('deleted_accounts').listDocuments()).length, 21);

  // 団体の写しだけが多いとき、期限を過ぎた便りは消す（片方が多いだけで両方を止めない。2027-01-01）
  await db.doc('errorReports/furui').set({ expireAt: Timestamp.fromMillis(Date.now() - 日) });
  r = 動かす('prune-expired.mjs');
  assert.notEqual(r.終わり, 0);
  assert.equal((await db.doc('errorReports/furui').get()).exists, false);
  assert.equal((await db.collection('deleted_accounts').listDocuments()).length, 21);

  r = 動かす('prune-expired.mjs', [], {
    env: { FIRESTORE_EMULATOR_HOST: null, FIREBASE_DATABASE_EMULATOR_HOST: null, FIREBASE_AUTH_EMULATOR_HOST: null },
  });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /本番（kyudoscoremanager）の鍵ではありません/);
});

test('下を消すのに失敗したら根を残し、次の晩にやり直せる。根の無い写しは、消さずに知らせる（2027-01-01）', async () => {
  await 全部消す();
  await db.doc('deleted_accounts/d1').set({ expireAt: Date.now() - 日 });
  await db.doc('deleted_accounts/d1/sessions/x').set({ a: 1 });
  // 下の記録を消す所だけ失敗させる（子の起動の前に、書き込みの部品を差し替える）
  const 仕掛け = join(mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-')), 'shikake.cjs');
  writeFileSync(
    仕掛け,
    `const { BulkWriter } = require(${JSON.stringify(join(根, 'node_modules/@google-cloud/firestore/build/src/bulk-writer.js'))});
     const 元 = BulkWriter.prototype.delete;
     BulkWriter.prototype.delete = function (参照, ...他) {
       if (参照.path.includes('/sessions/')) {
         const 誤り = Promise.reject(Object.assign(new Error('検査の失敗'), { code: 8 }));
         return 誤り;
       }
       return 元.call(this, 参照, ...他);
     };`
  );
  let r = 動かす('prune-expired.mjs', [], { env: { NODE_OPTIONS: `--require ${JSON.stringify(仕掛け.replaceAll('\\', '/'))}` } });
  assert.notEqual(r.終わり, 0, r.出);
  assert.match(r.出, /消せなかった写し/);
  assert.ok((await db.doc('deleted_accounts/d1').get()).exists, '根が残る（次の晩に見つけられる）');
  r = 動かす('prune-expired.mjs');
  assert.equal(r.終わり, 0, r.出);
  assert.equal((await db.collection('deleted_accounts').listDocuments()).length, 0);

  await db.doc('deleted_accounts/d9/sessions/x').set({ a: 1 });
  r = 動かす('prune-expired.mjs');
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /根の文書が無く.*1 件/);
  assert.doesNotMatch(r.出, /d9/, '団体ID はログに出さない');
  assert.ok((await db.doc('deleted_accounts/d9/sessions/x').get()).exists);
});

test('今夜の結果を unei/backup に足していく。ほかの文書には触らない・本番でない鍵では書かない', async () => {
  await 全部消す();
  await 種をまく();
  const 前 = await 型つきで写す();
  const 作業場 = mkdtempSync(join(tmpdir(), 'kyudo-backup-emu-'));
  const 段 = { DAN_HIKAE: 'success', DAN_SHOUGOU: 'success', DAN_ANGOU: 'success', DAN_AGETA: 'success', DAN_KATAZUKE: 'success' };
  // 1 晩め：控えを上げる所で失敗した。2 度めは、やり直して成功した（番号は同じ）
  const 番号 = { GITHUB_RUN_NUMBER: '7', GITHUB_RUN_ID: '20500000007' };
  let r = 動かす('unei-ni-nokosu.mjs', [], { 作業場, env: { ...番号, ...段, DAN_AGETA: 'failure', DAN_KATAZUKE: 'skipped' } });
  assert.equal(r.終わり, 0, r.出);
  mkdirSync(join(作業場, 'backup-output'));
  writeFileSync(join(作業場, 'backup-output', 'a.json.gz.gpg'), Buffer.alloc(1234));
  r = 動かす('unei-ni-nokosu.mjs', [], { 作業場, env: { ...番号, ...段 } });
  assert.equal(r.終わり, 0, r.出);
  assert.match(r.出, /模擬環境・7 回め・全部で 2 回ぶん/);

  const { 'unei/backup': 記録, ...ほか } = await 型つきで写す();
  assert.deepEqual(ほか, 前);
  assert.deepEqual(記録.回.map((x) => [x.番号, x.実行, x.上げた, x.片付け, x.大きさ]), [
    [7, 20500000007, 'success', 'success', 1234],
    [7, 20500000007, 'failure', 'skipped', 0],
  ]);
  assert.ok(記録.回[0].終わり >= 記録.回[1].終わり && Date.now() - 記録.回[1].終わり < 180_000);

  // 控えと照合は、この文書があっても通る（次の晩から入る）
  控えを取る(作業場);
  r = 動かす('verify-exact.mjs', [], { 作業場 });
  assert.equal(r.終わり, 0, r.出);

  const 本物 = { FIRESTORE_EMULATOR_HOST: null, FIREBASE_DATABASE_EMULATOR_HOST: null, FIREBASE_AUTH_EMULATOR_HOST: null };
  r = 動かす('unei-ni-nokosu.mjs', [], { 作業場, env: { ...本物, ...番号, ...段 } });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /本番（kyudoscoremanager）の鍵ではありません/);
  r = 動かす('unei-ni-nokosu.mjs', [], { 作業場, env: { ...本物, FIREBASE_SERVICE_ACCOUNT_JSON: null } });
  assert.notEqual(r.終わり, 0);
  assert.match(r.出, /FIREBASE_SERVICE_ACCOUNT_JSON が未設定です/);
});

after(async () => {
  await 全部消す().catch(() => {});
  await app.delete();
});
