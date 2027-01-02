// scripts/kyotsu.mjs
// 台本で共通の部品（2027-01-02。前は台本ごとに写していて、伏せ方が食い違っていた：メールを伏せるのは戻す台本だけだった）。
// 読み込んだだけでは何も動かない（雲にもつながない）ので、模擬環境なしで検査できる（test/kyotsu.test.mjs）

export const 本番の企画 = 'kyudoscoremanager';
// 模擬環境でも同じ名前の枝（ns）に書く（FIREBASE_DATABASE_EMULATOR_HOST があれば SDK が模擬環境へ向ける）
export const 本番のRTDB = 'https://kyudoscoremanager-default-rtdb.firebaseio.com';

/** エラーの文から、文書の道・RTDB の道（団体ID・ライブの枝が入る）とメールを伏せる。ログは Actions に残る */
export const 伏せる = (文) =>
  String(文)
    .replace(/documents\/[^\s'",)]+/g, 'documents/…')
    .replace(/ at \/[^\s:'",)]+/g, ' at /…')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '…@…');

/** groups/abc/sessions/s1 → groups/＊/sessions/＊（文書の ID は出さない） */
export const 型の道 = (道) => 道.split('/').map((名, 番) => (番 % 2 ? '*' : 名)).join('/');

/** 環境変数の鍵を読む。本番の鍵でなければ訳を投げる（模擬環境のときだけ、どの企画の鍵でもよい） */
export function 鍵を読む(環境 = process.env) {
  if (!環境.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON が未設定です');
  let 鍵;
  try {
    鍵 = JSON.parse(環境.FIREBASE_SERVICE_ACCOUNT_JSON);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON を読めません（不正な JSON）');
  }
  if (!環境.FIRESTORE_EMULATOR_HOST && 鍵?.project_id !== 本番の企画)
    throw new Error('本番（kyudoscoremanager）の鍵ではありません。ほかの企画では動かしません');
  return 鍵;
}

/** 同時に走らせる問い合わせの数を絞る。問い合わせ 1 本だけを包む（中で絞りを待つと詰まる） */
export function 絞りを作る(上限) {
  let 走り = 0;
  const 列 = [];
  const 次へ = () => {
    while (走り < 上限 && 列.length) {
      const { 仕事, 済み, 失敗 } = 列.shift();
      走り++;
      Promise.resolve()
        .then(仕事)
        .then(済み, 失敗)
        .finally(() => {
          走り--;
          次へ();
        });
    }
  };
  return (仕事) =>
    new Promise((済み, 失敗) => {
      列.push({ 仕事, 済み, 失敗 });
      次へ();
    });
}

// ── 期限（prune-expired.mjs） ──
export const 写しの日数 = 30; // 消した団体の写しを置く日数（アプリの src/accountDeletion.js の 保管日数 と同じ）
export const 便りの日数 = 90; // expireAt の無い便りを消すまでの日数（アプリの errorReporter.js の 便りを置く日数 と同じ）
const 一日 = 86400000;

/** 日時型・ミリ秒の数・日時の字を、ミリ秒の数にする（読めなければ NaN） */
export function ミリ秒(値) {
  if (値 && typeof 値.toMillis === 'function') return 値.toMillis();
  if (typeof 値 === 'number') return 値;
  if (typeof 値 === 'string' && 値) return Date.parse(値);
  return Number.NaN;
}

/** 期限を過ぎた便りか（読んだ中身で決める） */
export function 期限を過ぎた便りか(中身, 今) {
  if (中身.expireAt !== undefined && 中身.expireAt !== null) {
    const 期限 = ミリ秒(中身.expireAt);
    return Number.isFinite(期限) && 期限 <= 今;
  }
  const 送った = ミリ秒(中身.createdAt);
  return Number.isFinite(送った) && 送った + 便りの日数 * 一日 <= 今;
}

/**
 * 期限を過ぎた、消した団体の写しか。2026-12-05 からのアプリは期限を書かず、消した日時（deletedAt）を雲の時刻で書く
 *（端末の時計がずれていると削除が断られたため）。期限は deletedAt の 写しの日数 後。前のアプリの写しは expireAt で見る
 */
export function 期限を過ぎた写しか(中身, 今) {
  const 書いた期限 = ミリ秒(中身.expireAt);
  const 消した日時 = ミリ秒(中身.deletedAt);
  const 期限 =
    Number.isFinite(書いた期限) && 書いた期限 > 0
      ? 書いた期限
      : Number.isFinite(消した日時) && 消した日時 > 0
        ? 消した日時 + 写しの日数 * 一日
        : Number.NaN;
  return Number.isFinite(期限) && 期限 <= 今;
}

// ── 使い捨てメールのドメイン（sync-disposable.mjs） ──
const ドメインの形 = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** 載っていても足さないドメイン（ふつうの人が使う） */
const 守る = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.co.jp', 'ymail.ne.jp', 'yahoo.com', 'icloud.com', 'me.com', 'mac.com',
  'outlook.com', 'outlook.jp', 'hotmail.com', 'hotmail.co.jp', 'hotmail.jp', 'live.jp', 'live.com', 'msn.com',
  'docomo.ne.jp', 'ezweb.ne.jp', 'au.com', 'softbank.ne.jp', 'i.softbank.jp', 'ymobile.ne.jp', 'y-mobile.ne.jp',
  'rakuten.jp', 'rakumail.jp', 'uqmobile.jp', 'nifty.com', 'biglobe.ne.jp', 'ocn.ne.jp', 'so-net.ne.jp',
  'plala.or.jp', 'odn.ne.jp', 'odn.ad.jp', 'jcom.home.ne.jp', 'jcom.zaq.ne.jp', 'eonet.ne.jp', 'aol.com',
  'proton.me', 'protonmail.com', 'zoho.com', 'gmx.com', 'mail.com',
]);
/** この末尾のドメインは足さない（学校・役所・日本のプロバイダー） */
const 守る末尾 = ['.ac.jp', '.ed.jp', '.go.jp', '.lg.jp', '.edu', '.ne.jp', '.or.jp', '.ad.jp'];
export const 守るか = (d) => 守る.has(d) || 守る末尾.some((末尾) => d.endsWith(末尾));

/** 公開の一覧の字を、ドメインの並びにする（重なり・注釈・ドメインの形でない行は落とす） */
export const 一覧を読む = (字) => [
  ...new Set(
    字
      .split(/\r?\n/)
      .map((行) => 行.trim().toLowerCase())
      .filter((行) => 行 && !行.startsWith('#') && ドメインの形.test(行))
  ),
];
