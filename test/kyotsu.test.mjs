/** 台本で共通の部品（scripts/kyotsu.mjs）。模擬環境なしで確かめる（2027-01-02） */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  伏せる,
  型の道,
  鍵を読む,
  絞りを作る,
  期限を過ぎた便りか,
  期限を過ぎた写しか,
  守るか,
  一覧を読む,
} from '../scripts/kyotsu.mjs';

const 日 = 86400000;
const 今 = Date.UTC(2027, 0, 2);

test('ログに出す文から、団体 ID の入る道とメールを伏せる', () => {
  const 出 = 伏せる('denied: projects/p/databases/(default)/documents/groups/123456/members/abc at /live_sessions/枝 by a.b@example.com');
  assert.doesNotMatch(出, /123456|abc|枝|example\.com/);
  assert.match(出, /^denied: /);
  assert.equal(型の道('groups/123456/sessions/s1'), 'groups/*/sessions/*');
});

test('鍵：本番の鍵だけ通す。無い・壊れている・ほかの企画は訳を投げる。訳に鍵の中身を出さない', () => {
  const 環境 = (企画, 足す = {}) => ({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 企画 }), ...足す });
  assert.equal(鍵を読む(環境('kyudoscoremanager')).project_id, 'kyudoscoremanager');
  assert.throws(() => 鍵を読む({}), /未設定/);
  assert.throws(
    () => 鍵を読む({ FIREBASE_SERVICE_ACCOUNT_JSON: '{himitsu' }),
    (e) => /読めません/.test(e.message) && !/himitsu/.test(e.message)
  );
  assert.throws(() => 鍵を読む(環境('kyudoscoremanager-stg')), /本番（kyudoscoremanager）の鍵ではありません/);
  assert.throws(() => 鍵を読む({ FIREBASE_SERVICE_ACCOUNT_JSON: 'null' }), /鍵ではありません/);
  assert.equal(鍵を読む(環境('demo-kyudo', { FIRESTORE_EMULATOR_HOST: 'x' })).project_id, 'demo-kyudo');
});

test('便りの期限：expireAt が正。無い古い便りは届いて 90 日。読めない日付は消さない', () => {
  const 型 = (ms) => ({ toMillis: () => ms });
  assert.equal(期限を過ぎた便りか({ expireAt: 型(今) }, 今), true);
  assert.equal(期限を過ぎた便りか({ expireAt: 型(今 + 1), createdAt: 型(0) }, 今), false, 'expireAt があれば届いた日は見ない');
  assert.equal(期限を過ぎた便りか({ createdAt: 型(今 - 90 * 日) }, 今), true);
  assert.equal(期限を過ぎた便りか({ createdAt: 型(今 - 90 * 日 + 1) }, 今), false);
  for (const 中身 of [{}, { expireAt: 'いつか' }, { createdAt: {} }]) assert.equal(期限を過ぎた便りか(中身, 今), false);
});

test('消した団体の写しの期限：消した日から 30 日。前のアプリの写しは expireAt。読めなければ消さない', () => {
  assert.equal(期限を過ぎた写しか({ deletedAt: 今 - 30 * 日 }, 今), true);
  assert.equal(期限を過ぎた写しか({ deletedAt: 今 - 30 * 日 + 1 }, 今), false);
  assert.equal(期限を過ぎた写しか({ expireAt: 今 - 1, deletedAt: 今 }, 今), true);
  assert.equal(期限を過ぎた写しか({ expireAt: 0, deletedAt: 今 - 31 * 日 }, 今), true, '0 の期限は無いのと同じ');
  for (const 中身 of [{}, { deletedAt: 0 }, { deletedAt: null }, { expireAt: 'x' }])
    assert.equal(期限を過ぎた写しか(中身, 今), false);
});

test('使い捨てメールの一覧：形の違う行・重なりを落とす。ふつうの人が使うドメインは守る', () => {
  assert.deepEqual(一覧を読む('# 注\nAAA.com\r\naaa.com\n\nbad domain\n-x.com\nsub.b-c.net\n'), ['aaa.com', 'sub.b-c.net']);
  for (const d of ['gmail.com', 'docomo.ne.jp', 'x.ac.jp', 'city.lg.jp']) assert.equal(守るか(d), true, d);
  for (const d of ['mailinator.com', 'notgmail.com', 'ac.jp.example.com']) assert.equal(守るか(d), false, d);
});

test('絞り：同時に走るのは上限まで。1 本が失敗しても残りは進む', async () => {
  const 絞って = 絞りを作る(2);
  let 走り = 0;
  let 最大 = 0;
  const 結果 = await Promise.allSettled(
    Array.from({ length: 7 }, (_, 番) =>
      絞って(async () => {
        最大 = Math.max(最大, ++走り);
        await new Promise((r) => setTimeout(r, 5));
        走り--;
        if (番 === 2) throw new Error('だめ');
        return 番;
      })
    )
  );
  assert.equal(最大, 2);
  assert.deepEqual(結果.map((r) => r.status === 'fulfilled'), [true, true, false, true, true, true, true]);
});
