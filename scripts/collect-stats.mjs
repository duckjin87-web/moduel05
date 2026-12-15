#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   시장 통계 레이더 수집기 — data/stats.json · data/stats-history.json
   ─────────────────────────────────────────────────────────────
   4대 신호(collect-data.mjs)와 별개로, '공표 통계·선행 지표'를 모은다.
   소스마다 독립 실행 — 하나가 실패해도 나머지는 저장되고, 실패 사유는
   sources[id] = { status:'ok'|'nokey'|'error', msg } 로 남아 화면·레터에 그대로 보인다.

   ① 관세청 품목별·국가별 수출(nitemtrade) — 24개월 월별·YoY·국가별   DATAGO_KEY
   ② KOSIS — 온라인쇼핑 화장품 거래액 · 역직구(국가별) · 소매판매액지수  KOSIS_KEY
   ③ 한국관광공사 출입국관광통계 — 국적별 방한객                         DATAGO_KEY
   ④ 화장품 소비자물가지수 — KOSIS 품목별 CPI(없으면 ECOS 901Y009)      KOSIS_KEY / ECOS_KEY
   A 성분 레이더 — PubMed 논문 수 · Wikipedia 조회수(키 불필요) · 네이버 검색
   B 수출 현장 — KOTRA·수출 뉴스(Google News RSS)
   C 특허 — KIPRIS 화장품(A61Q) 공개 건수 월별                           KIPRIS_KEY
   D 소비층 — 네이버 쇼핑인사이트 화장품/미용 연령·성별 클릭 비중        NAVER_*
   E 환율·수입물가 — ECOS 100대 지표(일별 스냅샷 → 누적)                 ECOS_KEY

   ※ 통계표 ID·엔드포인트는 공표기관 개편으로 바뀔 수 있다 — 실패 시 msg에
     응답 일부가 남으므로 그걸 보고 아래 상수만 고치면 된다.
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = process.env;
const decodeKey = v => { v = String(v || '').trim(); try { return /%[0-9A-F]{2}/i.test(v) ? decodeURIComponent(v) : v; } catch { return v; } };
const KEYS = {
  datago: decodeKey(env.DATAGO_KEY || env.PUBLIC_KEY),
  kosis: String(env.KOSIS_KEY || '').trim(),
  ecos: String(env.ECOS_KEY || '').trim(),
  kipris: String(env.KIPRIS_KEY || '').trim(),
  naverId: String(env.NAVER_CLIENT_ID || '').trim(),
  naverSec: String(env.NAVER_CLIENT_SECRET || '').trim(),
};

/* ── 공통 유틸 (테스트에서 import) ── */
export const kstNow = () => new Date(Date.now() + 9 * 3600e3);          /* getUTC*가 KST 값 */
export const ymOf = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
export function monthsBack(n, from = kstNow()) {
  /* from 기준 n개월 전(포함)부터 from까지의 YYYYMM 목록(오름차순) */
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(ymOf(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - i, 1))));
  return out;
}
export const shiftYm = (ym, k) => ymOf(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(4, 6) - 1 + k, 1)));
export const pct = (a, b) => (b > 0 && Number.isFinite(a) ? Math.round((a - b) / b * 1000) / 10 : null);
export function yoySeries(map) {
  /* {YYYYMM: v} → [{ym, v, yoy}] (전년 동월이 있을 때만 yoy) */
  return Object.keys(map).sort().map(ym => ({ ym, v: map[ym], yoy: pct(map[ym], map[shiftYm(ym, -12)]) }));
}
export const xmlItems = (xml) => [...String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => {
  const o = {};
  for (const t of m[1].matchAll(/<([A-Za-z0-9_]+)>([^<]*)<\/\1>/g)) o[t[1]] = t[2].trim();
  return o;
});
export const authError = (txt) => /SERVICE[_ ]?KEY|등록되지 않은|인증키|LIMITED_NUMBER|returnAuthMsg|SERVICE_ACCESS_DENIED|NO_OPENAPI_SERVICE|UNREGISTERED/i.test(String(txt || ''));
const snippet = (t) => String(t || '').replace(/\s+/g, ' ').slice(0, 160);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, { timeout = 15000, headers = {}, method = 'GET', body } = {}) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeout);
  try {
    /* 식별용 User-Agent는 요구하는 곳(Wikimedia·NCBI)에만 — 공공기관 방화벽은 낯선 UA의 연결을 끊는다 */
    const ua = /wikimedia\.org|ncbi\.nlm\.nih\.gov/.test(url) ? { 'User-Agent': 'CosmeDB-collector/1.0 (trend research; GitHub Actions)' } : {};
    const r = await fetch(url, { method, body, signal: ctrl.signal, headers: { ...ua, ...headers } });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status} ${snippet(text)}`);
    return text;
  } catch (e) {
    /* 'fetch failed'만으로는 원인을 알 수 없다 — 하위 원인(ECONNRESET·인증서 등)을 붙인다 */
    if (e.cause) e.message = `${e.message} (${e.cause.code || e.cause.message || e.cause})`;
    if (e.name === 'AbortError') e.message = `타임아웃 ${timeout / 1000}초`;
    throw e;
  } finally { clearTimeout(tid); }
}
const getJson = async (url, opt) => JSON.parse(await get(url, opt));

/* ════ ① 관세청 — 화장품 HS 4단위 월별·국가별 수출 ════
   nitemtrade는 조회 기간이 1년 이내라 24개월을 12개월씩 두 번 부른다.
   응답 행: year(YYYY.MM 또는 '총계') · statCdCntnKor1(국가) · hsCd · expDlr(달러) */
export const EXPORT_HS = [
  { hs: '3303', name: '향수·화장수' },
  { hs: '3304', name: '기초·색조' },
  { hs: '3305', name: '두발용' },
  { hs: '3307', name: '면도·데오·목욕' },
];
export function aggregateExport(rowsByHs) {
  const byHs = {}, total = {}, byCountry = {};
  for (const [hs, rows] of Object.entries(rowsByHs)) {
    byHs[hs] = {};
    for (const r of rows) {
      const m = String(r.year || '').match(/^(\d{4})\.(\d{2})$/);
      if (!m) continue;                                    /* '총계' 행 제외 */
      const ym = m[1] + m[2], v = parseFloat(r.expDlr) || 0;
      const c = r.statCdCntnKor1 || r.statCd || '기타';
      if (c === '총계' || c === '-') continue;
      byHs[hs][ym] = (byHs[hs][ym] || 0) + v;
      total[ym] = (total[ym] || 0) + v;
      (byCountry[c] ||= {})[ym] = (byCountry[c][ym] || 0) + v;
    }
  }
  const months = Object.keys(total).sort();
  const last12 = months.slice(-12), prev12 = months.slice(-24, -12);
  const sum = (map, list) => list.reduce((a, ym) => a + (map[ym] || 0), 0);
  const countries = Object.entries(byCountry).map(([name, map]) => ({
    name, last12: Math.round(sum(map, last12)), yoy: prev12.length === 12 ? pct(sum(map, last12), sum(map, prev12)) : null,
    recent: monthsTail(map, 6),
  })).sort((a, b) => b.last12 - a.last12).slice(0, 12);
  return {
    unit: 'USD',
    latest: months.at(-1) || null,
    total: yoySeries(total),
    byHs: Object.fromEntries(Object.entries(byHs).map(([hs, map]) => [hs, yoySeries(map)])),
    countries,
  };
}
const monthsTail = (map, n) => Object.keys(map).sort().slice(-n).map(ym => Math.round(map[ym]));

async function srcExport() {
  if (!KEYS.datago) return { status: 'nokey', msg: 'DATAGO_KEY(공공데이터) 미등록' };
  /* 무역통계는 약 1개월 뒤 확정 — 전월까지 조회 */
  const end = shiftYm(ymOf(kstNow()), -1);
  const ranges = [[shiftYm(end, -23), shiftYm(end, -12)], [shiftYm(end, -11), end]];
  const rowsByHs = {};
  for (const { hs } of EXPORT_HS) {
    rowsByHs[hs] = [];
    for (const [s, e] of ranges) {
      const url = `https://apis.data.go.kr/1220000/nitemtrade/getNitemtradeList?serviceKey=${encodeURIComponent(KEYS.datago)}`
        + `&strtYymm=${s}&endYymm=${e}&hsSgn=${hs}`;
      const txt = await get(url);
      if (authError(txt)) throw new Error(`공공데이터 키 거부 — '관세청_품목별 국가별 수출입실적(GW)' 활용신청 확인: ${snippet(txt)}`);
      rowsByHs[hs].push(...xmlItems(txt));
    }
  }
  const data = aggregateExport(rowsByHs);
  if (!data.total.length) throw new Error('응답에 월별 행이 없음');
  return { status: 'ok', data };
}

/* ════ ② · ④ KOSIS ════
   statisticsParameterData — 표(tblId)의 화장품 행만 골라 월/분기 시계열로. */
export const KOSIS_TABLES = {
  online:  { orgId: '101', tblId: 'DT_1KE10051', prdSe: 'M', n: 25, match: /화장품/, label: '온라인쇼핑 화장품 거래액', unit: '백만원' },
  overseas:{ orgId: '101', tblId: 'DT_1KE10071', prdSe: 'Q', n: 9,  match: /화장품/, label: '해외직접판매(역직구) 화장품', unit: '백만원' },
  retail:  { orgId: '101', tblId: 'DT_1K31012', prdSe: 'M', n: 25, match: /화장품/, label: '소매판매액지수 화장품', unit: '2020=100' },
  cpi:     { orgId: '101', tblId: 'DT_1J22003', prdSe: 'M', n: 25, match: /화장품|로션|크림|샴푸|향수|립스틱|파운데이션|세안/, label: '소비자물가 화장품', unit: '2020=100' },
};
export function kosisRows(json, match) {
  if (!Array.isArray(json)) {
    const msg = json?.errMsg || json?.err || 'KOSIS 응답 형식 오류';
    throw new Error(`KOSIS: ${msg}`);
  }
  return json.filter(r => [r.C1_NM, r.C2_NM, r.C3_NM].some(n => match.test(String(n || ''))))
    .map(r => ({
      period: String(r.PRD_DE),
      v: parseFloat(String(r.DT).replace(/,/g, '')),
      dims: [r.C1_NM, r.C2_NM, r.C3_NM].filter(Boolean).join(' · '),
      item: r.ITM_NM || '',
    })).filter(r => Number.isFinite(r.v));
}
export function groupSeries(rows) {
  /* dims+item별 시계열 → [{name, points:[{p,v}], last, yoy}] */
  const g = {};
  for (const r of rows) ((g[`${r.dims}${r.item ? ' · ' + r.item : ''}`] ||= {})[r.period] = r.v);
  return Object.entries(g).map(([name, map]) => {
    const ps = Object.keys(map).sort();
    const lastP = ps.at(-1);
    const lagP = lastP?.length === 6 ? shiftYm(lastP, -12) : lastP?.length === 5 ? String(+lastP.slice(0, 4) - 1) + lastP.slice(4) : null;
    return { name, points: ps.map(p => ({ p, v: map[p] })), last: map[lastP], lastP, yoy: pct(map[lastP], map[lagP]) };
  });
}
async function kosisTable(t) {
  const url = 'https://kosis.kr/openapi/Param/statisticsParameterData.do?method=getList'
    + `&apiKey=${encodeURIComponent(KEYS.kosis)}&itmId=ALL&objL1=ALL&objL2=ALL&objL3=&format=json&jsonVD=Y`
    + `&prdSe=${t.prdSe}&newEstPrdCnt=${t.n}&orgId=${t.orgId}&tblId=${t.tblId}`;
  const txt = await get(url, { timeout: 25000 });
  let json; try { json = JSON.parse(txt); } catch { throw new Error(`KOSIS 응답이 JSON이 아님: ${snippet(txt)}`); }
  const rows = kosisRows(json, t.match);
  if (!rows.length) throw new Error(`표 ${t.tblId}에서 화장품 행을 찾지 못함 (전체 ${Array.isArray(json) ? json.length : 0}행)`);
  /* 역직구는 '국가(대륙)' 차원이 함께 오므로 화장품 행 중 국가별로 나뉜 상태 그대로 둔다 */
  return groupSeries(rows).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 14);
}
async function srcKosis(id) {
  if (!KEYS.kosis) return { status: 'nokey', msg: 'KOSIS_KEY 미등록 — kosis.kr/openapi 에서 무료 발급' };
  const t = KOSIS_TABLES[id];
  return { status: 'ok', data: { label: t.label, unit: t.unit, table: t.tblId, series: await kosisTable(t) } };
}

/* ④ 폴백: KOSIS 키가 없을 때 ECOS 901Y009(품목별 CPI)에서 '화장품' 항목을 찾아 조회 */
async function srcCpi() {
  if (KEYS.kosis) {
    try { return await srcKosis('cpi'); }
    catch (e) { if (!KEYS.ecos) throw e; }
  }
  if (!KEYS.ecos) return { status: 'nokey', msg: 'KOSIS_KEY 또는 ECOS_KEY 필요' };
  const list = await getJson(`https://ecos.bok.or.kr/api/StatisticItemList/${KEYS.ecos}/json/kr/1/2000/901Y009`);
  const items = (list?.StatisticItemList?.row || []).filter(r => /화장품|로션|크림|샴푸|향수/.test(r.ITEM_NAME || ''));
  if (!items.length) throw new Error(`ECOS 901Y009에서 화장품 항목 없음: ${snippet(JSON.stringify(list))}`);
  const s = shiftYm(ymOf(kstNow()), -25), e = ymOf(kstNow());
  const series = [];
  for (const it of items.slice(0, 8)) {
    const j = await getJson(`https://ecos.bok.or.kr/api/StatisticSearch/${KEYS.ecos}/json/kr/1/40/901Y009/M/${s}/${e}/${it.ITEM_CODE}`);
    const rows = (j?.StatisticSearch?.row || []).map(r => ({ period: r.TIME, v: parseFloat(r.DATA_VALUE), dims: it.ITEM_NAME, item: '' }));
    series.push(...groupSeries(rows));
  }
  return { status: 'ok', data: { label: '소비자물가 화장품(ECOS)', unit: '2020=100', table: '901Y009', series } };
}

/* ════ ③ 한국관광공사 출입국관광통계 — 국적별 방한객(ED_CD=E) ════ */
export const TOUR_NATIONS = [
  { cd: '112', name: '중국' }, { cd: '130', name: '일본' }, { cd: '275', name: '미국' },
];
async function srcTourism() {
  if (!KEYS.datago) return { status: 'nokey', msg: 'DATAGO_KEY(공공데이터) 미등록' };
  /* 출입국 통계는 익월 중순 공표 — 전월까지 13개월(YoY 1점 포함) */
  const months = monthsBack(13, new Date(Date.UTC(kstNow().getUTCFullYear(), kstNow().getUTCMonth() - 1, 1)));
  const series = [];
  for (const n of TOUR_NATIONS) {
    const map = {};
    for (const ym of months) {
      const url = `https://openapi.tour.go.kr/openapi/service/EdrcntTourismStatsService/getEdrcntTourismStatsList`
        + `?serviceKey=${encodeURIComponent(KEYS.datago)}&YM=${ym}&NAT_CD=${n.cd}&ED_CD=E`;
      /* 관광공사 구형 엔드포인트는 https 미지원인 경우가 있어 http로 한 번 더 */
      const txt = await get(url).catch(() => get(url.replace(/^https:/, 'http:')));
      if (authError(txt)) throw new Error(`공공데이터 키 거부 — '한국관광공사_출입국관광통계서비스' 활용신청 확인: ${snippet(txt)}`);
      const it = xmlItems(txt)[0];
      const v = parseFloat(it?.num);
      if (Number.isFinite(v)) map[ym] = v;
    }
    if (Object.keys(map).length) series.push({ name: n.name, ...lastYoy(map), points: Object.keys(map).sort().map(p => ({ p, v: map[p] })) });
  }
  if (!series.length) throw new Error('국적별 방한객 응답 없음(엔드포인트·파라미터 확인)');
  return { status: 'ok', data: { unit: '명', series } };
}
const lastYoy = (map) => { const ps = Object.keys(map).sort(); const l = ps.at(-1); return { last: map[l], lastP: l, yoy: pct(map[l], map[shiftYm(l, -12)]) }; };

/* ════ A 성분 레이더 — 국제 연구(PubMed) · 해외 관심(Wikipedia) ════ */
export const INGREDIENTS = [
  { ko: 'PDRN',         pubmed: 'polydeoxyribonucleotide', wiki: 'Polydeoxyribonucleotide' },
  { ko: '엑소좀',        pubmed: 'exosome AND skin',        wiki: 'Exosome_(vesicle)' },
  { ko: '나이아신아마이드', pubmed: 'niacinamide AND skin',   wiki: 'Nicotinamide' },
  { ko: '레티놀',        pubmed: 'retinol AND skin',        wiki: 'Retinol' },
  { ko: '바쿠치올',       pubmed: 'bakuchiol',               wiki: 'Bakuchiol' },
  { ko: '병풀(시카)',     pubmed: 'centella asiatica AND skin', wiki: 'Centella_asiatica' },
  { ko: '트라넥삼산',     pubmed: 'tranexamic acid AND (melasma OR skin)', wiki: 'Tranexamic_acid' },
  { ko: '펩타이드',       pubmed: 'peptide AND cosmetic',    wiki: 'Peptide' },
  { ko: '세라마이드',     pubmed: 'ceramide AND skin barrier', wiki: 'Ceramide' },
  { ko: '아젤라산',       pubmed: 'azelaic acid AND skin',   wiki: 'Azelaic_acid' },
  { ko: '글루타치온',     pubmed: 'glutathione AND skin',    wiki: 'Glutathione' },
  { ko: '스쿠알란',       pubmed: 'squalane',                wiki: 'Squalane' },
];
const ymd = (d) => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
async function pubmedCount(term, from, to) {
  const j = await getJson(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&rettype=count`
    + `&datetype=pdat&mindate=${ymd(from)}&maxdate=${ymd(to)}&term=${encodeURIComponent(term)}`);
  return Number(j?.esearchresult?.count);
}
async function srcIngredients() {
  const now = kstNow();
  const d = (m) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, now.getUTCDate()));
  const rows = [];
  const errs = [];
  for (const ing of INGREDIENTS) {
    const row = { ko: ing.ko };
    try {
      /* 최근 12개월 vs 직전 12개월 — NCBI 무키 한도 초당 3건 → 간격 */
      row.papers = await pubmedCount(ing.pubmed, d(12), d(0)); await sleep(400);
      row.papersPrev = await pubmedCount(ing.pubmed, d(24), d(12)); await sleep(400);
      row.papersYoy = pct(row.papers, row.papersPrev);
    } catch (e) { errs.push(`PubMed ${ing.ko}: ${e.message}`); }
    try {
      const s = `${now.getUTCFullYear() - 1}${String(now.getUTCMonth() + 1).padStart(2, '0')}0100`;
      const e = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}0100`;
      const j = await getJson(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(ing.wiki)}/monthly/${s}/${e}`);
      /* 이번 달은 아직 진행 중이라 조회수가 작다 — 넣으면 모든 성분이 하락으로 보인다 */
      const curYm = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      const v = (j?.items || []).filter(x => !String(x.timestamp || '').startsWith(curYm)).map(x => x.views);
      row.views = v;
      const r3 = v.slice(-3).reduce((a, b) => a + b, 0), p3 = v.slice(-6, -3).reduce((a, b) => a + b, 0);
      row.views3m = r3; row.viewsMom = pct(r3, p3);
    } catch (e) { errs.push(`Wiki ${ing.ko}: ${e.message}`); }
    rows.push(row);
  }
  const ok = rows.filter(r => r.papers != null || r.views);
  if (!ok.length) throw new Error(errs.slice(0, 3).join(' / ') || '응답 없음');
  return { status: 'ok', msg: errs.length ? `일부 실패 ${errs.length}건` : '', data: { rows } };
}

/* A-2 네이버 검색 — 같은 성분의 국내 검색 관심(월별, 13개월) */
async function srcNaverIngredients() {
  if (!KEYS.naverId || !KEYS.naverSec) return { status: 'nokey', msg: 'NAVER_CLIENT_ID/SECRET 미등록' };
  const now = kstNow();
  const startDate = `${now.getUTCFullYear() - 1}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const endDate = now.toISOString().slice(0, 10);
  const out = [];
  for (let i = 0; i < INGREDIENTS.length; i += 5) {
    const groups = INGREDIENTS.slice(i, i + 5).map(x => ({ groupName: x.ko, keywords: [x.ko.replace(/\(.*\)/, ''), `${x.ko.replace(/\(.*\)/, '')} 화장품`] }));
    const j = JSON.parse(await get('https://openapi.naver.com/v1/datalab/search', {
      method: 'POST', headers: naverHeaders(),
      body: JSON.stringify({ startDate, endDate, timeUnit: 'month', keywordGroups: groups }),
    }));
    for (const r of j.results || []) {
      const v = (r.data || []).map(x => x.ratio);
      const r3 = v.slice(-3).reduce((a, b) => a + b, 0), p3 = v.slice(-6, -3).reduce((a, b) => a + b, 0);
      out.push({ ko: r.title, ratios: v.map(x => Math.round(x * 10) / 10), mom: pct(r3, p3) });
    }
  }
  return { status: 'ok', data: { rows: out } };
}
const naverHeaders = () => ({ 'X-Naver-Client-Id': KEYS.naverId, 'X-Naver-Client-Secret': KEYS.naverSec, 'Content-Type': 'application/json' });

/* ════ D 소비층 — 쇼핑인사이트 화장품/미용(50000002) 연령·성별 ════ */
export function shareShift(results) {
  /* [{period, group, ratio}] → 그룹별 최근 3개월 비중 vs 1년 전 같은 3개월 비중(%p) */
  const byP = {};
  for (const d of results) (byP[d.period] ||= {})[d.group] = d.ratio;
  const ps = Object.keys(byP).sort();
  const share = (list) => {
    const s = {}; let tot = 0;
    for (const p of list) for (const [g, v] of Object.entries(byP[p] || {})) { s[g] = (s[g] || 0) + v; tot += v; }
    return Object.fromEntries(Object.entries(s).map(([g, v]) => [g, tot ? v / tot * 100 : 0]));
  };
  const now = share(ps.slice(-3)), prev = share(ps.slice(0, 3));
  return Object.keys(now).sort().map(g => ({ group: g, share: Math.round(now[g] * 10) / 10, shiftPp: prev[g] != null ? Math.round((now[g] - prev[g]) * 10) / 10 : null }));
}
async function srcDemographics() {
  if (!KEYS.naverId || !KEYS.naverSec) return { status: 'nokey', msg: 'NAVER_CLIENT_ID/SECRET 미등록' };
  const now = kstNow();
  const startDate = `${now.getUTCFullYear() - 1}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const endDate = now.toISOString().slice(0, 10);
  const q = async (kind) => {
    const j = JSON.parse(await get(`https://openapi.naver.com/v1/datalab/shopping/category/${kind}`, {
      method: 'POST', headers: naverHeaders(),
      body: JSON.stringify({ startDate, endDate, timeUnit: 'month', category: '50000002' }),
    }));
    return shareShift(j?.results?.[0]?.data || []);
  };
  const AGE = { 10: '10대', 20: '20대', 30: '30대', 40: '40대', 50: '50대', 60: '60대+' };
  const age = (await q('age')).map(x => ({ ...x, label: AGE[x.group] || x.group }));
  const gender = (await q('gender')).map(x => ({ ...x, label: x.group === 'f' ? '여성' : x.group === 'm' ? '남성' : x.group }));
  return { status: 'ok', data: { category: '화장품/미용', age, gender } };
}

/* ════ C 특허 — KIPRIS 화장품(A61Q) 월별 공개 건수 ════ */
async function srcPatents() {
  if (!KEYS.kipris) return { status: 'nokey', msg: 'KIPRIS_KEY 미등록 — plus.kipris.or.kr 무료 회원 키' };
  const months = monthsBack(12);
  const series = [];
  const lastDay = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(4, 6), 0)).getUTCDate();
  for (const ym of months) {
    const p = new URLSearchParams({ ipcNumber: 'A61Q', openDate: `${ym}01~${ym}${lastDay(ym)}`,
      patent: 'true', utility: 'true', pageNo: '1', numOfRows: '1', accessKey: KEYS.kipris });
    const txt = await get(`http://plus.kipris.or.kr/openapi/rest/patUtiModInfoSearchSevice/getAdvancedSearch?${p}`);
    const rc = (txt.match(/<resultCode>(\d+)<\/resultCode>/) || [])[1];
    if (rc && rc !== '00' && rc !== '20') throw new Error(`KIPRIS resultCode ${rc}: ${snippet(txt)}`);
    const n = +(txt.match(/<totalCount>(\d+)<\/totalCount>/) || [])[1];
    series.push({ p: ym, v: Number.isFinite(n) ? n : 0 });
    await sleep(200);
  }
  /* 패키징 특허 — 용기·도포구(A45D34)·스틱 케이스(A45D40)·분사 용기(B65D83).
     무료 한도(월 약 1,000건)를 지키려고 최근 3개월만. 분류 표기 방식은 실키로 아직 미검증 →
     실패해도 화장품(A61Q) 결과는 살린다. */
  const pkg = [];
  for (const [ipc, name] of [['A45D34', '용기·도포구'], ['A45D40', '스틱 케이스'], ['B65D83', '분사·디스펜서']]) {
    const s = [];
    try {
      for (const ym of months.slice(-3)) {
        const p = new URLSearchParams({ ipcNumber: ipc, openDate: `${ym}01~${ym}${lastDay(ym)}`,
          patent: 'true', utility: 'true', pageNo: '1', numOfRows: '1', accessKey: KEYS.kipris });
        const txt = await get(`http://plus.kipris.or.kr/openapi/rest/patUtiModInfoSearchSevice/getAdvancedSearch?${p}`);
        const n = +(txt.match(/<totalCount>(\d+)<\/totalCount>/) || [])[1];
        s.push({ p: ym, v: Number.isFinite(n) ? n : 0 });
        await sleep(200);
      }
      pkg.push({ ipc, name, series: s });
    } catch { /* 패키징 분류만 실패 — 무시 */ }
  }
  return { status: 'ok', data: { ipc: 'A61Q(화장품)', basis: '공개일', series, pkg } };
}

/* ════ F 공급 신호 — 식약처 등록 품목 수(제형·구성·패키징 키워드) ════
   브라우저 수집(collectMFDSSupply)은 그때그때 보여주기만 하고 쌓이지 않았다.
   매일 같은 키워드의 '등록 품목 누적 수'를 남기면 하루·1주 증가분 = 새로 등록된 품목 수가 된다.
   제품명(prdlst_nm) 부분일치 — '세트'·'리필'처럼 구성 단어도 제품명에 들어가므로 구성 신호로 쓴다. */
export const SUPPLY_KW = {
  form: ['선세럼', '선스틱', '선스프레이', '선쿠션', '톤업', '젤리', '쿨링', '패드', '앰플', 'PDRN', '두피', '미스트', '파우더'],
  set:  ['기획', '세트', '키트', '리필', '미니', '듀오', '트래블'],
  pkg:  ['에어리스', '튜브', '스틱', '스프레이', '쿠션', '펌프', '캡슐'],
};

/** 오늘 값과 history의 n일 전 값으로 증가분 — 기록이 없으면 null */
export function supplyDelta(hist, kw, today, days) {
  const base = new Date(today + 'T00:00:00Z'); base.setUTCDate(base.getUTCDate() - days);
  const cut = base.toISOString().slice(0, 10);
  const rec = [...hist].reverse().find(h => h.date <= cut && h.supply && h.supply[kw] != null);
  return rec ? rec.supply[kw] : null;
}

async function srcSupply() {
  if (!KEYS.datago) return { status: 'nokey', msg: 'DATAGO_KEY(공공데이터) 미등록' };
  const counts = {};
  const errs = [];
  for (const kws of Object.values(SUPPLY_KW)) {
    for (const kw of kws) {
      try {
        const u = `https://apis.data.go.kr/1471000/CsmtcsPrductInfoService01/getCsmtcsPrductInfo?serviceKey=${encodeURIComponent(KEYS.datago)}&prdlst_nm=${encodeURIComponent(kw)}&numOfRows=1&pageNo=1&type=json`;
        const t = await get(u);
        if (authError(t)) throw new Error(`공공데이터 키 거부 — '식약처_화장품 관련 정보' 활용신청 확인: ${snippet(t)}`);
        let j; try { j = JSON.parse(t); } catch { throw new Error(`JSON 아님: ${snippet(t)}`); }
        const rc = j?.header?.resultCode || j?.response?.header?.resultCode;
        if (rc && rc !== '00') throw new Error(`resultCode ${rc}`);
        counts[kw] = +(j?.body?.totalCount ?? j?.response?.body?.totalCount ?? 0);
      } catch (e) { errs.push(`${kw}: ${e.message}`); }
      await sleep(120);
    }
  }
  if (!Object.keys(counts).length) throw new Error(errs.slice(0, 2).join(' / ') || '응답 없음');
  return { status: 'ok', msg: errs.length ? `일부 실패 ${errs.length}건` : '', data: { counts } };
}

/* ════ B 수출 현장 뉴스 — KOTRA·수출 (Google News RSS, 최근 30일) ════ */
async function srcExportNews() {
  const q = encodeURIComponent('(KOTRA OR 수출) 화장품 when:30d');
  const xml = await get(`https://news.google.com/rss/search?q=${q}&hl=ko&gl=KR&ceid=KR:ko`);
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 12).map(m => {
    const t = (m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const l = (m[1].match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
    const d = (m[1].match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '';
    const clean = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
    const link = clean(l);
    return { title: clean(t), link: /^https?:\/\//.test(link) ? link : '', date: d ? new Date(d).toISOString().slice(0, 10) : '' };
  });
  /* 국가명 언급 빈도 — 어느 시장 기사가 늘었나 */
  const NATIONS = ['미국', '중국', '일본', '베트남', '인도네시아', '태국', '유럽', '중동', 'UAE', '사우디', '인도', '러시아', '대만', '홍콩', '캐나다', '멕시코', '브라질', '폴란드'];
  const mentions = NATIONS.map(n => ({ n, c: items.filter(i => i.title.includes(n)).length })).filter(x => x.c).sort((a, b) => b.c - a.c);
  return { status: 'ok', data: { items, mentions } };
}

/* ════ E 환율·수입물가 — ECOS 100대 지표 스냅샷 ════ */
export const ECOS_PICK = [
  { key: 'usd', re: /원\/달러/, label: '원/달러' },
  { key: 'jpy', re: /원\/엔|엔\(100/, label: '원/100엔' },
  { key: 'cny', re: /원\/위안/, label: '원/위안' },
  { key: 'eur', re: /원\/유로/, label: '원/유로' },
  { key: 'imp', re: /수입물가/, label: '수입물가지수' },
  { key: 'exp', re: /수출물가/, label: '수출물가지수' },
];
async function srcEcos() {
  if (!KEYS.ecos) return { status: 'nokey', msg: 'ECOS_KEY(한국은행) 미등록' };
  const j = await getJson(`https://ecos.bok.or.kr/api/KeyStatisticList/${KEYS.ecos}/json/kr/1/100/`);
  const rows = j?.KeyStatisticList?.row || [];
  if (!rows.length) throw new Error(`ECOS 응답 없음: ${snippet(JSON.stringify(j))}`);
  const snap = {};
  for (const p of ECOS_PICK) {
    const r = rows.find(x => p.re.test(x.KEYSTAT_NAME || ''));
    if (r) snap[p.key] = { label: p.label, v: parseFloat(String(r.DATA_VALUE).replace(/,/g, '')), unit: r.UNIT_NAME || '', cycle: r.CYCLE || '' };
  }
  return { status: 'ok', data: snap };
}

/* ════ 실행 ════ */
export const SOURCES = {
  export:       { label: '① 관세청 화장품 수출(월별·국가별)', run: srcExport },
  online:       { label: '② KOSIS 온라인쇼핑 화장품 거래액', run: () => srcKosis('online') },
  overseas:     { label: '② KOSIS 역직구(해외직접판매) 화장품', run: () => srcKosis('overseas') },
  retail:       { label: '② KOSIS 소매판매액지수 화장품', run: () => srcKosis('retail') },
  tourism:      { label: '③ 관광공사 국적별 방한객', run: srcTourism },
  cpi:          { label: '④ 화장품 소비자물가지수', run: srcCpi },
  ingredients:  { label: 'A 성분 레이더(PubMed·Wikipedia)', run: srcIngredients },
  ingredientsKr:{ label: 'A 성분 국내 검색(네이버)', run: srcNaverIngredients },
  exportNews:   { label: 'B 수출 현장 뉴스(KOTRA 등)', run: srcExportNews },
  patents:      { label: 'C 화장품 특허 공개(KIPRIS)', run: srcPatents },
  supply:       { label: 'F 제형·구성·패키징 등록 품목(식약처)', run: srcSupply },
  demographics: { label: 'D 소비층 연령·성별(쇼핑인사이트)', run: srcDemographics },
  fx:           { label: 'E 환율·수입물가(ECOS)', run: srcEcos },
};

async function main() {
  const prevPath = path.join(root, 'data/stats.json');
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(prevPath, 'utf8')); } catch {}
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const out = { updatedAt: new Date().toISOString(), date: today, sources: {} };

  await Promise.all(Object.entries(SOURCES).map(async ([id, s]) => {
    const t0 = Date.now();
    let r;
    try { r = await s.run(); }
    catch (e) { r = { status: 'error', msg: String(e.message || e).slice(0, 300) }; }
    /* 실패 시 직전 성공분을 '이전 값'으로 유지 — 화면이 비지 않게, 단 stale 표시 */
    if (r.status !== 'ok' && prev.sources?.[id]?.data) {
      r.data = prev.sources[id].data;
      r.staleSince = prev.sources[id].staleSince || prev.sources[id].okDate || prev.date;
    }
    if (r.status === 'ok') r.okDate = today;
    out.sources[id] = { label: s.label, ...r, ms: Date.now() - t0 };
    const mark = r.status === 'ok' ? '✓' : r.status === 'nokey' ? '–' : '✗';
    console.log(` ${mark} ${s.label}${r.msg ? ' — ' + r.msg : ''} (${Date.now() - t0}ms)`);
  }));

  fs.writeFileSync(prevPath, JSON.stringify(out, null, 1));

  /* 일별 스냅샷 누적 — 매일 바뀌는 값(환율·뉴스 국가 언급·성분 조회수)만 작게 */
  const histPath = path.join(root, 'data/stats-history.json');
  let hist = [];
  try { hist = JSON.parse(fs.readFileSync(histPath, 'utf8')); } catch {}
  const S = out.sources;
  /* 공급 신호 — 1일·7일·30일 전 기록과 비교해 '새로 등록된 품목 수' */
  if (S.supply?.status === 'ok') {
    const c = S.supply.data.counts;
    S.supply.data.delta = Object.fromEntries(Object.keys(c).map(kw => {
      const at = d => { const v = supplyDelta(hist, kw, today, d); return v == null ? null : c[kw] - v; };
      return [kw, { d1: at(1), d7: at(7), d30: at(30) }];
    }));
    S.supply.data.groups = SUPPLY_KW;
    fs.writeFileSync(prevPath, JSON.stringify(out, null, 1));
  }
  const rec = {
    date: today,
    fx: S.fx?.status === 'ok' ? Object.fromEntries(Object.entries(S.fx.data).map(([k, v]) => [k, v.v])) : null,
    exportLatest: S.export?.status === 'ok' ? S.export.data.total.at(-1) : null,
    newsNations: S.exportNews?.status === 'ok' ? S.exportNews.data.mentions.slice(0, 5) : null,
    supply: S.supply?.status === 'ok' ? S.supply.data.counts : null,
    ok: Object.entries(S).filter(([, v]) => v.status === 'ok').map(([k]) => k),
  };
  hist = hist.filter(h => h.date !== today).concat(rec).sort((a, b) => a.date.localeCompare(b.date)).slice(-400);
  fs.writeFileSync(histPath, JSON.stringify(hist));
  const okN = rec.ok.length, all = Object.keys(S).length;
  console.log(`\n 통계 레이더: ${okN}/${all} 소스 성공 → data/stats.json`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(e); process.exit(0); });   /* 통계 실패가 본 수집 커밋을 막지 않게 */
}
