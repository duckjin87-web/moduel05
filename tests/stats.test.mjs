/* 시장 통계 레이더 수집기 — 파서·집계 규칙 (가짜 응답으로 검증) */
import test from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { DATAGO_KEY: 'a%2Bb', KOSIS_KEY: 'k', ECOS_KEY: 'e', KIPRIS_KEY: 'p', NAVER_CLIENT_ID: 'i', NAVER_CLIENT_SECRET: 's' });
const M = await import('../scripts/collect-stats.mjs');

test('monthsBack/shiftYm: 연도 경계', () => {
  assert.deepEqual(M.monthsBack(3, new Date(Date.UTC(2026, 0, 15))), ['202511', '202512', '202601']);
  assert.equal(M.shiftYm('202601', -12), '202501');
});
test('aggregateExport: 총계 행 제외·HS 합산·국가 YoY', () => {
  const rows = [];
  for (let i = 0; i < 24; i++) {
    const ym = M.shiftYm('202411', i), y = `${ym.slice(0, 4)}.${ym.slice(4)}`;
    rows.push({ year: y, statCdCntnKor1: '미국', expDlr: String(i < 12 ? 100 : 150) });
    rows.push({ year: y, statCdCntnKor1: '중국', expDlr: '50' });
  }
  rows.push({ year: '총계', statCdCntnKor1: '-', expDlr: '99999' });
  const a = M.aggregateExport({ '3304': rows });
  assert.equal(a.total.length, 24);
  assert.equal(a.total.at(-1).v, 200);
  assert.equal(a.total.at(-1).yoy, 33.3);
  assert.equal(a.countries[0].name, '미국'); assert.equal(a.countries[0].yoy, 50);
});
test('kosisRows: 오류 응답은 메시지와 함께 예외', () => {
  assert.throws(() => M.kosisRows({ err: '20', errMsg: '필수요청변수값이 누락되었습니다.' }, /화장품/), /누락/);
});
test('groupSeries: 월·분기 YoY', () => {
  const rows = M.kosisRows([
    { PRD_DE: '202410', DT: '1,000', C1_NM: '화장품', ITM_NM: '거래액' },
    { PRD_DE: '202510', DT: '1,200', C1_NM: '화장품', ITM_NM: '거래액' },
    { PRD_DE: '202510', DT: '9', C1_NM: '가전', ITM_NM: '거래액' },
  ], /화장품/);
  const g = M.groupSeries(rows);
  assert.equal(g.length, 1); assert.equal(g[0].yoy, 20);
  const q = M.groupSeries([{ period: '20243', v: 10, dims: '중국', item: '' }, { period: '20253', v: 15, dims: '중국', item: '' }]);
  assert.equal(q[0].yoy, 50);
});
test('shareShift: 비중·%p 변화', () => {
  const d = [];
  for (const p of ['2025-01', '2025-02', '2025-03', '2025-10', '2025-11', '2025-12']) {
    const late = p >= '2025-10';
    d.push({ period: p, group: 'f', ratio: late ? 60 : 80 }, { period: p, group: 'm', ratio: late ? 40 : 20 });
  }
  const s = M.shareShift(d);
  assert.deepEqual(s.find(x => x.group === 'm'), { group: 'm', share: 40, shiftPp: 20 });
});
test('수집 소스: 가짜 응답으로 관세청·ECOS·KOSIS 경로 통과', async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u) => {
    u = String(u); seen.push(u);
    let body = '';
    if (u.includes('nitemtrade')) {
      const s = u.match(/strtYymm=(\d{6})/)[1];
      body = '<response><body><items>' + Array.from({ length: 12 }, (_, i) => {
        const ym = M.shiftYm(s, i);
        return `<item><year>${ym.slice(0, 4)}.${ym.slice(4)}</year><statCdCntnKor1>미국</statCdCntnKor1><expDlr>10</expDlr></item>`;
      }).join('') + '</items></body></response>';
    } else if (u.includes('KeyStatisticList')) {
      body = JSON.stringify({ KeyStatisticList: { row: [{ KEYSTAT_NAME: '원/달러 환율(종가)', DATA_VALUE: '1,390.5', UNIT_NAME: '원' }] } });
    } else if (u.includes('kosis.kr')) {
      body = JSON.stringify([{ PRD_DE: '202510', DT: '5', C1_NM: '화장품', ITM_NM: '거래액' }]);
    }
    return new Response(body, { status: 200 });
  };
  try {
    const ex = await M.SOURCES.export.run();
    assert.equal(ex.status, 'ok'); assert.equal(ex.data.total.length, 24);
    assert.ok(seen[0].includes('serviceKey=a%2Bb'), '키 이중 인코딩 없음');
    const fx = await M.SOURCES.fx.run();
    assert.equal(fx.data.usd.v, 1390.5);
    const on = await M.SOURCES.online.run();
    assert.equal(on.data.series[0].last, 5);
  } finally { globalThis.fetch = real; }
});
