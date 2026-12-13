#!/usr/bin/env python3
"""장면 보드 HTML 생성기. python3 gen.py 로 s1~s5.dc.html 을 만든다."""
from pathlib import Path

HERE = Path(__file__).parent
TOTAL = 5

CSS = """
body{margin:0}
*{box-sizing:border-box}
.cols{display:flex;gap:32px}
.col{width:872px;display:flex;flex-direction:column;gap:10px}
.tag{display:flex;align-items:center;gap:8px;font-size:13px;color:#5b5850}
.pill{padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.04em}
.pill.as{background:#e4e1d8;color:#3d3b35}
.pill.to{background:#1f3b57;color:#fff}
.leg{display:flex;flex-direction:column;gap:6px;font-size:14px;line-height:1.5;color:#2b2a26}
.ln{display:inline-flex;width:20px;height:20px;border-radius:50%;background:#d93a40;color:#fff;font-size:11px;font-weight:700;align-items:center;justify-content:center;margin-right:8px;vertical-align:1px}
.win{position:relative;width:872px;height:520px;border-radius:12px;overflow:hidden;box-shadow:0 2px 10px rgba(0,0,0,.18);background:#eceef1}
.mark{outline:2px solid #d93a40;outline-offset:3px;border-radius:10px}
.mn{position:absolute;width:24px;height:24px;border-radius:50%;background:#d93a40;color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,.35);z-index:6;line-height:1}
.call{position:absolute;background:#fff;color:#1d1c19;font-size:12.5px;line-height:1.45;padding:8px 10px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.3);z-index:7}
.gone{border:2px dashed #9a978c;background:rgba(255,255,255,.35)}
.mini{display:flex;align-items:center;gap:8px;height:24px;padding:0 8px;border-radius:6px;font-size:12px}
.mini.old{border:1px dashed #9a978c;color:#6b685f}
.mini.now{background:#1f3b57;color:#fff}
/* 앱 시안 */
.hdr{position:absolute;left:0;top:0;right:0;height:44px;background:#fbfbfc;border-bottom:1px solid #dcdfe4;display:flex;align-items:center;padding:0 14px;gap:8px;font-size:13px;color:#2b2f36}
.logo{font-weight:800;color:#2f6b3f;margin-right:6px}
.dd{padding:5px 10px;border-radius:7px;background:#eef0f3;font-weight:600}
.crumb{position:absolute;left:14px;top:54px;font-size:13px;color:#5d636c;background:#fff;padding:5px 10px;border-radius:7px;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.tabs{display:flex;gap:2px;align-items:flex-end;height:44px}
.tab{height:34px;padding:0 12px;display:flex;align-items:center;gap:8px;border-radius:8px 8px 0 0;background:#e6e9ee;color:#5d636c;font-size:12.5px}
.tab.on{background:#eceef1;color:#1d1c19;font-weight:600;box-shadow:0 -1px 0 #dcdfe4 inset}
.tab .x{color:#9aa0a8;font-size:11px}
.cork{position:absolute;background:#c9a26b;background-image:radial-gradient(#b48a52 1px,transparent 1.4px),radial-gradient(#d8b583 1px,transparent 1.4px);background-size:7px 7px,11px 11px;border:1px solid #b3925f}
.btitle{position:absolute;font-size:14px;font-weight:700;color:#7a7f87}
.memo{position:absolute;background:#fff6a8;box-shadow:0 2px 4px rgba(0,0,0,.25);font-size:11px;padding:6px;color:#3a3420;line-height:1.35}
.photo{position:absolute;background:linear-gradient(135deg,#9b4b38,#d79a5c);box-shadow:0 1px 3px rgba(0,0,0,.3);border:3px solid #fff}
.fcard{position:absolute;width:66px;height:54px}
.fcard .b{position:absolute;inset:8px 0 0 0;background:linear-gradient(#8ec6ef,#5aa3dd);border-radius:6px}
.fcard .t{position:absolute;left:0;top:2px;width:26px;height:10px;background:#7ab6e6;border-radius:4px 4px 0 0}
.fcard .n{position:absolute;left:0;right:0;top:26px;text-align:center;font-size:10px;font-weight:700;color:#173a63}
.dock{position:absolute;left:50%;transform:translateX(-50%);bottom:10px;height:46px;padding:0 10px;display:flex;gap:10px;align-items:center;background:rgba(255,255,255,.75);border:1px solid rgba(0,0,0,.08);border-radius:14px;box-shadow:0 4px 14px rgba(0,0,0,.15)}
.di{width:30px;height:30px;border-radius:8px;background:#d7dbe1;position:relative}
.di.f::before{content:"";position:absolute;inset:7px 4px 5px 4px;background:#5aa3dd;border-radius:3px}
.di.f::after{content:"";position:absolute;left:4px;top:5px;width:10px;height:4px;background:#7ab6e6;border-radius:2px 2px 0 0}
.finder{position:absolute;background:#2b2b2d;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.35);color:#e8e8ea;font-size:12px;overflow:hidden;display:flex}
.finder .side{width:150px;background:#323235;padding:30px 8px 8px;display:flex;flex-direction:column;gap:2px}
.finder .lights{position:absolute;left:12px;top:10px;display:flex;gap:6px}
.finder .lights i{width:10px;height:10px;border-radius:50%;background:#5a5a5e;display:block}
.finder .row{padding:4px 6px;border-radius:5px;display:flex;gap:6px;align-items:center;white-space:nowrap}
.finder .row.sel{background:#48484c}
.finder .sec{font-size:10px;color:#8e8e93;padding:8px 6px 2px}
.finder .main{flex:1;display:flex;flex-direction:column}
.finder .bar{height:38px;display:flex;align-items:center;padding:0 12px;gap:10px;font-weight:700;font-size:13px;border-bottom:1px solid #3a3a3d}
.finder .grid{display:flex;flex-wrap:wrap;gap:14px;padding:14px}
.finder .it{width:84px;display:flex;flex-direction:column;align-items:center;gap:5px;text-align:center;font-size:11.5px;padding:6px 2px;border-radius:7px}
.finder .it.sel{background:rgba(90,163,221,.25)}
.ico-f{width:52px;height:42px;position:relative}
.ico-f::before{content:"";position:absolute;inset:7px 0 0 0;background:linear-gradient(#8ec6ef,#5aa3dd);border-radius:5px}
.ico-f::after{content:"";position:absolute;left:0;top:2px;width:20px;height:8px;background:#7ab6e6;border-radius:3px 3px 0 0}
.ico-c{width:44px;height:44px;border-radius:6px;background:#c9a26b;background-image:radial-gradient(#b48a52 1px,transparent 1.4px);background-size:6px 6px;border:2px solid #f2f2f2;position:relative}
.ico-c.blank{background:#f4f4f4}
.sub{font-size:10px;color:#7fb3e6}
.share{display:inline-block;font-size:9.5px;padding:1px 5px;border-radius:5px;background:#2f6b3f;color:#fff;margin-left:4px}
.tree{font-size:15px;line-height:2;color:#2b2a26}
.phone{position:absolute;width:250px;height:500px;border-radius:30px;background:#111;padding:9px}
.phone .scr{position:relative;width:100%;height:100%;border-radius:22px;overflow:hidden;background:#eceef1}
"""


def board(n, title, action, as_src, to_src, as_win, to_win, as_leg, to_leg, foot):
    leg = lambda items: "".join(f'<div><span class="ln">{k}</span>{v}</div>' for k, v in items)
    return f"""<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>장면 {n}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700;800&amp;display=swap">
<style>{CSS}</style></head><body>
<div style="width:1840px;height:880px;padding:32px;background:#f5f3ee;font-family:'Noto Sans KR',-apple-system,sans-serif;color:#1d1c19;display:flex;flex-direction:column;gap:18px">
  <div style="display:flex;flex-direction:column;gap:6px">
    <div style="font-size:13px;font-weight:600;color:#6b685f">장면 {n} / {TOTAL}</div>
    <h1 style="margin:0;font-size:26px;font-weight:700">{title}</h1>
    <div style="font-size:15px;color:#4a4842">누르면: {action}</div>
  </div>
  <div class="cols">
    <div class="col"><div class="tag"><span class="pill as">AS-IS</span><span>{as_src}</span></div>
      <div class="win">{as_win}</div><div class="leg">{leg(as_leg)}</div></div>
    <div class="col"><div class="tag"><span class="pill to">TO-BE</span><span>{to_src}</span></div>
      <div class="win">{to_win}</div><div class="leg">{leg(to_leg)}</div></div>
  </div>
  <div style="font-size:12px;color:#6b685f;margin-top:auto">{foot}</div>
</div></body></html>"""


def mn(num, style="left:-34px;top:-6px"):
    return f'<span class="mn" style="{style}">{num}</span>'


def finder(style, side_rows, title, items, extra=""):
    rows = "".join(side_rows)
    its = "".join(items)
    return f"""<div class="finder" style="{style}">
  <div class="lights"><i></i><i></i><i></i></div>
  <div class="side">{rows}</div>
  <div class="main"><div class="bar"><span style="color:#8e8e93">‹ ›</span>{title}</div><div class="grid">{its}</div></div>{extra}
</div>"""


def it(kind, name, sub="", sel=False, extra=""):
    ico = {"f": '<div class="ico-f"></div>', "c": '<div class="ico-c"></div>', "cb": '<div class="ico-c blank"></div>'}[kind]
    s = f'<div class="sub">{sub}</div>' if sub else ""
    return f'<div class="it{" sel" if sel else ""}" style="position:relative">{ico}<div>{name}</div>{s}{extra}</div>'


def row(text, sel=False, indent=0):
    return f'<div class="row{" sel" if sel else ""}" style="padding-left:{6 + indent * 14}px">{text}</div>'


def dock(mark_html=""):
    return f'<div class="dock"><div class="di"></div><div class="di"></div><div class="di f" style="position:relative">{mark_html}</div><div class="di"></div><div class="di"></div></div>'


def canvas_bg(dim=False):
    # 실화면(사용자 스크린샷)을 창 크기에 맞게 잘라 쓴다. 폭 1100px 로 그리면 폴더 카드가 (618~684, 232~287)에 온다.
    op = "opacity:.55;" if dim else ""
    return f'<img src="../screens/canvas.png" style="position:absolute;width:1100px;left:-238px;top:-85px;{op}">'


TREE_SIDE = [
    '<div class="sec">공유받은 폴더</div>',
    row("📁 팀 기획 <span style='color:#8e8e93;font-size:10px'>지수</span>"),
    '<div class="sec">위치</div>',
    row("▾ root", True),
    row("🖼 동환", indent=1),
    row("▸ 📁 웨딩 <span class=share>3명</span>", indent=1),
    row("▸ 📁 일", indent=1),
]

# ── 장면 1 ─────────────────────────────────────────────
s1_as = (
    canvas_bg()
    + '<div class="mark" style="position:absolute;left:612px;top:226px;width:80px;height:68px">' + mn(1) + "</div>"
    + '<div class="call" style="left:420px;top:320px;width:250px">파일함은 캔버스 위 카드다. 깊은 파일함은 캔버스를 하나씩 들어가 봐야 찾는다.</div>'
    + dock('<span class="mark" style="position:absolute;inset:-2px">' + mn(2, "left:-12px;top:-30px") + "</span>")
    + '<div class="call" style="left:470px;top:430px;width:200px">도크 폴더 = 파일함 카드 만들기</div>'
)
s1_to = (
    canvas_bg(dim=True)
    + '<div class="gone" style="position:absolute;left:612px;top:226px;width:80px;height:68px;border-radius:10px">' + mn(1) + "</div>"
    + finder(
        "left:20px;top:40px;width:570px;height:370px",
        TREE_SIDE,
        "root",
        [it("cb", "동환", "기본 캔버스"), it("f", "웨딩", "2개 항목"), it("f", "일", "5개 항목"), it("c", "식전영상", "캔버스")],
        '<div class="mark" style="position:absolute;left:6px;top:28px;width:140px;height:202px">' + mn(3, "right:-12px;top:-12px") + "</div>",
    )
    + dock('<span class="mark" style="position:absolute;inset:-2px">' + mn(2, "left:-12px;top:-30px") + "</span>")
    + '<div class="call" style="left:620px;top:310px;width:220px">폴더 카드는 캔버스에서 사라진다. 폴더는 Finder 안에만 있다.</div>'
)
S1 = board(
    1, "폴더를 찾는다", "지금은 캔버스를 돌아다니며 파일함 카드를 찾는다. 바뀐 뒤에는 도크의 폴더 아이콘을 눌러 Finder를 연다",
    "지금 · 사용자 스크린샷(실화면) + 도크 시안", "바뀐 뒤 · 미구현 제안 (배경은 실화면)",
    s1_as, s1_to,
    [("1", "파일함이 캔버스 위 카드다 — 어디 뒀는지 캔버스를 돌아다녀야 찾는다."),
     ("2", "도크 폴더 아이콘은 파일함 카드를 새로 만든다."),
     ("3", "폴더 트리가 없다.")],
    [("1", "캔버스 위 폴더 카드가 사라진다 — 캔버스에는 메모·사진·메모판만 남는다."),
     ("2", "도크 폴더 아이콘이 Finder 창을 연다 — 어느 캔버스에 있든 한 번에 연다."),
     ("3", "사이드바 맨 위에 공유받은 폴더, 그 아래 내 폴더 트리가 있다 — 남이 준 폴더도 깊은 내 폴더도 바로 찾는다.")],
    "도크 모양은 시안이다(확인 안 됨). Finder 항목 이름은 예시다. 기본 캔버스 이름 \"동환\"은 계정 이름 예시다.",
)

# ── 장면 2 ─────────────────────────────────────────────
def canvas_content(dx=0, dy=0):
    return (
        f'<div class="btitle" style="left:{40+dx}px;top:{100+dy}px">식전영상 2</div>'
        f'<div class="cork" style="left:{40+dx}px;top:{124+dy}px;width:380px;height:220px"></div>'
        f'<div class="photo" style="left:{60+dx}px;top:{140+dy}px;width:120px;height:86px"></div>'
        f'<div class="photo" style="left:{200+dx}px;top:{140+dy}px;width:150px;height:86px;background:linear-gradient(135deg,#e2c13a,#9b7b2a)"></div>'
        f'<div class="memo" style="left:{62+dx}px;top:{240+dy}px;width:118px;height:70px;background:#fff">SCENE 06. 심사관의 고뇌</div>'
        f'<div class="memo" style="left:{210+dx}px;top:{240+dy}px;width:118px;height:70px;background:#fff">SCENE 07. 승인 불가</div>'
    )

s2_as = (
    '<div class="hdr"><span class="logo">moss</span>'
    '<span class="dd mark" style="position:relative">이름 없는 파일함 ▾' + mn(4, "left:-12px;top:-14px") + "</span>"
    '<span style="margin-left:auto;color:#8a9099">공유 · 내보내기</span></div>'
    '<div class="crumb mark" style="position:absolute">홈 › 이름 없는 파일함' + mn(5, "right:-14px;top:-12px;left:auto") + "</div>"
    + canvas_content(0, 20)
    + '<div class="call" style="left:470px;top:110px;width:330px"><div style="font-weight:700;margin-bottom:6px">파일함을 더블클릭하면 화면 전체가 바뀐다</div>'
    '<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:6px"><div class="mini old">캔버스 A (원래 보던 곳)</div><div class="mini now">파일함 안 캔버스로 들어감</div></div>'
    '돌아가려면 위의 경로 표시를 누른다. 두 캔버스를 오가려면 매번 들락날락한다.</div>'
)
s2_to = (
    '<div class="hdr" style="padding-left:14px;align-items:flex-end;padding-bottom:0"><span class="logo" style="align-self:center">moss</span>'
    '<div class="tabs mark" style="position:relative;outline-offset:0">'
    '<div class="tab">🖼 동환</div><div class="tab">🖼 식전영상 <span class="x">✕</span></div><div class="tab on">🖼 식전영상 2 <span class="x">✕</span></div>'
    + mn(4, "left:-12px;top:-2px") + "</div>"
    '<span style="margin-left:auto;color:#8a9099;align-self:center">공유 · 내보내기</span></div>'
    '<div class="gone" style="position:absolute;left:14px;top:54px;width:170px;height:28px;border-radius:7px;font-size:12px;color:#8a8f96;display:flex;align-items:center;justify-content:center">경로 표시 없음' + mn(5, "right:-14px;top:-12px") + "</div>"
    + canvas_content(0, 20)
    + finder(
        "left:440px;top:120px;width:410px;height:250px",
        [row("▾ root"), row("▸ 📁 웨딩", indent=1), row("▾ 📁 일", True, 1)],
        "일",
        [it("c", "식전영상"), it("c", "식전영상 2", sel=True), it("cb", "회의록")],
    )
    + '<div class="call" style="left:470px;top:385px;width:330px"><div style="font-weight:700;margin-bottom:6px">Finder에서 캔버스 파일을 더블클릭하면</div>'
    '<div style="display:flex;flex-direction:column;gap:4px"><div class="mini old">화면 전체가 바뀐다</div><div class="mini now">위쪽에 탭이 하나 열린다</div></div></div>'
)
S2 = board(
    2, "캔버스를 연다", "지금은 파일함 카드를 더블클릭해 들어간다. 바뀐 뒤에는 Finder의 캔버스 파일을 더블클릭한다",
    "지금 · 코드 기반 재구성 · 시안", "바뀐 뒤 · 미구현 제안",
    s2_as, s2_to,
    [("4", "헤더는 보드 하나를 고르는 드롭다운이다 — 한 번에 캔버스 하나만 본다."),
     ("5", "파일함 안에 들어가면 경로 표시가 생긴다 — 돌아가려면 경로를 눌러 나온다.")],
    [("4", "헤더가 탭 줄이 된다 — 피그마처럼 여러 캔버스를 탭으로 오간다."),
     ("5", "경로 표시가 없어진다 — 캔버스 안에 캔버스가 없기 때문이다.")],
    "헤더 배치와 색은 시안이다(확인 안 됨). 열린 탭과 순서는 기기마다 기억한다. 탭을 다 닫으면 기본 캔버스가 열린다.",
)

# ── 장면 3 ─────────────────────────────────────────────
drag_memo = '<div class="memo" style="left:{x}px;top:{y}px;width:96px;height:66px;transform:rotate(-6deg);box-shadow:0 10px 18px rgba(0,0,0,.35);z-index:4">SCENE 07. 승인 불가<br><span style="color:#8a7f4a">끌고 가는 중</span></div>'
s3_as = (
    '<div class="hdr"><span class="logo">moss</span><span class="dd">동환 ▾</span></div>'
    + canvas_content(0, 10)
    + '<div class="fcard mark" style="left:620px;top:250px;transform:scale(1.5);transform-origin:top left"><div class="t"></div><div class="b" style="top:12px"></div><div class="n">청첩장</div></div>'
    + '<span class="mn" style="left:586px;top:244px">6</span>'
    + drag_memo.format(x=560, y=300)
    + '<div class="call" style="left:470px;top:110px;width:320px">메모를 캔버스 위 파일함 카드에 떨군다. 옮길 곳이 카드로 같은 캔버스에 있어야 한다.</div>'
)
s3_to = (
    '<div class="hdr" style="align-items:flex-end;padding-bottom:0"><span class="logo" style="align-self:center">moss</span>'
    '<div class="tabs"><div class="tab on">🖼 동환</div>'
    '<div class="tab mark" style="position:relative;background:#cfe3f6;color:#173a63;font-weight:700;outline-offset:0">🖼 청첩장 <span class="x">✕</span>' + mn(6, "left:-12px;top:-14px") + "</div>"
    '<div class="tab">🖼 식전영상 <span class="x">✕</span></div></div></div>'
    + canvas_content(0, 10)
    + drag_memo.format(x=200, y=34)
    + finder(
        "left:470px;top:200px;width:380px;height:230px",
        [row("▾ root"), row("▾ 📁 웨딩", True, 1)],
        "웨딩",
        [it("c", "웨딩"), it("c", "모바일 청첩장", sel=True, extra='<span class="mn" style="left:-8px;top:-6px">7</span>')],
    )
    + '<div class="call" style="left:470px;top:60px;width:330px">탭 위에 떨구면 그 캔버스로 옮겨진다. Finder 안의 캔버스에 떨궈도 된다. ⌘Z로 되돌린다.</div>'
)
S3 = board(
    3, "메모를 다른 캔버스로 옮긴다", "지금은 메모를 파일함 카드 위로 끈다. 바뀐 뒤에는 탭이나 Finder 안의 캔버스 위로 끈다",
    "지금 · 코드 기반 재구성 · 시안", "바뀐 뒤 · 미구현 제안",
    s3_as, s3_to,
    [("6", "옮길 곳은 같은 캔버스에 놓인 파일함 카드뿐이다 — 다른 데 있는 캔버스로는 바로 못 보낸다.")],
    [("6", "탭 위에 떨구면 그 캔버스로 옮겨진다 — 열어 둔 캔버스끼리 바로 주고받는다."),
     ("7", "Finder 안의 캔버스 위에 떨궈도 옮겨진다 — 안 열린 캔버스로도 보낸다.")],
    "옮긴 카드는 도착 캔버스의 보이는 영역 가운데에 놓인다. 함께 옮긴 카드끼리의 연결선은 유지되고, 남는 카드와 이어진 선은 끊긴다.",
)

# ── 장면 4 ─────────────────────────────────────────────
s4_as = (
    '<div style="position:absolute;inset:0;background:#fff;padding:36px 44px">'
    '<div style="font-size:13px;color:#6b685f;margin-bottom:10px">지금 데이터: 캔버스 밑에 캔버스가 달린다 (파일함 카드 = 하위 캔버스)</div>'
    '<div class="tree">'
    '<div class="mark" style="position:relative;display:inline-block;padding:0 6px">🖼 내 벽' + mn(8) + "</div>"
    '<div style="padding-left:28px">├ 🖼 식전영상</div>'
    '<div style="padding-left:28px;position:relative"><span class="mark" style="position:relative;padding:0 6px">├ 🖼 웨딩 <span class="share">공유 3명</span>' + mn(9) + "</span></div>"
    '<div style="padding-left:62px">└ 🖼 청첩장 <span style="font-size:12px;color:#6b685f">← 웨딩 멤버에게 열림</span></div>'
    '<div style="padding-left:28px">└ 🖼 이름 없는 파일함</div>'
    "</div></div>"
)
s4_to = finder(
    "left:0;top:0;width:872px;height:520px;border-radius:0",
    [ '<div class="sec">위치</div>', row("▾ root", True), row("🖼 동환", indent=1), row("🖼 식전영상", indent=1),
      row("▾ 📁 웨딩 <span class=share>공유 3명</span>", indent=1), row("🖼 웨딩", indent=2), row("🖼 청첩장", indent=2),
      row("🖼 이름 없는 파일함", indent=1)],
    "root",
    [it("cb", "동환", "기본 캔버스", extra='<span class="mn" style="left:-6px;top:-6px">8</span>'),
     it("c", "식전영상"),
     it("f", "웨딩", "공유 · 2개 항목", extra='<span class="mn" style="left:-6px;top:-6px">9</span>'),
     it("c", "이름 없는 파일함")],
    '<div class="call" style="left:420px;top:230px;width:330px"><div style="font-weight:700;margin-bottom:6px">바꿀 때 규칙 하나</div>'
    '다른 캔버스를 품은 캔버스는 같은 이름의 폴더로 감싼다. 공유 멤버는 새 폴더로 옮겨 전처럼 연다. 기본 캔버스가 품은 것은 root로 올린다.</div>',
)
S4 = board(
    4, "기존 데이터와 공유가 바뀌는 모습", "업데이트 후 앱을 처음 열면 자동으로 바뀐다",
    "지금 · 코드 기반 재구성 · 시안", "바뀐 뒤 · 미구현 제안",
    s4_as, s4_to,
    [("8", "\"내 벽\"이 맨 위 캔버스이고 다른 캔버스가 그 밑에 달린다."),
     ("9", "공유 보드 밑 파일함은 부모를 통해 멤버에게 열린다.")],
    [("8", "\"내 벽\"은 root 안의 기본 캔버스가 된다 — 이름은 계정 이름이고, 지우거나 옮길 수 없다."),
     ("9", "공유하던 \"웨딩\"은 같은 이름의 폴더가 된다 — 멤버는 다시 초대받지 않고 그대로 연다.")],
    "메모·사진·연결선은 그대로 남는다. 예외: 캔버스 위 파일함 카드와 그 카드에 붙은 연결선은 지운다. 항목 이름은 예시다.",
)

# ── 장면 5 ─────────────────────────────────────────────
def phone(left, inner):
    return f'<div class="phone" style="left:{left}px;top:10px"><div class="scr">{inner}</div></div>'

ph_as = (
    '<div class="hdr" style="height:40px;font-size:12px"><span class="logo">moss</span><span class="dd mark" style="position:relative">동환 ▾' + mn(10, "left:-12px;top:-14px") + "</span></div>"
    '<div class="cork" style="left:14px;top:70px;width:200px;height:130px"></div>'
    '<div class="memo" style="left:24px;top:80px;width:80px;height:56px">컨셉 어떻게 정하지</div>'
    '<div class="fcard mark" style="left:140px;top:240px"><div class="t"></div><div class="b"></div><div class="n">이름 없음</div>' + mn(11, "left:-14px;top:-12px") + '</div>'
    '<div class="memo" style="left:20px;top:250px;width:90px;height:60px;background:#fff">파일함 안으로 들어가 봐야 내용이 보인다</div>'
)
ph_to = (
    '<div style="position:absolute;inset:0;background:#f2f2f7;font-size:12px;color:#1c1c1e">'
    '<div style="height:44px;display:flex;align-items:center;padding:0 12px;gap:8px;font-weight:600"><span style="color:#0a84ff">‹ root</span><span style="margin:0 auto 0 30px">웨딩</span></div>'
    '<div class="mark" style="position:relative;margin:4px 10px;background:#fff;border-radius:10px">'
    + "".join(f'<div style="display:flex;gap:10px;align-items:center;padding:9px 10px;border-bottom:1px solid #e5e5ea">{i} <span>{t}</span></div>'
              for i, t in [("📁", "사진 모음"), ("🖼", "웨딩"), ("🖼", "모바일 청첩장")])
    + mn(10, "left:-12px;top:-14px") + "</div>"
    '<div class="mark" style="position:absolute;left:56px;top:215px;width:150px;background:#fff;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.25)">'
    + "".join(f'<div style="padding:9px 12px;border-bottom:1px solid #e5e5ea">{t}</div>' for t in ["열기", "이름 바꾸기", "<b>옮기기…</b>", "삭제"])
    + mn(11, "right:-10px;top:-12px") + "</div>"
    '<div style="position:absolute;left:30px;top:192px;font-size:10.5px;color:#6b685f">"모바일 청첩장" 길게 누름</div>'
    "</div>"
)
s5_as = phone(80, ph_as) + '<div class="call" style="left:380px;top:120px;width:380px">모바일도 헤더 드롭다운으로 보드를 고르고, 파일함 카드를 눌러 들어간다.</div>'
s5_to = phone(80, ph_to) + (
    '<div class="call" style="left:380px;top:90px;width:400px"><div style="font-weight:700;margin-bottom:6px">Finder = 화면 전체를 덮는 목록</div>'
    'iOS 파일 앱처럼 폴더를 누르면 한 단계씩 들어가고, ‹ 로 나온다. 캔버스를 누르면 탭으로 열린다.</div>'
    '<div class="call" style="left:380px;top:230px;width:400px"><div style="font-weight:700;margin-bottom:6px">옮기기 = 길게 누르기</div>'
    '끌어 놓기 대신 길게 눌러 "옮기기…"를 고르고 대상 폴더를 고른다. 메모는 카드 메뉴의 "다른 캔버스로 옮기기"로 보낸다.</div>'
)
S5 = board(
    5, "모바일에서 폴더를 찾고 옮긴다", "지금은 헤더 드롭다운을 누른다. 바뀐 뒤에는 도크 폴더 아이콘으로 Finder를 연다",
    "지금 · 코드 기반 재구성 · 시안", "바뀐 뒤 · 미구현 제안",
    s5_as, s5_to,
    [("10", "보드는 드롭다운으로 고르고, 파일함 안은 들어가 봐야 보인다."),
     ("11", "파일함끼리 옮기려면 카드를 끌어야 한다.")],
    [("10", "폴더를 누르면 한 단계씩 들어간다 — 작은 화면에서도 폴더 안 폴더를 찾는다."),
     ("11", "길게 눌러 \"옮기기…\"를 고른다 — 손가락으로 끌지 않아도 옮긴다.")],
    "모바일 Finder 모양은 설계자 판단으로 정한 시안이다. 모바일 탭 줄은 가로로 밀어 넘긴다.",
)

for i, html in enumerate([S1, S2, S3, S4, S5], 1):
    (HERE / f"s{i}.dc.html").write_text(html)
print("ok")
