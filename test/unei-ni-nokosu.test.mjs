/**
 * 今夜の結果の残し方（scripts/unei-ni-nokosu.mjs・2026-12-24）。模擬環境は要らない（npm test）。
 * 本当に書けるかは test/emu.test.mjs で見る。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { 今夜の回, 次の記録, 控えの大きさ, 段の変数 } from '../scripts/unei-ni-nokosu.mjs';

const 根 = join(dirname(fileURLToPath(import.meta.url)), '..');
const 今 = 1766500000000;
const 環境 = {
  GITHUB_RUN_NUMBER: '412',
  GITHUB_RUN_ID: '20500000001',
  DAN_HIKAE: 'success',
  DAN_SHOUGOU: 'success',
  DAN_ANGOU: 'success',
  DAN_AGETA: 'success',
  DAN_KATAZUKE: 'success',
};

test('今夜の回：段ごとの成否・何回めか・GitHub の記録の番号・終わった時刻・大きさ', () => {
  assert.deepEqual(今夜の回(環境, 今, 4300000), {
    番号: 412,
    実行: 20500000001,
    終わり: 今,
    控え: 'success',
    照合: 'success',
    暗号: 'success',
    上げた: 'success',
    片付け: 'success',
    大きさ: 4300000,
  });
});

test('控えが置き場に残らなかった回は、大きさを 0 にする', () => {
  const 回 = 今夜の回({ ...環境, DAN_AGETA: 'failure', DAN_KATAZUKE: 'skipped' }, 今, 4300000);
  assert.deepEqual([回.上げた, 回.片付け, 回.大きさ], ['failure', 'skipped', 0]);
});

test('届かなかった段は、飛ばしたことにする（成功とは書かない）', () => {
  const { DAN_ANGOU, DAN_AGETA, ...途中まで } = 環境;
  const 回 = 今夜の回({ ...途中まで, DAN_KATAZUKE: '' }, 今, 0);
  assert.deepEqual([回.控え, 回.暗号, 回.上げた, 回.片付け], ['success', 'skipped', 'skipped', 'skipped']);
});

test('次の記録：新しい順に 40 回まで。やり直した回（番号は同じ）も別に残す', () => {
  const 回 = (n) => ({ 番号: n, 終わり: n });
  assert.deepEqual(次の記録(undefined, 回(1)), { 回: [回(1)] });
  assert.deepEqual(次の記録({ 回: [回(1)] }, 回(2)), { 回: [回(2), 回(1)] });
  assert.deepEqual(次の記録({ 回: [{ 番号: 2, 終わり: 2 }] }, { 番号: 2, 終わり: 9 }).回.length, 2);
  const 四十 = Array.from({ length: 40 }, (_, i) => 回(40 - i));
  const 次 = 次の記録({ 回: 四十 }, 回(41)).回;
  assert.deepEqual([次.length, 次[0].番号, 次.at(-1).番号], [40, 41, 2]);
});

test('前の記録の形が壊れていても、今夜のぶんは残す', () => {
  const 回 = { 番号: 1 };
  for (const 前 of [null, {}, { 回: null }, { 回: 'x' }, { 回: [null, 3, 'x'] }])
    assert.deepEqual(次の記録(前, 回), { 回: [回] }, JSON.stringify(前));
});

test('大きさは、暗号化した控えだけを足す。置き場が無ければ 0', () => {
  const 所 = mkdtempSync(join(tmpdir(), 'kyudo-ookisa-'));
  writeFileSync(join(所, 'a.json.gz.gpg'), Buffer.alloc(300));
  writeFileSync(join(所, 'b.json.gz.gpg'), Buffer.alloc(20));
  writeFileSync(join(所, 'c.json.gz'), Buffer.alloc(5000));
  assert.equal(控えの大きさ(所), 320);
  assert.equal(控えの大きさ(join(所, 'nai')), 0);
});

test('ワークフロー：渡している段の名前が本当にあり、最後に・どこで失敗しても・仕事の成否を変えずに動く', () => {
  // 動かす倉庫では .github/workflows/、公開の写しでは workflow/ に置いてある
  const 道 = ['.github/workflows/backup.yml', 'workflow/backup.yml'].map((x) => join(根, x)).find(existsSync);
  const 段たち = readFileSync(道, 'utf8').split(/^ {6}- name: /m).slice(1);
  const 最後 = 段たち.at(-1);
  assert.match(最後, /run: node scripts\/unei-ni-nokosu\.mjs/);
  assert.match(最後, /^ {8}if: always\(\)$/m);
  assert.match(最後, /^ {8}continue-on-error: true$/m);
  const 名から = new Map(段たち.map((x) => [x.match(/^ {8}id: (\S+)$/m)?.[1], x]));
  const 渡す = Object.fromEntries(
    [...最後.matchAll(/^ {10}(DAN_\w+): \$\{\{ steps\.(\w+)\.outcome \}\}$/gm)].map(([, 変数, 名]) => [変数, 名])
  );
  assert.deepEqual(Object.keys(渡す).sort(), Object.values(段の変数).sort());
  const 中身 = {
    DAN_HIKAE: /backup-firestore\.mjs/,
    DAN_SHOUGOU: /verify-exact\.mjs/,
    DAN_ANGOU: /gpg/,
    DAN_AGETA: /upload-artifact/,
    DAN_KATAZUKE: /prune-expired\.mjs/,
  };
  for (const [変数, 名] of Object.entries(渡す)) assert.match(名から.get(名) || '', 中身[変数], `${変数} → ${名}`);
});
