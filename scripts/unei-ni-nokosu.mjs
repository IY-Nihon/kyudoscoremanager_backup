// scripts/unei-ni-nokosu.mjs
// 今夜の結果を、Firestore の 1 つの文書（unei/backup）に残す（2026-12-24）。
// 毎晩のバックアップの仕事のいちばん最後に動く（backup.yml）。運営者が、GitHub を開かなくても成否と大きさを見られるように
//
// ■ 残すもの（新しい順に 40 回まで）
//   { 回: [{ 番号, 実行, 終わり, 控え, 照合, 暗号, 上げた, 片付け, 大きさ }] }
//   ・番号 … 何回めの仕事か／実行 … GitHub の記録のページの番号／終わり … ミリ秒の数
//   ・段ごとの成否は GitHub の outcome のまま（success・failure・cancelled・skipped）
//   ・大きさ … 置き場に上げた、暗号化した控えのバイト数（上げられなかった回は 0）
//   「Re-run jobs」でやり直すと番号も実行も同じになるので、同じ番号でも別の回として残す
// 団体・人の名前や番号は入れない。アプリからは読めない（firestore.rules に無い集まりは、どの人にも開かない）
//
// ■ 守り
//   ・書くのはこの 1 つの文書だけ。書く先は本番（kyudoscoremanager）か模擬環境（FIRESTORE_EMULATOR_HOST があるとき）だけ
//   ・部品を入れる所（npm ci）で失敗した夜は、これも動けないので残らない

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const 本番の企画 = 'kyudoscoremanager';
const 残す数 = 40;
const 控えの置き場 = './backup-output';

/** 段の名 → ワークフローが渡す環境変数 */
export const 段の変数 = {
  控え: 'DAN_HIKAE',
  照合: 'DAN_SHOUGOU',
  暗号: 'DAN_ANGOU',
  上げた: 'DAN_AGETA',
  片付け: 'DAN_KATAZUKE',
};

/** 環境変数 → 今夜の回 */
export function 今夜の回(環境, 終わり, 大きさ) {
  const 段 = Object.fromEntries(Object.entries(段の変数).map(([名, 変数]) => [名, 環境[変数] || 'skipped']));
  return {
    番号: Number(環境.GITHUB_RUN_NUMBER) || 0,
    実行: Number(環境.GITHUB_RUN_ID) || 0,
    終わり,
    ...段,
    大きさ: 段.上げた === 'success' ? 大きさ : 0,
  };
}

/** いまの文書の中身に、今夜の回を足した中身（形が壊れた回は捨てる） */
export function 次の記録(前, 回) {
  const 前の = Array.isArray(前?.回) ? 前.回.filter((x) => x && typeof x === 'object') : [];
  return { 回: [回, ...前の].slice(0, 残す数) };
}

/** 暗号化した控えの大きさの和（バイト）。1 つも無ければ 0 */
export function 控えの大きさ(所) {
  let 名たち;
  try {
    名たち = readdirSync(所);
  } catch {
    return 0; // 控えを取る前に止まった
  }
  return 名たち.filter((x) => x.endsWith('.gpg')).reduce((n, x) => n + statSync(join(所, x)).size, 0);
}

async function main() {
  const { initializeApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const 模擬 = !!process.env.FIRESTORE_EMULATOR_HOST;
  let app;
  if (模擬) {
    app = initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-kyudo' });
  } else {
    let 鍵;
    try {
      鍵 = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON が無いか、読めません');
    }
    if (鍵?.project_id !== 本番の企画) throw new Error('本番（kyudoscoremanager）の鍵ではありません。ほかの企画には書きません');
    app = initializeApp({ credential: cert(鍵) });
  }
  try {
    const 文書 = getFirestore(app).doc('unei/backup');
    const 次 = 次の記録((await 文書.get()).data(), 今夜の回(process.env, Date.now(), 控えの大きさ(控えの置き場)));
    await 文書.set(次);
    console.log(`📝 今夜の結果を残しました（${模擬 ? '模擬環境' : '本番'}・${次.回[0].番号} 回め・全部で ${次.回.length} 回ぶん）`);
  } finally {
    await app.delete().catch(() => {});
  }
}

// 検査（test/unei-ni-nokosu.test.mjs）から読み込んだときは、何も動かさない
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    // 文だけを出す（ログは Actions に残る）
    console.error('❌ 今夜の結果を残せませんでした:', e?.code ?? '', e?.message ?? e);
    process.exitCode = 1;
  });
