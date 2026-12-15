#!/usr/bin/env node
/* ════════════════════════════════════════════════════════════
   주간 브리핑 발송 — 데일리 레터와 같은 Gmail Secret을 쓴다
   GitHub Secrets: GMAIL_USER · GMAIL_APP_PASSWORD · LETTER_TO (WEEKLY_TO가 있으면 그 주소로)
   한 주 1통: data/weekly/index.json의 같은 주(week) 항목에 sentAt이 있으면 보내지 않는다.
   FORCE_WEEKLY=1 이면 다시 보낸다.
════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(root, 'data/weekly');
const idxPath = path.join(dir, 'index.json');
const { GMAIL_USER, GMAIL_APP_PASSWORD, LETTER_TO, WEEKLY_TO, FORCE_WEEKLY } = process.env;
const today = process.env.WEEKLY_DATE || new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

let idx = [];
try { idx = JSON.parse(fs.readFileSync(idxPath, 'utf8')); } catch {}
const entry = idx.find(x => x.date === today);
if (!entry) { console.log('오늘 주간 브리핑이 없습니다 — build-weekly.mjs를 먼저 실행'); process.exit(0); }
const sameWeekSent = idx.find(x => x.week === entry.week && x.sentAt);
if (sameWeekSent && FORCE_WEEKLY !== '1') { console.log(`${entry.week} 주간 브리핑은 이미 발송됨(${sameWeekSent.sentAt}) — 생략`); process.exit(0); }
const toRaw = WEEKLY_TO || LETTER_TO;
if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !toRaw) {
  console.log('발송 생략 — GMAIL_USER / GMAIL_APP_PASSWORD / LETTER_TO Secret 중 미등록 항목 있음 (브리핑은 보관함에 저장됨)');
  process.exit(0);
}

const { default: nodemailer } = await import('nodemailer');
const transport = nodemailer.createTransport({
  host: 'smtp.gmail.com', port: 465, secure: true,
  auth: { user: GMAIL_USER.trim(), pass: GMAIL_APP_PASSWORD.replace(/\s+/g, '') },
});
const to = toRaw.split(',').map(s => s.trim()).filter(Boolean);
try {
  const info = await transport.sendMail({
    from: { name: 'CosmeDB 주간 브리핑', address: GMAIL_USER.trim() },
    to,
    subject: entry.subject,
    text: fs.readFileSync(path.join(dir, `${today}.txt`), 'utf8'),
    html: fs.readFileSync(path.join(dir, `${today}.mail.html`), 'utf8'),
  });
  entry.sentAt = new Date().toISOString();
  entry.recipients = to.length;           /* 주소는 저장하지 않는다(공개 저장소) */
  delete entry.sendError;
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(`발송 완료 → ${to.length}명 (${info.messageId})`);
} catch (e) {
  entry.sendError = String(e.responseCode || e.code || e.message).slice(0, 120);
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(`발송 실패: ${e.message}`);
  process.exitCode = 0;
}
