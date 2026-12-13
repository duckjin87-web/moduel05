#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   데일리 레터 발송 — Gmail SMTP(앱 비밀번호)
   ─────────────────────────────────────────────────────────────
   GitHub Secrets: GMAIL_USER(보내는 Gmail) · GMAIL_APP_PASSWORD(16자리 앱 비밀번호)
                   LETTER_TO(받는 주소, 쉼표로 여러 명)
   하루 1통: data/letters/index.json의 오늘 항목에 sentAt이 있으면 보내지 않는다.
   (Vercel 크론 실행 + GitHub 예약 실행이 같은 날 두 번 돌아도 메일은 한 번)
   FORCE_LETTER=1 이면 이미 보냈어도 다시 보낸다(수동 재발송).
   nodemailer는 워크플로에서만 설치한다(사이트 배포물에는 포함되지 않음).
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const dir = path.join(root, 'data/letters');
const idxPath = path.join(dir, 'index.json');
const { GMAIL_USER, GMAIL_APP_PASSWORD, LETTER_TO, FORCE_LETTER } = process.env;

const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
const entry = idx.find(x => x.date === today);
if (!entry) { console.log('오늘 레터가 없습니다 — build-letter.mjs를 먼저 실행'); process.exit(0); }
if (entry.sentAt && FORCE_LETTER !== '1') { console.log(`오늘 레터는 이미 발송됨(${entry.sentAt}) — 생략`); process.exit(0); }
if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !LETTER_TO) {
  console.log('발송 생략 — GMAIL_USER / GMAIL_APP_PASSWORD / LETTER_TO Secret 중 미등록 항목 있음 (레터는 보관함에 저장됨)');
  process.exit(0);
}

const { default: nodemailer } = await import('nodemailer');
const transport = nodemailer.createTransport({
  host: 'smtp.gmail.com', port: 465, secure: true,
  /* 앱 비밀번호는 4자리씩 띄어 표시되므로 붙여넣은 공백을 제거 */
  auth: { user: GMAIL_USER.trim(), pass: GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
});
const to = LETTER_TO.split(',').map(s => s.trim()).filter(Boolean);
try {
  const info = await transport.sendMail({
    from: { name: 'CosmeDB 트렌드 레터', address: GMAIL_USER.trim() },
    to,
    subject: entry.subject,
    text: fs.readFileSync(path.join(dir, `${today}.txt`), 'utf8'),
    html: fs.readFileSync(path.join(dir, `${today}.html`), 'utf8'),
  });
  entry.sentAt = new Date().toISOString();
  entry.recipients = to.length;           /* 주소는 저장하지 않는다(공개 저장소) */
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(`발송 완료 → ${to.length}명 (${info.messageId})`);
} catch (e) {
  /* 535 = 앱 비밀번호/2단계 인증 문제 — 수집 커밋은 계속 진행되도록 실패만 기록 */
  entry.sendError = String(e.responseCode || e.code || e.message).slice(0, 120);
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(`발송 실패: ${e.message}`);
  console.log(e.responseCode === 535 ? ' → Gmail 2단계 인증 + 앱 비밀번호(16자리)인지 확인' : '');
  process.exitCode = 0;
}
