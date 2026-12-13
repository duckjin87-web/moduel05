#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   데일리 트렌드 레터 생성기 — 2안 '신호등 대시보드'
   ─────────────────────────────────────────────────────────────
   입력: data/history.json · trends.json · stats.json · stats-history.json · expos.json + app.js(REGS·EXPOS)
   출력: data/letters/YYYY-MM-DD.html (메일 본문 = 보관함 원본)
         data/letters/index.json      ([{date, subject, headline, sentAt?}] 최신순)
   메일 호환: 표·인라인 스타일·유니코드 스파크라인(▁▃▅▇)만 사용 — SVG·스크립트 없음.
   구성: ① 오늘 바뀐 것 ② 4대 신호 신호등(30일) ③ 예측 TOP5 순위 변동
         ④ 제형 × 근거 히트맵 ⑤ 시장 통계 ⑥ D-day 타임라인 ⑦ 수집 상태
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rd = (f, d = null) => { try { return JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); } catch { return d; } };

/* ── 순수 유틸(테스트 대상) ── */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BARS = '▁▂▃▄▅▆▇█';
export function spark(vals) {
  const v = vals.map(x => (Number.isFinite(x) ? x : null));
  const nums = v.filter(x => x !== null);
  if (nums.length < 2) return '';
  const mn = Math.min(...nums), mx = Math.max(...nums), r = mx - mn;
  return v.map(x => x === null ? '·' : BARS[r ? Math.round((x - mn) / r * 7) : 3]).join('');
}
export const kstDate = (t = Date.now()) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
export const dday = (dateStr, today) => {
  const m = String(dateStr || '').match(/(\d{4})[.\-](\d{1,2})[.\-](\d{1,2})/);
  if (!m) return null;
  const a = Date.UTC(+m[1], +m[2] - 1, +m[3]), b = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  return Math.round((a - b) / 864e5);
};
export const light = (score, sample) => sample || !Number.isFinite(score) ? { c: '#9aa49d', t: '샘플' }
  : score >= 3.5 ? { c: '#2f7d50', t: '강세' } : score >= 2.5 ? { c: '#c09a2e', t: '중립' } : { c: '#ad4d4d', t: '약세' };
const sgn = (d, digits = 1) => !Number.isFinite(d) ? '—' : d > 0 ? `▲${Math.abs(d).toFixed(digits)}` : d < 0 ? `▼${Math.abs(d).toFixed(digits)}` : '＝';
const dColor = d => !Number.isFinite(d) || d === 0 ? '#86948a' : d > 0 ? '#2f7d50' : '#ad4d4d';
const heat = s => !Number.isFinite(s) ? ['#f1f3ef', '#9aa49d'] : s >= 80 ? ['#1f7a62', '#fff'] : s >= 70 ? ['#7fb89f', '#10291f'] : s >= 60 ? ['#d3e6da', '#1f2721'] : ['#f4e4e4', '#7a3434'];

/* ── app.js의 규제·박람회 상수 읽기 ── */
function loadAppConsts() {
  let src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  src = src.replace(/^const REGS\b/m, 'var REGS').replace(/^const EXPOS\b/m, 'var EXPOS');
  const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, style: {}, addEventListener() {}, querySelectorAll: () => [], appendChild() {} });
  const sb = { console: { ...console, log() {}, info() {}, warn() {} }, setTimeout, clearTimeout, URL, URLSearchParams,
    document: { getElementById: el, querySelectorAll: () => [], addEventListener() {}, createElement: el },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, navigator: {}, fetch: async () => { throw new Error('offline'); } };
  sb.window = sb; sb.addEventListener = () => {}; sb.location = { href: '' };
  vm.createContext(sb);
  vm.runInContext(src, sb, { filename: 'app.js' });
  return { REGS: sb.REGS || [], EXPOS: sb.EXPOS || [] };
}

const SIGS = [['climate', '기후·환경'], ['society', '사회·인구'], ['economy', '경제·리테일'], ['culture', '문화·팝트렌드']];
const AXES = [['sns', 'SNS'], ['search', '검색'], ['launch', '출시'], ['global', '글로벌']];

export function buildModel({ history = [], trends = {}, stats = {}, statsHist = [], expos = {}, consts = { REGS: [], EXPOS: [] }, today = kstDate() }) {
  const h = history.filter(x => x.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const cur = h.at(-1) || {};
  const prev = h.length > 1 ? h.at(-2) : {};
  const last30 = h.slice(-30);

  /* ② 신호등 */
  const signals = SIGS.map(([k, label]) => {
    const s = cur.sig?.[k], p = prev.sig?.[k];
    const sample = !!cur.sample?.[k];
    const series = last30.map(x => (x.sample?.[k] ? null : x.sig?.[k]));
    return { k, label, score: s, delta: Number.isFinite(s) && Number.isFinite(p) && !prev.sample?.[k] && !sample ? Math.round((s - p) * 100) / 100 : null,
      sample, light: light(s, sample), spark: spark(series), realDays: series.filter(v => v !== null).length,
      interpret: trends.sig?.[k]?.interpret || '' };
  });

  /* ③ TOP5 */
  const prevTop = prev.top5 || [];
  const top5 = (trends.predictions || []).map((p, i) => {
    const was = prevTop.indexOf(p.type);
    return { ...p, move: !prevTop.length ? '' : was < 0 ? 'NEW' : was === i ? '＝' : was > i ? `▲${was - i}` : `▼${i - was}` };
  });
  const dropped = prevTop.filter(t => !top5.some(p => p.type === t));

  /* ④ 제형 히트맵 */
  const form = (trends.formRadar || []).slice(0, 10).map(f => ({
    ...f, delta: Number.isFinite(prev.form?.[f.code]) ? f.score - prev.form[f.code] : null,
    spark: spark(last30.map(x => x.form?.[f.code] ?? null)),
  }));

  /* ⑤ 시장 통계 — 소스별 한 줄 */
  const S = stats.sources || {};
  const lines = [];
  const add = (id, label, value, delta, note = '', sp = '') => lines.push({ id, label, value, delta, note, spark: sp, stale: S[id]?.status !== 'ok' });
  const has = id => S[id]?.data;
  const usd = n => !Number.isFinite(n) ? '—' : n >= 1e8 ? `$${(n / 1e8).toFixed(2)}억` : `$${Math.round(n / 1e4).toLocaleString()}만`;
  if (has('export')) {
    const t = S.export.data.total || [], l = t.at(-1) || {};
    const top = (S.export.data.countries || []).slice(0, 3).map(c => `${c.name} ${sgn(c.yoy)}%`).join(' · ');
    add('export', `화장품 수출 (${String(l.ym || '').slice(2, 4)}.${String(l.ym || '').slice(4)})`, usd(l.v), l.yoy, top, spark(t.slice(-12).map(x => x.v)));
  }
  const kosisLine = (id, label, pick) => {
    if (!has(id)) return;
    const ser = S[id].data.series || [];
    const s = pick ? ser.find(pick) || ser[0] : ser[0];
    if (!s) return;
    const u = S[id].data.unit || '', per = String(s.lastP || '');
    const perL = per.length === 6 ? `${per.slice(2, 4)}.${per.slice(4)}` : per.length === 5 ? `${per.slice(2, 4)}년 ${per.slice(4)}Q` : per;
    add(id, `${label} (${perL}${u.includes('=') ? ` · ${u}` : ''})`, Number.isFinite(s.last) ? `${(Math.round(s.last * 10) / 10).toLocaleString()}${u.includes('=') ? '' : ' ' + u}` : '—', s.yoy, '', spark((s.points || []).slice(-12).map(x => x.v)));
  };
  kosisLine('online', '온라인 화장품 거래액');
  if (has('overseas')) add('overseas', '역직구 화장품 국가별', '', null, (S.overseas.data.series || []).slice(0, 4).map(s => `${s.name.split(' · ')[0]} ${sgn(s.yoy)}%`).join(' · '));
  kosisLine('retail', '소매판매액지수 화장품');
  kosisLine('cpi', '화장품 소비자물가', s => /^화장품/.test(s.name));
  if (has('tourism')) add('tourism', '방한 외래객', '', null, (S.tourism.data.series || []).map(s => `${s.name} ${Number.isFinite(s.last) ? Math.round(s.last / 1000).toLocaleString() + '천' : '—'}(${sgn(s.yoy)}%)`).join(' · '));
  if (has('ingredients')) {
    const r = (S.ingredients.data.rows || []).filter(x => Number.isFinite(x.viewsMom)).sort((a, b) => b.viewsMom - a.viewsMom).slice(0, 3);
    add('ingredients', '해외 관심 상승 성분', '', null, r.map(x => `${x.ko} ${sgn(x.viewsMom)}%`).join(' · '));
  }
  if (has('ingredientsKr')) {
    const r = (S.ingredientsKr.data.rows || []).filter(x => Number.isFinite(x.mom)).sort((a, b) => b.mom - a.mom).slice(0, 3);
    add('ingredientsKr', '국내 검색 상승 성분', '', null, r.map(x => `${x.ko} ${sgn(x.mom)}%`).join(' · '));
  }
  if (has('patents')) {
    const s = S.patents.data.series || [];
    const l3 = s.slice(-3).reduce((a, x) => a + x.v, 0), p3 = s.slice(-6, -3).reduce((a, x) => a + x.v, 0);
    add('patents', '화장품 특허 공개(3개월)', `${l3.toLocaleString()}건`, p3 ? Math.round((l3 - p3) / p3 * 1000) / 10 : null, '', spark(s.map(x => x.v)));
  }
  if (has('demographics')) {
    const all = [...(S.demographics.data.age || []), ...(S.demographics.data.gender || [])].filter(x => Number.isFinite(x.shiftPp));
    const m = all.sort((a, b) => Math.abs(b.shiftPp) - Math.abs(a.shiftPp)).slice(0, 3);
    add('demographics', '쇼핑 클릭 비중 변화', '', null, m.map(x => `${x.label} ${x.share}%(${sgn(x.shiftPp)}p)`).join(' · '));
  }
  if (has('fx')) {
    const fxH = statsHist.filter(x => x.fx);
    const p = fxH.length > 1 ? fxH.at(-2).fx : {};
    for (const k of ['usd', 'jpy']) {
      const x = S.fx.data[k];
      if (x) add('fx', x.label, x.v.toLocaleString(), Number.isFinite(p[k]) ? Math.round((x.v - p[k]) * 10) / 10 : null, '', spark(fxH.slice(-30).map(y => y.fx[k])));
    }
  }
  if (has('exportNews')) add('exportNews', '수출 뉴스 국가 언급', '', null, (S.exportNews.data.mentions || []).slice(0, 5).map(m => `${m.n} ${m.c}`).join(' · '));

  /* ⑥ D-day — 규제 시행일 + 박람회(확정/추정), 오늘~180일 */
  const events = [];
  for (const r of consts.REGS || []) {
    const d = dday(r.date, today);
    if (d !== null && d >= 0 && d <= 180) events.push({ d, date: r.date, kind: '규제', title: r.title, note: r.auth, level: r.level });
  }
  const sched = expos.schedule || {};
  for (const e of consts.EXPOS || []) {
    const s = sched[e.name] || {};
    const date = s.date || e.nextDate;
    const d = dday(date, today);
    if (d !== null && d >= 0 && d <= 180) events.push({ d, date: String(date).slice(0, 10), kind: '박람회', title: e.name, note: s.status === 'confirmed' ? '확정' : '추정' });
  }
  events.sort((a, b) => a.d - b.d);

  /* ① 오늘 바뀐 것 */
  const changes = [];
  for (const s of signals) if (Number.isFinite(s.delta) && Math.abs(s.delta) >= 0.2) changes.push(`${s.label} ${s.score} (${sgn(s.delta, 2)})`);
  for (const p of top5) if (p.move === 'NEW') changes.push(`TOP5 신규 진입: ${p.type} (${p.rank}위)`);
  for (const t of dropped) changes.push(`TOP5 이탈: ${t}`);
  for (const f of form) if (Number.isFinite(f.delta) && Math.abs(f.delta) >= 5) changes.push(`제형 ${f.name} ${f.score}점 (${sgn(f.delta, 0)})`);
  const sh = statsHist.filter(x => x.date < today).at(-1);
  if (S.export?.status === 'ok' && sh?.exportLatest?.ym && S.export.data.total.at(-1)?.ym !== sh.exportLatest.ym) changes.push(`관세청 ${S.export.data.total.at(-1).ym.slice(4)}월 수출 공표 — ${usd(S.export.data.total.at(-1).v)} (전년비 ${sgn(S.export.data.total.at(-1).yoy)}%)`);
  for (const e of events) if ([0, 1, 7, 14, 30].includes(e.d)) changes.push(`${e.kind} D-${e.d}: ${e.title}`);
  if (sh?.ok) {
    const nowOk = Object.entries(S).filter(([, v]) => v.status === 'ok').map(([k]) => k);
    for (const k of nowOk) if (!sh.ok.includes(k)) changes.push(`통계 연결됨: ${S[k].label}`);
    for (const k of sh.ok) if (!nowOk.includes(k) && S[k]) changes.push(`통계 끊김: ${S[k].label}`);
  }

  /* ⑦ 수집 상태 — 무엇이 비었나 */
  const health = [];
  const samples = signals.filter(s => s.sample).map(s => s.label);
  if (samples.length) health.push(`샘플 신호: ${samples.join(', ')} — 키 미등록 또는 수집 실패`);
  const badStats = Object.values(S).filter(v => v.status !== 'ok');
  if (badStats.length) health.push(`통계 미수집 ${badStats.length}/${Object.keys(S).length}: ${badStats.map(v => `${v.label.replace(/^[①-④A-E] /, '')}(${v.status === 'nokey' ? '키 필요' : '오류'})`).join(', ')}`);
  const deadFeeds = (trends.rssFeedStatus || []).filter(f => !f.ok).map(f => f.name);
  if (deadFeeds.length) health.push(`RSS 무응답: ${deadFeeds.join(', ')}`);
  if (!trends.predictions) health.push(`예측 TOP5 없음${trends.predError ? ` (${trends.predError.status}: ${String(trends.predError.message || '').slice(0, 60)})` : ' — GEMINI_KEY 미등록'}`);

  const okStats = Object.values(S).filter(v => v.status === 'ok').length;
  const headSig = signals.filter(s => !s.sample).sort((a, b) => Math.abs(b.delta || 0) - Math.abs(a.delta || 0))[0];
  const subject = `[CosmeDB] ${today.slice(5).replace('-', '/')} 트렌드 레터 — `
    + [top5[0] ? `TOP1 ${top5[0].type}` : null, headSig ? `${headSig.label} ${headSig.score.toFixed(1)}${Number.isFinite(headSig.delta) && headSig.delta ? `(${sgn(headSig.delta, 1)})` : ''}` : null, `변화 ${changes.length}건`].filter(Boolean).join(' · ');

  return { today, collectedAt: trends.collectedAt, real: cur.real ?? 0, okStats, totalStats: Object.keys(S).length,
    signals, top5, dropped, form, lines, events: events.slice(0, 10), changes, health, subject, histDays: h.length };
}

/* ── HTML (메일 본문 겸 보관함) ── */
export function renderHtml(m, siteUrl = '') {
  const F = "font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;";
  const H = (t, sub = '') => `<tr><td style="padding:22px 0 8px;${F}"><div style="font-size:15px;font-weight:800;color:#1f2721">${t}</div>${sub ? `<div style="font-size:11px;color:#86948a;margin-top:2px">${sub}</div>` : ''}</td></tr>`;
  const box = inner => `<tr><td style="background:#ffffff;border:1px solid #dde3d8;border-radius:8px;padding:12px 14px;${F}">${inner}</td></tr>`;
  const td = (c, st = '') => `<td style="padding:6px 6px;border-bottom:1px solid #edf0ea;font-size:12px;color:#1f2721;${st}">${c}</td>`;
  const th = (c, st = '') => `<td style="padding:4px 6px;font-size:10px;color:#86948a;border-bottom:1px solid #dde3d8;${st}">${c}</td>`;
  const mono = "font-family:Menlo,Consolas,monospace;letter-spacing:-1px;color:#175e4c;font-size:12px;";

  const changes = m.changes.length
    ? `<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.7;color:#1f2721">${m.changes.slice(0, 12).map(c => `<li>${esc(c)}</li>`).join('')}</ul>`
    : '<div style="font-size:13px;color:#48564c">어제와 비교해 큰 변화가 없습니다.</div>';

  const sig = `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr>${th('신호')}${th('상태')}${th('점수', 'text-align:right')}${th('어제 대비', 'text-align:right')}${th('최근 30일')}</tr>
    ${m.signals.map(s => `<tr>${td(`<b>${esc(s.label)}</b>`)}${td(`<span style="display:inline-block;width:10px;height:10px;border-radius:5px;background:${s.light.c};vertical-align:middle"></span> <span style="color:${s.light.c};font-weight:700">${s.light.t}</span>`)}${td(Number.isFinite(s.score) ? s.score.toFixed(1) : '—', 'text-align:right;font-weight:700')}${td(sgn(s.delta, 2), `text-align:right;color:${dColor(s.delta)}`)}${td(s.spark || `<span style="color:#9aa49d;font-size:11px">실데이터 ${s.realDays}일</span>`, mono)}</tr>`).join('')}
  </table>`
    + (m.signals.filter(s => !s.sample && s.interpret).slice(0, 2).map(s => `<div style="font-size:11px;color:#48564c;margin-top:6px">· ${esc(s.label)}: ${esc(s.interpret.slice(0, 120))}</div>`).join(''));

  const top = m.top5.length ? `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    <tr>${th('순위')}${th('예측 유형')}${th('변동', 'text-align:center')}${th('신뢰도', 'text-align:right')}${th('적기')}</tr>
    ${m.top5.map(p => `<tr>${td(`<b>${p.rank}</b>`, 'width:30px')}${td(`<b>${esc(p.type)}</b><div style="font-size:10px;color:#86948a">${esc(p.packaging)}</div>`)}${td(p.move === 'NEW' ? '<span style="background:#175e4c;color:#fff;border-radius:8px;padding:1px 6px;font-size:10px">NEW</span>' : esc(p.move), `text-align:center;color:${/▲/.test(p.move) ? '#2f7d50' : /▼/.test(p.move) ? '#ad4d4d' : '#86948a'}`)}${td(p.confidence != null ? `${p.confidence}%` : '—', 'text-align:right')}${td(esc(p.season), 'font-size:11px')}</tr>`).join('')}
  </table>${m.dropped.length ? `<div style="font-size:11px;color:#ad4d4d;margin-top:6px">이탈: ${m.dropped.map(esc).join(', ')}</div>` : ''}`
    : '<div style="font-size:12px;color:#86948a">오늘은 예측 TOP5가 없습니다 (아래 수집 상태 참고).</div>';

  const heatmap = m.form.length ? `<table width="100%" cellpadding="0" cellspacing="2" style="border-collapse:separate">
    <tr>${th('제형')}${AXES.map(([, l]) => th(l, 'text-align:center')).join('')}${th('종합', 'text-align:center')}${th('어제', 'text-align:right')}${th('30일')}</tr>
    ${m.form.map(f => `<tr>${td(`<b>${esc(f.name)}</b>${f.coverage < 50 ? '<div style="font-size:9px;color:#a3801f">근거 부족</div>' : ''}`, 'border:0')}${AXES.map(([k]) => { const [bg, fg] = heat(f.comp?.[k]); return `<td style="background:${bg};color:${fg};text-align:center;font-size:11px;font-weight:700;padding:6px 2px;border-radius:3px;${F}">${Number.isFinite(f.comp?.[k]) ? f.comp[k] : '—'}</td>`; }).join('')}${(() => { const [bg, fg] = heat(f.score); return `<td style="background:${bg};color:${fg};text-align:center;font-size:12px;font-weight:800;padding:6px 2px;border-radius:3px;${F}">${f.score}</td>`; })()}${td(sgn(f.delta, 0), `text-align:right;border:0;color:${dColor(f.delta)}`)}${td(f.spark, mono + 'border:0')}</tr>`).join('')}
  </table><div style="font-size:10px;color:#86948a;margin-top:6px">칸 = 근거 축별 점수(0~100). 진할수록 강함 · — 는 그 축 데이터 없음</div>`
    : '<div style="font-size:12px;color:#86948a">제형 레이더 데이터가 없습니다.</div>';

  const stats = m.lines.length ? `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    ${m.lines.map(l => `<tr>${td(`<b>${esc(l.label)}</b>${l.stale ? ' <span style="font-size:9px;color:#a3801f">이전 값</span>' : ''}${l.note ? `<div style="font-size:11px;color:#48564c">${esc(l.note)}</div>` : ''}`)}${td(esc(l.value), 'text-align:right;font-weight:700;white-space:nowrap')}${td(Number.isFinite(l.delta) ? `${sgn(l.delta)}${l.id === 'fx' ? '' : '%'}` : '', `text-align:right;white-space:nowrap;color:${dColor(l.delta)}`)}${td(l.spark, mono)}</tr>`).join('')}
  </table><div style="font-size:10px;color:#86948a;margin-top:6px">증감: 공표 통계는 전년 동기비, 환율은 전일비</div>`
    : '<div style="font-size:12px;color:#86948a">수집된 시장 통계가 아직 없습니다 — 키 등록 후 다음 수집부터 표시됩니다.</div>';

  const tl = m.events.length ? `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
    ${m.events.map(e => `<tr>${td(`<span style="display:inline-block;min-width:44px;text-align:center;border-radius:10px;padding:2px 6px;font-weight:800;font-size:11px;background:${e.d <= 14 ? '#ad4d4d' : e.d <= 60 ? '#c09a2e' : '#dfe5da'};color:${e.d <= 60 ? '#fff' : '#1f2721'}">D-${e.d}</span>`, 'width:60px')}${td(esc(e.date), 'width:80px;color:#48564c;font-size:11px')}${td(`<span style="font-size:10px;color:${e.kind === '규제' ? '#ad4d4d' : '#3d6ba3'};font-weight:700">${e.kind}</span> ${esc(e.title)} <span style="font-size:10px;color:#86948a">${esc(e.note || '')}</span>`)}</tr>`).join('')}
  </table>` : '<div style="font-size:12px;color:#86948a">180일 내 예정된 규제·박람회가 없습니다.</div>';

  const health = m.health.length ? `<ul style="margin:0;padding-left:18px;font-size:11px;line-height:1.6;color:#48564c">${m.health.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<div style="font-size:11px;color:#2f7d50">모든 소스 정상</div>';
  const link = siteUrl ? `<a href="${esc(siteUrl)}" style="color:#175e4c;font-weight:700">대시보드 열기 →</a> · <a href="${esc(siteUrl.replace(/\/?$/, '/'))}data/letters/${m.today}.html" style="color:#175e4c">웹에서 보기</a>` : '';

  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f6f3">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f3"><tr><td align="center" style="padding:16px 10px">
<table width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%">
<tr><td style="background:#175e4c;border-radius:8px;padding:16px 18px;${F}">
  <div style="font-size:11px;color:#cfe3d6;letter-spacing:.08em">COSMEDB TAB05 · DAILY TREND LETTER</div>
  <div style="font-size:20px;font-weight:800;color:#ffffff;margin-top:4px">${m.today.replace(/-/g, '.')} 트렌드 레터</div>
  <div style="font-size:11px;color:#cfe3d6;margin-top:6px">실데이터 신호 ${m.real}/4 · 시장 통계 ${m.okStats}/${m.totalStats} · 누적 ${m.histDays}일${m.collectedAt ? ` · 수집 ${esc(new Date(m.collectedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }).slice(0, -3))}` : ''}</div>
</td></tr>
${H('① 오늘 바뀐 것', '어제 수집분 대비')}${box(changes)}
${H('② 4대 신호 신호등', '강세 3.5↑ · 중립 2.5~3.5 · 약세 2.5↓ · 회색은 샘플(실데이터 아님)')}${box(sig)}
${H('③ 예측 TOP5', '6개월 관점 · 어제 순위 대비')}${box(top)}
${H('④ 제형 × 근거 히트맵', 'SNS·검색·출시·글로벌 근거가 어디서 나왔나')}${box(heatmap)}
${H('⑤ 시장 통계', '관세청·KOSIS·관광공사·한국은행·PubMed·KIPRIS·네이버')}${box(stats)}
${H('⑥ D-day 타임라인', '180일 내 규제 시행·박람회')}${box(tl)}
${H('⑦ 수집 상태', '제대로 못 가져온 정보')}${box(health)}
<tr><td style="padding:16px 4px;font-size:11px;color:#86948a;${F}">${link}<div style="margin-top:6px">매일 06시 자동 수집 직후 발송 · 지난 레터는 대시보드 [레터 보관함]에서 볼 수 있습니다.</div></td></tr>
</table></td></tr></table></body></html>`;
}

export function renderText(m, siteUrl = '') {
  const L = [];
  L.push(`${m.subject}`, '');
  L.push('■ 오늘 바뀐 것', ...(m.changes.length ? m.changes.map(c => ` - ${c}`) : [' - 큰 변화 없음']), '');
  L.push('■ 4대 신호', ...m.signals.map(s => ` - ${s.label}: ${Number.isFinite(s.score) ? s.score : '—'} ${s.light.t} (어제 ${sgn(s.delta, 2)}) ${s.spark}`), '');
  if (m.top5.length) L.push('■ 예측 TOP5', ...m.top5.map(p => ` ${p.rank}. ${p.type} ${p.move}`), '');
  if (m.form.length) L.push('■ 제형', ...m.form.slice(0, 6).map(f => ` - ${f.name} ${f.score} (${sgn(f.delta, 0)})`), '');
  if (m.lines.length) L.push('■ 시장 통계', ...m.lines.map(l => ` - ${l.label} ${l.value} ${Number.isFinite(l.delta) ? sgn(l.delta) : ''} ${l.note}`), '');
  if (m.events.length) L.push('■ D-day', ...m.events.map(e => ` - D-${e.d} ${e.date} [${e.kind}] ${e.title}`), '');
  if (m.health.length) L.push('■ 수집 상태', ...m.health.map(x => ` - ${x}`), '');
  if (siteUrl) L.push(siteUrl);
  return L.join('\n');
}

async function main() {
  const today = kstDate();
  const model = buildModel({
    history: rd('data/history.json', []), trends: rd('data/trends.json', {}), stats: rd('data/stats.json', {}),
    statsHist: rd('data/stats-history.json', []), expos: rd('data/expos.json', {}), consts: loadAppConsts(), today,
  });
  const site = process.env.SITE_URL || 'https://duckjin87-web.github.io/moduel05/';
  const dir = path.join(root, 'data/letters');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${today}.html`), renderHtml(model, site));
  fs.writeFileSync(path.join(dir, `${today}.txt`), renderText(model, site));
  const idxPath = path.join(dir, 'index.json');
  let idx = [];
  try { idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')); } catch {}
  const old = idx.find(x => x.date === today) || {};
  idx = [{ ...old, date: today, subject: model.subject, changes: model.changes.length, real: model.real, stats: model.okStats },
    ...idx.filter(x => x.date !== today)].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 730);
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(`레터 생성: data/letters/${today}.html — ${model.subject}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
