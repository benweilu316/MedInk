# -*- coding: utf-8 -*-
"""
build.py — 杏林词砚 (MedInk) One-Click Single-File EXE & Offline Preview Builder
1. Generates crisp multi-size Dunhuang vermilion seal app.ico
2. Bundles index.html + styles.css + fsrs6_engine.js + med_core.json (+ v3 expansions) + app.js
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


def render_seal_png(sz: int, rounded_circle: bool = False):
    from PIL import Image, ImageDraw, ImageFont
    font_candidates = [
        r"C:\Windows\Fonts\NotoSerifSC-VF.ttf",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
    ]
    font_path = next((p for p in font_candidates if pathlib.Path(p).exists()), None)
    img = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = max(1, sz // 16)
    r = (sz - pad * 2) // 2 if rounded_circle else max(3, sz // 5)
    d.rounded_rectangle([pad, pad, sz - pad - 1, sz - pad - 1], radius=r, fill=(150, 43, 23, 255))
    if sz >= 32:
        in_pad = max(3, sz // 10)
        bw = max(1, sz // 48)
        in_r = (sz - in_pad * 2) // 2 if rounded_circle else max(2, r - 3)
        d.rounded_rectangle(
            [in_pad, in_pad, sz - in_pad - 1, sz - in_pad - 1],
            radius=in_r,
            outline=(245, 239, 230, 175),
            width=bw,
        )
    glyph = "砚" if font_path else "M"
    fnt = ImageFont.truetype(font_path, int(sz * 0.52)) if font_path else ImageFont.load_default()
    bbox = d.textbbox((0, 0), glyph, font=fnt)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx = (sz - tw) / 2 - bbox[0]
    ty = (sz - th) / 2 - bbox[1] - (sz * 0.02)
    d.text((tx, ty), glyph, fill=(251, 247, 240, 255), font=fnt)
    return img, bool(font_path)


def generate_dunhuang_ico(out_ico: pathlib.Path):
    sizes = [256, 128, 64, 48, 32, 16]
    imgs = [render_seal_png(sz, False)[0] for sz in sizes]
    imgs[0].save(str(out_ico), format="ICO", sizes=[(s, s) for s in sizes], append_images=imgs[1:])
    print(f"ICO_OK: {out_ico} ({out_ico.stat().st_size} bytes)")


def sync_android_icons():
    res_dir = ROOT / "android" / "app" / "src" / "main" / "res"
    if not res_dir.exists():
        return
    probe_img, has_cjk_font = render_seal_png(192, False)
    existing_xxxhdpi = res_dir / "mipmap-xxxhdpi" / "ic_launcher.png"
    if existing_xxxhdpi.exists() and not has_cjk_font:
        print("ANDROID_ICONS_KEPT: existing CJK seal icons preserved")
        return
    densities = [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]
    for name, sz in densities:
        d = res_dir / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        render_seal_png(sz, False)[0].save(str(d / "ic_launcher.png"), format="PNG")
        render_seal_png(sz, True)[0].save(str(d / "ic_launcher_round.png"), format="PNG")
    print("ANDROID_ICONS_OK: mdpi..xxxhdpi generated")


def build_bundle() -> pathlib.Path:
    html = (SRC / "index.html").read_text(encoding="utf-8")
    css = (SRC / "styles.css").read_text(encoding="utf-8")
    fsrs = (SRC / "fsrs6_engine.js").read_text(encoding="utf-8")
    app = (SRC / "app.js").read_text(encoding="utf-8")
    lex_raw = (DATA / "med_core.json").read_text(encoding="utf-8")
    lex_obj = json.loads(lex_raw)

    # Merge specialized oncology/clinical expansion addons in priority order (preserving all original 450 IDs)
    addon_files = [
        ("CSC/TIME", DATA / "med_csc_time_addon.json", True),
        ("Oncology-v3", DATA / "med_oncology_v3.json", True),
        ("Clinical-v3", DATA / "med_clinical_v3.json", False),
    ]
    seen_words = {w["word"].strip().lower() for w in lex_obj.get("words", [])}
    seen_morphs = {m["affix"].strip().lower() for m in lex_obj.get("morphemes", [])}
    seen_cats = {c["id"] for c in lex_obj.get("categories", [])}
    priority_cats = []
    priority_words = []
    tail_cats = []
    tail_words = []
    for label, addon_path, prepend_priority in addon_files:
        if not addon_path.exists():
            continue
        addon = json.loads(addon_path.read_text(encoding="utf-8"))
        new_cats = [c for c in addon.get("categories", []) if c["id"] not in seen_cats]
        for c in new_cats:
            seen_cats.add(c["id"])
        if prepend_priority:
            priority_cats.extend(new_cats)
        else:
            tail_cats.extend(new_cats)
        added_m = 0
        for m in addon.get("morphemes", []):
            key_m = m["affix"].strip().lower()
            if key_m not in seen_morphs:
                lex_obj["morphemes"].append(m)
                seen_morphs.add(key_m)
                added_m += 1
        added_w = 0
        chunk_words = []
        for w in addon.get("words", []):
            key_w = w["word"].strip().lower()
            if key_w not in seen_words:
                chunk_words.append(w)
                seen_words.add(key_w)
                added_w += 1
        if prepend_priority:
            priority_words.extend(chunk_words)
        else:
            tail_words.extend(chunk_words)
        print(f"ADDON_MERGED[{label}]: +{added_w} words, +{added_m} morphemes")

    lex_obj["categories"] = priority_cats + lex_obj.get("categories", []) + tail_cats
    lex_obj["words"] = priority_words + lex_obj.get("words", []) + tail_words
    lex_obj.setdefault("meta", {})["word_count"] = len(lex_obj["words"])
    lex_obj["meta"]["morpheme_count"] = len(lex_obj["morphemes"])

    passages_path = DATA / "top_passages.json"
    passages_obj = json.loads(passages_path.read_text(encoding="utf-8")) if passages_path.exists() else {"meta": {"examiner_playbook": []}, "topics": [], "items": []}
    if not passages_obj.get("topics"):
        passages_obj["topics"] = [
            {"id": "csc_time", "label": "肿瘤干细胞与可塑性"},
            {"id": "tumor_immuno", "label": "肿瘤免疫与微环境"},
            {"id": "clinical_general", "label": "NEJM/Lancet 临床综合"},
        ]

    # Prepend 2026 frontier CNS + NEJM/Lancet passages and append v3 expansion passages
    seen_pids = {it["id"] for it in passages_obj.get("items", [])}
    seen_ptopics = {t["id"] for t in passages_obj.get("topics", [])}
    for label, ppath, prepend_flag in [
        ("FRONTIER_2026", DATA / "passages_2026_frontier.json", True),
        ("EXPANSION_V3", DATA / "passages_v3_expansion.json", False),
    ]:
        if not ppath.exists():
            continue
        ext = json.loads(ppath.read_text(encoding="utf-8"))
        for t in ext.get("topics", []):
            if t["id"] not in seen_ptopics:
                passages_obj["topics"].append(t)
                seen_ptopics.add(t["id"])
        ext_items = [it for it in ext.get("items", []) if it["id"] not in seen_pids]
        for it in ext_items:
            seen_pids.add(it["id"])
        if prepend_flag:
            passages_obj["items"] = ext_items + passages_obj.get("items", [])
        else:
            passages_obj["items"] = passages_obj.get("items", []) + ext_items
        print(f"{label}_MERGED: +{len(ext_items)} passages -> total {len(passages_obj['items'])} passages")
    passages_obj.setdefault("meta", {})["total_count"] = len(passages_obj["items"])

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

    android_www = ROOT / "android" / "app" / "src" / "main" / "assets" / "www"
    if (ROOT / "android" / "app").exists():
        android_www.mkdir(parents=True, exist_ok=True)
        (android_www / "index.html").write_text(bundled, encoding="utf-8")
        print(f"ANDROID_ASSET_SYNCED: {android_www / 'index.html'}")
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
    bundle_only = "--bundle-only" in sys.argv
    ico = SRC / "app.ico"
    if not bundle_only:
        generate_dunhuang_ico(ico)
    sync_android_icons()
    ui_bundle = build_bundle()
    if not bundle_only:
        compile_exe(ui_bundle, ico)
    print("BUILD_ALL_GREEN")
