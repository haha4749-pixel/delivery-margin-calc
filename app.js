/* 화면 연결부. 계산은 모두 calc.js(DeliveryMargin)에 있다. 네트워크 호출·저장소 사용 없음. */
(function () {
  'use strict';
  var C = window.DeliveryMargin;
  // 계산 방법을 보여 주는 예시 값(특정 배달앱·카드사의 실제 요율 아님)
  var EXAMPLE = {
    pr: '25,000', ds: '2,000', fd: '8,500', pk: '700',
    cm: '10', fb: 'net', pf: '3', dl: '3,000', ad: '300,000', od: '600', fv: 'add',
    tx: 'general', va: '15', cc: '0', sc: '1.5', tg: '20', rnd: '100'
  };
  var FIELDS = ['pr', 'ds', 'fd', 'pk', 'cm', 'fb', 'pf', 'dl', 'ad', 'od', 'fv', 'tx', 'va', 'cc', 'sc', 'tg', 'rnd'];
  var lastText = '';
  var lastLine = '';

  function $(id) { return document.getElementById(id); }
  function val(id) {
    var el = $(id);
    return el.hasAttribute('data-num') ? C.normalizeNumInput(el.value) : el.value;
  }

  // ---------------------------------------------------------- 결과 렌더
  function render(boxId, sections) {
    var box = $(boxId);
    box.textContent = '';
    var lines = [];
    sections.forEach(function (sec) {
      var card = document.createElement('div');
      card.className = 'card' + (sec.error ? ' card-error' : '') + (sec.warn ? ' card-warn' : '');
      if (sec.title) {
        var h = document.createElement('h3');
        h.textContent = sec.title;
        card.appendChild(h);
        lines.push('[' + sec.title + ']');
      }
      if (sec.error) {
        var pe = document.createElement('p');
        pe.textContent = '확인 필요: ' + sec.error;
        card.appendChild(pe);
        lines.push(pe.textContent);
      }
      (sec.notes || []).forEach(function (n) {
        var pn = document.createElement('p');
        pn.className = 'warn';
        pn.textContent = '⚠ ' + n;
        card.appendChild(pn);
        lines.push(pn.textContent);
      });
      (sec.rows || []).forEach(function (r) {
        var row = document.createElement('div');
        row.className = 'row' + (r.strong ? ' strong' : '') + (r.cls ? ' ' + r.cls : '');
        var k = document.createElement('span'); k.className = 'k'; k.textContent = r.k;
        var v = document.createElement('span'); v.className = 'v'; v.textContent = r.v;
        row.appendChild(k); row.appendChild(v);
        card.appendChild(row);
        lines.push(r.k + ': ' + r.v);
      });
      box.appendChild(card);
    });
    return lines.join('\n');
  }

  function readForm() {
    return {
      price: val('pr'), discount: val('ds'), food: val('fd'), pack: val('pk'),
      commissionPct: val('cm'), feeBase: val('fb'), paymentPct: val('pf'), delivery: val('dl'),
      adMonthly: val('ad'), ordersMonthly: val('od'), feeVat: val('fv') !== 'incl',
      taxType: val('tx'), valueAddedPct: val('va'), cardCreditPct: val('cc'), shopCardPct: val('sc'),
      targetPct: val('tg'), roundStep: val('rnd')
    };
  }

  function syncTaxFields() {
    var simplified = val('tx') === 'simplified';
    $('va').disabled = !simplified;
    $('lab-va').classList.toggle('disabled', !simplified);
  }

  function recalc() {
    syncTaxFields();
    var res;
    try { res = C.calc(readForm()); } catch (e) {
      lastText = render('out-main', [{ title: '실수령 마진 계산', error: e.message }]);
      showLine('');
      return;
    }
    var o = res.order, q = res.input, W = C.formatWon, P = C.formatPct;
    var orderRows = [
      { k: '고객 결제액(주문 금액 − 가게 부담 할인)', v: W(o.paid) },
      { k: '중개수수료(' + P(q.commissionPct, q.commissionPct % 1 ? 1 : 0) + ', ' + (q.feeBase === 'gross' ? '할인 전' : '할인 후') + ' 기준)', v: '−' + W(o.commission) },
      { k: '결제수수료(' + P(q.paymentPct, q.paymentPct % 1 ? 1 : 0) + ')', v: '−' + W(o.payment) },
      { k: '배달비 가게 부담', v: '−' + W(o.delivery) }
    ];
    if (o.adPer > 0) orderRows.push({ k: '광고비·정액 이용료 배분(월 ÷ 주문 수)', v: '−' + W(o.adPer) });
    if (o.chargeVat > 0) orderRows.push({ k: '앱 청구액 부가세(10% 별도)', v: '−' + W(o.chargeVat) });
    orderRows.push({ k: '앱 청구 합계(결제액의 ' + P(o.chargeSharePct) + ')', v: '−' + W(o.charges), strong: true });
    orderRows.push({ k: '정산 예상 입금액(광고비 제외)', v: W(o.settlement) });
    orderRows.push({ k: '재료비', v: '−' + W(o.food) });
    orderRows.push({ k: '포장재·일회용품', v: '−' + W(o.pack) });
    orderRows.push({ k: '부가세 납부 예상(' + C.TAX_LABEL[q.taxType] + ', 1건 배분)', v: (o.vatDue < 0 ? '+' + W(-o.vatDue) : '−' + W(o.vatDue)) });
    orderRows.push({ k: '실수령 이익(1건)', v: W(o.profit), strong: true, cls: o.profit < 0 ? 'neg' : 'pos' });
    orderRows.push({ k: '실수령 마진율', v: P(o.marginPct), strong: true, cls: o.profit < 0 ? 'neg' : '' });

    var taxRows = [];
    if (q.taxType !== 'none') {
      taxRows.push({ k: '매출 부가세' + (q.taxType === 'general' ? '(결제액 × 10/110)' : '(결제액 × ' + P(q.valueAddedPct, 0) + ' × 10%)'), v: W(o.outputVat) });
      taxRows.push({ k: q.taxType === 'general' ? '매입세액 공제(앱 청구 부가세)' : '매입 공제(앱 청구액 × 0.5%)', v: '−' + W(o.inputCredit) });
      if (o.cardCredit > 0) taxRows.push({ k: '카드매출세액공제(' + P(q.cardCreditPct) + ')', v: '−' + W(o.cardCredit) });
      taxRows.push({ k: '부가세 납부 예상', v: W(o.vatDue), strong: true });
    }

    var priceRows = [];
    if (res.breakEven) priceRows.push({ k: '손익분기 주문 금액(이익 0원)', v: W(res.breakEven.price), strong: true });
    if (res.target && q.targetPct > 0) {
      priceRows.push({ k: '목표 마진 ' + P(q.targetPct, q.targetPct % 1 ? 1 : 0) + ' 주문 금액', v: W(res.target.price), strong: true });
      priceRows.push({ k: '└ 그때 실수령 이익', v: W(res.target.order.profit) + ' (' + P(res.target.order.marginPct) + ')' });
      var diff = res.target.price - q.price;
      priceRows.push({ k: '└ 지금 주문 금액과 차이', v: (diff > 0 ? '+' : diff < 0 ? '−' : '') + W(Math.abs(diff)) });
    }

    var s = res.shop;
    var gap = s.profit - o.profit;
    var shopRows = [
      { k: '매장 카드수수료(' + P(q.shopCardPct) + ')', v: '−' + W(s.payment) },
      { k: '부가세 납부 예상', v: W(s.vatDue) },
      { k: '매장 카드결제 이익(같은 결제액)', v: W(s.profit), strong: true },
      { k: '배달 주문과 차이', v: (gap >= 0 ? '배달이 ' + W(gap) + ' 적게 남음' : '배달이 ' + W(-gap) + ' 더 남음') }
    ];

    var secs = [
      { title: '주문 1건 실수령 이익', rows: orderRows, notes: res.warnings },
      { title: '메뉴 가격 역산', rows: priceRows.length ? priceRows : [{ k: '역산', v: '-' }] }
    ];
    if (taxRows.length) secs.push({ title: '부가세 계산(1건 배분)', rows: taxRows });
    secs.push({ title: '매장 카드결제와 비교', rows: shopRows });
    if (res.monthly) {
      var m = res.monthly;
      secs.push({ title: '월 합계(월 주문 ' + m.orders.toLocaleString('ko-KR') + '건, 같은 주문이 반복된다고 가정)', rows: [
        { k: '월 고객 결제액', v: W(m.paid) },
        { k: '월 앱 청구 합계(광고비 포함)', v: W(m.charges) },
        { k: '월 정산 입금액(광고비 제외)', v: W(m.settlement) },
        { k: '월 부가세 납부 예상', v: W(m.vatDue) },
        { k: '월 실수령 이익', v: W(m.profit), strong: true, cls: m.profit < 0 ? 'neg' : 'pos' }
      ] });
    }
    lastText = render('out-main', secs);
    showLine(C.oneLine(res));
  }

  // ---------------------------------------------------------- 복사
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 1800);
  }

  function copyText(text, done) {
    done = done || function (ok) { toast(ok ? '복사했습니다' : '복사하지 못했습니다. 길게 눌러 복사하세요'); };
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      done(ok);
    }
    // 권한 창·백그라운드 탭에서 writeText 가 끝나지 않는 경우가 있어 1.5초 안에 답이 없으면 폴백으로 넘긴다
    var settled = false;
    function finish(ok) { if (settled) return; settled = true; clearTimeout(timer); done(ok); }
    function fallbackOnce() { if (settled) return; settled = true; clearTimeout(timer); fallback(); }
    var timer = null;
    if (navigator.clipboard && window.isSecureContext) {
      timer = setTimeout(fallbackOnce, 1500);
      navigator.clipboard.writeText(text).then(function () { finish(true); }, fallbackOnce);
    } else fallback();
  }

  function showLine(text) {
    lastLine = text || '';
    var p = $('line-main'), b = $('copy-main');
    p.textContent = text || '주문 금액을 넣으면 여기에 한 줄 요약이 나옵니다';
    p.classList.toggle('is-empty', !text);
    b.disabled = !text;
  }

  function selectText(node) { // 복사가 막힌 브라우저: 길게 눌러 복사할 수 있게 문장을 선택해 둔다
    try {
      var range = document.createRange();
      range.selectNodeContents(node);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) { /* 무시 */ }
  }

  function copyLine() {
    var b = $('copy-main');
    if (!lastLine) return;
    copyText(lastLine, function (ok) {
      if (!ok) { selectText($('line-main')); toast('복사하지 못했습니다. 선택된 문장을 길게 눌러 복사하세요'); return; }
      b.textContent = '복사됨';
      b.classList.add('copied');
      toast('복사했습니다');
      clearTimeout(b._t);
      b._t = setTimeout(function () { b.textContent = '한 줄 복사'; b.classList.remove('copied'); }, 2000);
    });
  }

  // ---------------------------------------------------------- 모바일 입력 편의
  // Enter(키패드의 '다음') → 다음 입력칸, enterkeyhint=done 칸이면 키패드를 닫고 결과(복사 카드)로 이동
  function focusables() {
    return Array.prototype.filter.call(document.querySelectorAll('main input, main select'), function (el) {
      return !el.disabled && el.type !== 'checkbox' && el.offsetParent !== null;
    });
  }
  function onEnter(e) {
    if (e.key !== 'Enter' || e.isComposing) return;
    var el = e.target;
    if (!el || el.tagName !== 'INPUT') return;
    e.preventDefault();
    var list = focusables();
    var i = list.indexOf(el);
    if (el.getAttribute('enterkeyhint') !== 'done' && i >= 0 && i < list.length - 1) list[i + 1].focus();
    else {
      el.blur();
      var card = $('cc-main');
      if (card && card.scrollIntoView) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  // 원 단위 칸은 입력을 마치면 천단위 콤마로 보기 좋게 바꾼다(2만5천 → 25,000, 계산값은 같음)
  function onBlurNum(e) {
    var el = e.target;
    if (!el || el.getAttribute('data-num') !== 'won') return;
    var g = C.groupDigits(el.value);
    if (g !== el.value) el.value = g;
  }

  function setValues(map) {
    FIELDS.forEach(function (f) { if (map[f] !== undefined) $(f).value = map[f]; });
  }

  // ---------------------------------------------------------- 초기화
  function init() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-num="won"]'), function (el) { el.value = C.groupDigits(el.value); });
    FIELDS.forEach(function (f) {
      $(f).addEventListener('input', recalc);
      $(f).addEventListener('change', recalc);
    });
    $('btn-example').addEventListener('click', function () { setValues(EXAMPLE); recalc(); toast('예시 값을 넣었습니다'); });
    $('btn-clear').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('main input[data-num]'), function (el) { el.value = ''; });
      recalc();
      $('pr').focus();
    });
    $('copy-main').addEventListener('click', copyLine);
    document.addEventListener('keydown', onEnter);
    document.addEventListener('focusout', onBlurNum);
    $('btn-copy').addEventListener('click', function () {
      copyText($('page-title').textContent + '\n' + lastText + (lastLine ? '\n' + lastLine : ''));
    });
    $('btn-print').addEventListener('click', function () { window.print(); });
    recalc();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
