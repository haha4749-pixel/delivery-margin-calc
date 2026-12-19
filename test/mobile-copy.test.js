'use strict';
// 0007: 모바일 숫자 입력 점검과 한 줄 복사 요약의 실무 보강
//  - index.html 숫자 칸: type=text + inputmode(정수 numeric, 원·소수 decimal) + autocomplete off + enterkeyhint
//  - 정산서·앱 화면에서 붙여 넣는 값(₩·￦·원·%·전각·만 단위)을 그대로 받음
//  - 한 줄 요약 끝 '조건:' — 수수료율·기준·수수료 부가세·가게 부담 할인·배달비·건당 광고비
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../calc.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? m[1] : null; };
const BASE = {
  price: '25,000', discount: '2,000', food: '8,500', pack: '700',
  commissionPct: '10', feeBase: 'net', paymentPct: '3', delivery: '3,000', adMonthly: '30만', ordersMonthly: '600', feeVat: true,
  taxType: 'general', valueAddedPct: '15', cardCreditPct: '0', shopCardPct: '1.5', targetPct: '20', roundStep: '100'
};

test('0007 숫자 칸: type=text·inputmode(정수 numeric, 원·소수 decimal)·autocomplete off·enterkeyhint, type=number 없음', () => {
  const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map(m => m[0]);
  const nums = inputs.filter(t => attr(t, 'data-num'));
  assert.ok(nums.length >= 13, `숫자 칸 ${nums.length}개`);
  for (const t of nums) {
    assert.equal(attr(t, 'type'), 'text', t);
    assert.equal(attr(t, 'inputmode'), attr(t, 'data-num') === 'int' ? 'numeric' : 'decimal', t);
    assert.equal(attr(t, 'autocomplete'), 'off', t);
    assert.ok(['next', 'done'].includes(attr(t, 'enterkeyhint')), t);
  }
  assert.ok(!inputs.some(t => attr(t, 'type') === 'number'));
  assert.equal(attr(nums.find(t => attr(t, 'id') === 'od'), 'inputmode'), 'numeric', '월 주문 수는 정수 키패드');
});

test('0007 붙여 넣은 값(₩·￦·원·%·전각·만 단위)으로도 같은 결과', () => {
  const typed = { ...BASE, price: '￦25,000원', discount: '２，０００', commissionPct: '10%', adMonthly: '₩300,000', delivery: '3천' };
  assert.deepEqual(C.calc(typed).order, C.calc(BASE).order);
});

test('0007 oneLine 조건 꼬리: 수수료율·기준·부가세·가게 부담 할인·배달비·건당 광고비', () => {
  const r = C.calc(BASE);
  const line = C.oneLine(r);
  assert.ok(line.endsWith(' · 조건: 중개 10%(할인 후 금액 기준)·결제 3%·수수료 부가세 10% 별도·가게 부담 할인 2,000원·가게 부담 배달비 3,000원·광고 건당 500원(월 300,000원 ÷ 600건)'), line);
  assert.ok(line.startsWith('배달 1건(입력값 기준): 결제 23,000원 → '), '앞부분(0001 형식)은 그대로');
  assert.ok(!line.includes('\n'));
  const lean = C.oneLine(C.calc({ ...BASE, discount: '0', delivery: '0', adMonthly: '0', feeVat: false, feeBase: 'gross', paymentPct: '0' }));
  assert.ok(lean.endsWith(' · 조건: 중개 10%(할인 전 금액 기준)·결제 0%'), lean);
  const frac = C.oneLine(C.calc({ ...BASE, ordersMonthly: '700', commissionPct: '6.8' }));
  assert.match(frac, /중개 6\.8%\(할인 후 금액 기준\)/);
  assert.match(frac, /광고 건당 429원\(월 300,000원 ÷ 700건\)$/);
  assert.equal(C.conditionTail(null), '');
  assert.ok(!/보장|무조건|최고|확실/.test(line + lean + frac));
});
