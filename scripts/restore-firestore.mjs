// scripts/restore-firestore.mjs
// バックアップ（控えの形 2。復号した .json.gz か .json）から、Firestore と、望めば RTDB へ戻す（2026-12-04）。
//
//   node scripts/restore-firestore.mjs <控え> [--only 道] [--with-rtdb]
//     … 数えるだけ（既定）。何も書かない。鍵も要らない
//   （模擬環境の中で）node scripts/restore-firestore.mjs <控え> --execute [--only 道] [--with-rtdb]
//     … 模擬環境へ戻す。FIRESTORE_EMULATOR_HOST（--with-rtdb なら FIREBASE_DATABASE_EMULATOR_HOST も）があるときだけ
//   FIREBASE_SERVICE_ACCOUNT_JSON=… node scripts/restore-firestore.mjs <控え> --execute --allow-prod --only groups/<団体ID>
//     … 本番へ戻す（本当に要るときだけ。先に数えるだけで中身を確かめる）
//
// 控えは暗号化してある（backup.yml）。戻す前に手元で復号する（合言葉は運営者が打つ）:
//   gpg --decrypt backup-….json.gz.gpg > backup-….json.gz
//
// ■ 決まり（2026-12-03 深夜 ⑨ 本人）：戻す台本を試すのは手元の模擬環境だけ。本番のデータを検証環境に上げない
//   → 書く先は模擬環境か本番（kyudoscoremanager。--allow-prod が要る）だけ。検証環境ほか、ほかの企画には書かない
//
// ■ 形式 2 の戻し方（scripts/backup-firestore.mjs の頭の「控えの形」の逆）
//   ・日時：控えでは toISOString の字（YYYY-MM-DDTHH:mm:ss.sssZ）。この形の字は日時型に戻す
//     （アプリはこの形の字を Firestore に書かない。2026-12-04 に src を調べた）。ミリ秒より細かい所は控えに無い
//   ・{ _ref } → 参照・{ _geo } → 位置・{ _bytes } → バイト列・{ _vector } → ベクトル
//   ・{ _unknown } は戻せない（数えて知らせ、そのまま書く）
//   ・_exists: false の文書（中身が無く、下に集まりだけがある）は、文書は作らず下の集まりだけ戻す
//
// ■ 書き方：文書ごとに丸ごと置き換える（控えに無い項目は消える）。控えに無い文書は消さない（足す・置き換えるだけ）。
//   一部だけ戻すときは --only（道の頭。例: groups/団体ID・groups/団体ID/sessions）
//   RTDB は --with-rtdb のときだけ、控えの根の枝ごとに置き換える（いまのライブの途中の盤面も置き換わる）。--only とは一緒に使えない
// ■ 戻さないもの
//   ・Auth：控えに利用者の一覧（uid・メール・日時）はあるが、パスワードのハッシュは取っていない。利用者は Auth に残る
//   ・控えなかった集まり（skippedCollections：使い捨てメールの一覧・消した団体の 30 日の保管分）
// ■ 戻したあと：アプリの端末の控えは古いまま。起動時の読み直しは差分（lastModified）なので、要るときは使う人に
//   入り直してもらう（7 日ごとの全件の読み直しでも合う）
// ■ ログ：数だけ（団体ID・文書の ID・中身は出さない）

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, GeoPoint, FieldValue } from 'firebase-admin/firestore';
import { getDatabase } from 'firebase-admin/database';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const 本番の企画 = 'kyudoscoremanager';
// 模擬環境でも同じ名前の枝（ns）に書く（FIREBASE_DATABASE_EMULATOR_HOST があれば SDK が模擬環境へ向ける。控えを取る台本と同じ）
const 本番のRTDB = 'https://kyudoscoremanager-default-rtdb.firebaseio.com';
const 使い方 =
  '使い方: node scripts/restore-firestore.mjs <控え.json.gz|控え.json> [--execute] [--allow-prod] [--with-rtdb] [--only 道]';

/** エラーの文から文書の道（団体ID が入る）・メールを伏せる */
const 伏せる = (文) =>
  String(文)
    .replace(/documents\/[^\s'",)]+/g, 'documents/…')
    .replace(/ at \/[^\s:'",)]+/g, ' at /…')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '…@…');

// groups/abc/sessions/s1 → groups/*/sessions/*（文書の ID は出さない）
const 型の道 = (道) => 道.split('/').map((名, 番) => (番 % 2 ? '*' : 名)).join('/');

/** 引数を読む。知らない旗は断る */
export function 引数を読む(引数たち) {
  const 旗 = { 書く: false, 本番も: false, rtdbも: false, だけ: '', 控え: '' };
  for (let i = 0; i < 引数たち.length; i++) {
    const a = 引数たち[i];
    if (a === '--execute') 旗.書く = true;
    else if (a === '--dry-run') 旗.書く = false;
    else if (a === '--allow-prod') 旗.本番も = true;
    else if (a === '--with-rtdb') 旗.rtdbも = true;
    else if (a === '--only') {
      旗.だけ = String(引数たち[++i] || '').replace(/^\/+|\/+$/g, '');
      if (!旗.だけ) throw new Error(`--only の後に道が要ります\n${使い方}`);
    } else if (a.startsWith('--')) throw new Error(`知らない引数です: ${a}\n${使い方}`);
    else if (!旗.控え) 旗.控え = a;
    else throw new Error(使い方);
  }
  if (!旗.控え) throw new Error(使い方);
  // RTDB は --only で絞れず、全部の団体のライブが置き換わる。1 団体だけ戻すつもりで一緒に付けないよう断る（2026-12-30）
  if (旗.だけ && 旗.rtdbも)
    throw new Error('--only と --with-rtdb は一緒に使えません（RTDB は絞れず、全部の団体のライブが置き換わります）。別々に戻してください');
  return 旗;
}

const 日時の字 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * 控えの値を Firestore の値に戻す。数 は戻した型の数を足していく
 * @param {any} 値
 * @param {import('firebase-admin/firestore').Firestore|null} db 数えるだけのときは null（参照は作らない）
 */
export function 値を戻す(値, db, 数) {
  if (値 === null || 値 === undefined) return 値;
  if (typeof 値 === 'string') {
    if (日時の字.test(値)) {
      const ミリ秒 = Date.parse(値);
      if (Number.isFinite(ミリ秒)) {
        数.日時++;
        return Timestamp.fromMillis(ミリ秒);
      }
    }
    return 値;
  }
  if (Array.isArray(値)) return 値.map((v) => 値を戻す(v, db, 数));
  if (typeof 値 === 'object') {
    const 鍵 = Object.keys(値);
    if (鍵.length === 1) {
      const [k] = 鍵;
      if (k === '_ref' && typeof 値._ref === 'string') {
        数.参照++;
        return db ? db.doc(値._ref) : 値;
      }
      if (k === '_geo' && Array.isArray(値._geo) && 値._geo.length === 2) {
        数.位置++;
        return new GeoPoint(値._geo[0], 値._geo[1]);
      }
      if (k === '_bytes' && typeof 値._bytes === 'string') {
        数.バイト列++;
        return Buffer.from(値._bytes, 'base64');
      }
      if (k === '_vector' && Array.isArray(値._vector)) {
        数.ベクトル++;
        return FieldValue.vector(値._vector);
      }
      if (k === '_unknown') {
        数.戻せない値++;
        return 値;
      }
    }
    return Object.fromEntries(Object.entries(値).map(([k, v]) => [k, 値を戻す(v, db, 数)]));
  }
  return 値;
}

/** 道が --only の範囲か（その道そのもの・その下） */
export const 範囲か = (道, だけ) => !だけ || 道 === だけ || 道.startsWith(だけ + '/');

/**
 * 控えの firestore を、書く文書の並びにする（親を先に）
 * @returns {{道: string, 中身: object|null}[]} 中身が null の文書は作らない（_exists: false）
 */
export function 書く文書を並べる(firestore, だけ) {
  const 出 = [];
  const たどる = (集まりの道, 文書たち) => {
    for (const 文書 of 文書たち || []) {
      const 道 = `${集まりの道}/${文書.id}`;
      if (範囲か(道, だけ)) 出.push({ 道, 中身: 文書._exists === false ? null : 文書._fields || {} });
      for (const [名, 下] of Object.entries(文書._collections || {})) たどる(`${道}/${名}`, 下);
    }
  };
  for (const [名, 文書たち] of Object.entries(firestore || {})) たどる(名, 文書たち);
  return 出;
}

function 控えを読む(道) {
  const 生 = readFileSync(道);
  const 字 = 道.endsWith('.gz') ? gunzipSync(生).toString('utf8') : 生.toString('utf8');
  const 控え = JSON.parse(字);
  if (控え.format !== 2) {
    throw new Error(`控えの形が 2 ではありません（${控え.format ?? '無し'}）。この台本は形 2 だけを戻します`);
  }
  return 控え;
}

/** 書く先を決める。書けないときは訳を投げる */
function 書く先を決める(旗) {
  const 模擬 = !!process.env.FIRESTORE_EMULATOR_HOST;
  if (模擬) {
    // 模擬環境に書くときは、RTDB も模擬環境でなければ断る（片方だけ本物に書かないように）
    if (旗.rtdbも && !process.env.FIREBASE_DATABASE_EMULATOR_HOST)
      throw new Error('FIRESTORE_EMULATOR_HOST はあるのに FIREBASE_DATABASE_EMULATOR_HOST がありません。RTDB だけ本物に書かないよう止めます');
    return { 模擬, 企画: process.env.GCLOUD_PROJECT || 'demo-kyudo', 鍵: null };
  }
  if (process.env.FIREBASE_DATABASE_EMULATOR_HOST)
    throw new Error('FIREBASE_DATABASE_EMULATOR_HOST だけがあります。Firestore だけ本物に書かないよう止めます');
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON が未設定です');
  const 鍵 = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (鍵.project_id !== 本番の企画)
    throw new Error('書けるのは模擬環境と本番だけです（本番のデータを検証環境ほか、ほかの企画に上げない。2026-12-03 本人）');
  if (!旗.本番も) throw new Error('本番へ書くには --allow-prod が要ります（先に数えるだけで中身を確かめる）');
  return { 模擬, 企画: 本番の企画, 鍵 };
}

async function main() {
  const 旗 = 引数を読む(process.argv.slice(2));
  const 控え = 控えを読む(旗.控え);
  const 文書たち = 書く文書を並べる(控え.firestore, 旗.だけ);

  // 型ごとの数（数えるだけでも出す）
  const 型ごと = new Map();
  for (const { 道 } of 文書たち) {
    const 型 = 型の道(道);
    型ごと.set(型, (型ごと.get(型) || 0) + 1);
  }
  const 数 = { 日時: 0, 参照: 0, 位置: 0, バイト列: 0, ベクトル: 0, 戻せない値: 0 };
  const 書く先 = 旗.書く ? 書く先を決める(旗) : null;

  console.log(`📂 控え: 形 ${控え.format}・取った日時 ${控え.exportedAt}${旗.だけ ? `・範囲 ${型の道(旗.だけ)}` : ''}`);
  console.log(旗.書く ? `✍️  書く先: ${書く先.模擬 ? '模擬環境' : '本番'}` : '🔍 数えるだけ（何も書きません。書くときは --execute）');

  let app = null;
  let db = null;
  if (旗.書く) {
    app = 書く先.鍵
      ? initializeApp({ credential: cert(書く先.鍵), databaseURL: 本番のRTDB })
      : initializeApp({ projectId: 書く先.企画, databaseURL: 本番のRTDB });
    db = getFirestore(app);
  }

  const 中身のある = 文書たち.filter((x) => x.中身);
  const 戻した中身 = 中身のある.map((x) => ({ 道: x.道, 中身: 値を戻す(x.中身, db, 数) }));

  for (const [型, n] of [...型ごと].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) console.log(`  ${型}: ${n}件`);
  console.log(
    `  文書 ${文書たち.length} 件（うち中身が無く下の集まりだけ: ${文書たち.length - 中身のある.length} 件）・` +
      `日時に戻す値 ${数.日時}・参照 ${数.参照}・位置 ${数.位置}・バイト列 ${数.バイト列}・ベクトル ${数.ベクトル}`
  );
  if (数.戻せない値) console.log(`⚠️  戻せない値（_unknown）: ${数.戻せない値} か所（そのまま書く）`);
  const 枝たち = 控え.rtdb && typeof 控え.rtdb === 'object' ? Object.keys(控え.rtdb) : [];
  if (旗.rtdbも) console.log(`  RTDB: 根の枝 ${枝たち.length} 本`);
  const 控えなかった = Object.keys(控え.skippedCollections || {});
  if (控えなかった.length) console.log(`  控えていない集まり（戻さない）: ${控えなかった.join(', ')}`);

  if (!旗.書く) return;

  let 書けなかった = 0;
  const 書き手 = db.bulkWriter();
  書き手.onWriteError((誤り) => {
    if (誤り.failedAttempts < 3) return true;
    書けなかった++;
    return false;
  });
  for (const { 道, 中身 } of 戻した中身) 書き手.set(db.doc(道), 中身).catch(() => {});
  await 書き手.close();
  console.log(`✅ Firestore: ${戻した中身.length - 書けなかった} 件を書きました${書けなかった ? `（書けなかった ${書けなかった} 件）` : ''}`);

  if (旗.rtdbも && 枝たち.length) {
    // 根の枝ごとに置き換える（控えに無い根の枝は残す）
    await getDatabase(app).ref('/').update(控え.rtdb);
    console.log(`✅ RTDB: 根の枝 ${枝たち.length} 本を置き換えました`);
  }
  await app.delete();
  if (書けなかった) process.exitCode = 1;
}

// 検査（test/）から関数だけを読むときは動かさない
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('❌ 戻せませんでした:', 伏せる(e?.message || e));
    process.exitCode = 1;
  });
}
