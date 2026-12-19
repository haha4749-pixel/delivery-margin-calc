'use strict';
// calc.js 단위 테스트 (손계산 기대값)
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);

// 화면 예시 값과 같은 입력(실제 요율 아님)
const BASE = {
  price: '25,000', discount: '2,000', food: '8,500', pack: '700',
  commissionPct: '10', feeBase: 'net', paymentPct: '3', delivery: '3,000', adMonthly: '30만', ordersMonthly: '600', feeVat: true,
  taxType: 'general', valueAddedPct: '15', cardCreditPct: '0', shopCardPct: '1.5', targetPct: '20', roundStep: '100'
};

test('숫자 입력 정리: 콤마·원·%·전각·만/억/천 (4호와 같은 규칙)', () => {
  const cases = {
    '25,000원': '25000', ' 1 234 ': '1234', '₩3,000': '3000', '12.5%': '12.5', '１２３': '123', '１２．５': '12.5',
    '2만5천': '25000', '1.5만': '15000', '30만': '300000', '만원': '10000', '3억': '300000000', '천': '1000', '5천500': '5500', '': ''
  };
  for (const [k, v] of Object.entries(cases)) assert.equal(C.normalizeNumInput(k), v, k);
  assert.throws(() => C.parseNum('1억2천만', '주문 금액'), /숫자가 아닙니다/);
  assert.equal(C.normalizeNumInput(null), '');
  assert.equal(C.groupDigits('2만5천'), '25,000');
  assert.equal(C.groupDigits('abc'), 'abc');
});

test('예시 주문(일반과세): 손계산 1건 정산·부가세·실수령 이익', () => {
  const r = C.calc(BASE);
  const o = r.order;
  assert.equal(o.paid, 23000);                    // 25,000 − 2,000
  near(o.commission, 2300);                       // 23,000 × 10%
  near(o.payment, 690);                           // 23,000 × 3%
  assert.equal(o.delivery, 3000);
  near(o.adPer, 500);                             // 300,000 ÷ 600
  near(o.supply, 6490);
  near(o.chargeVat, 649);
  near(o.charges, 7139);
  near(o.settlement, 23000 - 5990 * 1.1);         // 16,411 (광고비 제외)
  near(o.outputVat, 23000 / 11);                  // 2,090.9
  near(o.inputCredit, 649);
  near(o.vatDue, 23000 / 11 - 649);               // 1,441.9
  near(o.profit, 23000 * 10 / 11 - 6490 - 9200);  // 5,219.09
  near(o.marginPct, o.profit / 23000 * 100);
  assert.equal(Math.round(o.profit), 5219);
  near(o.chargeSharePct, 7139 / 23000 * 100);
  assert.deepEqual(r.warnings, []);
});

test('간이과세·부가세 미반영', () => {
  const s = C.calc({ ...BASE, taxType: 'simplified' }).order;
  near(s.outputVat, 23000 * 0.15 * 0.1);          // 345
  near(s.inputCredit, 7139 * 0.005);              // 35.695
  near(s.vatDue, 345 - 35.695);
  near(s.profit, 23000 - 7139 - 9200 - (345 - 35.695)); // 6,351.695
  const n = C.calc({ ...BASE, taxType: 'none' });
  assert.equal(n.order.vatDue, 0);
  near(n.order.profit, 23000 - 7139 - 9200);      // 6,661
  assert.ok(n.warnings.some(w => /미반영/.test(w)));
});

test('간이과세 납부액은 0 아래로 내려가지 않음(경고)', () => {
  const r = C.calc({ ...BASE, taxType: 'simplified', valueAddedPct: '1', cardCreditPct: '1.3' });
  assert.equal(r.order.vatDue, 0);
  assert.ok(r.warnings.some(w => /0원/.test(w)));
});

test('일반과세 카드매출세액공제·앱 부가세 포함 설정', () => {
  const r = C.calc({ ...BASE, cardCreditPct: '1.3' }).order;
  near(r.cardCredit, 23000 * 0.013);
  near(r.profit, 23000 * 10 / 11 - 6490 - 9200 + 299);
  const inc = C.calc({ ...BASE, feeVat: false }).order;
  assert.equal(inc.chargeVat, 0);
  near(inc.settlement, 23000 - 5990);
  near(inc.profit, 23000 * 10 / 11 - 6490 - 9200);  // 일반과세면 앱 부가세는 공제되어 이익이 같음
  near(C.calc({ ...BASE, feeVat: 'incl', taxType: 'none' }).order.profit, 23000 - 6490 - 9200);
});

test('중개수수료 부과 기준: 할인 전 금액', () => {
  const g = C.calc({ ...BASE, feeBase: 'gross' }).order;
  near(g.commission, 2500);
  near(g.profit, 23000 * 10 / 11 - 6690 - 9200);
});

test('역산: 손익분기·목표 마진 주문 금액(올림 단위)', () => {
  const r = C.calc(BASE);
  // 일반과세: 이익 = S(10/11 − 0.13) − 12,700 → S = 12,700 ÷ (10/11 − 0.13), G = S + 2,000
  const k = 10 / 11 - 0.13;
  near(r.breakEven.rawPrice, 12700 / k + 2000, 1e-9);
  assert.equal(r.breakEven.price, 18400);
  near(r.target.rawPrice, 12700 / (k - 0.2) + 2000, 1e-9);
  assert.equal(r.target.price, 24000);
  assert.ok(r.target.order.marginPct >= 20);
  near(C.calc({ ...BASE, roundStep: '0' }).target.price, Number((12700 / (k - 0.2) + 2000).toFixed(6)), 1e-9);
  assert.equal(C.calc({ ...BASE, roundStep: '1000' }).target.price, 24000);
  // 손익분기 금액에서 이익 ≈ 0
  const q = C.readInput(BASE);
  near(C.orderAt(q, r.breakEven.rawPrice).profit, 0, 1e-6);
});

test('역산 불가: 수수료율 합이 너무 크면 경고, 목표 0이면 경고 없음', () => {
  const r = C.calc({ ...BASE, commissionPct: '60', paymentPct: '35' });
  assert.equal(r.breakEven, null);
  assert.equal(r.target, null);
  assert.ok(r.warnings.some(w => /손익분기/.test(w)));
  assert.ok(r.warnings.some(w => /손실/.test(w)));
  const z = C.calc({ ...BASE, targetPct: '0' });
  assert.equal(z.target.price, z.breakEven.price);
});

test('roundUpTo: 나눠떨어지는 값은 한 단계 더 오르지 않음', () => {
  assert.equal(C.roundUpTo(18300.0000000001, 100), 18300);
  assert.equal(C.roundUpTo(18300.01, 100), 18400);
  assert.equal(C.roundUpTo(1234.5, 0), 1234.5);
});

test('매장 카드결제 비교: 카드수수료만, 앱 부가세·배달·광고 없음', () => {
  const s = C.calc(BASE).shop;
  near(s.payment, 345);
  assert.equal(s.commission + s.delivery + s.adPer + s.chargeVat, 0);
  near(s.profit, 23000 * 10 / 11 - 345 - 9200);   // 11,364.09
  near(C.calc({ ...BASE, taxType: 'simplified' }).shop.profit, 23000 - 345 - 9200 - 345); // 간이: 매입 공제 0
});

test('월 합계', () => {
  const m = C.calc(BASE).monthly;
  assert.equal(m.orders, 600);
  near(m.paid, 23000 * 600);
  near(m.charges, 7139 * 600);
  near(m.ad, 330000);
  near(m.profit, C.calc(BASE).order.profit * 600);
  assert.equal(C.calc({ ...BASE, adMonthly: '', ordersMonthly: '' }).monthly, null);
});

test('입력 오류: 주문 금액 없음·할인 ≥ 금액·광고비만 있고 주문 수 없음·주문 수 소수·요율 100% 이상', () => {
  assert.throws(() => C.calc({ ...BASE, price: '' }), /주문 금액을\(를\) 입력하세요/);
  assert.throws(() => C.calc({ ...BASE, price: '0' }), /0보다 커야/);
  assert.throws(() => C.calc({ ...BASE, discount: '25000' }), /할인이 주문 금액보다/);
  assert.throws(() => C.calc({ ...BASE, ordersMonthly: '' }), /월 주문 수를 넣으세요/);
  assert.throws(() => C.calc({ ...BASE, ordersMonthly: '10.5' }), /정수/);
  assert.throws(() => C.calc({ ...BASE, commissionPct: '100' }), /100 미만/);
  assert.throws(() => C.calc({ ...BASE, paymentPct: '-1' }), /숫자가 아닙니다/);
  assert.throws(() => C.calc({ ...BASE, cardCreditPct: '11' }), /10 이하/);
});

test('한 줄 요약: 핵심 숫자·과세 유형·매장 비교', () => {
  const line = C.oneLine(C.calc(BASE));
  assert.equal(line, '배달 1건(입력값 기준): 결제 23,000원 → 정산 입금 약 16,411원, 재료·포장·광고·부가세(일반과세)까지 빼면 실수령 이익 5,219원(마진 22.7%) · 손익분기 주문 금액 18,400원 · 목표 마진 20% 주문 금액 24,000원 · 같은 결제를 매장 카드로 받으면 이익 11,364원' +
    ' · 조건: 중개 10%(할인 후 금액 기준)·결제 3%·수수료 부가세 10% 별도·가게 부담 할인 2,000원·가게 부담 배달비 3,000원·광고 건당 500원(월 300,000원 ÷ 600건)'); // 0007 조건 꼬리
  assert.equal(C.oneLine(null), '');
  assert.doesNotMatch(C.oneLine(C.calc({ ...BASE, targetPct: '0' })), /목표 마진/);
});

test('표시 형식', () => {
  assert.equal(C.formatWon(1234.5), '1,235원');
  assert.equal(C.formatWon(-0.2), '0원');
  assert.equal(C.formatWon(null), '-');
  assert.equal(C.formatPct(22.6917), '22.7%');
  assert.equal(C.formatPct(-Infinity), '-');
});
