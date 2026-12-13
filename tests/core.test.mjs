/* 핵심 규칙 회귀 테스트 — node --test tests/
   ① 프록시: 화면(Origin)·https·경로 제한, data.go.kr Encoding 키 해제
   ② app.js: KST 날짜, URL/HTML 이스케이프, RSS 파서 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/* api/proxy.js는 package.json 없이 ESM 문법이라 .mjs 사본으로 불러온다 */
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cosme-')), 'proxy.mjs');
fs.copyFileSync(path.join(root, 'api/proxy.js'), tmp);
const { default: handler } = await import(pathToFileURL(tmp).href);

function mockRes() {
  const r = { code: 200, headers: {}, body: undefined };
  r.status = c => (r.code = c, r);
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.json = b => (r.body = b, r);
  r.send = b => (r.body = b, r);
  r.end = () => r;
  return r;
}
async function call(url, { origin = '', env = {} } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  let fetched = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => { fetched = { url: String(u), headers: o.headers };
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } }); };
  try {
    const res = mockRes();
    await handler({ method: 'GET', headers: origin ? { origin } : {}, query: url ? { url } : {} }, res);
    return { res, fetched };
  } finally { globalThis.fetch = realFetch; process.env = saved; }
}

test('proxy: 허용되지 않은 화면(Origin)은 403', async () => {
  const { res, fetched } = await call('https://api.open-meteo.com/v1/forecast', { origin: 'https://evil.example' });
  assert.equal(res.code, 403); assert.equal(fetched, null);
});
test('proxy: 자사 화면은 Origin을 그대로 돌려준다(* 아님)', async () => {
  const o = 'https://duckjin87-web.github.io';
  const { res } = await call('https://api.open-meteo.com/v1/forecast', { origin: o });
  assert.equal(res.code, 200); assert.equal(res.headers['Access-Control-Allow-Origin'], o);
});
test('proxy: 허용목록 밖 호스트는 403', async () => {
  const { res } = await call('https://example.com/');
  assert.equal(res.code, 403);
});
test('proxy: http는 https로 올려 호출', async () => {
  const { fetched } = await call('http://api.open-meteo.com/v1/forecast?x=1');
  assert.ok(fetched.url.startsWith('https://'));
});
test('proxy: 키 호스트는 허용 경로 밖 호출 차단', async () => {
  const { res, fetched } = await call('https://generativelanguage.googleapis.com/v1beta/tunedModels?key=__BK__', { env: { GEMINI_KEY: 'AIzaX' } });
  assert.equal(res.code, 403); assert.equal(fetched, null);
});
test('proxy: Gemini 키는 URL이 아닌 헤더로', async () => {
  const { fetched } = await call('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?key=__BK__', { env: { GEMINI_KEY: 'AIzaX' } });
  assert.ok(!fetched.url.includes('AIzaX')); assert.equal(fetched.headers['x-goog-api-key'], 'AIzaX');
});
test('proxy: data.go.kr Encoding 키(%2B)를 이중 인코딩하지 않는다', async () => {
  const { fetched } = await call('https://apis.data.go.kr/x/y?serviceKey=__BK__', { env: { DATAGO_KEY: 'ab%2Bc%3D%3D', PUBLIC_KEY: '' } });
  assert.ok(fetched.url.includes('serviceKey=ab%2Bc%3D%3D'), fetched.url);
});
test('proxy: KOSIS 키 치환', async () => {
  const { fetched } = await call('https://kosis.kr/openapi/statisticsData.do?apiKey=__BK__', { env: { KOSIS_KEY: 'K1' } });
  assert.ok(fetched.url.includes('apiKey=K1'));
});

/* ── app.js 순수 함수 ── */
const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, style: {},
  addEventListener() {}, querySelectorAll: () => [], appendChild() {} });
const sb = {
  console: { ...console, log() {}, warn() {}, info() {} }, setTimeout, clearTimeout, AbortController, URL, URLSearchParams,
  document: { getElementById: el, querySelectorAll: () => [], addEventListener() {}, createElement: el },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  navigator: {}, fetch: async () => { throw new Error('offline'); },
};
sb.window = sb;
sb.addEventListener = () => {};
sb.location = { href: 'http://localhost/' };
vm.createContext(sb);
vm.runInContext(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), sb, { filename: 'app.js' });

test('kstDate: UTC 23:30은 KST 다음 날', () => {
  assert.equal(sb.kstDate(Date.parse('2026-12-12T23:30:00Z')), '2026-12-13');
  assert.equal(sb.kstDate(Date.parse('2026-12-12T14:59:00Z')), '2026-12-12');
});
test('safeUrl: http(s)만 통과', () => {
  assert.equal(sb.safeUrl('javascript:alert(1)'), '');
  assert.equal(sb.safeUrl('https://a.b/c'), 'https://a.b/c');
});
test('escHtml/escJs: 따옴표·태그 이스케이프', () => {
  assert.equal(sb.escHtml(`<a href='x'>"`), '&lt;a href=&#39;x&#39;&gt;&quot;');
  assert.ok(!/['"<>]/.test(sb.escJs(`');</script>"`)));
});
test('parseFeedItems: CDATA·엔티티·Atom·위험 링크', () => {
  const rss = `<rss><item><title><![CDATA[A &amp; B]]></title><link>javascript:x</link></item>
    <entry><title>C</title><link href="https://x.y/1"/></entry></rss>`;
  const items = sb.parseFeedItems(rss);
  assert.equal(items[0].title, 'A & B'); assert.equal(items[0].link, '');
  assert.equal(items[1].link, 'https://x.y/1');
});
