'use strict';
// index.html ↔ app.js ↔ calc.js 연결 정합성(브라우저 없이 정적 확인)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../calc.js');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
const fields = [...app.match(/var FIELDS = \[([\s\S]*?)\];/)[1].matchAll(/'([a-z]+)'/g)].map(x => x[1]);
const exSrc = app.match(/var EXAMPLE = (\{[\s\S]*?\});/)[1];
const EXAMPLE = Function('"use strict";return ' + exSrc)(); // 테스트에서만 사용(앱 코드에는 eval 없음)

function htmlValue(id) {
  const inp = html.match(new RegExp(`<input id="${id}"[^>]*value="([^"]*)"`));
  if (inp) return inp[1];
  const sel = html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`));
  if (sel) return (sel[1].match(/<option value="([^"]*)" selected>/) || [])[1];
  return undefined;
}

test('app.js FIELDS 가 모두 index.html 입력칸으로 있다', () => {
  assert.equal(fields.length, 17);
  for (const f of fields) assert.ok(ids.has(f), `index.html 에 #${f} 없음`);
});

test('app.js 가 쓰는 getElementById 대상이 index.html 에 있다', () => {
  const used = [...app.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map(m => m[1]);
  const rendered = [...app.matchAll(/render\('([a-z0-9-]+)'/g)].map(m => m[1]);
  assert.ok(used.length > 10);
  for (const id of used.concat(rendered)) assert.ok(ids.has(id), `index.html 에 #${id} 없음`);
});

test('예시 값(EXAMPLE) = index.html 초기값, select 값은 calc.js 상수', () => {
  assert.deepEqual(Object.keys(EXAMPLE).sort(), [...fields].sort());
  for (const f of fields) assert.equal(htmlValue(f), EXAMPLE[f], f);
  const opts = id => [...html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`))[1].matchAll(/value="([a-z0-9]+)"/g)].map(m => m[1]);
  assert.deepEqual(opts('tx'), C.TAX_TYPES);
  assert.deepEqual(opts('fb'), C.FEE_BASES);
  assert.deepEqual(opts('fv'), ['add', 'incl']);
});

test('화면 기본값(예시)으로 계산하면 오류 없이 실수령 이익·역산이 나온다', () => {
  const v = f => C.normalizeNumInput(EXAMPLE[f]);
  const r = C.calc({
    price: v('pr'), discount: v('ds'), food: v('fd'), pack: v('pk'), commissionPct: v('cm'), feeBase: EXAMPLE.fb, paymentPct: v('pf'),
    delivery: v('dl'), adMonthly: v('ad'), ordersMonthly: v('od'), feeVat: EXAMPLE.fv !== 'incl', taxType: EXAMPLE.tx,
    valueAddedPct: v('va'), cardCreditPct: v('cc'), shopCardPct: v('sc'), targetPct: v('tg'), roundStep: EXAMPLE.rnd
  });
  assert.equal(Math.round(r.order.profit), 5219);
  assert.equal(r.breakEven.price, 18400);
  assert.equal(r.target.price, 24000);
  assert.equal(Math.round(r.shop.profit), 11364);
});

test('요율 칸은 (예시) 표기, 특정 배달앱 이름을 요율과 함께 쓰지 않음', () => {
  for (const id of ['cm', 'pf', 'dl', 'ad', 'va', 'sc']) {
    const lab = html.match(new RegExp(`<span>([^<]*)</span><input id="${id}"`));
    assert.ok(lab && /예시/.test(lab[1]), `#${id} 라벨에 예시 표기 없음`);
  }
  assert.ok(!/배민|배달의민족|쿠팡이츠|요기요|땡겨요/.test(html + app), '화면·코드에 특정 플랫폼 이름 없음(요율 단정 방지)');
});

test('모바일 입력: 숫자 칸은 type=text + inputmode + enterkeyhint, type=number 없음', () => {
  assert.ok(!/type="number"/.test(html));
  const nums = [...html.matchAll(/<input [^>]*data-num="([a-z]+)"[^>]*>/g)];
  assert.equal(nums.length, 13);
  for (const [tag] of nums) {
    assert.match(tag, /type="text"/);
    assert.match(tag, /inputmode="(decimal|numeric)"/);
    assert.match(tag, /enterkeyhint="(next|done)"/);
  }
  assert.match(html, /id="tg"[^>]*enterkeyhint="done"/);
  assert.match(html, /id="ad"[^>]*value="300,000"/);
  assert.match(app, /hasAttribute\('data-num'\) \? C\.normalizeNumInput/);
  assert.match(app, /addEventListener\('keydown', onEnter\)/);
  assert.match(app, /e\.isComposing/); // 한글 조합 중 Enter 는 건드리지 않음
  assert.match(app, /addEventListener\('focusout', onBlurNum\)/);
  assert.match(app, /\$\('va'\)\.disabled = !simplified/); // 간이과세일 때만 부가가치율 칸
});

test('한 줄 복사 카드: 결과 아래 카드·버튼, 클립보드 + 폴백 + 복사됨 표시', () => {
  assert.ok(ids.has('cc-main') && ids.has('line-main') && ids.has('copy-main'));
  assert.match(html, /id="out-main"[^>]*><\/div>\s*<div class="copy-card" id="cc-main">/);
  assert.match(app, /navigator\.clipboard\.writeText\(text\)\.then\(function \(\) \{ finish\(true\); \}, fallbackOnce\)/);
  assert.match(app, /setTimeout\(fallbackOnce, 1500\)/);
  assert.match(app, /document\.execCommand\('copy'\)/);
  assert.match(app, /'복사됨'/);
  assert.match(app, /selectText\(\$\('line-main'\)\)/);
  assert.match(app, /C\.oneLine\(res\)/);
});

test('관련 도구: 허브 위젯 칸(5호) + 위젯 데이터에 4·5호 포함', () => {
  const sec = html.match(/<section class="related" id="related-tools"[\s\S]*?<\/section>/)[0];
  assert.match(sec, /data-related-tools data-current="delivery-margin-calc"/);
  assert.ok(!/href=/.test(sec));
  assert.match(html, /<script src="related-tools\.js" defer><\/script>/);
  const W = require('../related-tools.js');
  const me = W.DATA.tools.find(t => t.id === 'delivery-margin-calc');
  assert.ok(me && me.no === 5 && (me.status === 'predeploy' ? me.url === null : me.status === 'live' && /^https:\/\//.test(me.url)));
  const four = W.DATA.tools.find(t => t.id === 'food-cost-calc');
  assert.ok(four && four.no === 4 && four.related.includes('delivery-margin-calc'));
  const items = W.buildItems('delivery-margin-calc', { lang: 'ko' }).filter(i => !i.hub); // 0006: 허브 주소가 정해지면 끝에 붙는 허브 줄 제외
  const liveHref = id => { const t = W.DATA.tools.find(x => x.id === id); return t.status === 'live' ? t.url : null; }; // 배포 전이면 null
  assert.deepEqual(items.map(i => i.id), ['food-cost-calc', 'segeumsem', 'import-margin-calc', 'label-quote-tools']);
  assert.equal(items.find(i => i.id === 'food-cost-calc').href, liveHref('food-cost-calc')); // 배포 전: 링크 없음
  assert.match(items.find(i => i.id === 'segeumsem').href, /^https:\/\//);
});

test('스크립트 순서: calc → app → related-tools(defer)', () => {
  const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(srcs, ['calc.js', 'app.js', 'print-report.js', 'related-tools.js']); // 0007: 보고서 모듈은 app.js 다음
});

test('문구: 예시 표기·참고용·보장 표현 금지', () => {
  assert.match(html, /<strong>예시<\/strong>/);
  assert.match(html, /참고용/);
  assert.match(html, /실제 요율이 아닙니다/);
  const text = html + app;
  assert.ok(!/무조건|100% 정확|확실한 수익|수익 보장|최저 수수료|대박/.test(text));
  assert.match(html, /이익을 보장하지 않습니다/);
});
