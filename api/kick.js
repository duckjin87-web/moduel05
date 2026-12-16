/* ════════════════════════════════════════════════════════════
   정시 수집 킥 — Vercel Cron → GitHub Actions workflow_dispatch
   ─────────────────────────────────────────────────────────────
   GitHub의 schedule 이벤트는 수 시간씩 늦게 도는 일이 잦다(최근 한 달 2~20시간 지연).
   Vercel Cron이 정해진 시각에 이 함수를 부르면, 수집 워크플로를 즉시 실행시킨다.
   레터는 하루 1통만 나가므로(index.json sentAt) GitHub 예약 실행은 지각 시 백업으로 남겨 둔다.
   ?wf=weekly → 주간 브리핑 워크플로(금 06시대 KST 데이터 생성). 허용 목록 밖의 이름은 받지 않는다.

   Vercel 환경변수:
     CRON_SECRET        — 임의의 긴 문자열. Vercel이 크론 호출에 'Authorization: Bearer <값>'을 붙인다
     GH_DISPATCH_TOKEN  — GitHub fine-grained 토큰(이 저장소만 · Actions: Read and write)
     GH_REPO            — (선택) 기본 duckjin87-web/moduel05
════════════════════════════════════════════════════════════ */
const WORKFLOWS = { daily: 'collect-trends.yml', weekly: 'weekly-briefing.yml' };

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers?.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const token = process.env.GH_DISPATCH_TOKEN;
  if (!token) return res.status(500).json({ error: 'GH_DISPATCH_TOKEN 미등록' });
  const repo = process.env.GH_REPO || 'duckjin87-web/moduel05';
  const key = req.query?.wf || new URL(req.url || '/', 'http://x').searchParams.get('wf') || 'daily';
  const wf = Object.hasOwn(WORKFLOWS, key) ? WORKFLOWS[key] : null;
  if (!wf) return res.status(400).json({ error: 'unknown workflow' });
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${wf}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'cosmedb-cron',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (r.status === 204) return res.status(200).json({ ok: true, workflow: wf, dispatched: new Date().toISOString() });
  return res.status(502).json({ ok: false, status: r.status, body: (await r.text()).slice(0, 300) });
}
