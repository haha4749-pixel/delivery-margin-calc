/*
 * 배달앱·카드수수료·부가세 반영 실수령 마진 계산 모듈 (순수 함수, 외부 의존·네트워크 호출 없음)
 * 브라우저: window.DeliveryMargin / Node: require('./calc.js')
 *
 * 화면의 수수료율·배달비 기본값은 계산 방법을 보여 주는 예시일 뿐, 특정 배달앱·카드사의 실제 요율이 아니다.
 * 요율·부과 기준은 사용자가 자기 정산서·계약서를 보고 바꿔 넣는다.
 *
 * 주문 1건 계산 순서 (금액은 모두 원, 메뉴 가격은 부가세 포함 소비자가)
 *  1) 고객 결제액 S = 주문 금액(메뉴 합계) G − 가게 부담 할인·쿠폰 D
 *  2) 중개수수료 = 기준 금액(할인 후 S 또는 할인 전 G) × 중개수수료율
 *     결제수수료 = S × 결제수수료율
 *     광고비 배분 = 월 광고비·정액 이용료 ÷ 월 주문 수
 *     앱 청구 공급가 = 중개 + 결제 + 배달비(가게 부담) + 광고비 배분
 *     앱 청구 부가세 = 앱 청구 공급가 × 10% (설정에서 '별도'일 때만, 아니면 0)
 *  3) 정산 예상 입금액 = S − (중개 + 결제 + 배달비) × (1 + 부가세율)   ※ 광고비는 따로 청구된다고 보고 입금액에서 빼지 않음
 *  4) 부가세 납부 예상(1건 배분)
 *     일반과세: S × 10/110 − 앱 청구 부가세(매입세액 공제) − S × 카드매출세액공제율
 *     간이과세: max(0, S × 업종 부가가치율 × 10% − 앱 청구액(부가세 포함) × 0.5% − S × 카드매출세액공제율)
 *     미반영  : 0 (면세사업자이거나 부가세를 따로 보지 않을 때. 이때 앱 청구 부가세는 그대로 비용)
 *  5) 실수령 이익 = S − 앱 청구액(부가세 포함, 광고비 포함) − 재료비 − 포장재비 − 부가세 납부 예상
 *     실수령 마진율 = 실수령 이익 ÷ S
 *  6) 역산: 실수령 마진율이 목표값(손익분기는 0%)이 되는 주문 금액 G 를 구해 올림 단위로 올림
 *  7) 매장 카드결제 비교: 같은 결제액 S 에서 중개·배달·광고 없이 카드수수료만 뺀 이익(카드수수료는 부가세·매입공제 없음으로 계산)
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DeliveryMargin = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TAX_TYPES = ['general', 'simplified', 'none'];
  var TAX_LABEL = { general: '일반과세', simplified: '간이과세', none: '부가세 미반영' };
  var FEE_BASES = ['net', 'gross'];
  var SIMPLIFIED_INPUT_CREDIT = 0.005; // 간이과세자 매입 세금계산서 등 수취분 공제율(공급대가 × 0.5%)
  var MAX_PRICE = 1e9;

  // ------------------------------------------------------- 숫자 입력 정리 (4호 food-cost-calc 와 같은 규칙)
  /**
   * 사람이 입력한 숫자 문자열 → 숫자 문자열.
   * 콤마·공백·₩·원·%·전각 숫자를 정리하고, 만·억·천 단위(예: "2만5천", "1.5만원", "3억")를 숫자로 바꾼다.
   * 숫자로 읽을 수 없으면 정리된 문자열을 그대로 돌려준다(이후 parseNum 이 오류로 처리).
   */
  function normalizeNumInput(s) {
    if (s === null || s === undefined) return '';
    var out = String(s).replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 48); })
      .replace(/\uFF0E/g, '.').replace(/\uFF0C/g, ',');
    out = out.replace(/[\s,]/g, '').replace(/^[₩￦]+/, '').replace(/(원|%|％)$/, '');
    if (/[억만천]/.test(out)) {
      var m = /^(?:(\d+(?:\.\d+)?)?억)?(?:(\d+(?:\.\d+)?)?만)?(?:(\d+(?:\.\d+)?)?천)?(\d+(?:\.\d+)?)?$/.exec(out);
      if (!m || out === '') return out;
      var total = 0;
      var parts = [[m[1], 1e8, out.indexOf('억') >= 0], [m[2], 1e4, out.indexOf('만') >= 0], [m[3], 1e3, out.indexOf('천') >= 0]];
      for (var i = 0; i < parts.length; i++) {
        if (parts[i][2]) total += (parts[i][0] === undefined ? 1 : Number(parts[i][0])) * parts[i][1];
      }
      if (m[4] !== undefined) total += Number(m[4]);
      return String(Number(total.toFixed(6)));
    }
    return out;
  }

  /** 숫자 변환. 빈칸은 def(없으면 오류), 음수·숫자 아님은 오류. */
  function parseNum(v, label, opts) {
    opts = opts || {};
    var s = typeof v === 'number' ? String(v) : normalizeNumInput(v);
    if (s === '') {
      if (opts.def !== undefined) return opts.def;
      throw new Error(label + '을(를) 입력하세요');
    }
    if (!/^\d+(\.\d+)?$|^\d*\.\d+$/.test(s)) throw new Error(label + ': 숫자가 아닙니다 (' + String(v).slice(0, 20) + ')');
    var n = Number(s);
    if (!isFinite(n)) throw new Error(label + ': 숫자가 너무 큽니다');
    if (opts.positive && !(n > 0)) throw new Error(label + '은(는) 0보다 커야 합니다');
    if (opts.max !== undefined && n > opts.max) throw new Error(label + '은(는) ' + opts.max + ' 이하여야 합니다');
    if (opts.lt !== undefined && !(n < opts.lt)) throw new Error(label + '은(는) ' + opts.lt + ' 미만이어야 합니다');
    return n;
  }

  /** "1234567.5" → "1,234,567.5". 숫자 형식이 아니면 받은 값 그대로(사용자 입력을 지우지 않음). */
  function groupDigits(s) {
    var n = normalizeNumInput(s);
    var m = /^(\d+)(\.\d*)?$/.exec(n);
    if (!m) return s === null || s === undefined ? '' : String(s);
    var int = m[1].replace(/^0+(?=\d)/, '');
    return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (m[2] || '');
  }

  // ------------------------------------------------------- 입력 정리
  /**
   * p: {
   *   price(주문 금액 = 메뉴 합계, 부가세 포함), discount(가게 부담 할인·쿠폰 원/건), food(재료비 원/건), pack(포장재·일회용품 원/건),
   *   commissionPct(중개수수료율 %), feeBase('net' 할인 후 | 'gross' 할인 전), paymentPct(결제수수료율 %), delivery(배달비 가게 부담 원/건),
   *   adMonthly(월 광고비·정액 이용료 원), ordersMonthly(월 주문 수), feeVat(true = 앱 청구액에 부가세 10% 별도),
   *   taxType('general'|'simplified'|'none'), valueAddedPct(간이과세 업종 부가가치율 %), cardCreditPct(카드매출세액공제율 %),
   *   shopCardPct(매장 카드수수료율 %, 비교용), targetPct(목표 실수령 마진율 %), roundStep(올림 단위 원)
   * }
   */
  function readInput(p) {
    p = p || {};
    var q = {
      price: parseNum(p.price, '주문 금액', { positive: true, max: MAX_PRICE }),
      discount: parseNum(p.discount, '가게 부담 할인', { def: 0 }),
      food: parseNum(p.food, '재료비', { def: 0 }),
      pack: parseNum(p.pack, '포장재비', { def: 0 }),
      commissionPct: parseNum(p.commissionPct, '중개수수료율', { def: 0, lt: 100 }),
      feeBase: FEE_BASES.indexOf(p.feeBase) >= 0 ? p.feeBase : 'net',
      paymentPct: parseNum(p.paymentPct, '결제수수료율', { def: 0, lt: 100 }),
      delivery: parseNum(p.delivery, '배달비 가게 부담', { def: 0 }),
      adMonthly: parseNum(p.adMonthly, '월 광고비', { def: 0 }),
      ordersMonthly: parseNum(p.ordersMonthly, '월 주문 수', { def: 0 }),
      feeVat: p.feeVat !== false && p.feeVat !== 'incl',
      taxType: TAX_TYPES.indexOf(p.taxType) >= 0 ? p.taxType : 'general',
      valueAddedPct: parseNum(p.valueAddedPct, '업종 부가가치율', { def: 15, max: 100 }),
      cardCreditPct: parseNum(p.cardCreditPct, '카드매출세액공제율', { def: 0, max: 10 }),
      shopCardPct: parseNum(p.shopCardPct, '매장 카드수수료율', { def: 0, lt: 100 }),
      targetPct: parseNum(p.targetPct, '목표 마진율', { def: 0, lt: 100 }),
      roundStep: parseNum(p.roundStep, '올림 단위', { def: 0 })
    };
    if (q.discount >= q.price) throw new Error('가게 부담 할인이 주문 금액보다 크거나 같습니다');
    if (q.adMonthly > 0 && !(q.ordersMonthly > 0)) throw new Error('월 광고비를 주문 1건에 나누려면 월 주문 수를 넣으세요');
    if (q.ordersMonthly > 0 && q.ordersMonthly !== Math.floor(q.ordersMonthly)) throw new Error('월 주문 수는 정수로 넣으세요');
    return q;
  }

  // ------------------------------------------------------- 주문 1건
  /**
   * 정리된 입력 q 와 주문 금액 G 로 1건 계산. opts.shop = true 면 매장 카드결제 비교(중개·배달·광고 0, 카드수수료만, 부가세·매입공제 없음).
   */
  function orderAt(q, G, opts) {
    opts = opts || {};
    var shop = !!opts.shop;
    var S = G - q.discount;
    var commission = shop ? 0 : (q.feeBase === 'gross' ? G : S) * q.commissionPct / 100;
    var payment = S * (shop ? q.shopCardPct : q.paymentPct) / 100;
    var delivery = shop ? 0 : q.delivery;
    var adPer = shop || !(q.ordersMonthly > 0) ? 0 : q.adMonthly / q.ordersMonthly;
    var vatRate = !shop && q.feeVat ? 0.1 : 0;
    var supply = commission + payment + delivery + adPer;
    var chargeVat = supply * vatRate;
    var charges = supply + chargeVat;
    var settlement = S - (commission + payment + delivery) * (1 + vatRate);
    var outputVat = 0, inputCredit = 0, cardCredit = 0, vatDue = 0;
    if (q.taxType === 'general') {
      outputVat = S / 11;
      inputCredit = chargeVat;
      cardCredit = S * q.cardCreditPct / 100;
      vatDue = outputVat - inputCredit - cardCredit;
    } else if (q.taxType === 'simplified') {
      outputVat = S * q.valueAddedPct / 100 * 0.1;
      inputCredit = shop ? 0 : charges * SIMPLIFIED_INPUT_CREDIT;
      cardCredit = S * q.cardCreditPct / 100;
      vatDue = Math.max(0, outputVat - inputCredit - cardCredit);
    }
    var profit = S - charges - q.food - q.pack - vatDue;
    return {
      price: G,
      paid: S,
      commission: commission,
      payment: payment,
      delivery: delivery,
      adPer: adPer,
      supply: supply,
      chargeVat: chargeVat,
      charges: charges,
      settlement: settlement,
      outputVat: outputVat,
      inputCredit: inputCredit,
      cardCredit: cardCredit,
      vatDue: vatDue,
      food: q.food,
      pack: q.pack,
      profit: profit,
      marginPct: S > 0 ? profit / S * 100 : -Infinity,
      chargeSharePct: S > 0 ? charges / S * 100 : 0
    };
  }

  /** 올림. 부동소수 끝수(1000.0000000001)로 한 단계 더 올라가지 않도록 소수 6자리에서 먼저 정리한다. */
  function roundUpTo(x, step) {
    var v = Number(x.toFixed(6));
    if (!step || step <= 0) return v;
    return Math.ceil(Number((v / step).toFixed(6))) * step;
  }

  /**
   * 실수령 마진율이 targetPct 가 되는 주문 금액 G(올림 전 rawPrice, 올림 후 price).
   * 이익 − 목표율 × 결제액 은 G 에 대해 단조 증가(간이과세 납부액 0 하한 때문에 꺾일 수 있음)라 이분법으로 찾는다.
   * 주문 금액을 아무리 올려도 목표에 못 미치면(수수료율 합이 너무 큼) 오류.
   */
  function solvePrice(q, targetPct, opts) {
    var r = targetPct / 100;
    function f(G) { var o = orderAt(q, G, opts); return o.profit - r * o.paid; }
    var lo = q.discount, hi = MAX_PRICE;
    if (!(f(hi) > 0)) throw new Error('수수료율·부가세율 합이 커서 주문 금액을 올려도 목표 마진(' + targetPct + '%)에 닿지 않습니다');
    if (f(lo) >= 0) return { rawPrice: lo, price: roundUpTo(lo, q.roundStep) };
    for (var i = 0; i < 200 && hi - lo > 1e-7; i++) {
      var mid = (lo + hi) / 2;
      if (f(mid) >= 0) hi = mid; else lo = mid;
    }
    return { rawPrice: hi, price: roundUpTo(hi, q.roundStep) };
  }

  // ------------------------------------------------------- 전체 계산
  function calc(p) {
    var q = readInput(p);
    var warnings = [];
    var order = orderAt(q, q.price);
    var shop = orderAt(q, q.price, { shop: true });
    var monthly = null;
    if (q.ordersMonthly > 0) {
      var n = q.ordersMonthly;
      monthly = {
        orders: n,
        paid: order.paid * n,
        settlement: order.settlement * n,
        charges: order.charges * n,
        ad: q.adMonthly * (q.feeVat ? 1.1 : 1),
        vatDue: order.vatDue * n,
        profit: order.profit * n
      };
    }
    var breakEven = null, target = null;
    try { breakEven = solvePrice(q, 0); } catch (e) { warnings.push(e.message.replace('목표 마진(0%)', '손익분기')); }
    try { target = solvePrice(q, q.targetPct); target.targetPct = q.targetPct; target.order = orderAt(q, target.price); } catch (e2) { if (q.targetPct > 0) warnings.push(e2.message); }
    if (order.profit < 0) warnings.push('이 주문 금액에서는 1건마다 손실입니다');
    if (q.taxType === 'simplified' && order.vatDue === 0) warnings.push('간이과세 공제가 납부세액보다 커서 납부 예상이 0원입니다(초과 공제분은 돌려받지 못함)');
    if (q.taxType === 'none' && order.chargeVat > 0) warnings.push('부가세 미반영: 앱 청구 부가세를 공제하지 않고 비용으로 넣었습니다');
    return {
      input: q,
      order: order,
      shop: shop,
      monthly: monthly,
      breakEven: breakEven,
      target: target,
      warnings: warnings
    };
  }

  // ------------------------------------------------------- 표시 형식
  function formatWon(x) {
    if (x === null || x === undefined || !isFinite(x)) return '-';
    var r = Math.round(x);
    return (r === 0 ? 0 : r).toLocaleString('ko-KR') + '원';
  }
  function formatPct(x, digits) {
    if (x === null || x === undefined || !isFinite(x)) return '-';
    return x.toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function pctShort(x) { return formatPct(x, x % 1 ? 1 : 0); }

  /**
   * 결과 한 줄 요약(메신저·메모 붙여넣기용).
   * 0007: 끝에 '조건:'(중개·결제 수수료율과 기준, 수수료 부가세, 가게 부담 할인·배달비, 건당 광고비)을 붙인다 —
   *       받는 사람(동업자·세무사)이 어떤 가정으로 나온 이익인지 되묻지 않고, 앱별·월별로 비교할 수 있게.
   */
  function oneLine(res) {
    if (!res) return '';
    var o = res.order, q = res.input;
    var s = '배달 1건(입력값 기준): 결제 ' + formatWon(o.paid) + ' → 정산 입금 약 ' + formatWon(o.settlement) +
      ', 재료·포장·광고·부가세(' + TAX_LABEL[q.taxType] + ')까지 빼면 실수령 이익 ' + formatWon(o.profit) + '(마진 ' + formatPct(o.marginPct) + ')';
    if (res.breakEven) s += ' · 손익분기 주문 금액 ' + formatWon(res.breakEven.price);
    if (res.target && q.targetPct > 0) s += ' · 목표 마진 ' + pctShort(q.targetPct) + ' 주문 금액 ' + formatWon(res.target.price);
    s += ' · 같은 결제를 매장 카드로 받으면 이익 ' + formatWon(res.shop.profit);
    return s + conditionTail(res);
  }

  /** 0007: 한 줄 요약 꼬리 — 계산에 쓴 조건. 0원·0% 인 항목은 뺀다(중개·결제 수수료율은 0% 도 적는다). */
  function conditionTail(res) {
    if (!res || !res.input || !res.order) return '';
    var q = res.input, o = res.order;
    var c = ['중개 ' + pctShort(q.commissionPct) + '(' + (q.feeBase === 'gross' ? '할인 전' : '할인 후') + ' 금액 기준)', '결제 ' + pctShort(q.paymentPct)];
    if (q.feeVat) c.push('수수료 부가세 10% 별도');
    if (q.discount > 0) c.push('가게 부담 할인 ' + formatWon(q.discount));
    if (q.delivery > 0) c.push('가게 부담 배달비 ' + formatWon(q.delivery));
    if (o.adPer > 0) c.push('광고 건당 ' + formatWon(o.adPer) + '(월 ' + formatWon(q.adMonthly) + ' ÷ ' + q.ordersMonthly.toLocaleString('ko-KR') + '건)');
    return ' · 조건: ' + c.join('·');
  }

  return {
    TAX_TYPES: TAX_TYPES,
    TAX_LABEL: TAX_LABEL,
    FEE_BASES: FEE_BASES,
    SIMPLIFIED_INPUT_CREDIT: SIMPLIFIED_INPUT_CREDIT,
    normalizeNumInput: normalizeNumInput,
    parseNum: parseNum,
    groupDigits: groupDigits,
    readInput: readInput,
    orderAt: orderAt,
    roundUpTo: roundUpTo,
    solvePrice: solvePrice,
    calc: calc,
    formatWon: formatWon,
    formatPct: formatPct,
    oneLine: oneLine,
    conditionTail: conditionTail
  };
});
