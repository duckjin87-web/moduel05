import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  isoWeek, ymAdd, weeklyAdj, rankLanes, diffRanks, sanitizeAi, buildWeekly, renderWeeklyHtml, renderWeeklyText, subjectOf, parseRss,
} from '../scripts/build-weekly.mjs';

const B = JSON.parse(fs.readFileSync(new URL('../data/briefing.json', import.meta.url), 'utf8'));
const ids = new Set(B.items.map(x => x.id));

test('isoWeek — 연말·연초 경계', () => {
  assert.equal(isoWeek('2026-12-18'), '2026-W51');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
  assert.equal(isoWeek('2027-01-04'), '2027-W01');
  assert.equal(isoWeek('2025-12-29'), '2026-W01');
});

test('ymAdd — 해 넘김', () => {
  assert.equal(ymAdd('2026-12', 3), '2027-03');
  assert.equal(ymAdd('2027-01', -1), '2026-12');
});

test('weeklyAdj — 기록 없으면 0, 이월 감쇠, ±12 한도', () => {
  assert.equal(weeklyAdj(null, { news7: null, newsPrev: null, supD7: null }).adj, 0);
  assert.equal(weeklyAdj(10, { news7: null, newsPrev: null, supD7: null }).adj, 6);
  const up = weeklyAdj(0, { news7: 30, newsPrev: 2, supD7: 20 });
  assert.ok(up.adj > 0 && up.adj <= 6);
  assert.equal(weeklyAdj(12, { news7: 100, newsPrev: 0, supD7: 100 }).adj, 12);
  assert.equal(weeklyAdj(-12, { news7: 0, newsPrev: 100, supD7: -100 }).adj, -12);
});

test('rankLanes / diffRanks — 레인별 순위와 변동', () => {
  const scores = Object.fromEntries(B.items.map((it, i) => [it.id, { s: i }]));
  const r = rankLanes(B, scores, 's');
  assert.deepEqual(Object.keys(r).sort(), ['form', 'pkg', 'set']);
  for (const lane of Object.keys(r)) assert.equal(r[lane].length, B.items.filter(x => x.lane === lane).length);
  const prev = { form: [...r.form].reverse(), set: r.set.slice(1), pkg: r.pkg };
  const d = diffRanks(prev, r);
  assert.equal(d[r.form[0]].rank, 1);
  assert.equal(d[r.form[0]].prev, r.form.length);
  assert.equal(d[r.form[0]].move, r.form.length - 1);
  assert.equal(d[r.set[0]].isNew, true);
  assert.equal(d[r.pkg[2]].move, 0);
  /* 첫 주(지난주 없음)는 NEW 표시도 없다 */
  assert.equal(diffRanks(undefined, r)[r.form[0]].isNew, false);
});

test('sanitizeAi — 모르는 id·빈 문장·형식 오류 제거', () => {
  assert.equal(sanitizeAi(null, ids), null);
  const out = sanitizeAi({
    headline: 'x'.repeat(200), summary: ' 요약 ', lanes: [{ lane: 'form', comment: 'c' }, { lane: '__proto__', comment: 'bad' }],
    items: [{ id: 'f-sunstick', reason: '사유', change: '' }, { id: 'bogus', reason: 'x' }, { id: 'f-jelly', reason: '' }],
    watch: ['a', '', 3],
  }, ids);
  assert.equal(out.headline.length, 80);
  assert.equal(out.summary, '요약');
  assert.deepEqual(Object.keys(out.items), ['f-sunstick']);
  assert.deepEqual(Object.keys(out.lanes), ['form']);
  assert.deepEqual(out.watch, ['a']);
});

test('parseRss — CDATA·엔티티', () => {
  const xml = '<rss><channel><item><title><![CDATA[선스틱 &amp; 쿠션]]></title><link>https://example.com/a</link><pubDate>Fri, 18 Dec 2026 01:00:00 GMT</pubDate><source>코스모닝</source></item></channel></rss>';
  const [it] = parseRss(xml);
  assert.match(it.t, /선스틱 & 쿠션/);
  assert.equal(it.u, 'https://example.com/a');
});

function twoWeeks() {
  const news = seed => ({
    byItem: Object.fromEntries(B.items.map((it, i) => [it.id, { n: Math.max(0, Math.round(5 + 8 * Math.sin(i * 1.7 + seed))), heads: [{ t: `<b>${it.name}</b> 소식`, u: 'javascript:alert(1)', src: 's', d: '2026-12-17' }] }])),
    industry: [{ t: '업계 소식', u: 'https://example.com/1', src: 's', d: '2026-12-16' }], errs: [],
  });
  const W1 = buildWeekly({ B, prev: null, news: news(0), stats: {}, history: [], today: '2026-12-11' });
  const W2 = buildWeekly({ B, prev: W1, news: news(2), stats: {}, history: [], today: '2026-12-18' });
  return { W1, W2 };
}

test('buildWeekly — 목표월·변동·사유가 모든 항목에 있다', () => {
  const { W1, W2 } = twoWeeks();
  assert.deepEqual(W2.horizons, { m3: '2027-03', m6: '2027-06' });
  assert.equal(W1.movers.length, 0);
  assert.equal(W2.prevDate, '2026-12-11');
  for (const id of ids) {
    assert.ok(W2.reasons[id].m3.reason && W2.reasons[id].m6.reason);
    assert.equal(W2.items[id].adjPrev, W1.items[id].adj);
    const d = W2.diff.m3[id];
    if (d.move) assert.ok(W2.reasons[id].m3.change.startsWith(d.move > 0 ? '▲' : '▼'));
  }
  for (const m of W2.movers) assert.ok(m.move);
  assert.equal(W2.ai, null);
  assert.ok(!JSON.stringify(W2).includes('claude-'), '모델 식별자는 저장하지 않는다');
});

test('renderWeeklyHtml — 웹은 펼쳐보기, 메일은 링크, 위험 URL·태그 이스케이프', () => {
  const { W2 } = twoWeeks();
  const web = renderWeeklyHtml(W2, B, { mode: 'web', siteUrl: 'https://example.com/' });
  const mail = renderWeeklyHtml(W2, B, { mode: 'mail', siteUrl: 'https://example.com/' });
  assert.match(web, /<details/);
  assert.match(mail, /data\/weekly\/2026-12-18\.html/);
  for (const h of [web, mail]) {
    assert.ok(!h.includes('javascript:'));
    assert.ok(!h.includes('<b>' + B.items[0].name + '</b> 소식'));
  }
  assert.match(subjectOf(W2, B), /W51/);
  assert.ok(renderWeeklyText(W2, B, 'https://example.com/').length > 100);
});
