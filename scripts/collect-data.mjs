#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   GitHub Actions 서버사이드 트렌드 수집기
   ─────────────────────────────────────────────────────────────
   app.js의 수집 함수(collectClimate/Society/Economy/Culture)를
   vm 샌드박스에서 그대로 실행해 data/trends.json을 생성한다.
   서버(러너)에는 CORS 제약이 없으므로 fetchProxy/fetchNaverAPI를
   "직접 호출" 구현으로 교체 — 외부 CORS 프록시를 전혀 쓰지 않는다.
   → 내부망 등에서 프록시 도메인이 차단된 사용자도 same-origin의
     data/trends.json만 읽으면 실데이터를 볼 수 있다.

   필요 환경변수(GitHub Secrets):
     NAVER_CLIENT_ID / NAVER_CLIENT_SECRET — 네이버 뉴스·DataLab·쇼핑인사이트
     ECOS_KEY    — 한국은행 CPI·CCSI
     PUBLIC_KEY  — data.go.kr (기상청·에어코리아)
   미설정 시 해당 신호는 키 없이 수집 가능한 범위(Open-Meteo·RSS)만 채워진다.
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

/* 최상위 let/const 상태를 샌드박스 컨텍스트 속성으로 노출 (스크립트 전용 변환) */
for (const name of ['SIG_DATA', 'PREDICTIONS', 'MATCH_RESULTS', 'SEL_IDX', 'currentPeriod', 'currentPkgType']) {
  src = src.replace(new RegExp(`^let ${name}\\b`, 'm'), `var ${name}`);
}
src = src.replace(/^const PREDICTIONS_CACHE/m, 'var PREDICTIONS_CACHE');
/* 제형 분류를 서버 수집기에서도 재사용(글로벌 리테일 신호를 제형으로 매핑) */
src = src.replace(/^const FORMULATIONS\b/m, 'var FORMULATIONS');
src = src.replace(/^const SOCIETY_ANCHORS\b/m, 'var SOCIETY_ANCHORS');
src = src.replace(/^const KW_AXIS\b/m, 'var KW_AXIS');
src = src.replace(/^const TREND_KEYWORDS\b/m, 'var TREND_KEYWORDS');
src = src.replace(/^const KW_OF_AXIS\b/m, 'var KW_OF_AXIS');

/* ── DOM·localStorage 스텁 ── */
function makeEl(id) {
  return {
    id, className: '', textContent: '', innerHTML: '', value: '', hidden: false,
    style: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, querySelectorAll() { return []; }, appendChild() {},
  };
}
const els = {};
/* data.go.kr 'Encoding 키'(%2B 등)를 넣어도 동작하게 한 번 풀어 둔다 — 호출 시 다시 인코딩한다 */
const decodeKey = v => { v = String(v || '').trim(); try { return /%[0-9A-F]{2}/i.test(v) ? decodeURIComponent(v) : v; } catch { return v; } };
const lsStore = {
  /* Vercel이 PUBLIC_ 접두사를 공개 변수로 취급해 DATAGO_KEY를 정식 이름으로 쓴다.
     GitHub Secrets에는 접두사 제약이 없으므로 기존 PUBLIC_KEY도 그대로 인식한다. */
  public_key: decodeKey(process.env.DATAGO_KEY || process.env.PUBLIC_KEY),
  naver_id: process.env.NAVER_CLIENT_ID || '',
  naver_sec: process.env.NAVER_CLIENT_SECRET || '',
  ecos_key: process.env.ECOS_KEY || '',
  gemini_key: process.env.GEMINI_KEY || '',
};

async function directFetch(url, opts = {}, timeout = 15000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeout);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); }
  finally { clearTimeout(tid); }
}

const sandbox = {
  console, setTimeout, clearTimeout, AbortController, URL, URLSearchParams,
  document: {
    getElementById: id => (els[id] ||= makeEl(id)),
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => makeEl('tmp'),
  },
  localStorage: {
    getItem: k => (k in lsStore ? lsStore[k] : null),
    setItem: (k, v) => { lsStore[k] = String(v); },
    removeItem: k => { delete lsStore[k]; },
  },
  navigator: {},
  /* Open-Meteo 등 app.js 내 직접 fetch — referrer 옵션은 undici가 무시해도 무해 */
  fetch: (url, opts) => directFetch(url, opts, 15000),
};
sandbox.window = sandbox;
sandbox.window.addEventListener = () => {};
sandbox.window.location = { href: 'https://duckjin87-web.github.io/moduel05/' };

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'app.js' });

/* ── 프록시 체인 → 직접 호출로 교체 (서버사이드는 CORS 무관) ── */
sandbox.fetchProxy = async (url, timeout = 9000) => {
  try {
    const r = await directFetch(url, {}, Math.max(timeout, 10000));
    const t = await r.text();
    return t && t.length >= 6 ? t : null;   /* 5xx body도 통과 — 호출측이 JSON 파싱으로 검증 */
  } catch { return null; }
};
sandbox.fetchNaverAPI = async (targetUrl, nid, nsec, timeout = 11000, opts = {}) => {
  const hdrs = { 'X-Naver-Client-Id': nid, 'X-Naver-Client-Secret': nsec };
  if (opts.body) hdrs['Content-Type'] = opts.contentType || 'application/json';
  try {
    const r = await directFetch(targetUrl, {
      method: opts.method || 'GET',
      headers: hdrs,
      ...(opts.body ? { body: opts.body } : {}),
    }, timeout);
    if (!r.ok) return { _error: r.status, _body: await r.text().catch(() => '') };
    return await r.json();
  } catch { return null; }
};

/* ── 4대 신호 수집 실행 ── */
console.log('수집 시작:', new Date().toISOString());
console.log('키 현황: 네이버', lsStore.naver_id ? 'O' : 'X',
  '/ ECOS', lsStore.ecos_key ? 'O' : 'X', '/ 공공데이터', lsStore.public_key ? 'O' : 'X');

await sandbox.collectClimate();
await sandbox.collectSociety();
await sandbox.collectEconomy();
/* 고빈도 키워드는 30일 비교가 불가능해(뉴스 API 100건 상한) 누적 이력과 비교한다 —
   문화 수집 전에 지금까지의 history.json을 넣어 둔다 */
try {
  sandbox.window._history = JSON.parse(fs.readFileSync(path.join(root, 'data', 'history.json'), 'utf8'));
} catch { sandbox.window._history = []; }
await sandbox.collectCulture();

/* 수집 상태 점(sdot) 결과 캡처 — 클라이언트에서 그대로 재생 */
const sdots = {};
for (const id of ['sd-climate', 'sd-air', 'sd-ecos', 'sd-datalab', 'sd-news', 'sd-kosis', 'sd-export']) {
  sdots[id] = els[id] ? (els[id].className.replace('sdot', '').trim() || 'off') : 'off';
}

/* ── 글로벌 선행신호 (서버 전용 — 브라우저는 CORS·비공식 API라 직접 수집 불가) ── */

/* Google Trends 비공식 API — explore 토큰 → 타임라인. 비공식이므로 실패 시 null(정상 동작 유지).
   미국(geo=US) 기준 K뷰티 영문 키워드의 최근 4주 vs 직전 8주 평균 비교 = 수출 선행 검색 모멘텀 */
const GTRENDS_KEYWORDS = [
  { en: 'korean sunscreen', kr: '선크림(글로벌)' },
  { en: 'snail mucin',      kr: '달팽이 점액(글로벌)' },
  { en: 'glass skin',       kr: '유리피부(글로벌)' },
  { en: 'korean toner pad', kr: '토너패드(글로벌)' },
  { en: 'pdrn skincare',    kr: 'PDRN(글로벌)' },
  { en: 'cushion foundation', kr: '쿠션(글로벌)' },
  { en: 'korean lip balm',  kr: '립밤(글로벌)' },
  { en: 'rice toner',       kr: '쌀 토너(글로벌)' },
];
async function collectGoogleTrends() {
  const results = [];
  for (const kw of GTRENDS_KEYWORDS) {
    try {
      const exploreReq = JSON.stringify({ comparisonItem: [{ keyword: kw.en, geo: 'US', time: 'today 3-m' }], category: 44, property: '' });
      const expR = await directFetch(
        `https://trends.google.com/trends/api/explore?hl=en-US&tz=0&req=${encodeURIComponent(exploreReq)}`,
        { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }, 15000);
      if (!expR.ok) continue;
      const expTxt = (await expR.text()).replace(/^\)\]\}',?\s*/, '');
      const widget = JSON.parse(expTxt).widgets?.find(w => w.id === 'TIMESERIES');
      if (!widget) continue;
      const mlR = await directFetch(
        `https://trends.google.com/trends/api/widgetdata/multiline?hl=en-US&tz=0&req=${encodeURIComponent(JSON.stringify(widget.request))}&token=${encodeURIComponent(widget.token)}`,
        { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }, 15000);
      if (!mlR.ok) continue;
      const mlTxt = (await mlR.text()).replace(/^\)\]\}',?\s*/, '');
      const pts = (JSON.parse(mlTxt).default?.timelineData || []).map(p => p.value?.[0] ?? 0);
      if (pts.length < 8) continue;
      const recent = pts.slice(-4), prior = pts.slice(0, -4);
      const avg = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
      const pAvg = avg(prior);
      const delta = pAvg > 0 ? Math.round((avg(recent) - pAvg) / pAvg * 100) : 0;
      results.push({ name: kw.kr, en: kw.en, delta });
      await new Promise(r => setTimeout(r, 1200));   /* 레이트리밋 회피 */
    } catch { /* 키워드 단위 실패 무시 */ }
  }
  return results.length ? results.sort((a, b) => b.delta - a.delta) : null;
}

/* Reddit 해외 K뷰티 커뮤니티 — 공개 JSON(서버는 UA만 붙이면 접근 가능). 최근 1개월 인기글
   제목·본문에서 영문 키워드 언급 빈도 집계 → 한국어 명칭으로 매핑 */
const REDDIT_SUBS = ['AsianBeauty', 'KoreanBeauty', '30PlusSkinCare'];
const REDDIT_KEYWORDS = [
  { en: /sunscreen|spf/i,        kr: '선크림' },
  { en: /snail\s?mucin/i,        kr: '달팽이 점액' },
  { en: /toner\s?pad/i,          kr: '토너패드' },
  { en: /ampoule|serum/i,        kr: '앰플·세럼' },
  { en: /cushion/i,              kr: '쿠션' },
  { en: /pdrn|exosome/i,         kr: 'PDRN·엑소좀' },
  { en: /retinol|retinal/i,      kr: '레티놀' },
  { en: /cica|centella/i,        kr: '시카' },
  { en: /lip\s?(balm|mask)/i,    kr: '립밤·립마스크' },
  { en: /cleansing|cleanser/i,   kr: '클렌징' },
];
async function collectReddit() {
  const counts = {};
  let ok = false;
  for (const sub of REDDIT_SUBS) {
    try {
      const r = await directFetch(`https://www.reddit.com/r/${sub}/top.json?t=month&limit=100`,
        { headers: { 'User-Agent': 'cosmedb-trend-collector/1.0' } }, 15000);
      if (!r.ok) continue;
      const j = await r.json();
      ok = true;
      (j?.data?.children || []).forEach(c => {
        const text = `${c.data?.title || ''} ${c.data?.selftext || ''}`;
        REDDIT_KEYWORDS.forEach(k => { if (k.en.test(text)) counts[k.kr] = (counts[k.kr] || 0) + 1; });
      });
      await new Promise(r2 => setTimeout(r2, 800));
    } catch { /* 서브레딧 단위 실패 무시 */ }
  }
  if (!ok) return null;
  const list = Object.entries(counts).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  return list.length ? list : null;
}

/* ══════════ Layer 1: 글로벌 선행시장 (Sephora·Ulta·@cosme·샤오홍슈) ══════════
   ※ 접근 정책 조사 결과 — 플랫폼을 직접 긁는 방식은 채택하지 않는다.
     · Sephora / Ulta : Akamai 봇 차단 + 이용약관상 자동수집 금지. 우회는 ToS 위반이며
       GitHub Actions의 데이터센터 IP는 즉시 차단된다. 정식 경로는 제휴 상품피드
       (Sephora=Rakuten Advertising, Ulta=Impact) — 승인 후 피드 URL을 받는다.
     · @cosme        : 이용약관이 프로그램에 의한 기계적 수집을 명시적으로 금지하며,
       사전 승인 시에만 예외를 허용한다(문의·승인 절차 필요).
     · 샤오홍슈       : 로그인 필수 + 강력한 봇 차단. 공개 접근 경로 없음.

   따라서 2단 구조로 구현한다.
     ① 정식 피드(RETAIL_FEEDS)가 등록돼 있으면 그것을 1순위로 수집 —
        제휴 승인·@cosme 승인을 받으면 코드 수정 없이 즉시 활성화된다.
     ② 없으면 플랫폼 자체가 아니라, 그 플랫폼을 '다루는' 공개 뉴스 RSS(Google News)로
        대리 신호를 만든다. 플랫폼 서버에 접근하지 않으므로 정책 위반이 없다.
   수집 결과는 제형(FORMULATIONS)으로 매핑해 제형 레이더의 글로벌 축에 합류시킨다. */
const RETAIL_PLATFORMS = [
  { key: 'sephora', label: 'Sephora',  q: 'Sephora new beauty launch skincare',        hl: 'en-US', gl: 'US', ceid: 'US:en' },
  { key: 'ulta',    label: 'Ulta',     q: 'Ulta Beauty new arrivals skincare trend',   hl: 'en-US', gl: 'US', ceid: 'US:en' },
  { key: 'cosme',   label: '@cosme',   q: '@cosme ランキング 新商品 スキンケア',        hl: 'ja',    gl: 'JP', ceid: 'JP:ja' },
  { key: 'xhs',     label: '샤오홍슈', q: '小红书 美妆 护肤 趋势',                      hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans' },
];

/* 정식 제휴/승인 피드 — GitHub Secrets에 RETAIL_FEEDS(JSON 배열)로 등록 시 사용
   예: [{"platform":"Sephora","url":"https://feed.rakuten.../sephora.xml"}] */
function parseRetailFeeds() {
  try {
    const raw = process.env.RETAIL_FEEDS;
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter(f => f && f.url) : [];
  } catch { return []; }
}

async function collectGlobalRetail() {
  const FORMS = sandbox.FORMULATIONS || [];
  const matches = (f, text) => {
    if (!text) return false;
    if (f.ex && f.ex.test(text)) return false;
    return f.re.test(text);
  };
  const tally = {};            /* code → {name, mentions, platforms:Set} */
  const sources = [];
  const addText = (text, platformLabel) => {
    FORMS.forEach(f => {
      if (!matches(f, text)) return;
      const t = tally[f.code] || (tally[f.code] = { code: f.code, name: f.name, mentions: 0, platforms: new Set() });
      t.mentions++; t.platforms.add(platformLabel);
    });
  };

  /* ① 정식 피드 우선 */
  for (const feed of parseRetailFeeds()) {
    try {
      const r = await directFetch(feed.url, { headers: { 'User-Agent': 'cosmedb-collector/1.0' } }, 20000);
      if (!r.ok) { sources.push({ platform: feed.platform || 'feed', mode: '공식 피드', ok: false, note: `HTTP ${r.status}` }); continue; }
      const body = await r.text();
      /* 상품명 추출 — XML(title/name) · JSON(name/title/product_name) 공통 대응 */
      const titles = [...body.matchAll(/<(?:title|name|product_name)>([^<]{2,120})<\/(?:title|name|product_name)>/gi)].map(m => m[1])
        .concat([...body.matchAll(/"(?:name|title|product_name)"\s*:\s*"([^"]{2,120})"/gi)].map(m => m[1]));
      titles.forEach(t => addText(t, feed.platform || '공식 피드'));
      sources.push({ platform: feed.platform || 'feed', mode: '공식 피드', ok: true, items: titles.length });
    } catch (e) {
      sources.push({ platform: feed.platform || 'feed', mode: '공식 피드', ok: false, note: e.message });
    }
  }
  const feedPlatforms = new Set(sources.filter(s => s.ok).map(s => s.platform));

  /* ② 공개 뉴스 RSS 대리 신호 (정식 피드가 없는 플랫폼만) */
  for (const p of RETAIL_PLATFORMS) {
    if (feedPlatforms.has(p.label)) continue;
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(p.q)}&hl=${p.hl}&gl=${p.gl}&ceid=${encodeURIComponent(p.ceid)}`;
      const r = await directFetch(url, { headers: { 'User-Agent': 'cosmedb-collector/1.0' } }, 15000);
      if (!r.ok) { sources.push({ platform: p.label, mode: '뉴스 대리', ok: false, note: `HTTP ${r.status}` }); continue; }
      const xml = await r.text();
      const titles = [...xml.matchAll(/<title><!\[CDATA\[([^\]]+)\]\]><\/title>|<title>([^<]+)<\/title>/g)]
        .map(m => (m[1] || m[2] || '').trim()).filter(Boolean).slice(1);   /* 첫 title은 피드 제목 */
      titles.forEach(t => addText(t, p.label));
      sources.push({ platform: p.label, mode: '뉴스 대리', ok: true, items: titles.length });
      await new Promise(res => setTimeout(res, 700));
    } catch (e) {
      sources.push({ platform: p.label, mode: '뉴스 대리', ok: false, note: e.message });
    }
  }

  const formulations = Object.values(tally)
    .map(t => ({ code: t.code, name: t.name, mentions: t.mentions, platforms: [...t.platforms] }))
    .sort((a, b) => b.mentions - a.mentions);
  return (formulations.length || sources.length) ? { sources, formulations } : null;
}

/* ══════════ 트렌드 리포트 레이더 — 무료 공개 발행물만 취합 ══════════
   업계 트렌드 리포트 발행처는 대부분 유료 구독 상품을 함께 운영한다. 여기서는
   ① 공개 RSS/Atom 피드와 ② 그 발행을 다룬 공개 뉴스만 수집한다.
   구독 전용 본문은 가져오지 않으며, 제목·링크·발행일만 모아 원문으로 링크한다.

   피드 주소는 사이트마다 달라 표준 경로 후보를 순서대로 시도하고, 어느 경로가
   응답했는지 진단으로 남긴다(rssFeedStatus와 동일한 방식). 피드가 없으면
   해당 발행처를 다루는 공개 뉴스 RSS로 대체해 '발행 사실'만 감지한다. */
const TREND_PUBLISHERS = [
  { key:'trendier', name:'트렌디어 라이브러리', base:'https://library.trendier.ai',
    paths:['/rss','/feed','/rss.xml','/feed.xml','/index.xml','/atom.xml','/ko/rss','/ko/feed','/ko/rss.xml'],
    news:'트렌디어 뷰티 트렌드 리포트', site:'https://library.trendier.ai/ko/' },
  { key:'hwahae', name:'화해 비즈니스 인사이트', base:'https://business.hwahae.co.kr',
    paths:['/rss','/feed','/rss.xml','/insight/rss','/insight/feed'],
    news:'화해 뷰티 트렌드 리포트', site:'https://business.hwahae.co.kr/insight/' },
  { key:'oliveyoung', name:'올리브영 인사이트 스튜디오', base:'https://corp.oliveyoung.com',
    paths:['/rss','/feed','/ko/trend/rss'],
    news:'올리브영 어워즈 인사이트 트렌드', site:'https://corp.oliveyoung.com/ko/trend/insight-studio/8' },
  { key:'kcii', name:'대한화장품산업연구원', base:'https://www.kcii.re.kr',
    paths:['/rss','/rss/allArticle.xml','/board/rss'],
    news:'대한화장품산업연구원 화장품 산업 보고서', site:'https://www.kcii.re.kr' },
];

const parseFeedItems = (xml, cap = 15) => sandbox.parseFeedItems(xml, cap);   /* app.js와 같은 파서 */

async function collectTrendReports() {
  const sources = [], items = [];
  for (const pub of TREND_PUBLISHERS) {
    let hit = null;
    /* ① 공개 피드 경로 탐색 */
    for (const path of pub.paths) {
      try {
        const r = await directFetch(pub.base + path, { headers: { 'User-Agent': 'cosmedb-collector/1.0 (+feed reader)' } }, 10000);
        if (!r.ok) continue;
        const body = await r.text();
        if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(body)) continue;   /* HTML 폴백 페이지 제외 */
        const parsed = parseFeedItems(body);
        if (parsed.length) { hit = { path, parsed }; break; }
      } catch { /* 다음 후보 경로 */ }
    }
    if (hit) {
      sources.push({ publisher: pub.name, mode: '공개 피드', ok: true, path: hit.path, items: hit.parsed.length, site: pub.site });
      hit.parsed.forEach(it => items.push({ ...it, publisher: pub.name, via: 'feed' }));
      continue;
    }
    /* ② 피드가 없으면 발행을 다룬 공개 뉴스로 '발행 사실'만 감지 */
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(pub.news)}&hl=ko&gl=KR&ceid=KR:ko`;
      const r = await directFetch(url, { headers: { 'User-Agent': 'cosmedb-collector/1.0' } }, 12000);
      if (!r.ok) { sources.push({ publisher: pub.name, mode: '뉴스 대리', ok: false, note: `HTTP ${r.status}`, site: pub.site }); continue; }
      const parsed = parseFeedItems(await r.text(), 8);
      sources.push({ publisher: pub.name, mode: '뉴스 대리', ok: parsed.length > 0, items: parsed.length, site: pub.site });
      parsed.forEach(it => items.push({ ...it, publisher: pub.name, via: 'news' }));
      await new Promise(res => setTimeout(res, 600));
    } catch (e) {
      sources.push({ publisher: pub.name, mode: '뉴스 대리', ok: false, note: e.message, site: pub.site });
    }
  }
  /* 리포트 제목에서 트렌드 키워드를 집계 — 문화 신호의 보조 근거.
     ※ 뉴스 대리 검색어에 쓴 단어(발행처명 등)는 결과 전건에 당연히 등장하므로 제외한다.
       (예: '올리브영 어워즈 인사이트'로 검색하면 '올리브영'이 8/8건에 잡혀 신호가 아니다) */
  const selfRefs = new Set();
  TREND_PUBLISHERS.forEach(pub => {
    `${pub.news} ${pub.name}`.split(/[\s·]+/).forEach(w => { if (w.length >= 2) selfRefs.add(w); });
  });
  const KWS = (sandbox.TREND_KEYWORDS || []).filter(k => !selfRefs.has(k));
  const kw = {};
  items.forEach(it => KWS.forEach(k => { if (it.title.includes(k)) kw[k] = (kw[k] || 0) + 1; }));
  const keywords = Object.entries(kw).sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([name, count]) => ({ name, count, axis: (sandbox.KW_OF_AXIS || {})[name] || '기타' }));
  return (sources.length || items.length) ? { sources, items: items.slice(0, 40), keywords } : null;
}

console.log('트렌드 리포트 레이더 (공개 피드 → 없으면 공개 뉴스)...');
const trendReports = await collectTrendReports();
if (trendReports) {
  trendReports.sources.forEach(s =>
    console.log(` · ${s.publisher} [${s.mode}${s.path ? ' ' + s.path : ''}] ${s.ok ? s.items + '건' : '없음' + (s.note ? '(' + s.note + ')' : '')}`));
  console.log(` · 리포트 키워드: ${trendReports.keywords.map(k => `${k.name}(${k.count})`).join(', ') || '없음'}`);
}

console.log('Layer1 글로벌 선행시장 수집 (정식 피드 → 없으면 공개 뉴스 대리)...');
const globalRetail = await collectGlobalRetail();
if (globalRetail) {
  globalRetail.sources.forEach(s => console.log(` · ${s.platform} [${s.mode}] ${s.ok ? `${s.items}건` : `실패(${s.note})`}`));
  console.log(` · 제형 매핑: ${globalRetail.formulations.slice(0, 5).map(f => `${f.name}(${f.mentions})`).join(', ') || '없음'}`);
} else {
  console.log(' · 글로벌 리테일 신호 없음');
}

console.log('글로벌 선행신호 수집 (Google Trends·Reddit)...');
const gtrendsTrends = await collectGoogleTrends();
const redditTrends = await collectReddit();
console.log(` · Google Trends: ${gtrendsTrends ? gtrendsTrends.length + '건' : '실패(비공식 API — 다음 회차 재시도)'}`);
console.log(` · Reddit: ${redditTrends ? redditTrends.length + '건' : '실패(차단 가능 — 다음 회차 재시도)'}`);

const out = {
  collectedAt: new Date().toISOString(),
  sig: sandbox.SIG_DATA,
  sdots,
  gtrendsTrends,
  redditTrends,
  globalRetail,
  dlTrends: sandbox.window._dlTrends || null,
  dlErr: sandbox.window._dlErr ?? null,
  salesTrends: sandbox.window._salesTrends || null,
  salesErr: sandbox.window._salesErr ?? null,
  exportTrends: sandbox.window._exportTrends || null,
  exportErr: sandbox.window._exportErr ?? null,
  newsTrends: sandbox.window._newsTrends || null,
  rssFeedStatus: sandbox.window._rssFeedStatus || null,
  trendReports,
  kwVolume: sandbox.window._kwVolume || null,
  kwSurge: sandbox.window._kwSurge || null,
  kwHighFreq: sandbox.window._kwHighFreq || null,
  rssText: sandbox.window._rssText || '',
  climateTrend: sandbox.window._climateTrend || null,
};

/* ══════════ 제형 레이더 · 예측 TOP5 — 레터(신호등 대시보드)와 누적 이력용 ══════════
   화면과 같은 함수(computeFormulationRadar·runGeminiPrediction)를 그대로 쓴다. */
Object.assign(sandbox.window, { _globalRetail: globalRetail, _trendReports: trendReports, _gtrends: gtrendsTrends, _reddit: redditTrends });
try {
  out.formRadar = (sandbox.computeFormulationRadar() || []).map(r => ({
    code: r.code, name: r.name, score: r.score, grade: r.grade, coverage: r.coverage,
    comp: Object.fromEntries(Object.entries(r.comp).map(([k, c]) => [k, c ? c.score : null])),
  }));
  console.log(`제형 레이더: ${out.formRadar.length}종 (${out.formRadar.slice(0, 3).map(f => `${f.name} ${f.score}`).join(', ') || '없음'})`);
} catch (e) { out.formRadar = null; console.log(` · 제형 레이더 계산 실패: ${e.message}`); }
out.predictions = null;
if (lsStore.gemini_key) {
  console.log('예측 TOP5 (Gemini, 6개월)...');
  try {
    const ok = await Promise.race([
      sandbox.runGeminiPrediction('6m'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('240초 초과')), 240000)),
    ]);
    if (ok) {
      out.predictions = (sandbox.PREDICTIONS || []).slice(0, 5).map((p, i) => ({
        rank: p.rank || i + 1, type: p.type, confidence: p.confidence ?? null,
        season: p.season || '', packaging: p.packaging || '', agree: p.agree ?? null,
      }));
      console.log(` · ${out.predictions.map(p => `${p.rank}.${p.type}`).join(' / ')}`);
    } else {
      out.predError = sandbox.window._predError || null;
      console.log(` · 예측 실패: ${out.predError?.status} ${out.predError?.message || ''}`);
    }
  } catch (e) { out.predError = { status: 'ERR', message: String(e.message || e) }; console.log(` · 예측 실패: ${e.message}`); }
} else {
  console.log('예측 TOP5: GEMINI_KEY 미등록 — 생략');
}

fs.mkdirSync(path.join(root, 'data'), { recursive: true });
/* ══════════ 누적 이력 적재 — data/history.json ══════════
   trends.json은 매 실행마다 덮어써서 '지금'만 남는다. 추이를 보려면 별도 누적이 필요하다.
   하루 1회 수집이므로 날짜 1건 = 레코드 1건. 같은 날 재실행하면 최신으로 교체한다.
   용량 관리를 위해 지표만 압축 저장하고 730일(2년)치를 유지한다. */
function buildHistoryRecord(o) {
  const sig = o.sig || {};
  const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : null);
  const rssItems = (o.rssFeedStatus || []).reduce((n, f) => n + (f.items || 0), 0);
  const topKw = (o.kwVolume || []).slice(0, 5).map(k => ({ n: k.name, c: k.count }));
  /* 키워드별 일평균 기사 밀도 — 고빈도 키워드 증감 판정의 기준선(약 3주 누적 후 사용) */
  const kwRate = {};
  (o.kwVolume || []).forEach(k => { if (typeof k.rate === 'number') kwRate[k.name] = k.rate; });
  const topSurge = (o.kwSurge || []).slice(0, 5).map(k => ({ n: k.name, d: k.delta }));
  return {
    date: sandbox.kstDate(),
    ts: Date.now(),
    /* 4대 신호 점수 + 실데이터 여부 */
    sig: {
      climate: num(sig.climate?.score), society: num(sig.society?.score),
      economy: num(sig.economy?.score), culture: num(sig.culture?.score),
    },
    real: ['climate', 'society', 'economy', 'culture'].filter(k => sig[k] && !sig[k]._sample).length,
    /* 신호별 샘플 여부 — 차트에서 샘플 구간을 점선으로 구분해 실데이터와 섞이지 않게 한다 */
    sample: {
      climate: !!sig.climate?._sample, society: !!sig.society?._sample,
      economy: !!sig.economy?._sample, culture: !!sig.culture?._sample,
    },
    /* 수집 규모 */
    volume: {
      rss: rssItems,
      rssFeeds: (o.rssFeedStatus || []).filter(f => f.ok).length,
      news: (o.newsTrends || []).length,
      layer1: ((o.globalRetail || {}).formulations || []).length,
      reports: ((o.trendReports || {}).items || []).length,
    },
    /* 모멘텀 */
    topKeywords: topKw,
    kwRate,
    /* 점수 산식 버전 — 바뀐 날을 누적 차트에 표시해 전후를 같은 척도로 읽지 않게 한다 */
    methods: { culture: sig.culture?.method || null },
    surge: topSurge,
    export: (o.exportTrends || []).slice(0, 3).map(t => ({ n: t.name, d: t.delta })),
    search: (o.dlTrends || []).slice(0, 3).map(t => ({ n: t.name, d: t.delta })),
    /* 제형별 점수 — 레터 히트맵의 '어제 대비'·30일 추이 */
    form: Object.fromEntries((o.formRadar || []).map(f => [f.code, f.score])),
    /* 예측 TOP5 순위 — 순위 변동(신규 진입·이탈) 추적 */
    top5: (o.predictions || []).map(p => p.type),
  };
}

const histPath = path.join(root, 'data', 'history.json');
let history = [];
try { history = JSON.parse(fs.readFileSync(histPath, 'utf8')); if (!Array.isArray(history)) history = []; } catch {}
const rec = buildHistoryRecord(out);
history = history.filter(h => h.date !== rec.date);   /* 같은 날 재실행 → 최신으로 교체 */
history.push(rec);
history.sort((a, b) => (a.date < b.date ? -1 : 1));
if (history.length > 730) history = history.slice(-730);
fs.writeFileSync(histPath, JSON.stringify(history));
console.log(`누적 이력: ${history.length}일치 (오늘 ${rec.date} · 실데이터 ${rec.real}/4 · RSS ${rec.volume.rss}건)`);

/* ══════════ 국내 박람회 다음 회차 일정 — data/expos.json (월 1회) ══════════
   매일 돌리면 같은 검색을 반복할 뿐이라, 파일이 없거나 이번 달에 아직 갱신하지 않았을 때만 실행한다.
   브라우저의 [일정 업데이트] 버튼과 같은 함수(refreshExpoSchedules)를 쓴다. */
const expoPath = path.join(root, 'data', 'expos.json');
let expoPrev = null;
try { expoPrev = JSON.parse(fs.readFileSync(expoPath, 'utf8')); } catch {}
const thisMonth = sandbox.kstDate().slice(0, 7);
if (!expoPrev || String(expoPrev.updatedAt || '').slice(0, 7) !== thisMonth || process.env.FORCE_EXPO === '1') {
  console.log('박람회 다음 회차 일정 갱신 (월 1회)...');
  try {
    const res = await sandbox.refreshExpoSchedules();
    fs.writeFileSync(expoPath, JSON.stringify(res, null, 2));
    const vals = Object.values(res.schedule);
    console.log(` · 확정 ${vals.filter(v => v.status === 'confirmed').length} · 추정 ${vals.filter(v => v.status === 'estimated').length} · 신규 발견 ${res.discovered.length}`);
  } catch (e) {
    console.log(` · 박람회 갱신 실패: ${e.message || e} — 기존 파일 유지`);
  }
} else {
  console.log(`박람회 일정: 이번 달 갱신 완료(${expoPrev.updatedAt}) — 생략`);
}

fs.writeFileSync(path.join(root, 'data', 'trends.json'), JSON.stringify(out, null, 2));

const realCount = Object.values(out.sig).filter(v => v && !v._sample).length;
console.log(`수집 완료 — 실데이터 신호 ${realCount}/4`);
Object.entries(out.sig).forEach(([k, v]) => {
  console.log(` · ${k}: ${v ? `${v.score}/5${v._sample ? ' [샘플]' : ' [실데이터]'}` : '미수집'}`);
});
if (out.salesTrends) console.log(` · 구매 모멘텀 ${out.salesTrends.length}건`);
else console.log(` · 구매 모멘텀 없음 (${out.salesErr ?? '-'})`);
if (out.rssFeedStatus) {
  console.log(' · RSS 매체별 응답:');
  out.rssFeedStatus.forEach(f => console.log(`    - ${f.name}: ${f.ok ? f.items + '건' : '응답 없음'}`));
}
if (out.dlTrends) console.log(` · 검색 모멘텀 ${out.dlTrends.length}건`);
else console.log(` · 검색 모멘텀 없음 (${out.dlErr ?? '-'})`);
if (out.exportTrends) console.log(` · 수출 모멘텀 ${out.exportTrends.length}건`);
else console.log(` · 수출 모멘텀 없음 (${out.exportErr ?? '-'})`);

/* ════ TRACK B 사전수집 폴백 ════
   브라우저 CORS 프록시 의존을 줄이기 위해, 대표 제품 카테고리에 대해 findNewManufacturers()를
   러너에서 직접(non-CORS) 실행해 data/trackb-fallback.json을 생성한다.
   클라이언트는 라이브 탐색 결과가 빈약할 때(3건 미만) same-origin으로 이 파일을 읽어 보충한다.
   ※ CORS 프록시 의존을 "제거"하는 것은 아니다 — 브라우저에서의 실시간 탐색은 여전히 프록시를
     경유하며, 이 파일은 그 결과가 빈약할 때를 대비한 주기적 갱신 백업일 뿐이다. */
const TRACKB_CATEGORIES = [
  { type: '에어리스 세럼 SPF50+ (선세럼)', packaging: '에어리스 펌프 30~50ml', tech: '고점도 선세럼 배합 + 에어리스 충진 동시 가능 설비' },
  { type: '고체형 클렌징 바 (비건 인증)', packaging: '고형 성형 + 종이 슬리브 포장', tech: '고형 성형 + 비건 원료 배합 + 종이 패키징' },
  { type: '소용량 앰플 (2ml×7ea 주간 루틴팩)', packaging: '소용량 앰플 2ml × 7ea 파우치', tech: '소용량(≤3ml) 자동 충진 + 파우치 포장 라인' },
  { type: '리필 크림 (파우치+전용 용기)', packaging: '리필 파우치 50ml + 재사용 알루미늄 용기', tech: '리필 파우치 충진 + 재사용 알루미늄 용기 설계' },
  { type: '쿨링 젤 선크림 (스틱+튜브)', packaging: '스틱 몰딩 15g 또는 저점도 튜브 75ml', tech: '스틱 몰딩 or 저점도 튜브 충진 + 쿨링 성분 배합' },
  { type: '프리바이오틱스 스킨케어 라인 (마이크로바이옴)', packaging: '에어리스 포장 30~80ml (산화방지)', tech: '마이크로바이옴 활성 성분 에어리스 패키징 + 저온 충진' },
  { type: '고기능성 UV 패드 (선패드)', packaging: '소용량 틱택 컨테이너 15ml + 패드팩', tech: '패드 자동 투입 + UV 에멀전 충진 동시 라인' },
  { type: '생분해 포장재 스킨케어 (친환경 리뉴얼)', packaging: '퇴비화 가능 바이오 플라스틱 용기 50ml', tech: '바이오 PLA 용기 충진 + 무알코올 보존' },
  { type: '다기능 세럼 스틱 (올인원 고형)', packaging: '스틱 몰딩 12g 회전식 용기', tech: '고형 세럼 스틱 몰딩 + 활성 성분 안정화' },
  { type: '맞춤형 화장품 키트 (처방 배합)', packaging: '소분 앰플 2ml×5 + 베이스 크림 30ml 세트', tech: '소용량 다품종 혼합 충진 + 개인화 라벨링' },
];

/* 장애·한도 초과·키 미설정으로 비어 버린 날에 전날 백업을 지우지 않는다 */
let trackBPrev = {};
try { trackBPrev = JSON.parse(fs.readFileSync(path.join(root, 'data', 'trackb-fallback.json'), 'utf8')) || {}; } catch {}
const trackBFallback = { ...trackBPrev };
if (lsStore.naver_id && lsStore.naver_sec) {
  console.log('TRACK B 사전수집 시작 —', TRACKB_CATEGORIES.length, '개 대표 카테고리');
  for (const cat of TRACKB_CATEGORIES) {
    sandbox.currentPkgType = cat.packaging;
    const kw = cat.type.split(' ')[0];
    try {
      const top = await sandbox.findNewManufacturers(cat.type, cat.tech);
      const list = (top || []).map(c => ({
        name: c.name, evidence_type: c.evidence_type, production: c.production,
        evidence_detail: c.evidence_detail, region: c.region || '',
        sourceLink: c.sourceLink || '', homepage: c.homepage || '',
        gmpConfirmed: !!c.gmpConfirmed, localVerified: !!c.localVerified,
        confidence: c.confidence ?? 0,
      }));
      if (list.length) trackBFallback[kw] = list;
      console.log(` · ${kw}: ${list.length}곳${list.length ? '' : ' — 전날 백업 유지'}`);
    } catch (e) {
      console.log(` · ${kw}: 수집 실패 (${e.message})`);
    }
    await new Promise(r => setTimeout(r, 1500)); /* 네이버 API 레이트리밋 보호 간격 */
  }
} else {
  console.log('TRACK B 사전수집 스킵 — 네이버 API 키 미설정');
}
fs.writeFileSync(path.join(root, 'data', 'trackb-fallback.json'), JSON.stringify(trackBFallback, null, 2));
console.log(`TRACK B 사전수집 완료 — ${Object.keys(trackBFallback).length}개 카테고리`);
