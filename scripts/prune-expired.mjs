// scripts/prune-expired.mjs
// 期限を過ぎた不具合の便り（errorReports）と、消した団体の 30 日の保管分（deleted_accounts）を消す（2026-12-04）。
// 毎晩のバックアップの仕事の終わりに動く（backup.yml）。前は運営者が手で消していた（アプリの scripts/prune-error-reports.mjs・
// prune-deleted-accounts.mjs。2026-12-04 本人「毎晩のバックアップの仕事で自動で消す」）
//
//   node scripts/prune-expired.mjs             … 消す
//   node scripts/prune-expired.mjs --dry-run   … 数えるだけ（何も消さない）
//
// ■ 消すもの（どれも期限を過ぎたものだけ）
//   ・errorReports: expireAt（アプリが送るときに入れる。送った 90 日後）が今より前のもの。
//     expireAt の無い古い便り（この項目を入れる前に届いたもの）は、createdAt から 90 日で見る（アプリの道具と同じ）
//   ・deleted_accounts/{団体}: 消した日時（deletedAt。2026-12-05 からのアプリは雲の時刻）から 30 日を過ぎたもの。
//     前のアプリの写しは expireAt（削除の 30 日後。ミリ秒の数）で見る。
//     下の集まり（記録・名簿など）ごと消す。プライバシーポリシー第18条第3項「削除の日から30日間に限り保管し、経過後に消去」
//
// ■ 守り
//   ・この 2 つの集まりのほかには触らない。問い合わせで集めたあと、消す前にもう一度、読んだ中身の期限で確かめる
//   ・書く先は本番（kyudoscoremanager）か模擬環境（FIRESTORE_EMULATOR_HOST があるとき）だけ
//   ・1 回に消す数が多すぎたら（便り 5,000 件・団体 20 件を越えたら）、多いほうは消さずに失敗で止める
//     （時計の狂いや数え違いで、まとめて消さないように。越えるのが本当なら、アプリの道具で中身を見てから手で消す）
//   ・無料の枠：読むのは期限を過ぎた便りと、消した団体の根の文書だけ（ふだんは 1 晩に数件〜数十件）
//
// ■ ログは Actions に残る：数だけを出す（団体ID・文書の ID・中身は出さない）

import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const 本番の企画 = 'kyudoscoremanager';
const 写しの日数 = 30; // 消した団体の写しを置く日数（アプリの src/accountDeletion.js の 保管日数 と同じ）
const 便りの日数 = 90; // expireAt の無い便りを消すまでの日数（アプリの errorReporter.js の 便りを置く日数 と同じ）
const 上限 = { 便り: 5000, 団体: 20 };

const 数えるだけ = process.argv.includes('--dry-run');
const 知らない旗 = process.argv.slice(2).filter((a) => a !== '--dry-run');
if (知らない旗.length) {
  console.error(`❌ 知らない引数です: ${知らない旗.join(' ')}（使えるのは --dry-run だけ）`);
  process.exit(1);
}

/** 伏せる：エラーの文から文書の道（団体ID が入る）を伏せる */
const 伏せる = (文) => String(文).replace(/documents\/[^\s'",)]+/g, 'documents/…').replace(/ at \/[^\s:'",)]+/g, ' at /…');

// ─────────────────────────────────────────
// 初期化（模擬環境なら鍵は要らない）
// ─────────────────────────────────────────

const 模擬 = !!process.env.FIRESTORE_EMULATOR_HOST;
let app;
let 企画;
try {
  if (模擬) {
    企画 = process.env.GCLOUD_PROJECT || 'demo-kyudo';
    app = initializeApp({ projectId: 企画 });
  } else {
    if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      console.error('❌ FIREBASE_SERVICE_ACCOUNT_JSON が未設定です。');
      process.exit(1);
    }
    const 鍵 = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    企画 = 鍵.project_id;
    if (企画 !== 本番の企画) {
      console.error('❌ 本番（kyudoscoremanager）の鍵ではありません。ほかの企画では消しません。');
      process.exit(1);
    }
    app = initializeApp({ credential: cert(鍵) });
  }
} catch {
  console.error('❌ Firebase の初期化に失敗しました。FIREBASE_SERVICE_ACCOUNT_JSON を確かめてください。');
  process.exit(1);
}
const db = getFirestore(app);

/** 日時型・ミリ秒の数・日時の字を、ミリ秒の数にする（読めなければ NaN） */
function ミリ秒(値) {
  if (値 instanceof Timestamp) return 値.toMillis();
  if (typeof 値 === 'number') return 値;
  if (typeof 値 === 'string' && 値) return Date.parse(値);
  return Number.NaN;
}

const 今 = Date.now();

/** 期限を過ぎた便りか（読んだ中身で決める） */
function 期限を過ぎた便りか(中身) {
  if (中身.expireAt !== undefined && 中身.expireAt !== null) {
    const 期限 = ミリ秒(中身.expireAt);
    return Number.isFinite(期限) && 期限 <= 今;
  }
  const 送った = ミリ秒(中身.createdAt);
  return Number.isFinite(送った) && 送った + 便りの日数 * 86400000 <= 今;
}

/**
 * 期限を過ぎた、消した団体の写しか。2026-12-05 からのアプリは期限を書かず、消した日時（deletedAt）を雲の時刻で書く
 *（端末の時計がずれていると削除が断られたため）。期限は deletedAt の 写しの日数 後。前のアプリの写しは expireAt で見る
 */
function 期限を過ぎた写しか(中身) {
  const 書いた期限 = ミリ秒(中身.expireAt);
  const 消した日時 = ミリ秒(中身.deletedAt);
  const 期限 =
    Number.isFinite(書いた期限) && 書いた期限 > 0
      ? 書いた期限
      : Number.isFinite(消した日時) && 消した日時 > 0
        ? 消した日時 + 写しの日数 * 86400000
        : Number.NaN;
  return Number.isFinite(期限) && 期限 <= 今;
}

async function main() {
  console.log(`🧹 期限を過ぎたものを消す${数えるだけ ? '（数えるだけ）' : ''}・${模擬 ? '模擬環境' : '本番'}`);

  // ── 不具合の便り ──
  // 期限（日時型）で聞く。expireAt の無い古い便りは、届いた日時で聞く（どちらも期限を過ぎた文書だけが返る）
  const 便りの集まり = db.collection('errorReports');
  const [期限で, 届いた日で] = await Promise.all([
    便りの集まり.where('expireAt', '<=', Timestamp.fromMillis(今)).get(),
    便りの集まり.where('createdAt', '<=', Timestamp.fromMillis(今 - 便りの日数 * 86400000)).get(),
  ]);
  const 便りたち = new Map();
  for (const 文書 of [...期限で.docs, ...届いた日で.docs]) {
    if (期限を過ぎた便りか(文書.data())) 便りたち.set(文書.ref.path, 文書.ref);
  }

  // ── 消した団体の写し（根の文書は少ないので全部読み、期限は中身で見る。アプリは期限をミリ秒の数で入れる）──
  const 根たち = await db.collection('deleted_accounts').get();
  const 写したち = 根たち.docs.filter((文書) => 期限を過ぎた写しか(文書.data()));
  // 根の文書が無く、下の集まりだけが残った写し（listDocuments は根の無いものも返す）。期限が分からないので消さずに知らせる
  const ある根 = new Set(根たち.docs.map((文書) => 文書.id));
  const 根の無い写し = (await db.collection('deleted_accounts').listDocuments()).filter((参照) => !ある根.has(参照.id));

  console.log(`  不具合の便り: 期限を過ぎたもの ${便りたち.size} 件`);
  console.log(`  消した団体の写し: 期限（削除から 30 日）を過ぎたもの ${写したち.length} 件`);

  if (根の無い写し.length) {
    console.error(
      `❌ 消した団体の写しのうち、根の文書が無く下だけが残ったものが ${根の無い写し.length} 件あります。手で確かめてください。`
    );
    process.exitCode = 1;
  }
  // 多すぎるほうだけを止める。前は片方が多いと両方止めていて、便りが増えた日に、消した団体の写しの 30 日の期限を
  // 守れなくなるところだった（2027-01-01）
  const 便りが多い = 便りたち.size > 上限.便り;
  const 写しが多い = 写したち.length > 上限.団体;
  if (便りが多い || 写しが多い) {
    console.error(
      `❌ 1 回に消す数が多すぎます（便りは ${上限.便り} 件・団体は ${上限.団体} 件まで）。` +
        `${[便りが多い && '便り', 写しが多い && '団体の写し'].filter(Boolean).join('と')}は消さずに止めます。` +
        'アプリの scripts/prune-error-reports.mjs・prune-deleted-accounts.mjs で中身を見てから、手で消してください。'
    );
    process.exitCode = 1;
  }
  if (数えるだけ) {
    console.log('  数えるだけなので、消していません。');
    return;
  }

  let 消せなかった便り = 0;
  if (便りたち.size && !便りが多い) {
    const 書き手 = db.bulkWriter();
    書き手.onWriteError((誤り) => {
      if (誤り.failedAttempts < 3) return true; // 3 回までやり直す
      消せなかった便り++;
      return false;
    });
    for (const 参照 of 便りたち.values()) 書き手.delete(参照).catch(() => {});
    await 書き手.close();
  }
  let 消した団体 = 0;
  let 消せなかった写し = 0;
  for (const 文書 of 写しが多い ? [] : 写したち) {
    // 下の集まりを先に消し、全部消えてから根を消す。根ごと recursiveDelete に渡すと、下を消すのに失敗しても根は消え
    //（部品の onQueryEnd）、次の晩から見つからない写しが残り続ける。根が残っていれば、次の晩にやり直せる（2027-01-01）
    try {
      for (const 集まり of await 文書.ref.listCollections()) await db.recursiveDelete(集まり);
      await 文書.ref.delete();
      消した団体++;
    } catch (e) {
      消せなかった写し++;
      console.error('  消せなかった写し:', 伏せる(e?.message || e));
    }
  }
  console.log(
    `✅ 不具合の便り ${便りが多い ? 0 : 便りたち.size - 消せなかった便り} 件・消した団体の写し ${消した団体} 件（下の集まりごと）を消しました`
  );
  if (消せなかった便り || 消せなかった写し) {
    console.error(`❌ 消せなかったもの: 便り ${消せなかった便り} 件・写し ${消せなかった写し} 件`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error('❌ 期限を過ぎたものを消せませんでした:', e?.code ?? '', 伏せる(e?.stack || e));
    process.exitCode = 1;
  })
  .finally(() => app.delete().catch(() => {}));
