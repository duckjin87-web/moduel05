/* 데일리 레터 — 어제 대비 변화·순위 변동·D-day·이스케이프, 크론 킥 인증 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildModel, renderHtml, spark, dday, esc } from '../scripts/build-letter.mjs';

test('spark·dday·esc', () => {
  assert.equal(spark([1, null, 8]), '▁·█');
  assert.equal(spark([5]), '');
  assert.equal(dday('2026.12.31', '2026-12-13'), 18);
  assert.equal(dday('미정', '2026-12-13'), null);
  assert.equal(esc(`<a href="x">'`), '&lt;a href=&quot;x&quot;&gt;&#39;');
});

test('buildModel: 신호 변화·TOP5 신규/이탈·제형 변화·D-day', () => {
  const sig = (c, s) => ({ climate: c, society: s, economy: 3, culture: 3 });
  const m = buildModel({
    today: '2026-12-13',
    history: [
      { date: '2026-12-12', sig: sig(3.0, 3.1), sample: {}, top5: ['A', 'B', 'C'], form: { CRM: 70 } },
      { date: '2026-12-13', sig: sig(3.4, 3.1), sample: { society: true }, real: 3 },
    ],
    trends: { predictions: [{ rank: 1, type: 'B' }, { rank: 2, type: 'D' }], formRadar: [{ code: 'CRM', name: '크림', score: 80, comp: {} }] },
    consts: { REGS: [{ title: '규제X', date: '2026.12.20', auth: '식약처' }], EXPOS: [] },
  });
  const c = m.changes.join('\n');
  assert.match(c, /기후·환경 3\.4/);
  assert.match(c, /신규 진입: D/);
  assert.match(c, /이탈: A/);
  assert.match(c, /크림 80점/);
  assert.equal(m.top5[0].move, '▲1');
  assert.equal(m.signals.find(s => s.k === 'society').light.t, '샘플');
  assert.equal(m.events[0].d, 7);
  assert.match(c, /D-7/);
  const html = renderHtml(m, 'https://example.com/');
  assert.ok(!/<script/i.test(html) && !/<svg/i.test(html), '메일 호환: 스크립트·SVG 없음');
});

test('kick: CRON_SECRET 없거나 다르면 401, 맞으면 GitHub dispatch 호출', async () => {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kick-')), 'kick.mjs');
  fs.copyFileSync(path.join(root, 'api/kick.js'), tmp);
  const { default: kick } = await import(pathToFileURL(tmp).href);
  const res = () => { const r = { code: 0 }; r.status = c => (r.code = c, r); r.json = b => (r.body = b, r); return r; };
  process.env.CRON_SECRET = 's3'; process.env.GH_DISPATCH_TOKEN = 't';
  let r = res(); await kick({ headers: { authorization: 'Bearer nope' } }, r); assert.equal(r.code, 401);
  const real = globalThis.fetch; let called = null;
  globalThis.fetch = async (u, o) => { called = { u, o }; return new Response(null, { status: 204 }); };
  try { r = res(); await kick({ headers: { authorization: 'Bearer s3' } }, r); } finally { globalThis.fetch = real; }
  assert.equal(r.code, 200);
  assert.match(called.u, /actions\/workflows\/collect-trends\.yml\/dispatches$/);
  assert.equal(JSON.parse(called.o.body).ref, 'main');
  /* 주간 브리핑 — 허용된 이름만 */
  globalThis.fetch = async (u, o) => { called = { u, o }; return new Response(null, { status: 204 }); };
  try { r = res(); await kick({ headers: { authorization: 'Bearer s3' }, query: { wf: 'weekly' } }, r); } finally { globalThis.fetch = real; }
  assert.match(called.u, /weekly-briefing\.yml\/dispatches$/);
  r = res(); await kick({ headers: { authorization: 'Bearer s3' }, query: { wf: '../evil' } }, r); assert.equal(r.code, 400);
});
