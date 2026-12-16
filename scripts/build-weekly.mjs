#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   주간 트렌드 브리핑 — 매주 금요일 06시대 KST 생성(07시 Claude 예약 작업이 브리핑)
   ─────────────────────────────────────────────────────────────
   한 주 동안의 ① 업계 뉴스(Google News RSS·전문지 RSS) ② 카테고리별 수집 신호
   (4대 신호·식약처 등록·성분 레이더·통계)를 data/briefing.json의 전망 곡선에 더해
   3개월·6개월 후 제형/구성/패키징 순위를 다시 매긴다.

   순위는 숫자로만 정한다(재현 가능): 점수 = 전망 곡선(목표월) + 주간 보정(adj)
     adj = 0.6 × 지난주 adj + 6 × [뉴스 언급 증감·식약처 신규 등록]   (−12 ~ +12)
   AI(Claude, 없으면 Gemini)는 순위를 바꾸지 않고 사유 문장만 쓴다. 키가 없으면 규칙 문장.

   출력: data/weekly/YYYY-MM-DD.json (스냅샷 — 다음 주 비교 기준)
         data/weekly/YYYY-MM-DD.html (웹 보관함용 — 순위 사유 펼쳐보기)
         data/weekly/YYYY-MM-DD.mail.html / .txt (메일용)
         data/weekly/index.json · latest.json (대시보드가 읽는다)
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc } from './build-letter.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LANES = { form: '제형', set: '구성', pkg: '패키징' };
const LANE_C = { form: '#338ced', set: '#e76624', pkg: '#00a888' };

/* ── 날짜 ── */
export const kstToday = (t = Date.now()) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
export function isoWeek(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear();
  const w1 = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
export const ymAdd = (ym, n) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
const ymLabel = ym => `${ym.slice(0, 4)}.${ym.slice(5, 7)}`;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = v => Math.round(v * 10) / 10;

/** 목표월의 곡선 값 — 곡선 범위를 벗어나면 끝값 */
export function curveAt(B, it, ym) {
  let i = B.months.indexOf(ym);
  if (i < 0) i = ym < B.months[0] ? 0 : B.months.length - 1;
  return it.curve[i];
}

/** 주간 보정 — 뉴스 증감(지난주 대비)과 식약처 7일 신규 등록. 기록이 없으면 그 항은 0 */
export function weeklyAdj(prevAdj, { news7, newsPrev, supD7 }) {
  const parts = [];
  let m = 0;
  if (newsPrev != null && news7 != null) {
    const v = 0.5 * Math.tanh(Math.log((news7 + 1) / (newsPrev + 1)));
    m += v; parts.push({ k: 'news', v: r1(6 * v) });
  }
  if (supD7 != null) {
    const v = 0.5 * Math.tanh(supD7 / 5);
    m += v; parts.push({ k: 'supply', v: r1(6 * v) });
  }
  const carry = r1(0.6 * (prevAdj || 0));
  return { adj: r1(clamp(carry + 6 * m, -12, 12)), carry, parts };
}

/** 레인별 순위 — 점수 내림차순, 동점은 신뢰도·id 순 */
export function rankLanes(B, scores, key) {
  const out = {};
  for (const lane of Object.keys(LANES)) {
    out[lane] = B.items.filter(it => it.lane === lane)
      .sort((a, b) => scores[b.id][key] - scores[a.id][key] || b.conf - a.conf || a.id.localeCompare(b.id))
      .map(it => it.id);
  }
  return out;
}

/** 지난주 대비 순위 변동 — rank는 1부터. 지난주에 없던 항목은 isNew */
export function diffRanks(prevRanks, ranks) {
  const out = {};
  for (const [lane, ids] of Object.entries(ranks)) {
    const pv = prevRanks?.[lane] || [];
    ids.forEach((id, i) => {
      const p = pv.indexOf(id);
      out[id] = { rank: i + 1, prev: p < 0 ? null : p + 1, move: p < 0 ? null : (p + 1) - (i + 1), isNew: !!prevRanks && p < 0 };
    });
  }
  return out;
}

/** 규칙 기반 사유 — AI가 없어도 '왜 이 순위인지·왜 바뀌었는지'를 숫자로 남긴다 */
export function ruleReason(it, s, prevS, d, horizonKey, prevHorizonYm, horizonYm, B) {
  const f = [];
  if (s.news7 != null) f.push(`업계 뉴스 ${s.news7}건${s.newsPrev != null ? `(지난주 ${s.newsPrev}건)` : ''}`);
  if (s.supD7 != null) f.push(`식약처 신규 등록 ${s.supD7 >= 0 ? '+' : ''}${s.supD7}품목(7일)`);
  const base = curveAt(B, it, horizonYm);
  const reason = `${it.why} 이번 주 ${horizonYm.slice(5).replace(/^0/, '')}월 기준 전망 지수 ${base}${s.adj ? `, 주간 보정 ${s.adj > 0 ? '+' : ''}${s.adj}` : ''}${f.length ? ` — ${f.join(', ')}` : ''}.`;
  let change = '';
  if (d.isNew) change = '이번 주 처음 순위에 들어왔습니다.';
  else if (d.move) {
    const why = [];
    if (prevHorizonYm && prevHorizonYm !== horizonYm) {
      const a = curveAt(B, it, prevHorizonYm);
      if (a !== base) why.push(`목표월이 ${+prevHorizonYm.slice(5)}월→${+horizonYm.slice(5)}월로 넘어가며 전망 지수 ${a}→${base}`);
    }
    if (prevS && s.adj !== prevS.adj) why.push(`주간 보정 ${prevS.adj ?? 0}→${s.adj}`);
    for (const p of s.adjParts || []) {
      if (p.k === 'news' && p.v) why.push(`뉴스 언급 ${p.v > 0 ? '증가' : '감소'}(${s.newsPrev}→${s.news7}건)`);
      if (p.k === 'supply' && p.v) why.push(`식약처 신규 등록 ${s.supD7 > 0 ? '+' : ''}${s.supD7}`);
    }
    if (!why.length) why.push('다른 항목의 점수 변화로 상대 순위가 바뀜');
    change = `${d.move > 0 ? '▲' : '▼'}${Math.abs(d.move)} — ${why.join(' · ')}`;
  }
  return { reason, change, horizonKey };
}

/* ── 수집 ── */
async function get(url, timeout = 15000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), timeout);
  /* 기본 UA(node)는 Google News가 거절한다 — 데일리 수집과 같은 식별 UA */
  try { const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'cosmedb-collector/1.0 (+feed reader)' } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.text(); }
  finally { clearTimeout(t); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
export function parseRss(xml) {
  const clean = v => String(v || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|apos);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" })[e])
    .replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  return [...String(xml || '').matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(m => {
    const b = m[0], g = re => (b.match(re) || [])[1] || '';
    const title = clean(g(/<title[^>]*>([\s\S]*?)<\/title>/i));
    const link = clean(g(/<link[^>]*>([\s\S]*?)<\/link>/i));
    const date = clean(g(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i));
    const src = clean(g(/<source[^>]*>([\s\S]*?)<\/source>/i));
    return { t: title.replace(/\s+-\s+[^-]+$/, '') || title, u: /^https?:\/\//.test(link) ? link : '', src, d: date ? new Date(date).toISOString().slice(0, 10) : '', ts: date ? Date.parse(date) : NaN };
  }).filter(x => x.t);
}
async function gnews(q) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:7d`)}&hl=ko&gl=KR&ceid=KR:ko`;
  try { return parseRss(await get(url)); }
  catch { await sleep(2500); return parseRss(await get(url)); }   // 일시 거절(429·503)은 한 번 더
}
const TRADE_FEEDS = [
  'https://www.cosinkorea.com/rss/allArticle.xml', 'https://www.jangup.com/rss/allArticle.xml',
  'https://www.cosmorning.com/rss/allArticle.xml', 'https://www.beautynury.com/rss',
  'https://www.thebk.co.kr/rss/allArticle.xml', 'https://www.cmn.co.kr/rss/allArticle.xml',
  'https://www.kbanker.co.kr/rss/allArticle.xml',
];
const INDUSTRY_Q = ['화장품 ODM OR OEM', '올리브영 화장품', 'K뷰티 수출', '화장품 용기 OR 패키징 규제'];

async function collectNews(B, since) {
  const byItem = {}, errs = [];
  for (const it of B.items) {
    try {
      const rows = (await gnews(it.q || it.name)).filter(x => !(x.ts < since));
      byItem[it.id] = { n: rows.length, heads: dedupe(rows).slice(0, 4) };
    } catch (e) { errs.push(`${it.id}: ${e.message}`); byItem[it.id] = null; }
    await sleep(800);
  }
  const industry = [];
  for (const q of INDUSTRY_Q) {
    try { industry.push(...(await gnews(q)).filter(x => !(x.ts < since)).map(x => ({ ...x, q }))); } catch (e) { errs.push(`industry ${q}: ${e.message}`); }
    await sleep(350);
  }
  /* 전문지 RSS — 제목에 항목 키워드가 있으면 그 항목 뉴스로도 센다 */
  const trade = [];
  for (const u of TRADE_FEEDS) {
    try { trade.push(...parseRss(await get(u, 12000)).filter(x => !(x.ts < since)).map(x => ({ ...x, src: x.src || new URL(u).hostname.replace(/^www\./, '') }))); }
    catch (e) { errs.push(`feed ${new URL(u).hostname}: ${e.message}`); }
  }
  for (const it of B.items) {
    const kws = [...(it.kw || []), it.name.split(/[·(]/)[0]].filter(k => k && k.length >= 2);
    const hit = trade.filter(x => kws.some(k => x.t.includes(k)));
    if (!byItem[it.id] && !hit.length) continue;
    const cur = byItem[it.id] || { n: 0, heads: [] };
    byItem[it.id] = { n: cur.n + hit.length, heads: dedupe([...cur.heads, ...hit]).slice(0, 4) };
  }
  return { byItem, industry: dedupe([...industry, ...trade.filter(x => /화장품|뷰티|코스메|ODM|OEM|올리브영/.test(x.t))]).sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 14), errs, tradeN: trade.length };
}
function dedupe(rows) {
  const seen = new Set();
  return rows.filter(x => { const k = x.t.replace(/\s+/g, '').slice(0, 28); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(({ t, u, src, d }) => ({ t, u, src, d }));
}

/* ── 카테고리별 업데이트(이미 쌓인 데이터) ── */
export function categoryUpdates({ history = [], stats = {}, today }) {
  const h = history.filter(x => x.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const last = h.slice(-7), prev = h.slice(-14, -7);
  const AX = { climate: '기후·환경', society: '사회·인구', economy: '경제·리테일', culture: '문화·팝' };
  const avg = (arr, k) => { const v = arr.filter(x => x.sig && Number.isFinite(x.sig[k]) && !(x.sample && x.sample[k])).map(x => x.sig[k]); return v.length ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  const signals = Object.entries(AX).map(([k, n]) => {
    const a = avg(last, k), b = avg(prev, k);
    return { k, n, now: a, prev: b, d: a != null && b != null ? r1(a - b) : null, sample: a == null };
  });
  const S = stats.sources || {};
  const sup = S.supply?.status === 'ok' || S.supply?.data ? S.supply.data : null;
  const supplyTop = sup ? Object.entries(SUPPLY_LANE(sup)).map(([lane, kws]) => ({ lane,
    rows: kws.map(k => ({ k, n: sup.counts?.[k], d7: sup.delta?.[k]?.d7 ?? null })).filter(x => x.n != null)
      .sort((a, b) => (b.d7 ?? -1) - (a.d7 ?? -1)).slice(0, 3) })) : [];
  const ing = S.ingredients?.data?.rows ? S.ingredients.data.rows.filter(r => Number.isFinite(r.viewsMom)).sort((a, b) => b.viewsMom - a.viewsMom) : [];
  const ingredients = ing.length ? { up: ing.slice(0, 3).map(r => ({ k: r.ko, v: r.viewsMom })), down: ing.slice(-2).reverse().map(r => ({ k: r.ko, v: r.viewsMom })) } : null;
  const ok = Object.values(S).filter(v => v.status === 'ok').length, all = Object.keys(S).length;
  const topKw = (h.at(-1)?.topKeywords || []).slice(0, 6);
  return { signals, supplyTop, ingredients, statsOk: { ok, all }, topKw, days: last.length };
}
const SUPPLY_LANE = sup => sup.groups || {};

/* ── AI 코멘터리(선택) ── */
const AI_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['headline', 'summary', 'lanes', 'items', 'watch'],
  properties: {
    headline: { type: 'string', description: '이번 주 한 줄 결론, 60자 이내' },
    summary: { type: 'string', description: '3~4문장 요약' },
    lanes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['lane', 'comment'],
      properties: { lane: { type: 'string', enum: ['form', 'set', 'pkg'] }, comment: { type: 'string' } } } },
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'reason', 'change'],
      properties: { id: { type: 'string' }, reason: { type: 'string' }, change: { type: 'string' } } } },
    watch: { type: 'array', items: { type: 'string' } },
  },
};
const AI_SYSTEM = `당신은 한국 화장품 OEM/ODM 회사의 트렌드 애널리스트입니다. 매주 금요일 아침 경영진·연구소·영업이 읽는 주간 브리핑의 문장을 씁니다.
규칙:
- 순위와 점수는 이미 계산되어 있습니다. 순위를 바꾸거나 새 순위를 제안하지 마세요.
- 입력에 있는 숫자·뉴스 제목만 근거로 쓰고, 없는 수치나 출처를 만들지 마세요. 근거가 약하면 '근거 약함'이라고 쓰세요.
- items에는 입력의 모든 항목 id를 한 번씩 넣으세요. reason은 '왜 이 순위인지'(1~2문장, 근거 포함), change는 지난주 대비 순위 변동이 있을 때만 그 사유(없으면 빈 문자열).
- 한국어, 짧고 단정한 문장. 생산 관점(언제 착수·무엇을 준비)을 우선합니다.`;

async function aiCommentary(payload) {
  const user = `다음은 이번 주 데이터입니다(JSON).\n${JSON.stringify(payload)}`;
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const client = new Anthropic();
      const res = await client.beta.messages.create({
        model: 'claude-opus-5-5',
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: AI_SCHEMA } },
        system: AI_SYSTEM,
        messages: [{ role: 'user', content: user }],
      });
      if (res.stop_reason === 'refusal') throw new Error(`refusal ${res.stop_details?.category || ''}`);
      const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
      return { by: 'Claude', model: res.model, data: JSON.parse(text), usage: { in: res.usage?.input_tokens, out: res.usage?.output_tokens } };
    } catch (e) {
      console.log(`Claude 코멘터리 실패 → 다음 방법: ${e.message}`);
    }
  }
  if (process.env.GEMINI_KEY) {
    try {
      const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_KEY.trim() },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: AI_SYSTEM }] },
          contents: [{ role: 'user', parts: [{ text: user + '\n\n반드시 다음 키를 가진 JSON 하나만 출력: headline, summary, lanes[{lane,comment}], items[{id,reason,change}], watch[]' }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
        }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const text = j?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';
      return { by: 'Gemini', model, data: JSON.parse(text) };
    } catch (e) { console.log(`Gemini 코멘터리 실패 → 규칙 문장 사용: ${e.message}`); }
  }
  return null;
}
/** AI 출력 검증 — 모르는 id·빈 문자열은 버리고 규칙 문장으로 채운다 */
export function sanitizeAi(ai, ids) {
  if (!ai || typeof ai !== 'object') return null;
  const s = v => typeof v === 'string' ? v.trim().slice(0, 600) : '';
  const items = {};
  for (const x of Array.isArray(ai.items) ? ai.items : []) if (ids.has(x?.id) && s(x.reason)) items[x.id] = { reason: s(x.reason), change: s(x.change) };
  return {
    headline: s(ai.headline).slice(0, 80), summary: s(ai.summary),
    lanes: Object.fromEntries((Array.isArray(ai.lanes) ? ai.lanes : []).filter(l => typeof l?.lane === 'string' && Object.hasOwn(LANES, l.lane)).map(l => [l.lane, s(l.comment)])),
    items, watch: (Array.isArray(ai.watch) ? ai.watch : []).map(s).filter(Boolean).slice(0, 5),
  };
}

/* ── 모델 조립 ── */
export function buildWeekly({ B, prev, news, stats, history, today, ai = null }) {
  const ym = today.slice(0, 7);
  const H = { m3: ymAdd(ym, 3), m6: ymAdd(ym, 6) };
  const sup = stats?.sources?.supply?.data || null;
  const items = {};
  for (const it of B.items) {
    const n = news?.byItem?.[it.id];
    const pv = prev?.items?.[it.id];
    let supD7 = null;
    if (sup && it.kw) for (const k of it.kw) { const d = sup.delta?.[k]?.d7; if (d != null) supD7 = (supD7 || 0) + d; }
    const a = weeklyAdj(pv?.adj, { news7: n ? n.n : null, newsPrev: pv?.news7 ?? null, supD7 });
    items[it.id] = {
      news7: n ? n.n : null, newsPrev: pv?.news7 ?? null, supD7, adj: a.adj, adjPrev: pv?.adj ?? null, adjParts: a.parts, heads: n?.heads || [],
      s3: r1(clamp(curveAt(B, it, H.m3) + a.adj, 0, 100)), s6: r1(clamp(curveAt(B, it, H.m6) + a.adj, 0, 100)),
    };
  }
  const ranks = { m3: rankLanes(B, items, 's3'), m6: rankLanes(B, items, 's6') };
  const diff = { m3: diffRanks(prev?.ranks?.m3, ranks.m3), m6: diffRanks(prev?.ranks?.m6, ranks.m6) };
  const reasons = {};
  for (const it of B.items) {
    reasons[it.id] = {
      m3: ruleReason(it, items[it.id], prev?.items?.[it.id], diff.m3[it.id], 'm3', prev?.horizons?.m3, H.m3, B),
      m6: ruleReason(it, items[it.id], prev?.items?.[it.id], diff.m6[it.id], 'm6', prev?.horizons?.m6, H.m6, B),
    };
  }
  const movers = ['m3', 'm6'].flatMap(h => B.items.map(it => ({ h, id: it.id, ...diff[h][it.id] })))
    .filter(x => x.move).sort((a, b) => Math.abs(b.move) - Math.abs(a.move));
  const cats = categoryUpdates({ history, stats, today });
  const top1 = h => Object.fromEntries(Object.entries(ranks[h]).map(([l, ids]) => [l, ids[0]]));
  const name = id => B.items.find(x => x.id === id)?.name || id;
  const ruleHeadline = `3개월 후 ${Object.values(top1('m3')).map(name).join(' · ')} / 6개월 후 ${Object.values(top1('m6')).map(name).join(' · ')}`;
  const ruleSummary = [
    `이번 주 기준 목표월은 3개월 후 ${ymLabel(H.m3)}, 6개월 후 ${ymLabel(H.m6)}입니다.`,
    prev ? `지난주(${prev.date}) 대비 순위가 바뀐 항목은 ${movers.length}건입니다.` : '첫 주간 브리핑입니다 — 다음 주부터 지난주 대비 변동이 표시됩니다.',
    news ? `업계 뉴스 ${news.industry.length}건과 항목별 언급을 반영했습니다.` : '',
  ].filter(Boolean).join(' ');
  return {
    date: today, week: isoWeek(today), basis: B.version, horizons: H,
    prevDate: prev?.date || null, items, ranks, diff, reasons, movers,
    industry: news?.industry || [], newsErrs: news?.errs?.length || 0,
    categories: cats,
    ai: ai ? { by: ai.by } : null,
    text: {
      headline: ai?.data?.headline || ruleHeadline,
      summary: ai?.data?.summary || ruleSummary,
      lanes: ai?.data?.lanes || {},
      items: ai?.data?.items || {},
      watch: ai?.data?.watch?.length ? ai.data.watch : defaultWatch(B, ranks, H),
    },
  };
}
function defaultWatch(B, ranks, H) {
  const it = id => B.items.find(x => x.id === id);
  const w = [];
  for (const lane of Object.keys(LANES)) {
    const id = ranks.m6[lane][0]; const x = it(id);
    w.push(`${LANES[lane]} 6개월 1위 '${x.name}' — 착수 ${ymLabel(ymAdd(H.m6, -(x.lead || 0)))} 전에 처방·부자재 확정 여부`);
  }
  return w;
}

/* ── 렌더 ── */
function badge(d) {
  if (!d) return '';
  if (d.isNew) return '<span style="display:inline-block;font-size:10px;font-weight:700;color:#6a4ce2;background:#efeafd;border-radius:4px;padding:1px 5px">NEW</span>';
  if (!d.move) return '<span style="font-size:10px;color:#9aa49d">—</span>';
  const up = d.move > 0;
  return `<span style="display:inline-block;font-size:10px;font-weight:700;color:${up ? '#0a7a1b' : '#c23434'};background:${up ? '#e3f5e6' : '#fbe7e7'};border-radius:4px;padding:1px 5px">${up ? '▲' : '▼'}${Math.abs(d.move)}</span>`;
}
/** http(s)만 링크로 — 수집한 RSS 링크가 javascript: 등이어도 렌더에 들어가지 않게 */
const safeUrl = u => /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
const itemName = (B, id) => B.items.find(x => x.id === id)?.name || id;

export function renderWeeklyHtml(W, B, { mode = 'web', siteUrl = '' } = {}) {
  const T = W.text;
  const reasonOf = (id, h) => T.items[id]?.reason || W.reasons[id][h].reason;
  const changeOf = (id, h) => (T.items[id]?.change) || W.reasons[id][h].change;
  const hBlock = (h, title) => `
  <tr><td style="padding:22px 24px 6px"><div style="font-size:11px;font-weight:800;letter-spacing:.12em;color:#7f8b84">${h === 'm3' ? 'HORIZON 1' : 'HORIZON 2'}</div>
    <div style="font-size:18px;font-weight:800;color:#141917">${title} <span style="font-size:13px;color:#7f8b84;font-weight:600">${ymLabel(W.horizons[h])} 출시 기준</span></div></td></tr>
  ${Object.entries(LANES).map(([lane, ln]) => `
  <tr><td style="padding:8px 24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-top:3px solid ${LANE_C[lane]};background:#f6f7f5;border-radius:6px">
      <tr><td colspan="4" style="padding:8px 12px 4px;font-size:13px;font-weight:800;color:#141917">${ln}${T.lanes[lane] ? `<div style="font-size:11.5px;font-weight:400;color:#48564c;margin-top:2px;line-height:1.55">${esc(T.lanes[lane])}</div>` : ''}</td></tr>
      ${W.ranks[h][lane].slice(0, 3).map((id, i) => `<tr>
        <td style="padding:6px 0 6px 12px;width:22px;font-size:15px;font-weight:800;color:${i === 0 ? LANE_C[lane] : '#9aa49d'};vertical-align:top">${i + 1}</td>
        <td style="padding:6px 8px;vertical-align:top"><div style="font-size:13.5px;font-weight:700;color:#141917">${esc(itemName(B, id))} ${badge(W.diff[h][id])}</div>
          <div style="font-size:11.5px;color:#48564c;line-height:1.55;margin-top:2px">${esc(reasonOf(id, h))}</div>
          ${changeOf(id, h) ? `<div style="font-size:11px;color:#7a5a12;margin-top:3px">변동 사유: ${esc(changeOf(id, h))}</div>` : ''}</td>
        <td style="padding:6px 12px 6px 0;width:40px;text-align:right;font-size:15px;font-weight:800;color:#141917;vertical-align:top">${W.items[id][h === 'm3' ? 's3' : 's6']}</td></tr>`).join('')}
    </table></td></tr>`).join('')}`;

  const moversRows = W.movers.slice(0, mode === 'web' ? 40 : 6).map(m => `<tr>
      <td style="padding:5px 8px;font-size:12px;border-bottom:1px solid #e6e9e4">${m.h === 'm3' ? '3개월' : '6개월'}</td>
      <td style="padding:5px 8px;font-size:12px;border-bottom:1px solid #e6e9e4"><b>${esc(itemName(B, m.id))}</b> <span style="color:#7f8b84">${LANES[B.items.find(x => x.id === m.id).lane]}</span></td>
      <td style="padding:5px 8px;font-size:12px;border-bottom:1px solid #e6e9e4;white-space:nowrap">${m.prev}위 → ${m.rank}위 ${badge(m)}</td>
      <td style="padding:5px 8px;font-size:11.5px;color:#48564c;border-bottom:1px solid #e6e9e4">${esc(changeOf(m.id, m.h).replace(/^[▲▼]\d+ — /, ''))}</td></tr>`).join('');

  /* 웹: 전체 순위·사유를 펼쳐보기로 (메일은 링크) */
  const detail = mode === 'web' ? ['m3', 'm6'].map(h => Object.entries(LANES).map(([lane, ln]) => `
    <details style="margin:6px 0;border:1px solid #e1e5df;border-radius:8px;background:#fff">
      <summary style="cursor:pointer;padding:9px 12px;font-size:13px;font-weight:700;color:#141917">${h === 'm3' ? '3개월' : '6개월'} · ${ln} 전체 순위와 사유 (${W.ranks[h][lane].length})</summary>
      <div style="padding:4px 12px 10px">${W.ranks[h][lane].map((id, i) => { const s = W.items[id]; const R = W.reasons[id][h];
        return `<details style="border-top:1px solid #eef0ec;padding:6px 0"><summary style="cursor:pointer;font-size:12.5px"><b>${i + 1}. ${esc(itemName(B, id))}</b> ${badge(W.diff[h][id])} <span style="color:#7f8b84">· ${s[h === 'm3' ? 's3' : 's6']}점</span></summary>
          <div style="font-size:12px;color:#2b3530;line-height:1.65;padding:6px 0 2px 14px">
            <div><b>예측 사유</b> ${esc(reasonOf(id, h))}</div>
            ${changeOf(id, h) ? `<div><b>변동 사유</b> ${esc(changeOf(id, h))}</div>` : ''}
            ${T.items[id] ? `<div style="color:#48564c"><b>산출 근거</b> ${esc(R.reason)}</div>` : ''}
            <div style="color:#7f8b84">전망 지수 ${curveAt(B, B.items.find(x => x.id === id), W.horizons[h])} + 주간 보정 ${s.adj} (지난주 보정의 60% 이월${s.adjParts.map(p => ` · ${p.k === 'news' ? '뉴스' : '식약처'} ${p.v > 0 ? '+' : ''}${p.v}`).join('')})</div>
            ${s.heads.length ? `<ul style="margin:4px 0 0;padding-left:16px">${s.heads.map(x => `<li>${safeUrl(x.u) ? `<a href="${esc(safeUrl(x.u))}" target="_blank" rel="noopener" style="color:#2563c4">${esc(x.t)}</a>` : esc(x.t)} <span style="color:#9aa49d">${esc(x.src)} ${esc(x.d)}</span></li>`).join('')}</ul>` : ''}
          </div></details>`; }).join('')}</div></details>`).join('')).join('') : '';

  const C = W.categories;
  const sigRows = C.signals.map(s => `<td style="padding:8px;text-align:center;background:#f6f7f5;border-radius:6px"><div style="font-size:11px;color:#7f8b84">${s.n}</div>
      <div style="font-size:17px;font-weight:800;color:#141917">${s.now ?? '—'}</div><div style="font-size:10.5px;color:${s.d > 0 ? '#0a7a1b' : s.d < 0 ? '#c23434' : '#9aa49d'}">${s.sample ? '샘플(키 필요)' : s.d == null ? '기준선' : `${s.d > 0 ? '▲' : s.d < 0 ? '▼' : ''}${Math.abs(s.d)} 지난주비`}</div></td>`).join('<td style="width:6px"></td>');
  const supRows = C.supplyTop.map(g => `<div style="font-size:12px;margin:3px 0"><b style="color:${LANE_C[g.lane]}">${LANES[g.lane]}</b> ${g.rows.map(r => `${esc(r.k)} ${r.d7 == null ? `${r.n.toLocaleString()}품목` : `<b>${r.d7 > 0 ? '+' : ''}${r.d7}</b>`}`).join(' · ')}</div>`).join('');
  const news = W.industry.slice(0, mode === 'web' ? 14 : 8).map(x => `<tr><td style="padding:5px 0;font-size:12.5px;border-bottom:1px solid #eef0ec">${safeUrl(x.u) ? `<a href="${esc(safeUrl(x.u))}" style="color:#141917;text-decoration:none">${esc(x.t)}</a>` : esc(x.t)} <span style="color:#9aa49d;font-size:11px">${esc(x.src)} ${esc(x.d.slice(5))}</span></td></tr>`).join('');
  const link = safeUrl(siteUrl) ? `${siteUrl.replace(/\/$/, '')}/data/weekly/${W.date}.html` : '';

  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CosmeDB 주간 브리핑 ${W.date}</title></head>
<body style="margin:0;background:#eceee9;font-family:-apple-system,'Segoe UI','Noto Sans KR','Apple SD Gothic Neo',sans-serif;word-break:keep-all">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eceee9"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border-radius:12px;overflow:hidden">
  <tr><td style="background:#161b19;padding:22px 24px 20px;color:#eef2ef">
    <div style="font-size:11px;font-weight:800;letter-spacing:.16em;color:#7f8b84">COSMEDB WEEKLY · ${esc(W.week)} · ${esc(W.date)} (금)</div>
    <div style="height:3px;margin:10px 0 12px;background:linear-gradient(90deg,#338ced 0 33%,#e76624 33% 66%,#00a888 66%)"></div>
    <div style="font-size:21px;font-weight:800;line-height:1.35">${esc(T.headline)}</div>
    <div style="font-size:13px;line-height:1.7;color:#b4bfb8;margin-top:8px">${esc(T.summary)}</div>
  </td></tr>
  ${W.movers.length ? `<tr><td style="padding:16px 24px 0"><div style="font-size:12px;font-weight:800;color:#141917;margin-bottom:6px">이번 주 순위 변동 ${W.movers.length}건</div>
    <div>${W.movers.slice(0, 8).map(m => `<span style="display:inline-block;margin:0 4px 4px 0;font-size:11.5px;background:#f6f7f5;border-radius:5px;padding:3px 7px">${m.h === 'm3' ? '3M' : '6M'} ${esc(itemName(B, m.id))} ${badge(m)}</span>`).join('')}</div></td></tr>` : ''}
  ${hBlock('m3', '3개월 후')}
  ${hBlock('m6', '6개월 후')}
  ${W.movers.length ? `<tr><td style="padding:20px 24px 4px"><div style="font-size:14px;font-weight:800;color:#141917">지난주 대비 변동과 사유</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:6px">${moversRows}</table>
    ${mode !== 'web' && W.movers.length > 6 ? `<div style="font-size:11.5px;color:#7f8b84;margin-top:4px">외 ${W.movers.length - 6}건</div>` : ''}</td></tr>` : ''}
  ${mode === 'web' ? `<tr><td style="padding:16px 24px 4px"><div style="font-size:14px;font-weight:800;color:#141917;margin-bottom:4px">전체 순위·사유·근거 (펼쳐보기)</div>${detail}</td></tr>`
    : link ? `<tr><td style="padding:14px 24px"><a href="${esc(link)}" style="display:block;text-align:center;background:#161b19;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:12px;border-radius:8px">전체 순위·변동 사유·근거 열어보기 →</a></td></tr>` : ''}
  <tr><td style="padding:20px 24px 4px"><div style="font-size:14px;font-weight:800;color:#141917">이번 주 업계 소식</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:4px">${news || '<tr><td style="font-size:12px;color:#9aa49d">수집된 기사 없음</td></tr>'}</table></td></tr>
  <tr><td style="padding:20px 24px 4px"><div style="font-size:14px;font-weight:800;color:#141917;margin-bottom:6px">카테고리별 업데이트</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${sigRows}</tr></table>
    <div style="font-size:11px;color:#7f8b84;margin:4px 0 10px">4대 신호 주간 평균(최근 ${C.days}일) · 샘플 축은 API 키 등록 전까지 제외</div>
    ${supRows ? `<div style="font-size:12px;font-weight:700;color:#141917;margin-top:6px">식약처 등록 — 7일 신규</div>${supRows}` : ''}
    ${C.ingredients ? `<div style="font-size:12px;margin-top:8px"><b>성분 레이더</b> 상승 ${C.ingredients.up.map(x => `${esc(x.k)} ${x.v > 0 ? '+' : ''}${x.v}%`).join(' · ')} / 하락 ${C.ingredients.down.map(x => `${esc(x.k)} ${x.v}%`).join(' · ')}</div>` : ''}
    ${C.topKw.length ? `<div style="font-size:12px;margin-top:6px"><b>전문지 키워드</b> ${C.topKw.map(k => `${esc(k.n)}(${k.c})`).join(' · ')}</div>` : ''}
    <div style="font-size:11px;color:#7f8b84;margin-top:6px">시장 통계 레이더 ${C.statsOk.ok}/${C.statsOk.all}개 소스 정상</div></td></tr>
  <tr><td style="padding:20px 24px 4px"><div style="font-size:14px;font-weight:800;color:#141917">다음 주 확인할 것</div>
    <ul style="margin:6px 0 0;padding-left:18px;font-size:12.5px;color:#2b3530;line-height:1.7">${T.watch.map(w => `<li>${esc(w)}</li>`).join('')}</ul></td></tr>
  <tr><td style="padding:22px 24px;font-size:10.5px;color:#9aa49d;line-height:1.7;border-top:1px solid #eef0ec">
    순위 = 전망 곡선(${esc(W.basis)}) + 주간 보정(뉴스 언급 증감·식약처 신규 등록, 지난주 보정 60% 이월). 순위는 계산식으로만 정하며,
    문장은 ${W.ai ? `${esc(W.ai.by)}가 입력 데이터만으로 작성` : '규칙으로 생성'}했습니다. 지수는 판매량이 아닌 상대 모멘텀입니다.
    ${safeUrl(siteUrl) ? `<br><a href="${esc(safeUrl(siteUrl))}" style="color:#7f8b84">CosmeDB 대시보드</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
}

export function renderWeeklyText(W, B, siteUrl = '') {
  const L = [`CosmeDB 주간 브리핑 ${W.week} (${W.date})`, '', W.text.headline, W.text.summary, ''];
  for (const h of ['m3', 'm6']) {
    L.push(`■ ${h === 'm3' ? '3개월' : '6개월'} 후 (${ymLabel(W.horizons[h])})`);
    for (const [lane, ln] of Object.entries(LANES)) {
      L.push(`  [${ln}] ` + W.ranks[h][lane].slice(0, 3).map((id, i) => { const d = W.diff[h][id]; return `${i + 1}.${itemName(B, id)}${d.isNew ? '(NEW)' : d.move ? `(${d.move > 0 ? '▲' : '▼'}${Math.abs(d.move)})` : ''}`; }).join('  '));
    }
  }
  if (W.movers.length) { L.push('', '■ 순위 변동'); W.movers.slice(0, 8).forEach(m => L.push(`  ${m.h === 'm3' ? '3M' : '6M'} ${itemName(B, m.id)} ${m.prev}→${m.rank}위: ${(W.text.items[m.id]?.change) || W.reasons[m.id][m.h].change}`)); }
  L.push('', '■ 업계 소식'); W.industry.slice(0, 8).forEach(x => L.push(`  - ${x.t} (${x.src})`));
  if (siteUrl) L.push('', `전체 사유: ${siteUrl.replace(/\/$/, '')}/data/weekly/${W.date}.html`);
  return L.join('\n');
}

export function subjectOf(W, B) {
  const t = Object.values(W.ranks.m3).map(ids => itemName(B, ids[0])).join(' / ');
  return `[CosmeDB 주간] ${W.date.slice(5).replace('-', '/')} ${W.week.slice(5)} — 3개월 TOP: ${t} · 순위 변동 ${W.movers.length}건`;
}

/* ── 실행 ── */
async function main() {
  const read = (p, d) => { try { return JSON.parse(fs.readFileSync(path.join(root, p), 'utf8')); } catch { return d; } };
  const today = process.env.WEEKLY_DATE || kstToday();
  const B = read('data/briefing.json', null);
  if (!B) { console.log('data/briefing.json 없음'); return; }
  const dir = path.join(root, 'data/weekly');
  fs.mkdirSync(dir, { recursive: true });
  const idx = read('data/weekly/index.json', []);
  const prevEntry = idx.find(x => x.date < today);
  const prev = prevEntry ? read(`data/weekly/${prevEntry.date}.json`, null) : null;

  const since = Date.parse(today + 'T00:00:00+09:00') - 7 * 864e5;
  let news = null;
  try { news = await collectNews(B, since); console.log(` 뉴스: 업계 ${news.industry.length}건 · 전문지 ${news.tradeN}건 · 실패 ${news.errs.length}`); for (const e of news.errs.slice(0, 6)) console.log(`   ! ${e}`); }
  catch (e) { console.log(` 뉴스 수집 실패: ${e.message}`); }
  const stats = read('data/stats.json', {});
  const history = read('data/history.json', []);

  /* 1차: 숫자 → 2차: AI 문장(선택) */
  let W = buildWeekly({ B, prev, news, stats, history, today });
  const payload = {
    date: today, horizons: W.horizons, prevDate: W.prevDate,
    items: B.items.map(it => ({ id: it.id, lane: LANES[it.lane], name: it.name, thesis: it.why, evidence: it.evidence.map(e => `${e.k}: ${e.v}`),
      m3: { rank: W.diff.m3[it.id].rank, prevRank: W.diff.m3[it.id].prev, score: W.items[it.id].s3 },
      m6: { rank: W.diff.m6[it.id].rank, prevRank: W.diff.m6[it.id].prev, score: W.items[it.id].s6 },
      news7: W.items[it.id].news7, newsPrev: W.items[it.id].newsPrev, supplyNew7d: W.items[it.id].supD7, adj: W.items[it.id].adj,
      headlines: W.items[it.id].heads.map(h => h.t), ruleChange: W.reasons[it.id].m3.change || W.reasons[it.id].m6.change })),
    industryNews: W.industry.map(x => `${x.t} (${x.src} ${x.d})`),
    categories: W.categories,
  };
  const raw = await aiCommentary(payload);
  const ai = raw ? { ...raw, data: sanitizeAi(raw.data, new Set(B.items.map(x => x.id))) } : null;
  if (ai?.data) { W = buildWeekly({ B, prev, news, stats, history, today, ai }); console.log(` 코멘터리: ${ai.by}${ai.usage ? ` (입력 ${ai.usage.in} · 출력 ${ai.usage.out} 토큰)` : ''}`); }
  else console.log(' 코멘터리: 규칙 문장(AI 키 없음 또는 실패)');

  const site = process.env.SITE_URL || 'https://duckjin87-web.github.io/moduel05/';
  fs.writeFileSync(path.join(dir, `${today}.json`), JSON.stringify(W));
  fs.writeFileSync(path.join(dir, `${today}.html`), renderWeeklyHtml(W, B, { mode: 'web', siteUrl: site }));
  fs.writeFileSync(path.join(dir, `${today}.mail.html`), renderWeeklyHtml(W, B, { mode: 'mail', siteUrl: site }));
  fs.writeFileSync(path.join(dir, `${today}.txt`), renderWeeklyText(W, B, site));
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(W));
  const old = idx.find(x => x.date === today);
  const entry = { date: today, week: W.week, subject: subjectOf(W, B), headline: W.text.headline, movers: W.movers.length, by: W.ai?.by || '규칙',
    ...(old?.sentAt ? { sentAt: old.sentAt, recipients: old.recipients } : {}) };
  const next = [entry, ...idx.filter(x => x.date !== today)].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 260);
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(next, null, 1));
  console.log(` 주간 브리핑 → data/weekly/${today}.html · 순위 변동 ${W.movers.length}건`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(e => { console.error(e); process.exit(1); });
}
