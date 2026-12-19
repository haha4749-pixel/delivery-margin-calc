#!/usr/bin/env python3
"""배달앱 수수료 실수령 마진 계산기 테스트 실행기 (파이썬 표준 라이브러리만 사용).

1) node --test test/*.test.js : calc.js 단위 테스트 + 화면 연결 정합성 테스트
2) 파이썬 독립 재계산 : 같은 입력을 파이썬(Decimal)으로 따로 계산해 calc.js 결과와 대조
   - 주문 1건(과세 유형 3종, 중개수수료 기준 2종, 앱 부가세 별도/포함, 광고비 배분, 카드매출세액공제) 무작위 800건
     : 결제액·수수료·정산 입금액·부가세 납부 예상·실수령 이익·마진율·매장 카드결제 이익·월 합계
   - 손익분기·목표 마진 주문 금액 역산: JS 는 이분법, 파이썬은 직선 두 점 공식(간이과세는 두 구간 중 큰 근)으로 따로 구해 대조
   - 숫자 입력 정리(콤마·원·만/억/천) 무작위 400건
3) verify.py          : index.html 등 정적 검증

사용: python run_tests.py   (종료 코드 0 = 전부 통과)
"""
import json
import os
import random
import re
import shutil
import subprocess
import sys
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal, getcontext

getcontext().prec = 50
ROOT = os.path.dirname(os.path.abspath(__file__))
Q6 = Decimal("0.000001")
MAX_PRICE = Decimal(10) ** 9


def run_node_tests():
    node = shutil.which("node")
    if not node:
        print("[실패] node 를 찾을 수 없습니다 (Node 20 이상 필요)")
        return False, 0
    # Node 22 는 `node --test test/`(디렉터리 인자)를 모듈로 읽으려다 실패하므로 파일 목록을 직접 넘긴다
    files = sorted(os.path.join("test", n) for n in os.listdir(os.path.join(ROOT, "test")) if n.endswith(".test.js"))
    proc = subprocess.run([node, "--test", *files], cwd=ROOT, capture_output=True,
                          text=True, encoding="utf-8", errors="replace")
    out = proc.stdout + proc.stderr
    m_pass = re.search(r"^ℹ pass (\d+)", out, re.M) or re.search(r"^# pass (\d+)", out, re.M)
    m_fail = re.search(r"^ℹ fail (\d+)", out, re.M) or re.search(r"^# fail (\d+)", out, re.M)
    passed = int(m_pass.group(1)) if m_pass else 0
    failed = int(m_fail.group(1)) if m_fail else (0 if proc.returncode == 0 else 1)
    if proc.returncode != 0 or failed:
        print(out)
    print(f"[node --test] pass {passed}, fail {failed}")
    return proc.returncode == 0 and failed == 0 and passed > 0, passed


def node_eval(expr_js):
    """calc.js(C) 를 불러 expr 결과를 JSON 으로 받는다(스크립트는 stdin 으로 전달)."""
    script = ("const C=require('./calc.js');"
              f"process.stdout.write(JSON.stringify({expr_js}));")
    proc = subprocess.run([shutil.which("node"), "-"], cwd=ROOT, input=script, capture_output=True,
                          text=True, encoding="utf-8")
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr)
    return json.loads(proc.stdout)


# ------------------------------------------------------------ 파이썬 독립 구현
def py_normalize(s):
    s = s.replace(",", "").replace(" ", "")
    s = re.sub(r"^₩+", "", s)
    s = re.sub(r"(원|%)$", "", s)
    if re.search(r"[억만천]", s):
        m = re.fullmatch(r"(?:(\d+(?:\.\d+)?)?억)?(?:(\d+(?:\.\d+)?)?만)?(?:(\d+(?:\.\d+)?)?천)?(\d+(?:\.\d+)?)?", s)
        if not m:
            return s
        total = Decimal(0)
        for g, mul, ch in ((1, 10 ** 8, "억"), (2, 10 ** 4, "만"), (3, 1000, "천")):
            if ch in s:
                total += (Decimal(m.group(g)) if m.group(g) else Decimal(1)) * mul
        if m.group(4):
            total += Decimal(m.group(4))
        return total
    return Decimal(s) if s else None


def num(v, default=Decimal(0)):
    if isinstance(v, bool):
        raise TypeError
    s = str(v).strip()
    if s == "":
        return default
    n = py_normalize(s)
    return n if isinstance(n, Decimal) else Decimal(n)


def prep(p):
    return {
        "G": num(p["price"]), "D": num(p["discount"]), "food": num(p["food"]), "pack": num(p["pack"]),
        "cm": num(p["commissionPct"]) / 100, "gross": p["feeBase"] == "gross", "pf": num(p["paymentPct"]) / 100,
        "dl": num(p["delivery"]), "ad": num(p["adMonthly"]), "od": num(p["ordersMonthly"]),
        "v": Decimal("0.1") if p["feeVat"] else Decimal(0), "tax": p["taxType"],
        "va": num(p["valueAddedPct"], Decimal(15)) / 100, "cc": num(p["cardCreditPct"]) / 100,
        "sc": num(p["shopCardPct"]) / 100, "tg": num(p["targetPct"]) / 100, "step": num(p["roundStep"]),
    }


def py_order(q, G, shop=False, clamp=True):
    """주문 1건. clamp=False 면 간이과세 납부액 0 하한을 빼고 계산(역산용 구간 A)."""
    S = G - q["D"]
    commission = Decimal(0) if shop else (G if q["gross"] else S) * q["cm"]
    payment = S * (q["sc"] if shop else q["pf"])
    delivery = Decimal(0) if shop else q["dl"]
    ad = Decimal(0) if (shop or q["od"] <= 0) else q["ad"] / q["od"]
    v = Decimal(0) if shop else q["v"]
    supply = commission + payment + delivery + ad
    charges = supply * (1 + v)
    settlement = S - (commission + payment + delivery) * (1 + v)
    if q["tax"] == "general":
        vat = S * Decimal(10) / Decimal(110) - supply * v - S * q["cc"]
    elif q["tax"] == "simplified":
        vat = S * q["va"] * Decimal("0.1") - (Decimal(0) if shop else charges * Decimal("0.005")) - S * q["cc"]
        if clamp and vat < 0:
            vat = Decimal(0)
    else:
        vat = Decimal(0)
    profit = S - charges - q["food"] - q["pack"] - vat
    return {"paid": S, "commission": commission, "payment": payment, "adPer": ad, "charges": charges,
            "settlement": settlement, "vatDue": vat, "profit": profit, "marginPct": profit / S * 100 if S else None}


def py_solve(q, r):
    """이익 − r × 결제액 = 0 인 주문 금액. 직선이므로 두 점으로 근을 구한다. 간이과세는 min(구간 A, 구간 B) → 두 근 중 큰 값."""
    def root(fn):
        g1, g2 = q["D"] + 1000, q["D"] + 2000
        f1, f2 = fn(g1), fn(g2)
        slope = (f2 - f1) / 1000
        if slope <= 0:
            return None
        return g1 - f1 / slope

    fa = lambda G: (lambda o: o["profit"] - r * o["paid"])(py_order(q, G, clamp=False))
    roots = [root(fa)]
    if q["tax"] == "simplified":
        def fb(G):
            o = py_order(q, G, clamp=False)
            return o["profit"] + o["vatDue"] - r * o["paid"]  # 납부액 0 구간
        roots.append(root(fb))
    if any(x is None for x in roots):
        return None
    raw = max(roots)
    if raw > MAX_PRICE:
        return None
    raw = max(raw, q["D"])
    v = raw.quantize(Q6, rounding=ROUND_HALF_UP)
    step = q["step"]
    price = (v / step).quantize(Q6, rounding=ROUND_HALF_UP).to_integral_value(rounding=ROUND_CEILING) * step if step > 0 else v
    return raw, price


def close(a, b, rel=Decimal("1e-9")):
    if a is None or b is None:
        return a is None and b is None
    a = Decimal(str(a))
    return abs(a - b) <= rel * max(Decimal(1), abs(b))


def fmt_won(rnd, x):
    """같은 금액을 여러 입력 형태로: 25000 / 25,000 / 25,000원 / 2만5천."""
    k = rnd.randrange(4)
    if k == 0:
        return str(x)
    if k == 1:
        return f"{x:,}"
    if k == 2:
        return f"{x:,}원"
    man, rest = divmod(x, 10000)
    if man and rest % 1000 == 0:
        return (f"{man}만" if man > 1 else "만") + (f"{rest // 1000}천" if rest else "")
    return f"{x:,}"


def rpct(rnd, lo, hi):
    return f"{rnd.uniform(lo, hi):.{rnd.randrange(0, 3)}f}"


def cross_check():
    fails = 0
    count = 0

    def check(name, ok, detail=""):
        nonlocal fails, count
        count += 1
        if not ok:
            fails += 1
            if fails <= 20:
                print(f"  [불일치] {name} {detail}")

    rnd = random.Random(20261219)
    cases = []
    while len(cases) < 800:
        price = rnd.randrange(30, 2000) * 100 if rnd.random() < 0.7 else rnd.randrange(3000, 200000)
        disc = rnd.choice([0, 0, rnd.randrange(0, price // 3 + 1)])
        orders = rnd.choice([0, rnd.randrange(1, 4000)])
        ad = rnd.randrange(0, 3000000) if orders else 0
        p = {"price": fmt_won(rnd, price), "discount": rnd.choice(["", fmt_won(rnd, disc)]) if disc == 0 else fmt_won(rnd, disc),
             "food": fmt_won(rnd, rnd.randrange(0, price // 2 + 1)), "pack": rnd.choice(["", str(rnd.randrange(0, 2000))]),
             "commissionPct": rpct(rnd, 0, 25), "feeBase": rnd.choice(["net", "gross"]), "paymentPct": rpct(rnd, 0, 5),
             "delivery": fmt_won(rnd, rnd.randrange(0, 70) * 100), "adMonthly": fmt_won(rnd, ad) if ad else rnd.choice(["", "0"]),
             "ordersMonthly": str(orders) if orders else "", "feeVat": rnd.random() < 0.7,
             "taxType": rnd.choice(["general", "simplified", "none"]), "valueAddedPct": rnd.choice(["", rpct(rnd, 5, 40)]),
             "cardCreditPct": rnd.choice(["0", "", rpct(rnd, 0, 2)]), "shopCardPct": rpct(rnd, 0, 3.5),
             "targetPct": rnd.choice(["0", rpct(rnd, 0, 45)]), "roundStep": rnd.choice(["0", "10", "100", "500", "1000"])}
        cases.append(p)
    # 경계: 손익분기가 정확히 100원 단위에 떨어지는 경우(부가세 미반영, 수수료 10%, 고정비 4,500 → 5,000원)
    cases.append({"price": "8000", "discount": "0", "food": "4000", "pack": "500", "commissionPct": "10", "feeBase": "net",
                  "paymentPct": "0", "delivery": "0", "adMonthly": "", "ordersMonthly": "", "feeVat": False, "taxType": "none",
                  "valueAddedPct": "", "cardCreditPct": "0", "shopCardPct": "1", "targetPct": "0", "roundStep": "100"})
    js = node_eval("%s.map(p=>{try{return C.calc(p)}catch(e){return {error:e.message}}})" % json.dumps(cases, ensure_ascii=False))
    solved = 0
    for i, (p, r) in enumerate(zip(cases, js)):
        if "error" in r:
            check(f"calc#{i}", False, r["error"])
            continue
        q = prep(p)
        o = py_order(q, q["G"])
        ro = r["order"]
        ok = all(close(ro[k], o[k], Decimal("1e-9")) for k in ("paid", "commission", "payment", "adPer", "charges", "settlement", "profit")) \
            and close(ro["vatDue"], o["vatDue"], Decimal("1e-9")) and close(ro["marginPct"], o["marginPct"], Decimal("1e-9"))
        check(f"order#{i}", ok, f"js={ro['profit']},{ro['vatDue']} py={o['profit']},{o['vatDue']}")
        s = py_order(q, q["G"], shop=True)
        check(f"shop#{i}", close(r["shop"]["profit"], s["profit"]) and close(r["shop"]["vatDue"], s["vatDue"]),
              f"js={r['shop']['profit']} py={s['profit']}")
        if q["od"] > 0:
            m = r["monthly"]
            check(f"monthly#{i}", m is not None and close(m["profit"], o["profit"] * q["od"], Decimal("1e-8"))
                  and close(m["charges"], o["charges"] * q["od"], Decimal("1e-8")), f"js={m} py={o['profit'] * q['od']}")
        else:
            check(f"monthly#{i}", r["monthly"] is None)
        for key, rate in (("breakEven", Decimal(0)), ("target", q["tg"])):
            e = py_solve(q, rate)
            jv = r[key]
            if e is None:
                check(f"{key}#{i}", jv is None, f"js={jv} py=None")
                continue
            if jv is None:
                check(f"{key}#{i}", False, f"js=None py={e}")
                continue
            solved += 1
            raw_ok = abs(Decimal(str(jv["rawPrice"])) - e[0]) <= Decimal("1e-6") * max(Decimal(1), e[0] / 1000)
            price_ok = Decimal(str(jv["price"])) == e[1] or (q["step"] == 0 and abs(Decimal(str(jv["price"])) - e[1]) <= Decimal("2e-6"))
            check(f"{key}#{i}", raw_ok and price_ok, f"js={jv['rawPrice']},{jv['price']} py={e[0]},{e[1]}")
            if key == "breakEven" and raw_ok and e[0] > q["D"]:
                check(f"{key}#{i} 이익≈0", abs(py_order(q, e[0])["profit"]) <= Decimal("1e-6") * max(Decimal(1), e[0]), "")

    # 숫자 입력 정리
    samples = []
    for _ in range(400):
        kind = rnd.randrange(5)
        if kind == 0:
            samples.append(f"{rnd.randrange(0, 10 ** 9):,}" + rnd.choice(["", "원"]))
        elif kind == 1:
            samples.append(f"{rnd.randrange(1, 999)}만" + rnd.choice(["", f"{rnd.randrange(1, 9)}천", str(rnd.randrange(1, 9999))]) + rnd.choice(["", "원"]))
        elif kind == 2:
            samples.append(f"{rnd.randrange(1, 99)}억" + rnd.choice(["", f"{rnd.randrange(1, 9999)}만"]))
        elif kind == 3:
            samples.append(f"{rnd.randrange(1, 99)}.{rnd.randrange(1, 9)}만")
        else:
            samples.append(f"{rnd.uniform(0, 100):.{rnd.randrange(0, 3)}f}%")
    js_n = node_eval("%s.map(s=>C.normalizeNumInput(s))" % json.dumps(samples, ensure_ascii=False))
    for s_, r_ in zip(samples, js_n):
        e = py_normalize(s_)
        check(f"normalize({s_})", e is not None and re.fullmatch(r"\d+(\.\d+)?", r_) is not None and Decimal(r_) == e, f"js={r_} py={e}")

    print(f"[파이썬 독립 재계산 대조] {count}건 중 불일치 {fails}건 (주문 {len(cases)}건 × 1건·매장·월, 역산 {solved}건, 숫자 입력 {len(samples)}건)")
    return fails == 0, count


def main():
    ok_node, n_node = run_node_tests()
    ok_cross, n_cross = (False, 0)
    if shutil.which("node"):
        try:
            ok_cross, n_cross = cross_check()
        except Exception as e:  # noqa: BLE001
            print(f"[실패] 대조 중 오류: {e}")
    proc = subprocess.run([sys.executable, os.path.join(ROOT, "verify.py")], cwd=ROOT,
                          capture_output=True, text=True, encoding="utf-8", errors="replace")
    sys.stdout.write(proc.stdout + proc.stderr)
    ok_verify = proc.returncode == 0
    all_ok = ok_node and ok_cross and ok_verify
    print(f"\n결과: {'전부 통과' if all_ok else '실패 있음'} "
          f"(node {n_node}건, 대조 {n_cross}건, verify {'통과' if ok_verify else '실패'})")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
