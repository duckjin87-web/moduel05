import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { supplyDelta, SUPPLY_KW } from '../scripts/collect-stats.mjs';

const B = JSON.parse(fs.readFileSync(new URL('../data/briefing.json', import.meta.url), 'utf8'));

test('briefing.json — 곡선 길이·링크·조합이 서로 맞는다', () => {
  const ids = new Set(B.items.map(i => i.id));
  assert.equal(ids.size, B.items.length, 'id 중복');
  for (const it of B.items) {
    assert.ok(['form', 'set', 'pkg'].includes(it.lane), it.id);
    assert.equal(it.curve.length, B.months.length, it.id);
    if (it.prev) assert.equal(it.prev.length, B.months.length, it.id);
    for (const l of it.links) assert.ok(ids.has(l), `${it.id} → ${l}`);
    for (const s of it.sources) assert.match(s.u, /^https:\/\//, it.id);
  }
  for (const c of B.combos) { assert.ok(B.months.includes(c.month)); c.ids.forEach(id => assert.ok(ids.has(id))); }
  for (const p of B.presets) assert.ok(B.months.includes(p.month));
});

test('supplyDelta — n일 전 이하 가장 가까운 기록과 비교', () => {
  const hist = [
    { date: '2026-12-01', supply: { 선스틱: 800 } },
    { date: '2026-12-08', supply: { 선스틱: 805 } },
    { date: '2026-12-14', supply: { 선스틱: 810 } },
    { date: '2026-12-15', supply: null },
  ];
  assert.equal(supplyDelta(hist, '선스틱', '2026-12-15', 1), 810);
  assert.equal(supplyDelta(hist, '선스틱', '2026-12-15', 7), 805);
  assert.equal(supplyDelta(hist, '선스틱', '2026-12-15', 30), null);
  assert.ok(SUPPLY_KW.form.length && SUPPLY_KW.set.length && SUPPLY_KW.pkg.length);
});
