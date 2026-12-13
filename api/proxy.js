/* ════════════════════════════════════════════════════════════
   CosmeDB API 프록시 (Vercel 서버리스 함수)
   ─────────────────────────────────────────────
   목적: API 키를 브라우저가 아닌 서버 환경변수에 보관 → 사용자는 키 입력 없이 사용.
   동작: 클라이언트가 ?url=<대상 URL>로 호출하면,
     ① 호스트 허용목록 검증(오픈 프록시 방지)
     ② URL 안의 __BK__ 센티널을 호스트별 환경변수 키로 치환
     ③ 네이버는 헤더 키 주입, 나머지는 쿼리/경로 키 치환
     ④ 대상 API를 대신 호출해 본문을 그대로 반환(CORS 허용)

   Vercel 프로젝트 → Settings → Environment Variables 등록:
     NAVER_CLIENT_ID / NAVER_CLIENT_SECRET   (네이버 뉴스·블로그·쇼핑·DataLab)
     DATAGO_KEY                              (data.go.kr — 기상청·에어코리아·식약처)
       ※ 과거 이름 PUBLIC_KEY도 계속 인식한다. 다만 Vercel은 `PUBLIC_`으로 시작하는
         이름을 '공개 프레임워크 접두사'로 취급해 secret 지정을 거부하므로,
         Vercel에는 DATAGO_KEY로 등록할 것.
     ECOS_KEY                                (한국은행)
     GEMINI_KEY                              (Google AI Studio)
     YOUTUBE_KEY                             (YouTube Data API v3)
     KIPRIS_KEY                              (KIPRIS Plus — 선택)
   미등록 키의 호스트 호출은 502 + 사유를 반환한다(진단 가능).
════════════════════════════════════════════════════════════ */

/* 환경변수 이름 후보 — 앞에 오는 것부터 채택한다.
   data.go.kr 키는 원래 PUBLIC_KEY였으나, Vercel이 `PUBLIC_` 접두사를 공개 변수로
   취급해 secret으로 저장할 수 없다. DATAGO_KEY를 정식 이름으로 두되 기존 배포가
   깨지지 않도록 PUBLIC_KEY도 계속 읽는다. */
const ENV_ALIASES = {
  DATAGO_KEY: ['DATAGO_KEY', 'PUBLIC_KEY'],
};
const safeDecode = v => { try { return decodeURIComponent(v); } catch { return v; } };
const readEnv = name => {
  for (const n of (ENV_ALIASES[name] || [name])) {
    /* 앞뒤 공백·줄바꿈 제거 — 대시보드에 붙여넣을 때 섞인 공백이 '키 무효'의 흔한 원인이다 */
    const v = String(process.env[n] || '').trim();
    /* data.go.kr은 'Encoding 키'(%2B 등)도 준다 — 아래에서 한 번 인코딩하므로 여기서 풀어 둔다 */
    if (v) return /%[0-9A-F]{2}/i.test(v) ? safeDecode(v) : v;
  }
  return '';
};

/* 호스트 → 치환 키 매핑. 값이 null이면 키 불필요(통과만). paths가 있으면 그 경로로만 호출 허용 —
   키가 붙는 호스트는 우리가 쓰는 API 경로 밖(다른 유료 모델·서비스)으로 키가 쓰이지 않게 막는다 */
const HOST_RULES = {
  'openapi.naver.com':                  { env: null, naverHeaders: true, paths: ['/v1/search/', '/v1/datalab/'] },
  'apis.data.go.kr':                    { env: 'DATAGO_KEY' },
  'ecos.bok.or.kr':                     { env: 'ECOS_KEY', paths: ['/api/'] },
  'kosis.kr':                           { env: 'KOSIS_KEY', paths: ['/openapi/'] },
  'generativelanguage.googleapis.com':  { env: 'GEMINI_KEY', headerKey: 'x-goog-api-key', paths: ['/v1beta/models', '/v1/models'] },
  'www.googleapis.com':                 { env: 'YOUTUBE_KEY', paths: ['/youtube/v3/'] },
  /* 성분 레이더 — 논문 수(PubMed)·해외 관심도(Wikipedia 조회수), 키 불필요 */
  'eutils.ncbi.nlm.nih.gov':            { env: null },
  'wikimedia.org':                      { env: null },
  'plus.kipris.or.kr':                  { env: 'KIPRIS_KEY' },
  'kipo-api.kipi.or.kr':                { env: 'KIPRIS_KEY' },
  'api.open-meteo.com':                 { env: null },
  'archive-api.open-meteo.com':         { env: null },
  /* 뷰티 전문지 RSS — 키가 필요 없는 공개 피드. 허용목록에 없으면 백엔드 모드에서도
     403을 맞고 외부 CORS 프록시로 폴백해, 내부망처럼 프록시가 막힌 환경에서 문화
     신호(기사 수집)가 통째로 비게 된다. */
  'www.cosinkorea.com':                 { env: null },
  'www.jangup.com':                     { env: null },
  'www.cosmorning.com':                 { env: null },
  'www.beautynury.com':                 { env: null },
  'www.thebk.co.kr':                    { env: null },
  'www.cmn.co.kr':                      { env: null },
  'www.kbanker.co.kr':                  { env: null },
  /* 공개 뉴스 RSS — 박람회 일정 갱신·트렌드 리포트 감지에 쓴다(키 불필요) */
  'news.google.com':                    { env: null },
};

/* 이 프록시를 부를 수 있는 화면 — 자사 배포(Vercel 본·미리보기, GitHub Pages)와 로컬 개발만.
   그 밖의 사이트에서 회사 키로 API를 쓰는 것을 막는다. 추가 주소는 ALLOWED_ORIGINS(쉼표 구분)로.
   shortcut: Origin 헤더가 없는 호출(같은 사이트 GET·서버)은 통과 — curl 직접 호출까지 막으려면 Vercel Authentication 사용 */
const ORIGIN_RE = /^https:\/\/(trend-analysis[a-z0-9-]*\.vercel\.app|duckjin87-web\.github\.io)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const originAllowed = o => !o || ORIGIN_RE.test(o)
  || String(process.env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean).includes(o);

export default async function handler(req, res) {
  const origin = req.headers?.origin || '';
  if (!originAllowed(origin)) return res.status(403).json({ error: `허용되지 않은 화면에서의 호출: ${origin}` });
  if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  /* 헬스체크 — 어떤 키가 서버에 등록돼 있는지(값은 절대 노출하지 않음).
     "미등록"만 알려주면 원인을 추측해야 하므로, 어떤 이름을 찾았고 그중 무엇이
     잡혔는지, 그리고 이 배포가 어느 커밋인지까지 함께 돌려준다.
     · names  : 이 키로 인정하는 환경변수 이름들
     · found  : 실제로 값이 있던 이름(없으면 null)
     · deploy : 배포 커밋·환경 — 환경변수를 추가하고 재배포하지 않은 경우를 구분한다 */
  if (!req.query.url) {
    const probe = (label, names) => {
      const found = names.find(n => process.env[n]) || null;
      return { label, names, found, ok: !!found };
    };
    const checked = {
      naver:   (() => {
        const id = !!process.env.NAVER_CLIENT_ID, sec = !!process.env.NAVER_CLIENT_SECRET;
        return { label: '네이버', names: ['NAVER_CLIENT_ID', 'NAVER_CLIENT_SECRET'],
                 found: id && sec ? 'NAVER_CLIENT_ID+SECRET' : null, ok: id && sec,
                 note: id && !sec ? 'SECRET 누락' : (!id && sec ? 'ID 누락' : '') };
      })(),
      public:  probe('공공데이터', ENV_ALIASES.DATAGO_KEY),
      ecos:    probe('ECOS', ['ECOS_KEY']),
      gemini:  Object.assign(probe('Gemini', ['GEMINI_KEY']), { format: (() => { const k = readEnv('GEMINI_KEY'); return !k ? null : k.startsWith('AIza') ? 'AIza' : k.startsWith('AQ.') ? 'AQ.' : 'other'; })() }),
      youtube: probe('YouTube', ['YOUTUBE_KEY']),
      kipris:  probe('KIPRIS', ['KIPRIS_KEY']),
      kosis:   probe('KOSIS', ['KOSIS_KEY']),
    };
    /* 이름은 맞는데 값이 공백뿐인 경우도 잡아낸다 */
    const blank = Object.keys(process.env)
      .filter(k => /_KEY$|_SECRET$|_ID$|^RETAIL_FEEDS$/.test(k) && String(process.env[k]).trim() === '');
    return res.status(200).json({
      ok: true,
      service: 'cosmedb-proxy',
      deploy: {
        commit: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || 'unknown',
        env: process.env.VERCEL_ENV || 'unknown',
        supportsDatago: true,          /* 이 값이 없으면 구버전 배포 */
      },
      keys: Object.fromEntries(Object.entries(checked).map(([k, v]) => [k, v.ok])),
      checked,
      blankValues: blank,
    });
  }

  let target;
  try { target = new URL(String(req.query.url)); }
  catch { return res.status(400).json({ error: '잘못된 url 파라미터' }); }

  const rule = HOST_RULES[target.hostname];
  if (!rule) return res.status(403).json({ error: `허용되지 않은 호스트: ${target.hostname}` });
  /* 키가 평문으로 나가지 않게 http는 https로 올린다(허용 호스트는 모두 https 지원) */
  if (target.protocol === 'http:') target.protocol = 'https:';
  if (target.protocol !== 'https:') return res.status(400).json({ error: 'https 주소만 허용' });
  if (rule.paths && !rule.paths.some(p => target.pathname.startsWith(p))) {
    return res.status(403).json({ error: `허용되지 않은 경로: ${target.hostname}${target.pathname}` });
  }

  /* 센티널 → 실키 치환 (쿼리·경로 모두 — ECOS는 키가 경로 세그먼트) */
  const headers = {};
  /* Gemini는 키를 URL이 아니라 x-goog-api-key 헤더로 보낸다(공식 권장 방식).
     AI Studio의 새 'AQ.' 형식 키는 ?key= 방식에서 401이 나는 사례가 보고돼 있다. */
  if (rule.headerKey && target.searchParams.get('key') === '__BK__') {
    const key = readEnv(rule.env);
    if (!key) return res.status(502).json({ error: `서버에 ${rule.env} 키가 등록되지 않았습니다 — Vercel 환경변수를 확인하세요` });
    target.searchParams.delete('key');
    headers[rule.headerKey] = key;
  }
  let urlStr = target.toString();
  if (urlStr.includes('__BK__')) {
    const key = rule.env ? readEnv(rule.env) : null;
    if (!key) return res.status(502).json({ error: `서버에 ${(ENV_ALIASES[rule.env] || [rule.env]).join(' 또는 ')} 키가 등록되지 않았습니다 — Vercel 환경변수를 확인하세요` });
    urlStr = urlStr.replace(/__BK__/g, encodeURIComponent(key));
  }

  if (rule.naverHeaders) {
    if (!process.env.NAVER_CLIENT_ID || !process.env.NAVER_CLIENT_SECRET) {
      return res.status(502).json({ error: '서버에 NAVER_CLIENT_ID/SECRET이 등록되지 않았습니다' });
    }
    headers['X-Naver-Client-Id'] = process.env.NAVER_CLIENT_ID;
    headers['X-Naver-Client-Secret'] = process.env.NAVER_CLIENT_SECRET;
  }
  if (req.method === 'POST') headers['Content-Type'] = req.headers['content-type'] || 'application/json';

  try {
    const ctrl = new AbortController();
    /* 상류 대기 85초 — 신호 17블록짜리 예측 프롬프트는 추론 모델에서 20초를 넘기기 쉽다.
       20초에 끊으면 504가 나고 클라이언트는 샘플로 떨어졌다. 클라이언트 예측 타임아웃(90초)보다
       짧게 잡아, 클라이언트가 먼저 끊지 않고 이 함수가 원인 있는 오류를 돌려주게 한다. */
    const tid = setTimeout(() => ctrl.abort(), 85000);
    const upstream = await fetch(urlStr, {
      method: req.method,
      headers,
      ...(req.method === 'POST' ? { body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body) } : {}),
      signal: ctrl.signal,
    });
    clearTimeout(tid);
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/plain; charset=utf-8');
    return res.send(text);
  } catch (e) {
    return res.status(504).json({ error: `대상 API 호출 실패: ${e.name === 'AbortError' ? '타임아웃(85초)' : e.message}` });
  }
}
