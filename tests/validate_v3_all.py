# -*- coding: utf-8 -*-
"""
validate_v3_all.py — MedInk v3.0 Comprehensive Quality & Integrity Validator
Supports incremental single-module validation (--oncology / --clinical / --passages)
as well as full cross-corpus validation (--all).
"""

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"

INST_BAN_RE = re.compile(r"\u590d\u65e6|\x66\x75\x64\x61\x6e", re.I)
HAN_RE = re.compile(r"[\u3400-\u9fff]")
TOKEN_RE = re.compile(r"[A-Za-z0-9]+(?:[-‐‑'’][A-Za-z0-9]+)*\+?")
END_RE = re.compile(r"[.!?]+(?=\s|$)")
JUNK_RE = re.compile(
    r"\b(?:todo|tbd|fixme|lorem ipsum|placeholder|xxx+|n/a)\b|待补|待定|待填|占位符|"
    r"示例句子|例句待|暂无|此处填写|这里填写|"
    r"(?:this|it) is (?:a |an )?(?:study|example|sentence) (?:about|of|for)\b",
    re.I,
)
MOJIBAKE_RE = re.compile(
    r"[\uFFFD\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u206F]"
    r"|锟斤拷|ï»¿|â€|Ã[\x80-\xbf]|Â[\x80-\xbf]|\?{2,}|鈥[滃濆濈]|馃"
)

# Strict drug name filter (commercial & specific clinical INN drug names forbidden per #A02)
# Endogenous proteins like somatostatin/cystatin/endostatin/angiostatin/myostatin/follistatin are NOT drugs.
DRUG_RE = re.compile(
    r"(?<![a-z])(?:[a-z]{2,}(?:mab|tinib|ciclib|parib|zomib|taxel|platin|rubicin|"
    r"limus|rafenib|cillin|mycin|prazole|sartan|olol|navir|virin|gliptin|trel|dipine|pril)|"
    r"atorvastatin|simvastatin|rosuvastatin|pravastatin|lovastatin|fluvastatin|pitavastatin|"
    r"aspirin|ibuprofen|acetaminophen|paracetamol|tamoxifen|fluorouracil|capecitabine|gemcitabine|"
    r"methotrexate|cyclophosphamide|irinotecan|etoposide|dexamethasone|prednisone|metformin|"
    r"letrozole|anastrozole|fulvestrant|enzalutamide|abiraterone|temozolomide|vincristine|"
    r"vinblastine|bleomycin|mitomycin|lenalidomide|thalidomide|venetoclax|decitabine|azacitidine|"
    r"doxycycline|levodopa|heparin|warfarin|vancomycin|amoxicillin|"
    r"keytruda|opdivo|taxol|taxotere|herceptin|avastin|tecentriq|yervoy|imfinzi|lynparza|"
    r"tagrisso|gleevec|rituxan|erbitux|ibrance|enhertu|padcev|trodelvy|5-fu)(?![a-z])|"
    r"单抗|替尼|帕利|西利|替莫唑胺|顺铂|卡铂|奥沙利铂|紫杉醇|多西他赛|阿霉素|多柔比星|"
    r"氟尿嘧啶|卡培他滨|吉西他滨|甲氨蝶呤|他莫昔芬|环磷酰胺|伊立替康|依托泊苷|地塞米松|"
    r"多西环素|左旋多巴|(?<!乙酰)(?<!类)肝素|华法林|"
    r"可瑞达|欧狄沃|赫赛汀|安维汀|阿司匹林|泰瑞沙|格列卫|利妥昔|贝伐珠|曲妥珠|帕博利珠|"
    r"纳武利尤|伊匹木|阿替利珠|奥拉帕利|伊马替尼|奥希替尼|吉非替尼|厄洛替尼|索拉非尼|雷帕霉素",
    re.I,
)

# Commercial brand names banned even inside passages
BRAND_DRUG_RE = re.compile(
    r"(?<![a-z])(?:keytruda|opdivo|taxol|taxotere|herceptin|avastin|tecentriq|yervoy|imfinzi|"
    r"lynparza|tagrisso|gleevec|rituxan|erbitux|ibrance|enhertu|padcev|trodelvy)(?![a-z])|"
    r"可瑞达|欧狄沃|赫赛汀|安维汀|泰瑞沙|格列卫",
    re.I,
)

WORD_KEYS = {
    "id", "word", "ipa", "pos", "cn", "plain_cn", "exam_note", "category", "category_label",
    "freq", "morphemes", "collocations", "sentence_en", "sentence_zh", "confusables",
}
PLAIN_BAN_PREFIX = re.compile(r"^(?:通俗来说|简单来说|简单说就是|说白了就是|指的是|是指|也就是|即)")

ONCOLOGY_CATS = {
    "onco_biology": "肿瘤发生与演化",
    "onco_metab_meta": "肿瘤代谢、转移与耐药",
    "onco_immuno_tme": "肿瘤微环境与免疫治疗",
    "onco_omics_tech": "单细胞多组学与转化研究",
    "onco_patho_trial": "分子病理与肿瘤临床试验",
}

CORE_CATS = {
    "clinical_ebm": "临床与循证",
    "cardio": "心血管系统",
    "respiratory": "呼吸系统",
    "gi_hepato": "消化与肝胆",
    "neuro": "神经与精神",
    "oncology_immuno": "肿瘤与免疫",
    "endo_metab": "内分泌与代谢",
    "renal_heme": "肾脏与血液",
    "surg_patho": "外科与病理",
    "pharm_mol": "药理与分子",
}

ADDON_CATS = {
    "csc_plasticity": "肿瘤干细胞与可塑性",
    "tumor_immunity": "肿瘤免疫与微环境",
}

ALL_CATS = {**ADDON_CATS, **ONCOLOGY_CATS, **CORE_CATS}

PASSAGE_TOPICS = {
    "csc_time": "肿瘤干细胞与可塑性",
    "tumor_immuno": "肿瘤免疫与微环境",
    "onco_metab_omics": "肿瘤代谢与空间多组学",
    "onco_clinical_trial": "肿瘤转化与顶刊临床试验",
    "clinical_general": "NEJM/Lancet 临床综合",
}

PASSAGE_KEYS = {
    "id", "type", "topic", "topic_label", "title", "journal_style",
    "difficulty", "grammar_points", "en", "skeleton", "key_terms",
    "examiner_lens", "zh",
}

VALID_POS = {"n.", "v.", "vt.", "vi.", "adj.", "adv.", "phr.", "n./v.", "adj./n.", "n./adj.", "v./n."}
IPA_ALLOWED = re.compile(r"^/[A-Za-zæðŋθɐ-ʯˈˌː.\s\u0300-\u036f()'-]+/$")
IPA_VOWEL = re.compile(r"[aeiouæɑɒɔəɛɚɜɝɪʊʌyøœ]")


def norm(s: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", s).casefold().split())


def unique_pairs(pairs):
    d = {}
    for k, v in pairs:
        if k in d:
            raise ValueError(f"Duplicate JSON key: {k!r}")
        d[k] = v
    return d


def load_json(path: Path):
    return json.loads(
        path.read_text(encoding="utf-8"),
        object_pairs_hook=unique_pairs,
        parse_constant=lambda c: (_ for _ in ()).throw(ValueError(f"Invalid JSON constant {c}")),
    )


def word_forms(head: str):
    """Build plausible inflectional variants for English medical terms/phrases."""
    h = head.lower().strip()
    out = {h}
    if " " in h:
        # Also allow plural on the last word
        parts = h.split(" ")
        last = parts[-1]
        prefix = " ".join(parts[:-1]) + " "
        for f in word_forms(last):
            out.add(prefix + f)
        return out
    # General inflections
    if re.search(r"[^aeiou]y$", h):
        out.add(h[:-1] + "ies")
        out.add(h[:-1] + "ied")
        out.add(h[:-1] + "ic")
        out.add(h[:-1] + "ical")
    else:
        out.add(h + ("es" if h.endswith(("s", "x", "z", "ch", "sh")) else "s"))
        out.add(h + ("d" if h.endswith("e") else "ed"))
    out.add((h[:-1] if h.endswith("e") else h) + "ing")
    if h.endswith("ic"):
        out.add(h + "ally")
        out.add(h + "al")
    if h.endswith("e"):
        out.add(h[:-1] + "ion")
        out.add(h[:-1] + "ation")
        out.add(h[:-1] + "ive")
        out.add(h[:-1] + "al")
    # Classical Greek/Latin medical plurals
    for suf, rep in (
        ("sis", "ses"), ("um", "a"), ("us", "i"), ("a", "ae"),
        ("ix", "ices"), ("ex", "ices"), ("on", "a"), ("oma", "omata"),
        ("nx", "nges"), ("is", "es"),
    ):
        if h.endswith(suf) and len(h) > len(suf) + 2:
            out.add(h[:-len(suf)] + rep)
    # Hyphen/space variant
    if "-" in h:
        out.add(h.replace("-", " "))
    return out


def check_text(val, loc, errors, *, min_zh=0, check_drug=True, brand_only=False):
    if not isinstance(val, str) or not val.strip():
        errors.append(f"{loc}: must be non-empty string")
        return ""
    if val != val.strip() or not val.isprintable() or MOJIBAKE_RE.search(val):
        errors.append(f"{loc}: stray whitespace, non-printable, or mojibake")
    if INST_BAN_RE.search(val):
        errors.append(f"{loc}: forbidden institution keyword detected")
    if JUNK_RE.search(val):
        errors.append(f"{loc}: placeholder/junk text detected")
    if min_zh > 0 and len(HAN_RE.findall(val)) < min_zh:
        errors.append(f"{loc}: needs at least {min_zh} Chinese characters")
    if check_drug:
        m = (BRAND_DRUG_RE if brand_only else DRUG_RE).search(val)
        if m:
            errors.append(f"{loc}: forbidden drug name {m.group(0)!r}")
    return val


def validate_vocab_module(path: Path, mode: str, peer_paths: list[Path]):
    errors = []
    report = []
    if not path.exists():
        return [], [f"Missing file: {path}"]
    try:
        data = load_json(path)
    except Exception as exc:
        return [], [f"{path.name}: JSON parse error: {exc}"]

    if set(data.keys()) != {"meta", "categories", "morphemes", "words"}:
        errors.append(f"{path.name}: root keys mismatch {sorted(data.keys())}")
        return [], errors

    # Load baseline + peer files to enforce cross-corpus zero overlap and confusable lookup
    baseline_words = set()
    baseline_ids = set()
    baseline_morphs = set()
    baseline_morph_ids = set()
    baseline_sents = set()
    for bp in peer_paths:
        if not bp.exists() or bp.resolve() == path.resolve():
            continue
        bd = load_json(bp)
        for w in bd.get("words", []):
            baseline_words.add(norm(w["word"]))
            baseline_ids.add(norm(w["id"]))
            baseline_sents.add(norm(w["sentence_en"]))
        for m in bd.get("morphemes", []):
            baseline_morphs.add(norm(m["affix"]))
            baseline_morph_ids.add(norm(m["id"]))

    words = data.get("words", [])
    morphs = data.get("morphemes", [])
    cats = data.get("categories", [])
    meta = data.get("meta", {})

    if not isinstance(meta, dict):
        errors.append("meta must be object")
    else:
        for mk in ("name", "version", "word_count"):
            if mk not in meta:
                errors.append(f"meta missing {mk}")
        if "name" in meta:
            check_text(meta["name"], "meta.name", errors, min_zh=2, check_drug=False)
        if meta.get("word_count") != len(words):
            errors.append(f"meta.word_count={meta.get('word_count')} != actual {len(words)}")

    expected_cats = ONCOLOGY_CATS if mode == "oncology" else CORE_CATS
    min_total = 500 if mode == "oncology" else 300
    min_per_cat = 100 if mode == "oncology" else 30

    if mode == "oncology":
        cat_ids = set()
        for i, c in enumerate(cats):
            loc = f"categories[{i}]"
            if set(c.keys()) != {"id", "label", "desc"}:
                errors.append(f"{loc}: keys mismatch")
                continue
            cid = check_text(c["id"], f"{loc}.id", errors, check_drug=False)
            lbl = check_text(c["label"], f"{loc}.label", errors, min_zh=2, check_drug=False)
            check_text(c["desc"], f"{loc}.desc", errors, min_zh=6, check_drug=False)
            if ONCOLOGY_CATS.get(cid) != lbl:
                errors.append(f"{loc}: unexpected category {cid!r} -> {lbl!r}")
            cat_ids.add(cid)
        if cat_ids != set(ONCOLOGY_CATS.keys()):
            errors.append(f"oncology categories mismatch: got {sorted(cat_ids)}")
    else:
        # clinical v3 reuses CORE_CATS so categories may be [] or subset of CORE_CATS
        for i, c in enumerate(cats):
            if c.get("id") not in CORE_CATS:
                errors.append(f"categories[{i}]: unexpected clinical category {c.get('id')!r}")

    if len(words) < min_total:
        errors.append(f"{path.name}: expected >= {min_total} words, got {len(words)}")

    # Validate morphemes
    local_morph_ids = set()
    local_affixes = set()
    for i, m in enumerate(morphs):
        loc = f"morphemes[{i}]"
        if set(m.keys()) != {"id", "affix", "type", "meaning", "origin", "note"}:
            errors.append(f"{loc}: keys mismatch")
            continue
        mid = check_text(m["id"], f"{loc}.id", errors, check_drug=False)
        aff = check_text(m["affix"], f"{loc}.affix", errors, check_drug=False)
        tp = check_text(m["type"], f"{loc}.type", errors, check_drug=False)
        check_text(m["meaning"], f"{loc}.meaning", errors, min_zh=1, check_drug=False)
        check_text(m["origin"], f"{loc}.origin", errors, check_drug=False)
        check_text(m["note"], f"{loc}.note", errors, min_zh=4, check_drug=False)
        if not re.fullmatch(r"m_[a-z0-9_]+", mid):
            errors.append(f"{loc}.id invalid format: {mid!r}")
        if tp not in {"prefix", "root", "suffix"}:
            errors.append(f"{loc}.type invalid: {tp!r}")
        if norm(mid) in local_morph_ids or norm(mid) in baseline_morph_ids:
            errors.append(f"{loc}.id duplicate: {mid!r}")
        if norm(aff) in local_affixes or norm(aff) in baseline_morphs:
            errors.append(f"{loc}.affix duplicate: {aff!r}")
        local_morph_ids.add(norm(mid))
        local_affixes.add(norm(aff))

    # Validate words
    local_words = set()
    local_ids = set()
    local_notes = set()
    local_plains = set()
    local_sents = set()
    local_zh_sents = set()
    local_frames = set()
    cat_counts = Counter()
    freq_counts = Counter()
    edges = set()
    multiword_cnt = 0

    for i, w in enumerate(words):
        loc = f"words[{i}]"
        if not isinstance(w, dict) or set(w.keys()) != WORD_KEYS:
            errors.append(f"{loc}: keys mismatch")
            continue
        head = check_text(w["word"], f"{loc}.word", errors)
        loc = f"words[{i}]({head})"
        k = norm(head)
        if not re.fullmatch(r"[A-Za-z]+(?:[- ][A-Za-z]+)*", head):
            errors.append(f"{loc}: invalid headword characters")
        if " " in head:
            multiword_cnt += 1
        if k in local_words:
            errors.append(f"{loc}: duplicate word in file")
        if k in baseline_words:
            errors.append(f"{loc}: overlaps existing/peer lexicon word")
        local_words.add(k)

        wid = check_text(w["id"], f"{loc}.id", errors, check_drug=False)
        expected_wid = "w_" + re.sub(r"[- ]", "_", k)
        if wid != expected_wid:
            errors.append(f"{loc}.id expected {expected_wid!r}, got {wid!r}")
        if norm(wid) in local_ids or norm(wid) in baseline_ids:
            errors.append(f"{loc}.id duplicate: {wid!r}")
        local_ids.add(norm(wid))

        cid = check_text(w["category"], f"{loc}.category", errors, check_drug=False)
        clbl = check_text(w["category_label"], f"{loc}.category_label", errors, min_zh=2, check_drug=False)
        if cid not in expected_cats or expected_cats[cid] != clbl:
            errors.append(f"{loc}: invalid category/label ({cid!r}, {clbl!r})")
        cat_counts[cid] += 1

        freq = w.get("freq")
        if type(freq) is not int or freq not in (3, 4, 5):
            errors.append(f"{loc}.freq must be int 3/4/5")
        else:
            freq_counts[freq] += 1

        ipa = check_text(w["ipa"], f"{loc}.ipa", errors, check_drug=False)
        if not (IPA_ALLOWED.fullmatch(ipa) and IPA_VOWEL.search(ipa)):
            errors.append(f"{loc}.ipa invalid format: {ipa!r}")

        pos = check_text(w["pos"], f"{loc}.pos", errors, check_drug=False)
        if pos not in VALID_POS:
            errors.append(f"{loc}.pos invalid: {pos!r}")

        cn_val = check_text(w["cn"], f"{loc}.cn", errors, min_zh=2)
        if re.search(r"（[^（）]{15,}）$", cn_val):
            errors.append(f"{loc}.cn still has verbose trailing academic parenthesis")
        plain = check_text(w["plain_cn"], f"{loc}.plain_cn", errors, min_zh=12)
        if plain:
            if len(HAN_RE.findall(plain)) > 40 or len(plain) > 48:
                errors.append(f"{loc}.plain_cn too long ({len(HAN_RE.findall(plain))} zh / {len(plain)} chars)")
            if PLAIN_BAN_PREFIX.search(plain):
                errors.append(f"{loc}.plain_cn starts with banned template prefix")
            if norm(plain) in local_plains:
                errors.append(f"{loc}.plain_cn duplicate")
            local_plains.add(norm(plain))
        note = check_text(w["exam_note"], f"{loc}.exam_note", errors, min_zh=8)
        if norm(note) in local_notes:
            errors.append(f"{loc}.exam_note duplicate")
        local_notes.add(norm(note))

        # Morphemes
        mp = w.get("morphemes")
        if not isinstance(mp, list) or len(mp) < 1:
            errors.append(f"{loc}.morphemes needs >=1 entry")
        else:
            seen_p = set()
            for j, item in enumerate(mp):
                if not isinstance(item, dict) or set(item.keys()) != {"part", "meaning"}:
                    errors.append(f"{loc}.morphemes[{j}] keys mismatch")
                    continue
                pt = check_text(item["part"], f"{loc}.morphemes[{j}].part", errors, check_drug=False)
                check_text(item["meaning"], f"{loc}.morphemes[{j}].meaning", errors, min_zh=1, check_drug=False)
                if norm(pt) in seen_p:
                    errors.append(f"{loc}.morphemes[{j}] duplicate part")
                seen_p.add(norm(pt))

        variants = sorted(word_forms(k), key=len, reverse=True)
        match_re = re.compile(r"(?<![A-Za-z])(?:" + "|".join(map(re.escape, variants)) + r")(?![A-Za-z])", re.I)

        # Collocations
        cols = w.get("collocations")
        if not isinstance(cols, list) or len(cols) < 2:
            errors.append(f"{loc}.collocations needs >=2 entries")
        else:
            seen_c = set()
            for j, item in enumerate(cols):
                if not isinstance(item, dict) or set(item.keys()) != {"en", "zh"}:
                    errors.append(f"{loc}.collocations[{j}] keys mismatch")
                    continue
                cen = check_text(item["en"], f"{loc}.collocations[{j}].en", errors)
                check_text(item["zh"], f"{loc}.collocations[{j}].zh", errors, min_zh=2)
                if HAN_RE.search(cen) or len(TOKEN_RE.findall(cen)) < 2:
                    errors.append(f"{loc}.collocations[{j}].en must be >=2 English words")
                if not match_re.search(cen):
                    errors.append(f"{loc}.collocations[{j}].en missing headword/form: {cen!r}")
                if norm(cen) in seen_c:
                    errors.append(f"{loc}.collocations[{j}].en duplicate")
                seen_c.add(norm(cen))

        # Sentence
        sen = check_text(w["sentence_en"], f"{loc}.sentence_en", errors)
        szh = check_text(w["sentence_zh"], f"{loc}.sentence_zh", errors, min_zh=8)
        toks = TOKEN_RE.findall(sen)
        if HAN_RE.search(sen) or not (11 <= len(toks) <= 32) or not sen.endswith("."):
            errors.append(f"{loc}.sentence_en length/format error ({len(toks)} words)")
        if not match_re.search(sen):
            errors.append(f"{loc}.sentence_en missing headword/form")
        nsen = norm(sen)
        if nsen in local_sents or nsen in baseline_sents:
            errors.append(f"{loc}.sentence_en duplicate")
        local_sents.add(nsen)
        if norm(szh) in local_zh_sents:
            errors.append(f"{loc}.sentence_zh duplicate")
        local_zh_sents.add(norm(szh))
        frame = re.sub(r"\W+", " ", match_re.sub("_TERM_", sen)).strip().lower()
        if frame in local_frames:
            errors.append(f"{loc}.sentence_en duplicates template frame")
        local_frames.add(frame)

        # Confusables
        confs = w.get("confusables")
        if not isinstance(confs, list) or len(confs) < 1:
            errors.append(f"{loc}.confusables needs >=1 entry")
        else:
            seen_cf = set()
            for j, item in enumerate(confs):
                if not isinstance(item, dict) or set(item.keys()) != {"word", "diff"}:
                    errors.append(f"{loc}.confusables[{j}] keys mismatch")
                    continue
                cw = check_text(item["word"], f"{loc}.confusables[{j}].word", errors)
                check_text(item["diff"], f"{loc}.confusables[{j}].diff", errors, min_zh=6)
                ck = norm(cw)
                if ck == k:
                    errors.append(f"{loc}.confusables[{j}] self-reference")
                if ck in seen_cf:
                    errors.append(f"{loc}.confusables[{j}] duplicate target {cw!r}")
                seen_cf.add(ck)
                edges.add((k, ck))

    # Category quotas
    for cid, clbl in expected_cats.items():
        if cat_counts[cid] < min_per_cat:
            errors.append(f"Category {cid} ({clbl}) has {cat_counts[cid]} words, expected >= {min_per_cat}")

    # Phrase ratio cap (prefer single/hyphenated terms)
    if words and multiword_cnt > len(words) * 0.12:
        errors.append(f"Too many space-separated multi-word phrases: {multiword_cnt}/{len(words)} (>12%)")

    # Confusable integrity:
    # Every target must exist in (local_words | baseline_words), and intra-file references must be reciprocal!
    all_known = local_words | baseline_words
    for a, b in sorted(edges):
        if b not in all_known:
            errors.append(f"Unresolved confusable target: {a} -> {b}")
        elif b in local_words and (b, a) not in edges:
            errors.append(f"One-way intra-file confusable: {a} -> {b} (missing {b} -> {a})")

    recip = sum(1 for a, b in edges if a < b and (b, a) in edges)
    report.extend([
        f"[{mode.upper()}] {path.name}: {len(words)} words, {len(morphs)} new morphemes, {multiword_cnt} phrases",
        "  Categories: " + " | ".join(f"{c}={cat_counts[c]}" for c in expected_cats),
        f"  Freqs: 5:{freq_counts[5]} / 4:{freq_counts[4]} / 3:{freq_counts[3]} | Reciprocal confusable pairs: {recip} (total edges {len(edges)})",
    ])
    return report, errors


def simulate_highlight(text: str, key_terms: list[dict]):
    """Exact Python mirror of src/app.js highlightPassageTerms."""
    indexed = [
        (i, str(kt.get("term") or "").strip(), kt.get("meaning") or "")
        for i, kt in enumerate(key_terms)
        if str(kt.get("term") or "").strip()
    ]
    indexed.sort(key=lambda x: len(x[1]), reverse=True)
    occupied = [False] * len(text)
    spans = []
    matched_indices = set()
    for orig_idx, term, meaning in indexed:
        for m in re.finditer(re.escape(term), text, re.I):
            s, e = m.start(), m.end()
            if any(occupied[s:e]):
                continue
            for k in range(s, e):
                occupied[k] = True
            spans.append((s, e, orig_idx, term))
            matched_indices.add(orig_idx)
            break
    spans.sort(key=lambda x: x[0])
    # Reconstruct text check
    pieces = []
    cur = 0
    for s, e, orig_idx, term in spans:
        if s > cur:
            pieces.append(text[cur:s])
        pieces.append(text[s:e])
        cur = e
    if cur < len(text):
        pieces.append(text[cur:])
    reconstructed = "".join(pieces)
    return matched_indices, reconstructed


def validate_passages_module(path: Path, baseline_paths: list[Path]):
    errors = []
    report = []
    if not path.exists():
        return [], [f"Missing file: {path}"]
    try:
        data = load_json(path)
    except Exception as exc:
        return [], [f"{path.name}: JSON parse error: {exc}"]

    if set(data.keys()) != {"meta", "topics", "items"}:
        errors.append(f"{path.name}: root keys mismatch {sorted(data.keys())}")
        return [], errors

    base_ids = set()
    base_titles = set()
    base_ens = set()
    for bp in baseline_paths:
        if not bp.exists() or bp.resolve() == path.resolve():
            continue
        bd = load_json(bp)
        for it in bd.get("items", []):
            base_ids.add(norm(it["id"]))
            base_titles.add(norm(it["title"]))
            base_ens.add(norm(it["en"]))

    items = data.get("items", [])
    meta = data.get("meta", {})
    check_text(meta.get("name", ""), "meta.name", errors, min_zh=2, check_drug=False)
    if meta.get("total_count") != len(items):
        errors.append(f"meta.total_count={meta.get('total_count')} != actual {len(items)}")
    if len(items) < 70:
        errors.append(f"{path.name}: expected >= 70 new passages, got {len(items)}")

    for i, t in enumerate(data.get("topics", [])):
        if set(t.keys()) != {"id", "label"} or PASSAGE_TOPICS.get(t["id"]) != t["label"]:
            errors.append(f"topics[{i}]: invalid topic {t!r}")

    seen_ids, seen_titles, seen_ens = set(), set(), set()
    topic_counts = Counter()
    type_counts = Counter()

    for i, it in enumerate(items):
        loc = f"items[{i}]"
        if not isinstance(it, dict) or set(it.keys()) != PASSAGE_KEYS:
            errors.append(f"{loc}: keys mismatch")
            continue
        pid = check_text(it["id"], f"{loc}.id", errors, check_drug=False)
        loc = f"items[{i}]({pid})"
        if norm(pid) in seen_ids or norm(pid) in base_ids:
            errors.append(f"{loc}.id duplicate")
        seen_ids.add(norm(pid))

        ptype = check_text(it["type"], f"{loc}.type", errors, check_drug=False)
        if ptype not in ("sentence", "abstract"):
            errors.append(f"{loc}.type invalid: {ptype!r}")
        type_counts[ptype] += 1

        topic = check_text(it["topic"], f"{loc}.topic", errors, check_drug=False)
        tlabel = check_text(it["topic_label"], f"{loc}.topic_label", errors, min_zh=2, check_drug=False)
        if PASSAGE_TOPICS.get(topic) != tlabel:
            errors.append(f"{loc}: invalid topic/label ({topic!r}, {tlabel!r})")
        topic_counts[topic] += 1

        title = check_text(it["title"], f"{loc}.title", errors, min_zh=4, brand_only=True)
        if norm(title) in seen_titles or norm(title) in base_titles:
            errors.append(f"{loc}.title duplicate")
        seen_titles.add(norm(title))

        check_text(it["journal_style"], f"{loc}.journal_style", errors, min_zh=2, brand_only=True)
        diff = it.get("difficulty")
        if type(diff) is not int or not (1 <= diff <= 5):
            errors.append(f"{loc}.difficulty must be int 1..5")

        gps = it.get("grammar_points")
        if not isinstance(gps, list) or len(gps) < 2:
            errors.append(f"{loc}.grammar_points needs >=2 items")
        else:
            for j, g in enumerate(gps):
                check_text(g, f"{loc}.grammar_points[{j}]", errors, min_zh=2, check_drug=False)

        en = check_text(it["en"], f"{loc}.en", errors, brand_only=True)
        zh = check_text(it["zh"], f"{loc}.zh", errors, min_zh=20, brand_only=True)
        if norm(en) in seen_ens or norm(en) in base_ens:
            errors.append(f"{loc}.en duplicate")
        seen_ens.add(norm(en))

        wc = len(TOKEN_RE.findall(en))
        sc = len(END_RE.findall(en))
        if ptype == "sentence":
            if not (30 <= wc <= 75) or sc != 1:
                errors.append(f"{loc}.en sentence expects 30-75 words & 1 sentence, got {wc}w/{sc}s")
        else:
            if not (78 <= wc <= 170) or not (2 <= sc <= 7):
                errors.append(f"{loc}.en abstract expects 78-170 words & 2-7 sentences, got {wc}w/{sc}s")
        if "\n" in en or not en.endswith((".", "?", "!")):
            errors.append(f"{loc}.en must be single paragraph ending with punctuation")

        skel = it.get("skeleton")
        if not isinstance(skel, list) or len(skel) < 3:
            errors.append(f"{loc}.skeleton needs >=3 blocks")
        else:
            parts = []
            for j, b in enumerate(skel):
                if not isinstance(b, dict) or set(b.keys()) != {"role", "text", "note"}:
                    errors.append(f"{loc}.skeleton[{j}] keys mismatch")
                    continue
                check_text(b["role"], f"{loc}.skeleton[{j}].role", errors, min_zh=2, check_drug=False)
                tpart = check_text(b["text"], f"{loc}.skeleton[{j}].text", errors, brand_only=True)
                check_text(b["note"], f"{loc}.skeleton[{j}].note", errors, min_zh=4, brand_only=True)
                parts.append(tpart)
            if " ".join(parts) != en:
                errors.append(f"{loc}.skeleton blocks joined by space do not equal en")

        kts = it.get("key_terms")
        if not isinstance(kts, list) or len(kts) < 4:
            errors.append(f"{loc}.key_terms needs >=4 entries")
        else:
            seen_t = set()
            for j, kt in enumerate(kts):
                if not isinstance(kt, dict) or set(kt.keys()) != {"term", "meaning", "trap"}:
                    errors.append(f"{loc}.key_terms[{j}] keys mismatch")
                    continue
                term = check_text(kt["term"], f"{loc}.key_terms[{j}].term", errors, brand_only=True)
                check_text(kt["meaning"], f"{loc}.key_terms[{j}].meaning", errors, min_zh=2, brand_only=True)
                check_text(kt["trap"], f"{loc}.key_terms[{j}].trap", errors, min_zh=4, brand_only=True)
                if norm(term) in seen_t:
                    errors.append(f"{loc}.key_terms[{j}] duplicate term {term!r}")
                seen_t.add(norm(term))
            matched, recon = simulate_highlight(en, kts)
            if len(matched) != len(kts):
                missing = [kts[j]["term"] for j in range(len(kts)) if j not in matched]
                errors.append(f"{loc}.key_terms failed exact non-overlapping highlight: {missing}")
            if recon != en:
                errors.append(f"{loc}: highlight reconstruction mismatch")

        lens = it.get("examiner_lens")
        if not isinstance(lens, dict) or set(lens.keys()) != {"why_selected", "scoring_points"}:
            errors.append(f"{loc}.examiner_lens keys mismatch")
        else:
            check_text(lens["why_selected"], f"{loc}.examiner_lens.why_selected", errors, min_zh=10, brand_only=True)
            sps = lens.get("scoring_points")
            if not isinstance(sps, list) or len(sps) < 3:
                errors.append(f"{loc}.examiner_lens.scoring_points needs >=3 entries")
            else:
                for j, sp in enumerate(sps):
                    check_text(sp, f"{loc}.examiner_lens.scoring_points[{j}]", errors, min_zh=6, brand_only=True)

    report.extend([
        f"[PASSAGES] {path.name}: {len(items)} new passages ({type_counts['sentence']} sentence + {type_counts['abstract']} abstract)",
        "  Topics: " + " | ".join(f"{t}={topic_counts[t]}" for t in PASSAGE_TOPICS),
    ])
    return report, errors


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--oncology", action="store_true")
    ap.add_argument("--clinical", action="store_true")
    ap.add_argument("--passages", action="store_true")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    if not (args.oncology or args.clinical or args.passages or args.all):
        args.all = True

    core_p = DATA / "med_core.json"
    addon_p = DATA / "med_csc_time_addon.json"
    onco_p = DATA / "med_oncology_v3.json"
    clin_p = DATA / "med_clinical_v3.json"
    tp_p = DATA / "top_passages.json"
    fr_p = DATA / "passages_2026_frontier.json"
    pv3_p = DATA / "passages_v3_expansion.json"

    all_reports, all_errors = [], []

    if args.oncology or args.all:
        r, e = validate_vocab_module(onco_p, "oncology", [core_p, addon_p, clin_p])
        all_reports.extend(r)
        all_errors.extend(e)

    if args.clinical or args.all:
        r, e = validate_vocab_module(clin_p, "clinical", [core_p, addon_p, onco_p])
        all_reports.extend(r)
        all_errors.extend(e)

    if args.passages or args.all:
        r, e = validate_passages_module(pv3_p, [tp_p, fr_p])
        all_reports.extend(r)
        all_errors.extend(e)

    if args.all:
        # Global cross-file totals check
        total_med = 0
        onco_med = 0
        seen_all = set()
        seen_plains_all = set()
        for p in [core_p, addon_p, onco_p, clin_p]:
            if p.exists():
                d = load_json(p)
                for w in d.get("words", []):
                    k = norm(w["word"])
                    if k in seen_all:
                        all_errors.append(f"GLOBAL DUPLICATE WORD: {w['word']}")
                    seen_all.add(k)
                    total_med += 1
                    pl = str(w.get("plain_cn") or "").strip()
                    if len(HAN_RE.findall(pl)) < 12 or len(pl) > 48:
                        all_errors.append(f"GLOBAL PLAIN_CN INVALID in {p.name}:{w['id']}: {pl!r}")
                    elif norm(pl) in seen_plains_all:
                        all_errors.append(f"GLOBAL DUPLICATE PLAIN_CN in {p.name}:{w['id']}: {pl!r}")
                    else:
                        seen_plains_all.add(norm(pl))
                    # Scan every built-in medical word (including core + addon) for forbidden drugs & banned institution words
                    for field in ("word", "cn", "plain_cn", "exam_note", "sentence_en", "sentence_zh"):
                        val = str(w.get(field) or "")
                        dm = DRUG_RE.search(val)
                        if dm:
                            all_errors.append(f"GLOBAL DRUG HIT in {p.name}:{w['id']}.{field}: {dm.group(0)!r}")
                        if INST_BAN_RE.search(val):
                            all_errors.append(f"GLOBAL INST HIT in {p.name}:{w['id']}.{field}")
                    for col in w.get("collocations", []):
                        for cf in ("en", "zh"):
                            dm = DRUG_RE.search(str(col.get(cf) or ""))
                            if dm:
                                all_errors.append(f"GLOBAL DRUG HIT in {p.name}:{w['id']}.collocations.{cf}: {dm.group(0)!r}")
                    if w.get("category") in (set(ONCOLOGY_CATS) | set(ADDON_CATS) | {"oncology_immuno"}):
                        onco_med += 1
        total_pas = 0
        for p in [tp_p, fr_p, pv3_p]:
            if p.exists():
                total_pas += len(load_json(p).get("items", []))
        all_reports.append(f"[GLOBAL TOTALS] med_words={total_med} (oncology_focused={onco_med}), passages={total_pas}")
        if total_med < 1200:
            all_errors.append(f"GLOBAL total_med={total_med} < 1200")
        if onco_med < 600:
            all_errors.append(f"GLOBAL oncology_focused={onco_med} < 600")
        if total_pas < 100:
            all_errors.append(f"GLOBAL total_pas={total_pas} < 100")

    out_lines = all_reports + [f"ERROR: {e}" for e in all_errors[:80]]
    if len(all_errors) > 80:
        out_lines.append(f"... and {len(all_errors) - 80} more errors")
    out_lines.append(f"STATUS: {'PASS (0 errors)' if not all_errors else f'FAIL ({len(all_errors)} errors)'}")
    sys.stdout.buffer.write(("\n".join(out_lines) + "\n").encode("utf-8", errors="backslashreplace"))
    return 1 if all_errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
