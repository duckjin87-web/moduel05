/* ════════════════════════════════════════════════════════════
   유행 예정 브리핑 — 제형 / 구성 / 패키징 3레인
   data/briefing.json(월 1회 갱신하는 전망) + data/stats.json(매일 쌓이는 식약처 등록 신호)

   조작 8가지(대시보드에서 '눌러도 아무 일 없는' 상태를 없앤다)
   ① 크로스 필터  카드를 누르면 짝이 되는 제형·구성·패키징만 남고 나머지는 흐려진다
   ② 드릴다운    [근거 ›]로 근거 수치·출처·착수 시점까지 연다
   ③ 기간 선택    3개월 후 / 6개월 후 프리셋
   ④ 범례 토글    레인·상태 칩, 차트 범례를 누르면 그 선만 꺼진다
   ⑤ 구간 확대    차트에서 드래그한 구간만 크게, 더블클릭으로 원래대로
   ⑥ 크로스헤어  차트에 올리면 그 달의 값이 한 번에
   ⑦ 기간 비교    지난 브리핑(v1) 곡선을 점선으로 겹쳐 본다
   ⑧ 왓이프       출시 목표월 슬라이더 — 끌면 순위·상태·착수 마감이 바로 다시 계산된다
   ════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const LANE_COLOR = { form: '#338ced', set: '#e76624', pkg: '#00a888' };   /* 다크 표면 검증 통과 3색 */
  const STAGE = {
    rise: { t: '상승', i: '▲' },
    peak: { t: '정점', i: '●' },
    fall: { t: '하락', i: '▼' },
    flat: { t: '정체', i: '–' },
  };
  const REDUCED = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = u => /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
  const ymLabel = ym => `${ym.slice(2, 4)}.${ym.slice(5, 7)}`;
  const ymAdd = (ym, n) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const ymDiff = (a, b) => (+a.slice(0, 4) - +b.slice(0, 4)) * 12 + (+a.slice(5, 7) - +b.slice(5, 7));
  const nowYm = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 7);

  let B = null;            /* briefing.json */
  let W = null;            /* data/weekly/latest.json — 주간 브리핑(있으면) */
  let prevLabel = '지난 브리핑';
  let SUP = null;          /* stats.sources.supply.data */
  const S = {
    month: '2027-03',
    lanes: { form: true, set: true, pkg: true },
    stages: { rise: true, peak: true, fall: true, flat: true },
    focus: null,
    compare: false,
    zoom: null,            /* [i0, i1] */
    hidden: new Set(),     /* 차트 범례에서 끈 시리즈 */
    playing: null,
    expanded: {},
  };
  const LANE_TOP = 5;
  let lastScore = {};      /* 바·숫자 애니메이션 출발점 */
  let root;

  /* ── 주간 보정 반영 — 이번 달 이후 곡선에 주간 adj를 더하고, 비교 기준을 '지난주'로 ── */
  function applyWeekly() {
    if (!W) return;
    const cur = B.months.indexOf(nowYm());
    const from = cur < 0 ? 0 : cur;
    const add = (c, a) => c.map((v, k) => k >= from ? Math.max(0, Math.min(100, Math.round(v + a))) : v);
    let hasPrev = false;
    for (const it of B.items) {
      const w = W.items[it.id]; if (!w) continue;
      it.base = it.curve;
      it.curve = add(it.base, w.adj || 0);
      if (W.prevDate && w.adjPrev != null) { it.prev = add(it.base, w.adjPrev); hasPrev = true; }
    }
    /* 프리셋은 주간 브리핑의 목표월(오늘+3·+6개월)을 따른다 — 매주 같은 기준으로 비교 */
    const hz = [['3개월 후', W.horizons?.m3], ['6개월 후', W.horizons?.m6]].filter(([, m]) => B.months.includes(m));
    if (hz.length === 2) B.presets = hz.map(([label, month]) => ({ label, month }));
    if (hasPrev) prevLabel = `지난주(${W.prevDate.slice(5).replace('-', '/')})`;
  }
  /** 선택 월이 주간 목표월(3·6개월)이면 그 순위 변동 */
  function weeklyDiff(id) {
    if (!W) return null;
    const h = W.horizons.m3 === S.month ? 'm3' : W.horizons.m6 === S.month ? 'm6' : null;
    return h ? { h, ...W.diff[h][id] } : null;
  }

  /* ── 계산 ── */
  const mi = ym => Math.max(0, B.months.indexOf(ym));
  const item = id => B.items.find(x => x.id === id);
  /* 그 달로 '들어오는' 기울기와 '나가는' 기울기를 따로 본다 — 3월에 꼭짓점인 항목이 하락으로 찍히지 않게 */
  function stageAt(it, i) {
    const c = it.curve, v = c[i];
    const back = i > 0 ? v - c[i - 1] : 0, fwd = i < c.length - 1 ? c[i + 1] - v : 0;
    if (back >= 2 && fwd >= 1) return 'rise';
    if (back <= -2 && fwd <= 1) return 'fall';
    if (fwd >= 3) return 'rise';
    if (v >= 60) return 'peak';
    return fwd <= -2 ? 'fall' : 'flat';
  }
  function peakYm(it) { const m = Math.max(...it.curve); return B.months[it.curve.indexOf(m)]; }
  function startInfo(it) {
    const start = ymAdd(S.month, -(it.lead || 0));
    const gap = ymDiff(start, nowYm());
    if (gap < 0) return { start, cls: 'late', t: `착수 ${ymLabel(start)} · ${-gap}개월 지남` };
    if (gap === 0) return { start, cls: 'now', t: '이번 달 착수' };
    return { start, cls: '', t: `착수 ${ymLabel(start)} · ${gap}개월 남음` };
  }
  function supplyOf(it) {
    if (!SUP || !it.kw) return null;
    let n = 0, d7 = null;
    for (const k of it.kw) {
      if (SUP.counts?.[k] == null) continue;
      n += SUP.counts[k];
      const d = SUP.delta?.[k]?.d7;
      if (d != null) d7 = (d7 || 0) + d;
    }
    return n ? { n, d7 } : null;
  }
  function visible(it) {
    const i = mi(S.month);
    return S.lanes[it.lane] && S.stages[stageAt(it, i)];
  }
  function linkedSet(id) {
    if (!id) return null;
    const it = item(id); if (!it) return null;
    const s = new Set([id, ...it.links]);
    B.items.forEach(x => { if (x.links.includes(id)) s.add(x.id); });   /* 반대 방향 링크도 */
    return s;
  }

  /* ── 모션 유틸 ── */
  function countUp(el, from, to) {
    if (REDUCED || from === to) { el.textContent = to; return; }
    const t0 = performance.now(), dur = 420;
    const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function flip(container, render) {
    const first = {};
    if (!REDUCED) container.querySelectorAll('[data-id]').forEach(el => { first[el.dataset.id] = el.getBoundingClientRect(); });
    render();
    if (REDUCED) return;
    container.querySelectorAll('[data-id]').forEach(el => {
      const f = first[el.dataset.id]; if (!f) return;
      const l = el.getBoundingClientRect(), dx = f.left - l.left, dy = f.top - l.top;
      if (!dx && !dy) return;
      el.style.transition = 'none'; el.style.transform = `translate(${dx}px,${dy}px)`;
      requestAnimationFrame(() => { el.style.transition = ''; el.style.transform = ''; });
    });
  }

  /* ── 스파크라인 — 선택 월 표시 ── */
  function spark(it, w = 96, h = 22) {
    const c = it.curve, n = c.length, i = mi(S.month);
    const x = k => 2 + k * (w - 4) / (n - 1), y = v => h - 2 - v / 100 * (h - 4);
    const p = c.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const pv = S.compare && it.prev ? `<path d="${it.prev.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('')}" class="bf-sp-prev"/>` : '';
    return `<svg class="bf-sp" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${pv}<path d="${p}" style="stroke:${LANE_COLOR[it.lane]}"/>`
      + `<line x1="${x(i)}" x2="${x(i)}" y1="1" y2="${h - 1}" class="bf-sp-now"/><circle cx="${x(i)}" cy="${y(c[i])}" r="2.6" style="fill:${LANE_COLOR[it.lane]}"/></svg>`;
  }

  /* ── 상단: 제목·조작 ── */
  function renderTop() {
    const i = mi(S.month);
    const presets = B.presets.map(p => `<button class="bf-seg${S.month === p.month ? ' on' : ''}" data-preset="${p.month}">${esc(p.label)}<small>${ymLabel(p.month)}</small></button>`).join('');
    const laneChips = Object.entries(B.lanes).map(([k, l]) => `<button class="bf-chip${S.lanes[k] ? ' on' : ''}" data-lane="${k}" aria-pressed="${S.lanes[k]}"><i style="background:${LANE_COLOR[k]}"></i>${esc(l.name)}</button>`).join('');
    const stChips = Object.entries(STAGE).map(([k, s]) => `<button class="bf-chip st-${k}${S.stages[k] ? ' on' : ''}" data-stage="${k}" aria-pressed="${S.stages[k]}"><b>${s.i}</b>${s.t}</button>`).join('');
    const ev = B.calendar.filter(c => c.month === S.month).map(c => `<span>${esc(c.t)}</span>`).join('') || '<span>주요 행사 없음</span>';
    return `<div class="bf-top">
      <div class="bf-title"><span class="bf-kicker">TREND BRIEFING</span><h3>${S.month.slice(0, 4)}년 ${+S.month.slice(5)}월 출시 기준, 무엇이 뜨나</h3>
        <p>${esc(B.version)} · ${esc(B.basis)}</p></div>
      <div class="bf-ctrl">
        <div class="bf-segs" role="group" aria-label="기간 선택">${presets}</div>
        <div class="bf-whatif"><label for="bfRange">출시 목표월 <b id="bfMonthLbl">${S.month.replace('-', '.')}</b></label>
          <div class="bf-range-row"><button class="bf-play" id="bfPlay" title="1월→8월 자동 재생" aria-label="자동 재생">${S.playing ? '❚❚' : '▶'}</button>
          <input type="range" id="bfRange" min="1" max="${B.months.length - 1}" step="1" value="${i}" aria-valuetext="${S.month}"></div>
          <div class="bf-ticks">${B.months.slice(1).map(m => `<span>${+m.slice(5)}월</span>`).join('')}</div></div>
        <label class="bf-switch"><input type="checkbox" id="bfCompare"${S.compare ? ' checked' : ''}><i></i>${esc(prevLabel)}와 비교</label>
      </div>
      <div class="bf-filters"><div>${laneChips}</div><div>${stChips}</div><div class="bf-ev">${ev}</div></div>
    </div>`;
  }

  /* 슬라이더를 끄는 중에는 헤더를 다시 그리면 드래그가 끊긴다 — 바뀌는 글자만 고친다 */
  function syncTop() {
    const h = root.querySelector('.bf-head');
    const tmp = document.createElement('div'); tmp.innerHTML = renderTop();
    h.querySelector('.bf-title').replaceWith(tmp.querySelector('.bf-title'));
    h.querySelector('.bf-segs').replaceWith(tmp.querySelector('.bf-segs'));
    h.querySelector('.bf-ev').replaceWith(tmp.querySelector('.bf-ev'));
    h.querySelector('#bfMonthLbl').textContent = S.month.replace('-', '.');
    h.querySelector('#bfRange').setAttribute('aria-valuetext', S.month);
  }

  /* ── KPI ── */
  function kpis() {
    const i = mi(S.month);
    const vis = B.items.filter(it => S.lanes[it.lane]);
    const cnt = k => vis.filter(it => stageAt(it, i) === k).length;
    const urgent = vis.filter(it => ['rise', 'peak'].includes(stageAt(it, i)) && ymDiff(ymAdd(S.month, -(it.lead || 0)), nowYm()) <= 0).length;
    return [
      { k: 'rise', t: '상승', v: cnt('rise'), s: '오르는 중 — 선점 구간' },
      { k: 'peak', t: '정점', v: cnt('peak'), s: '지금 팔리는 중 — 물량' },
      { k: 'fall', t: '하락', v: cnt('fall'), s: '신규 투입 자제' },
      { k: 'now', t: '지금 착수', v: urgent, s: '리드타임상 이번 달까지 시작' },
    ];
  }
  function renderWeekly() {
    if (!W) return `<div class="bf-wk bf-wk-empty"><b>주간 브리핑</b><span>매주 금요일 07시 첫 발행 후 여기에 이번 주 순위 변동과 사유가 표시됩니다.</span><button data-weekly="1">주간 브리핑 보관함</button></div>`;
    const name = id => item(id)?.name || id;
    const movers = (W.movers || []).slice(0, 8);
    return `<div class="bf-wk"><div class="bf-wk-hd"><span class="bf-wk-tag">WEEKLY ${esc(W.week.slice(5))}</span><b>${esc(W.text?.headline || '')}</b>
        <button data-weekly="1">주간 브리핑 열기 ›</button></div>
      <div class="bf-wk-mv">${movers.length ? movers.map(m => `<button class="bf-mv" data-open="${m.id}" title="${esc((W.text?.items?.[m.id]?.change) || W.reasons[m.id][m.h].change)}">
        <em>${m.h === 'm3' ? '3M' : '6M'}</em>${esc(name(m.id))}<b class="${m.move > 0 ? 'up' : 'dn'}">${m.move > 0 ? '▲' : '▼'}${Math.abs(m.move)}</b></button>`).join('')
        : `<span class="bf-wk-none">${W.prevDate ? '지난주 대비 순위 변동 없음' : '첫 주간 브리핑 — 다음 주부터 순위 변동이 표시됩니다'}</span>`}</div></div>`;
  }

  function renderKpi() {
    return `<div class="bf-kpi">${kpis().map(k => `<div class="bf-tile t-${k.k}"><span>${k.t}</span><b data-kpi="${k.k}">${k.v}</b><small>${k.s}</small></div>`).join('')}</div>`;
  }

  /* ── 3레인 ── */
  function laneHtml(key) {
    const i = mi(S.month), L = B.lanes[key];
    const linked = linkedSet(S.focus);
    const all = B.items.filter(it => it.lane === key && visible(it)).sort((a, b) => b.curve[i] - a.curve[i]);
    /* 한눈에 — 기본 5개, 포커스된 조합은 순위 밖이어도 보이게 */
    const list = S.expanded[key] ? all : all.filter((it, r) => r < LANE_TOP || (linked && linked.has(it.id)));
    const more = all.length - list.length;
    const cards = list.map((it) => { const r = all.indexOf(it);
      const st = stageAt(it, i), v = it.curve[i], pv = it.prev ? it.prev[i] : null;
      const si = startInfo(it), sup = supplyOf(it), wd = weeklyDiff(it.id);
      const wk = wd ? (wd.isNew ? '<em class="bf-wkb new" title="이번 주 새로 진입">주간 NEW</em>' : wd.move ? `<em class="bf-wkb ${wd.move > 0 ? 'up' : 'dn'}" title="지난주 ${wd.prev}위 → ${wd.rank}위">주간 ${wd.move > 0 ? '▲' : '▼'}${Math.abs(wd.move)}</em>` : '') : '';
      const dim = linked && !linked.has(it.id) ? ' dim' : '';
      const foc = S.focus === it.id ? ' focus' : (linked && linked.has(it.id) ? ' link' : '');
      const delta = S.compare ? (pv == null ? '<em class="bf-new">NEW</em>' : `<em class="bf-dl ${v - pv > 0 ? 'up' : v - pv < 0 ? 'dn' : ''}">${v - pv > 0 ? '▲' : v - pv < 0 ? '▼' : '='}${Math.abs(v - pv)}</em>`) : '';
      return `<article class="bf-card st-${st}${dim}${foc}" data-id="${it.id}" tabindex="0" style="--i:${r};--c:${LANE_COLOR[key]}" aria-label="${esc(it.name)} ${STAGE[st].t} ${v}">
        <div class="bf-c1"><span class="bf-rk">${r + 1}</span><span class="bf-nm">${esc(it.name)}<small>${esc(it.sub)}</small></span>
          <span class="bf-stw"><span class="bf-st"><b>${STAGE[st].i}</b>${STAGE[st].t}</span>${wk}</span></div>
        <div class="bf-c2"><span class="bf-bar"><i data-w="${v}" style="width:${lastScore[it.id] ?? 0}%"></i>${S.compare && pv != null ? `<u style="left:${pv}%"></u>` : ''}</span>
          <b class="bf-sc" data-v="${v}">${lastScore[it.id] ?? 0}</b>${delta}</div>
        <div class="bf-c3">${spark(it)}<span class="bf-meta"><span>피크 ${ymLabel(peakYm(it))}</span><span class="bf-start ${si.cls}">${si.t}</span>
          <span class="bf-conf" title="근거 신뢰도">${'●'.repeat(it.conf)}${'○'.repeat(3 - it.conf)}</span></span></div>
        ${sup ? `<div class="bf-sup" title="식약처 제품명 키워드 일치 품목(${esc(it.kw.join('·'))})">식약처 등록 ${sup.n.toLocaleString()}${sup.d7 != null ? ` · 7일 <b>${sup.d7 > 0 ? '+' : ''}${sup.d7}</b>` : ' · 기준선 쌓는 중'}</div>` : ''}
        <button class="bf-more" data-open="${it.id}" aria-label="${esc(it.name)} 근거 보기">근거 ›</button>
      </article>`;
    }).join('') || '<div class="bf-empty">조건에 맞는 항목 없음</div>';
    const moreBtn = more > 0 ? `<button class="bf-morelane" data-expand="${key}">+${more}개 더 보기</button>`
      : (S.expanded[key] && all.length > LANE_TOP ? `<button class="bf-morelane" data-expand="${key}">접기</button>` : '');
    return `<section class="bf-lane${S.lanes[key] ? '' : ' off'}" data-lane-col="${key}" style="--c:${LANE_COLOR[key]}">
      <header><i></i><h4>${esc(L.name)}<small>${esc(L.en)}</small></h4><span>${esc(L.desc)}</span><b>${all.length}</b></header>
      <div class="bf-cards">${cards}</div>${moreBtn}</section>`;
  }
  function renderLanes() {
    return `<div class="bf-lanes">${['form', 'set', 'pkg'].filter(k => S.lanes[k]).map(laneHtml).join('')}</div>`;
  }

  /* ── 추천 조합 ── */
  function renderCombos() {
    const list = B.combos.filter(c => c.month === S.month);
    const near = list.length ? list : B.combos.filter(c => Math.abs(ymDiff(c.month, S.month)) <= 1);
    if (!near.length) return `<div class="bf-combos"><div class="bf-sub">추천 조합</div><div class="bf-empty">이 달 기준 추천 조합 없음 — 3월·6월 프리셋을 보세요</div></div>`;
    return `<div class="bf-combos"><div class="bf-sub">추천 조합 <em>제형 × 구성 × 패키징 — 누르면 세 레인이 함께 걸러집니다</em></div><div class="bf-combo-row">${near.map((c, k) =>
      `<button class="bf-combo" data-combo="${c.ids[0]}" style="--i:${k}"><b>${esc(c.t)}</b><span>${c.ids.map(id => { const it = item(id); return `<i style="--c:${LANE_COLOR[it.lane]}">${esc(it.name)}</i>`; }).join('<em>×</em>')}</span><small>${esc(c.note)} · ${ymLabel(c.month)}</small></button>`).join('')}</div></div>`;
  }

  /* ── 모멘텀 차트 ── */
  function chartSeries() {
    const i = mi(S.month);
    let ids;
    if (S.focus) ids = [...linkedSet(S.focus)];
    else ids = ['form', 'set', 'pkg'].filter(k => S.lanes[k]).map(k => B.items.filter(it => it.lane === k && visible(it)).sort((a, b) => b.curve[i] - a.curve[i])[0]).filter(Boolean).map(it => it.id);
    const order = { form: 0, set: 1, pkg: 2 };
    return ids.map(item).filter(it => it && S.lanes[it.lane]).sort((a, b) => order[a.lane] - order[b.lane] || b.curve[i] - a.curve[i]).slice(0, 6);
  }
  const CH = { W: 760, pr: 128 };
  function renderChart() {
    /* viewBox를 실제 폭에 맞춰 글자가 확대되지 않게 */
    const bw = root.querySelector('.bf-body')?.clientWidth || 760;
    CH.W = Math.max(320, Math.round(bw - 8)); CH.pr = CH.W < 520 ? 92 : 140;
    const ser = chartSeries();
    const [z0, z1] = S.zoom || [0, B.months.length - 1];
    const W = CH.W, H = 250, pl = 34, pr = CH.pr, pt = 16, pb = 26;
    const x = k => pl + (k - z0) * (W - pl - pr) / Math.max(1, z1 - z0), y = v => pt + (100 - v) * (H - pt - pb) / 100;
    const i = mi(S.month);
    const grid = [0, 25, 50, 75, 100].map(v => `<line x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}" class="g"/><text x="${pl - 6}" y="${y(v) + 3}" class="ya">${v}</text>`).join('');
    const xs = B.months.map((m, k) => k < z0 || k > z1 ? '' : `<text x="${x(k)}" y="${H - 8}" class="xa">${+m.slice(5)}월${m.endsWith('-01') ? `<tspan class="yr"> ${m.slice(2, 4)}</tspan>` : ''}</text>`).join('');
    const evs = B.calendar.map(c => mi(c.month)).filter((k, j, a) => a.indexOf(k) === j && k >= z0 && k <= z1)
      .map(k => `<path d="M${x(k)},${H - pb + 2}l4,5h-8z" class="ev"><title>${esc(B.calendar.filter(c => mi(c.month) === k).map(c => c.t).join('\n'))}</title></path>`).join('');
    const seg = arr => arr.map((v, k) => k < z0 || k > z1 ? null : `${x(k).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean);
    const lines = ser.map(it => {
      if (S.hidden.has(it.id)) return '';
      const c = LANE_COLOR[it.lane];
      const pv = S.compare && it.prev ? `<polyline points="${seg(it.prev).join(' ')}" class="pv" style="stroke:${c}"/>` : '';
      return `${pv}<polyline points="${seg(it.curve).join(' ')}" class="ln" pathLength="1" style="stroke:${c}"/>`;
    }).join('');
    /* 끝점 직접 라벨 — 겹치지 않게 아래로 밀어낸다 */
    const ends = ser.filter(it => !S.hidden.has(it.id)).map(it => ({ it, y: y(it.curve[z1]) })).sort((a, b) => a.y - b.y);
    for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 13) ends[k].y = ends[k - 1].y + 13;
    const labels = ends.map(e => `<circle cx="${x(z1)}" cy="${y(e.it.curve[z1])}" r="3.2" style="fill:${LANE_COLOR[e.it.lane]}" class="end"/><text x="${x(z1) + 8}" y="${e.y + 3.5}" class="dl">${esc(e.it.name.length > 11 ? e.it.name.slice(0, 11) + '…' : e.it.name)}</text>`).join('');
    const now = i >= z0 && i <= z1 ? `<line x1="${x(i)}" x2="${x(i)}" y1="${pt}" y2="${H - pb}" class="now"/><text x="${x(i)}" y="${pt - 3}" class="nowt">출시 ${+S.month.slice(5)}월</text>` : '';
    const legend = ser.map(it => `<button class="bf-lg${S.hidden.has(it.id) ? ' off' : ''}" data-series="${it.id}" aria-pressed="${!S.hidden.has(it.id)}"><i style="background:${LANE_COLOR[it.lane]}"></i>${esc(it.name)}<em>${B.lanes[it.lane].name}</em></button>`).join('');
    return `<div class="bf-chart">
      <div class="bf-sub">모멘텀 추이 <em>${S.focus ? `'${esc(item(S.focus).name)}'과 짝을 이루는 항목` : '레인별 1위'} · 드래그 = 구간 확대 · 더블클릭 = 원래대로${S.compare ? ' · 점선 = 지난 브리핑' : ''}</em>
        ${S.zoom ? '<button class="bf-reset" id="bfZoomReset">전체 기간</button>' : ''}</div>
      <div class="bf-legend">${legend}</div>
      <div class="bf-plot"><svg viewBox="0 0 ${W} ${H}" id="bfSvg" role="img" aria-label="선택 항목의 월별 유행 모멘텀 지수">${grid}${xs}${evs}${now}${lines}${labels}
        <line id="bfCross" class="cross" y1="${pt}" y2="${H - pb}" x1="-10" x2="-10"/><rect id="bfBrush" class="brush" y="${pt}" height="${H - pt - pb}" x="0" width="0"/>
        <rect id="bfHit" x="${pl}" y="0" width="${W - pl - pr}" height="${H}" fill="transparent"/></svg>
        <div class="bf-tip" id="bfTip" hidden></div></div>
      <details class="bf-table"><summary>표로 보기</summary>${tableHtml()}</details>
    </div>`;
  }
  function tableHtml() {
    return `<div class="bf-tw"><table><thead><tr><th>레인</th><th>항목</th>${B.months.map(m => `<th>${ymLabel(m)}</th>`).join('')}<th>신뢰</th></tr></thead><tbody>${
      B.items.map(it => `<tr><td>${B.lanes[it.lane].name}</td><td>${esc(it.name)}</td>${it.curve.map((v, k) => `<td${B.months[k] === S.month ? ' class="cur"' : ''}>${v}</td>`).join('')}<td>${'●'.repeat(it.conf)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  /* ── 데이터 보완 현황 ── */
  function renderGaps() {
    const lab = { added: '추가됨', ready: '키 등록 시', manual: '수기 반영', blocked: '무료 경로 없음' };
    return `<div class="bf-gaps"><div class="bf-sub">데이터 보완 현황 <em>이 브리핑이 아직 못 보는 영역과 이번에 채운 영역</em></div><div class="bf-gap-row">${
      (B.dataGaps || []).map(g => `<div class="bf-gap g-${g.state}"><b>${esc(g.t)}</b><span>${lab[g.state] || g.state}</span><small>${esc(g.note)}</small></div>`).join('')}</div></div>`;
  }

  /* ── 드릴다운 ── */
  function openDrawer(id) {
    const it = item(id); if (!it) return;
    const i = mi(S.month), st = stageAt(it, i), si = startInfo(it), sup = supplyOf(it);
    const dw = document.getElementById('bfDrawer');
    const links = it.links.map(item).filter(Boolean);
    dw.innerHTML = `<div class="bf-dw-in" role="dialog" aria-modal="true" aria-labelledby="bfDwT" style="--c:${LANE_COLOR[it.lane]}">
      <button class="bf-dw-x" id="bfDwClose" aria-label="닫기">✕</button>
      <div class="bf-dw-lane"><i></i>${B.lanes[it.lane].name} · ${B.lanes[it.lane].en}</div>
      <h3 id="bfDwT">${esc(it.name)}</h3><p class="bf-dw-sub">${esc(it.sub)}</p>
      <div class="bf-dw-kpi"><div><span>${+S.month.slice(5)}월 모멘텀</span><b>${it.curve[i]}</b></div><div class="st-${st}"><span>상태</span><b>${STAGE[st].i} ${STAGE[st].t}</b></div>
        <div><span>피크</span><b>${ymLabel(peakYm(it))}</b></div><div class="bf-start ${si.cls}"><span>리드타임 ${it.lead}개월</span><b>${si.t.replace(/ · .*/, '')}</b></div></div>
      ${spark(it, 420, 70).replace('class="bf-sp"', 'class="bf-sp bf-sp-lg"')}
      <p class="bf-dw-why">${esc(it.why)}</p>
      ${weeklyDrawer(it)}
      <h5>근거</h5><dl>${it.evidence.map(e => `<dt>${esc(e.k)}</dt><dd>${esc(e.v)}</dd>`).join('')}
        ${sup ? `<dt>식약처 등록(매일 수집)</dt><dd>${sup.n.toLocaleString()}품목${sup.d7 != null ? ` · 최근 7일 ${sup.d7 > 0 ? '+' : ''}${sup.d7}` : ' · 7일치가 쌓이면 증가분 표시'}</dd>` : ''}</dl>
      <h5>생산 액션</h5><p class="bf-dw-act">${esc(it.action)}</p>
      ${links.length ? `<h5>함께 보는 조합</h5><div class="bf-dw-links">${links.map(l => `<button data-open="${l.id}" style="--c:${LANE_COLOR[l.lane]}"><i></i>${esc(l.name)}<small>${B.lanes[l.lane].name}</small></button>`).join('')}</div>` : ''}
      <h5>출처</h5><ul class="bf-dw-src">${it.sources.map(s => safe(s.u) ? `<li><a href="${esc(safe(s.u))}" target="_blank" rel="noopener">${esc(s.t)}</a></li>` : `<li>${esc(s.t)}</li>`).join('')}</ul>
      <p class="bf-dw-note">신뢰도 ${'●'.repeat(it.conf)}${'○'.repeat(3 - it.conf)} — ●●● 복수 1차 자료 · ●● 단일 출처/기업 발표 · ● 추정</p></div>`;
    dw.hidden = false;
    requestAnimationFrame(() => dw.classList.add('open'));
    document.getElementById('bfDwClose').focus();
  }
  function weeklyDrawer(it) {
    if (!W || !W.reasons?.[it.id]) return '';
    const T = W.text?.items?.[it.id];
    const w = W.items[it.id];
    const row = h => { const d = W.diff[h][it.id], R = W.reasons[it.id][h];
      const ch = (T && T.change) || R.change;
      return `<div class="bf-dw-wkrow"><span>${h === 'm3' ? '3개월' : '6개월'} 후 · ${W.horizons[h].replace('-', '.')}</span>
        <b>${d.rank}위${d.prev ? ` <small>(지난주 ${d.prev}위)</small>` : d.isNew ? ' <small>NEW</small>' : ''}</b>
        ${ch ? `<p class="chg">${esc(ch)}</p>` : '<p class="same">지난주와 같은 순위</p>'}</div>`; };
    return `<details class="bf-dw-wk" open><summary>이번 주 순위 변동과 사유 <small>${esc(W.week)} · ${esc(W.date)}</small></summary>
      ${row('m3')}${row('m6')}
      <p class="bf-dw-wkwhy"><b>예측 사유</b> ${esc((T && T.reason) || W.reasons[it.id].m3.reason)}</p>
      <p class="bf-dw-wkn">주간 보정 ${w.adj > 0 ? '+' : ''}${w.adj}${w.adjPrev != null ? ` (지난주 ${w.adjPrev})` : ''}${w.news7 != null ? ` · 업계 뉴스 ${w.news7}건${w.newsPrev != null ? `(지난주 ${w.newsPrev})` : ''}` : ''}${w.supD7 != null ? ` · 식약처 신규 ${w.supD7}` : ''}</p>
      ${w.heads?.length ? `<ul class="bf-dw-src">${w.heads.map(x => safe(x.u) ? `<li><a href="${esc(safe(x.u))}" target="_blank" rel="noopener">${esc(x.t)}</a> <small>${esc(x.src)} ${esc(x.d)}</small></li>` : `<li>${esc(x.t)}</li>`).join('')}</ul>` : ''}
    </details>`;
  }
  function closeDrawer() {
    const dw = document.getElementById('bfDrawer');
    if (!dw || dw.hidden) return;
    dw.classList.remove('open');
    setTimeout(() => { dw.hidden = true; }, REDUCED ? 0 : 260);
  }

  /* ── 렌더 ── */
  function render(opts = {}) {
    const body = root.querySelector('.bf-body');
    const doIt = () => {
      if (opts.keepTop) syncTop(); else root.querySelector('.bf-head').innerHTML = renderTop();
      body.innerHTML = renderWeekly() + renderKpi() + renderLanes() + renderCombos() + renderChart() + renderGaps();
    };
    if (opts.flip) flip(body, doIt); else doIt();
    /* 바·숫자는 이전 값에서 새 값으로 */
    requestAnimationFrame(() => {
      body.querySelectorAll('.bf-bar > i[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
      body.querySelectorAll('.bf-sc[data-v]').forEach(el => {
        const id = el.closest('[data-id]').dataset.id;
        countUp(el, lastScore[id] ?? 0, +el.dataset.v);
        lastScore[id] = +el.dataset.v;
      });
    });
    bindChart();
  }

  /* ── 차트 상호작용: 크로스헤어·드래그 확대 ── */
  function bindChart() {
    const svg = root.querySelector('#bfSvg'); if (!svg) return;
    const hit = svg.querySelector('#bfHit'), cross = svg.querySelector('#bfCross'), brush = svg.querySelector('#bfBrush'), tip = root.querySelector('#bfTip');
    const [z0, z1] = S.zoom || [0, B.months.length - 1];
    const W = CH.W, pl = 34, pr = CH.pr;
    const toSvgX = e => { const r = svg.getBoundingClientRect(); return (e.clientX - r.left) * W / r.width; };
    const idxAt = sx => Math.max(z0, Math.min(z1, Math.round(z0 + (sx - pl) / ((W - pl - pr) / Math.max(1, z1 - z0)))));
    const xOf = k => pl + (k - z0) * (W - pl - pr) / Math.max(1, z1 - z0);
    let drag = null;
    const showTip = (e, k) => {
      cross.setAttribute('x1', xOf(k)); cross.setAttribute('x2', xOf(k));
      const ser = chartSeries().filter(it => !S.hidden.has(it.id)).sort((a, b) => b.curve[k] - a.curve[k]);
      const ev = B.calendar.filter(c => c.month === B.months[k]);
      tip.innerHTML = `<b>${B.months[k].replace('-', '년 ')}월</b>${ser.map(it => `<div><i style="background:${LANE_COLOR[it.lane]}"></i>${esc(it.name)}<span>${it.curve[k]}${S.compare && it.prev ? ` <em>(지난 ${it.prev[k]})</em>` : ''}</span></div>`).join('')}${ev.map(c => `<small>◆ ${esc(c.t)}</small>`).join('')}`;
      tip.hidden = false;
      const r = svg.getBoundingClientRect(), px = (xOf(k) / W) * r.width;
      tip.style.left = Math.min(r.width - 210, Math.max(0, px + 12)) + 'px';
    };
    hit.addEventListener('pointermove', e => {
      const sx = toSvgX(e), k = idxAt(sx);
      if (drag) {
        const a = Math.max(pl, Math.min(drag, sx)), b = Math.min(W - pr, Math.max(drag, sx));
        brush.setAttribute('x', a); brush.setAttribute('width', b - a);
      }
      showTip(e, k);
    });
    hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });
    hit.addEventListener('pointerdown', e => { drag = toSvgX(e); hit.setPointerCapture?.(e.pointerId); stopPlay(); });
    hit.addEventListener('pointerup', e => {
      if (drag == null) return;
      const a = idxAt(Math.min(drag, toSvgX(e))), b = idxAt(Math.max(drag, toSvgX(e)));
      drag = null; brush.setAttribute('width', 0);
      if (b - a >= 2) { S.zoom = [a, b]; render(); }
      else if (b === a) { S.month = B.months[Math.max(1, a)]; render({ flip: true }); }   /* 클릭 = 그 달로 이동 */
    });
    hit.addEventListener('dblclick', () => { S.zoom = null; render(); });
  }

  /* ── 자동 재생(왓이프 타임라인) ── */
  function stopPlay() { if (S.playing) { clearInterval(S.playing); S.playing = null; const b = root.querySelector('#bfPlay'); if (b) b.textContent = '▶'; } }
  function togglePlay() {
    if (S.playing) return stopPlay();
    let k = mi(S.month); if (k >= B.months.length - 1) k = 0;
    S.playing = setInterval(() => {
      k++;
      if (k > B.months.length - 1) return stopPlay();
      S.month = B.months[k]; render({ flip: true });
      const b = root.querySelector('#bfPlay'); if (b) b.textContent = S.playing ? '❚❚' : '▶';
    }, REDUCED ? 1400 : 900);
    root.querySelector('#bfPlay').textContent = '❚❚';
  }

  /* ── 이벤트 위임 ── */
  function bind() {
    root.addEventListener('click', e => {
      const t = e.target.closest('button, article.bf-card');
      if (!t || !root.contains(t)) return;
      if (t.dataset.preset) { stopPlay(); S.month = t.dataset.preset; S.zoom = null; render({ flip: true }); return; }
      if (t.dataset.lane) { const k = t.dataset.lane; S.lanes[k] = !S.lanes[k]; if (!Object.values(S.lanes).some(Boolean)) S.lanes[k] = true; render(); return; }
      if (t.dataset.stage) { const k = t.dataset.stage; S.stages[k] = !S.stages[k]; if (!Object.values(S.stages).some(Boolean)) S.stages[k] = true; render({ flip: true }); return; }
      if (t.dataset.expand) { const k = t.dataset.expand; S.expanded[k] = !S.expanded[k]; render({ flip: true }); return; }
      if (t.dataset.series) { const id = t.dataset.series; S.hidden.has(id) ? S.hidden.delete(id) : S.hidden.add(id); render(); return; }
      if (t.dataset.combo) { S.focus = S.focus === t.dataset.combo ? null : t.dataset.combo; render({ flip: true }); return; }
      if (t.dataset.open) { openDrawer(t.dataset.open); return; }
      if (t.dataset.weekly) { if (typeof window.openLetterArchive === 'function') window.openLetterArchive('weekly'); return; }
      if (t.id === 'bfPlay') { togglePlay(); return; }
      if (t.id === 'bfZoomReset') { S.zoom = null; render(); return; }
      if (t.id === 'bfDwClose') { closeDrawer(); return; }
      if (t.classList.contains('bf-card')) { S.focus = S.focus === t.dataset.id ? null : t.dataset.id; S.hidden.clear(); render({ flip: true }); }
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!document.getElementById('bfDrawer').hidden) closeDrawer();
      else if (S.focus && root.contains(document.activeElement)) { S.focus = null; render({ flip: true }); }
    });
    root.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('bf-card')) { e.preventDefault(); e.target.click(); }
    });
    root.addEventListener('input', e => {
      if (e.target.id === 'bfRange') {
        stopPlay();
        S.month = B.months[+e.target.value];
        render({ flip: true, keepTop: true });
      }
    });
    /* 화면 폭이 바뀌면 차트 viewBox를 다시 맞춘다 */
    let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (B && root.querySelector('.bf-chart')) render({ keepTop: true }); }, 200); });
    root.addEventListener('change', e => { if (e.target.id === 'bfCompare') { S.compare = e.target.checked; render(); } });
    document.getElementById('bfDrawer').addEventListener('click', e => {
      if (e.target.id === 'bfDrawer') closeDrawer();
      const b = e.target.closest('[data-open]'); if (b) openDrawer(b.dataset.open);
      if (e.target.closest('#bfDwClose')) closeDrawer();
    });
  }

  async function load() {
    root = document.getElementById('zBrief');
    if (!root) return;
    try {
      const [b, st] = await Promise.all([
        fetch(`data/briefing.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null),
        fetch(`data/stats.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
        fetch(`data/weekly/latest.json?t=${Date.now()}`, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null),
      ]).then(([b, st, w]) => { W = w && w.items ? w : null; return [b, st]; });
      if (!b || !Array.isArray(b.items)) throw new Error('briefing.json 없음');
      B = b; SUP = st?.sources?.supply?.data || null;
      applyWeekly();
      S.month = B.presets?.[0]?.month || B.months[3];
    } catch (e) {
      root.innerHTML = `<div class="z1-placeholder">브리핑을 불러오지 못했습니다 (${esc(e.message)})</div>`;
      return;
    }
    root.innerHTML = `<div class="bf"><div class="bf-head"></div><div class="bf-body"></div></div>`;
    bind();
    /* 화면에 들어올 때 처음 그린다 — 등장 모션이 보이게 */
    const first = () => { root.querySelector('.bf').classList.add('bf-in'); render(); };
    if (REDUCED || !('IntersectionObserver' in window)) return first();
    const io = new IntersectionObserver(ents => { if (ents.some(x => x.isIntersecting)) { io.disconnect(); first(); } }, { threshold: 0.08 });
    io.observe(root);
  }

  /* 테스트용 노출(브라우저 동작에는 영향 없음) */
  if (typeof window !== 'undefined') window.__briefing = { stageAt: (it, i) => stageAt(it, i), _set: b => { B = b; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})();
