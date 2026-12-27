# -*- coding: utf-8 -*-
"""
build.py — 杏林词砚 (MedInk) One-Click Single-File EXE & Offline Preview Builder
1. Generates crisp multi-size Dunhuang vermilion seal app.ico
2. Bundles index.html + styles.css + fsrs6_engine.js + med_fudan_core.json + app.js
   into dist/MedInk_Preview.html (zero-dependency offline preview)
3. Compiles true PerMonitorV2 High-DPI standalone dist/MedInk_杏林词砚.exe via .NET csc.exe
4. Runs `MedInk_杏林词砚.exe --selftest` for hard automated gate verification
"""
import json
import pathlib
import shutil
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(__file__).resolve().parent
SRC = ROOT / "src"
DATA = ROOT / "data"
LIB = ROOT / "lib"
DIST = ROOT / "dist"
DIST.mkdir(parents=True, exist_ok=True)


def generate_dunhuang_ico(out_ico: pathlib.Path):
    from PIL import Image, ImageDraw, ImageFont
    sizes = [256, 128, 64, 48, 32, 16]
    imgs = []
    font_candidates = [
        r"C:\Windows\Fonts\NotoSerifSC-VF.ttf",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ]
    font_path = next((p for p in font_candidates if pathlib.Path(p).exists()), None)

    for sz in sizes:
        img = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        pad = max(1, sz // 16)
        r = max(3, sz // 5)
        # Dunhuang vermilion seal square with subtle warm ivory inner frame
        d.rounded_rectangle([pad, pad, sz - pad - 1, sz - pad - 1], radius=r, fill=(150, 43, 23, 255))
        if sz >= 32:
            in_pad = max(3, sz // 10)
            bw = max(1, sz // 48)
            d.rounded_rectangle(
                [in_pad, in_pad, sz - in_pad - 1, sz - in_pad - 1],
                radius=max(2, r - 3),
                outline=(245, 239, 230, 175),
                width=bw,
            )
        # Draw clean character '砚' or 'M'
        glyph = "砚" if font_path else "M"
        if font_path:
            fnt = ImageFont.truetype(font_path, int(sz * 0.52))
        else:
            fnt = ImageFont.load_default()
        bbox = d.textbbox((0, 0), glyph, font=fnt)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        tx = (sz - tw) / 2 - bbox[0]
        ty = (sz - th) / 2 - bbox[1] - (sz * 0.02)
        d.text((tx, ty), glyph, fill=(251, 247, 240, 255), font=fnt)
        imgs.append(img)

    imgs[0].save(str(out_ico), format="ICO", sizes=[(s, s) for s in sizes], append_images=imgs[1:])
    print(f"ICO_OK: {out_ico} ({out_ico.stat().st_size} bytes)")


def build_bundle() -> pathlib.Path:
    html = (SRC / "index.html").read_text(encoding="utf-8")
    css = (SRC / "styles.css").read_text(encoding="utf-8")
    fsrs = (SRC / "fsrs6_engine.js").read_text(encoding="utf-8")
    app = (SRC / "app.js").read_text(encoding="utf-8")
    lex_raw = (DATA / "med_fudan_core.json").read_text(encoding="utf-8")
    lex_obj = json.loads(lex_raw)

    # Merge specialized CSC / Tumor Immunology & TIME addon if present (priority first in categories!)
    addon_path = DATA / "med_csc_time_addon.json"
    if addon_path.exists():
        addon = json.loads(addon_path.read_text(encoding="utf-8"))
        seen_words = {w["word"].strip().lower() for w in lex_obj.get("words", [])}
        seen_morphs = {m["affix"].strip().lower() for m in lex_obj.get("morphemes", [])}
        seen_cats = {c["id"] for c in lex_obj.get("categories", [])}
        # Put specialized CSC/TIME categories at the top so the user sees them immediately!
        new_cats = [c for c in addon.get("categories", []) if c["id"] not in seen_cats]
        lex_obj["categories"] = new_cats + lex_obj.get("categories", [])
        added_m = 0
        for m in addon.get("morphemes", []):
            if m["affix"].strip().lower() not in seen_morphs:
                lex_obj["morphemes"].append(m)
                seen_morphs.add(m["affix"].strip().lower())
                added_m += 1
        added_w = 0
        new_words = []
        for w in addon.get("words", []):
            if w["word"].strip().lower() not in seen_words:
                new_words.append(w)
                seen_words.add(w["word"].strip().lower())
                added_w += 1
        # Interleave specialized CSC/TIME words first with core general clinical words
        lex_obj["words"] = new_words + lex_obj.get("words", [])
        lex_obj.setdefault("meta", {})["word_count"] = len(lex_obj["words"])
        lex_obj["meta"]["morpheme_count"] = len(lex_obj["morphemes"])
        print(f"ADDON_MERGED: +{added_w} CSC/TIME words, +{added_m} morphemes -> total {len(lex_obj['words'])} words")

    passages_path = DATA / "fudan_passages.json"
    passages_obj = json.loads(passages_path.read_text(encoding="utf-8")) if passages_path.exists() else {"meta": {"examiner_playbook": []}, "topics": [], "items": []}

    # Prepend 2026 frontier CNS + NEJM/Lancet passages at the very top!
    frontier_path = DATA / "passages_2026_frontier.json"
    if frontier_path.exists():
        fr = json.loads(frontier_path.read_text(encoding="utf-8"))
        seen_pids = {it["id"] for it in passages_obj.get("items", [])}
        fr_items = [it for it in fr.get("items", []) if it["id"] not in seen_pids]
        passages_obj["items"] = fr_items + passages_obj.get("items", [])
        passages_obj.setdefault("meta", {})["total_count"] = len(passages_obj["items"])
        if not passages_obj.get("topics"):
            passages_obj["topics"] = [
                {"id": "csc_time", "label": "肿瘤干细胞与可塑性"},
                {"id": "tumor_immuno", "label": "肿瘤免疫与微环境"},
                {"id": "clinical_general", "label": "NEJM/Lancet 临床综合"},
            ]
        print(f"FRONTIER_2026_MERGED: +{len(fr_items)} passages -> total {len(passages_obj['items'])} passages")

    gen_books_path = DATA / "general_books.json"
    gen_books_obj = json.loads(gen_books_path.read_text(encoding="utf-8")) if gen_books_path.exists() else {"meta": {"books": []}, "books": {}}
    gen_total = sum(b.get("count", 0) for b in gen_books_obj.get("meta", {}).get("books", []))
    print(f"LEXICON_LOADED: med_words={len(lex_obj.get('words', []))}, general_books={gen_total}, morphemes={len(lex_obj.get('morphemes', []))}, passages={len(passages_obj.get('items', []))}")

    # Case-insensitive safe escape for </script> inside inline script blocks
    import re as _re
    def safe_script(code: str) -> str:
        return _re.sub(r"</script", r"<\\/script", code, flags=_re.IGNORECASE)

    lex_js = "window.MEDINK_LEXICON = " + json.dumps(lex_obj, ensure_ascii=False, separators=(",", ":")) + ";"
    gen_js = "window.MEDINK_GENERAL_BOOKS = " + json.dumps(gen_books_obj, ensure_ascii=False, separators=(",", ":")) + ";"
    pas_js = "window.MEDINK_PASSAGES = " + json.dumps(passages_obj, ensure_ascii=False, separators=(",", ":")) + ";"

    bundled = (
        html
        .replace("<!-- __INLINE_CSS__ -->", f"<style>\n{css}\n</style>")
        .replace("<!-- __INLINE_FSRS__ -->", f"<script>\n{safe_script(fsrs)}\n</script>")
        .replace("<!-- __INLINE_LEXICON__ -->", f"<script>\n{safe_script(lex_js)}\n</script>")
        .replace("<!-- __INLINE_GENERAL_BOOKS__ -->", f"<script>\n{safe_script(gen_js)}\n</script>")
        .replace("<!-- __INLINE_PASSAGES__ -->", f"<script>\n{safe_script(pas_js)}\n</script>")
        .replace("<!-- __INLINE_APP__ -->", f"<script>\n{safe_script(app)}\n</script>")
    )

    preview_html = DIST / "MedInk_Preview.html"
    preview_html.write_text(bundled, encoding="utf-8")
    print(f"BUNDLE_OK: {preview_html} ({round(preview_html.stat().st_size / 1024, 1)} KB)")
    return preview_html


def compile_exe(ui_bundle: pathlib.Path, ico_path: pathlib.Path) -> pathlib.Path:
    exe_out = DIST / "MedInk_杏林词砚.exe"
    # Gracefully request close only if target executable is currently running
    subprocess.run(["taskkill", "/IM", exe_out.name], capture_output=True)
    time.sleep(0.5)

    csc = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    wpf = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"

    cmd = [
        csc, "/nologo", "/target:winexe", "/platform:x64", "/optimize+", "/utf8output",
        f"/win32icon:{ico_path}",
        f"/win32manifest:{SRC / 'app.manifest'}",
        f"/resource:{ui_bundle},MedInk.UIHtml",
        f"/resource:{LIB / 'Microsoft.Web.WebView2.Core.dll'},MedInk.Wv2Core",
        f"/resource:{LIB / 'Microsoft.Web.WebView2.Wpf.dll'},MedInk.Wv2Wpf",
        f"/resource:{LIB / 'WebView2Loader.dll'},MedInk.Wv2Loader",
        f"/out:{exe_out}",
        f"/r:{LIB / 'Microsoft.Web.WebView2.Core.dll'}",
        f"/r:{LIB / 'Microsoft.Web.WebView2.Wpf.dll'}",
        f"/r:{wpf}\\PresentationFramework.dll",
        f"/r:{wpf}\\PresentationCore.dll",
        f"/r:{wpf}\\WindowsBase.dll",
        "/r:System.Xaml.dll",
        "/r:System.Drawing.dll",
        "/r:System.Windows.Forms.dll",
        "/r:System.Web.Extensions.dll",
        f"/r:{wpf}\\System.Speech.dll",
        str(SRC / "MedInkApp.cs"),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    print("COMPILE_RC:", r.returncode, "EXE_KB:", round(exe_out.stat().st_size / 1024, 1) if exe_out.exists() else 0)
    if r.stdout.strip():
        print("STDOUT:", r.stdout.strip())
    if r.stderr.strip():
        print("STDERR:", r.stderr.strip())
    if r.returncode != 0:
        sys.exit(r.returncode)

    st = subprocess.run([str(exe_out), "--selftest"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    print("SELFTEST_RC:", st.returncode, st.stdout.strip(), st.stderr.strip())
    if st.returncode != 0:
        sys.exit(st.returncode)
    return exe_out


if __name__ == "__main__":
    ico = SRC / "app.ico"
    generate_dunhuang_ico(ico)
    ui_bundle = build_bundle()
    compile_exe(ui_bundle, ico)
    print("BUILD_ALL_GREEN")
