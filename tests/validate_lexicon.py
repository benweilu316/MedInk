"""Validate the MedInk exam lexicon. Run directly, optionally with a JSON path."""

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter
from itertools import combinations
from pathlib import Path

DEFAULT = Path(__file__).resolve().parents[1] / "data" / "med_core.json"
CATEGORIES = {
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
GROUPS = (
    "dyspnea dysphagia dyspepsia dysplasia",
    "hypertrophy hyperplasia atrophy metaplasia",
    "ileum ilium",
    "bacteremia septicemia viremia",
    "ischemia infarction hemorrhage thrombosis embolism",
    "incidence prevalence morbidity mortality",
    "efficacy effectiveness efficiency",
    "adjuvant neoadjuvant palliative",
    "remission relapse recurrence exacerbation",
    "pharmacokinetics pharmacodynamics",
    "nephropathy neuropathy",
    "pericarditis endocarditis myocarditis",
    "anabolism catabolism",
    "hypoxia hypoxemia hypercapnia",
)
WORD_KEYS = ("id word ipa pos cn plain_cn exam_note category category_label freq morphemes "
             "collocations sentence_en sentence_zh confusables")
PLAIN_BAN_PREFIX = re.compile(r"^(?:通俗来说|简单来说|简单说就是|说白了就是|指的是|是指|也就是|即)")
HAN = re.compile(r"[\u3400-\u9fff]")
TOKEN = re.compile(r"[A-Za-z]+(?:[-‐‑'’][A-Za-z]+)*")
JUNK = re.compile(
    r"\b(?:todo|tbd|fixme|lorem ipsum|placeholder|xxx+|n/a)\b|待补|待定|待填|占位符|"
    r"示例句子|例句待|暂无|此处填写|这里填写|"
    r"(?:this|it) is (?:a |an )?(?:study|example|sentence) (?:about|of|for)\b",
    re.I,
)
MOJIBAKE = re.compile(r"[\uFFFD\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u206F]"
                      r"|锟斤拷|ï»¿|â€|Ã[\x80-\xbf]|Â[\x80-\xbf]|\?{2,}|鈥[滃濆濈]|馃")


def unique_keys(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复 JSON 键 {key!r}")
        obj[key] = value
    return obj


def reject_constant(token):
    raise ValueError(f"非标准 JSON 常量 {token}")


def parse(raw):
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys,
                      parse_constant=reject_constant)


def forms(head, pos):
    """Conservative spelling rules for the inflections used in this glossary."""
    result = {head}
    if not head or pos not in {"n.", "v.", "vt.", "vi."}:
        return result
    y = re.search(r"[^aeiou]y$", head)
    if y:
        result.add(head[:-1] + "ies")
    else:
        result.add(head + ("es" if head.endswith(("s", "x", "z", "ch", "sh")) else "s"))
    if pos == "n.":
        for ending, plural in (("sis", "ses"), ("um", "a"), ("us", "i"), ("a", "ae"),
                               ("ix", "ices"), ("ex", "ices")):
            if head.endswith(ending):
                result.add(head[:-len(ending)] + plural)
    else:
        result.add(head[:-1] + "ied" if y else head + ("d" if head.endswith("e") else "ed"))
        result.add((head[:-1] if head.endswith("e") else head) + "ing")
    return result


def pct(n, total):
    return f"{n}/{total} ({100*n/total if total else 0:.2f}%)"


def validate(data):
    errors = []
    ids, affixes, names = set(), set(), set()
    sentences, translations, notes, frames, plains = set(), set(), set(), set(), set()
    edges, used = set(), set()
    counts, levels = Counter(), Counter()
    misses, stem_misses, lengths = [], [], []
    exact = linked = mapped_parts = parts = collocations = 0

    def check(condition, msg):
        if not condition:
            errors.append(msg)

    def obj(value, keys, loc):
        if not isinstance(value, dict):
            errors.append(f"{loc} 应为对象")
            return {}
        missing = set(keys.split()) - value.keys()
        extra = value.keys() - set(keys.split())
        if missing or extra:
            errors.append(f"{loc} 缺少 {sorted(missing)}，多余 {sorted(extra)}")
        return value

    def string(row, key, loc, zh=False):
        value = row.get(key)
        label = f"{loc}.{key}"
        if not isinstance(value, str) or not value.strip():
            errors.append(f"{label} 应为非空字符串")
            return ""
        if (value.strip() != value or not value.isprintable() or MOJIBAKE.search(value)
                or any(unicodedata.category(c) in {"Co", "Cs"} for c in value)):
            errors.append(f"{label} 含首尾空白、不可见字符或疑似乱码")
        check(not JUNK.search(value), f"{label} 疑似占位内容")
        if zh:
            check(HAN.search(value), f"{label} 缺中文")
        return value

    def array(row, key, loc, minimum):
        value = row.get(key)
        if not isinstance(value, list):
            errors.append(f"{loc}.{key} 应为数组")
            return []
        check(len(value) >= minimum, f"{loc}.{key} 少于 {minimum} 条")
        return value

    def unique(seen, value, label):
        norm = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
        if norm in seen:
            errors.append(f"{label} 重复 {value!r}")
        seen.add(norm)

    root = obj(data, "meta categories morphemes words", "$")
    words = array(root, "words", "$", 320)
    morphs = array(root, "morphemes", "$", 72)
    check(len(morphs) <= 85, "词素表超过 85 条")
    cats = array(root, "categories", "$", len(CATEGORIES))
    meta = obj(root.get("meta"), "name version target_exam word_count morpheme_count", "meta")
    for key, expected in (
        ("name", "临床医学核心词库"), ("version", "1.0.0"),
        ("target_exam", "临床医学博士入学考试与高阶医学文献阅读（专业英语·翻译与阅读）"),
        ("word_count", len(words)), ("morpheme_count", len(morphs)),
    ):
        check(type(meta.get(key)) is type(expected) and meta[key] == expected,
              f"meta.{key} 应为 {expected!r}")

    cat_ids = set()
    for i, item in enumerate(cats):
        loc = f"categories[{i}]"
        cat = obj(item, "id label desc", loc)
        name = string(cat, "id", loc)
        unique(cat_ids, name, loc)
        check(CATEGORIES.get(name) == string(cat, "label", loc, True), f"{loc} 分类或标签错误")
        string(cat, "desc", loc, True)
    check(cat_ids == CATEGORIES.keys(), "分类表须与规定的十个模块完全一致")

    for i, item in enumerate(morphs):
        loc = f"morphemes[{i}]"
        m = obj(item, "id affix type meaning origin note", loc)
        mid = string(m, "id", loc)
        unique(ids, mid, loc + ".id")
        check(re.fullmatch(r"m_[a-z0-9_]+", mid), f"{loc} 词素 ID 格式错误")
        unique(affixes, string(m, "affix", loc), loc + ".affix")
        check(string(m, "type", loc) in {"root", "prefix", "suffix"}, f"{loc}.type 无效")
        string(m, "meaning", loc, True)
        string(m, "origin", loc)
        string(m, "note", loc, True)

    for i, item in enumerate(words):
        loc = f"words[{i}]"
        w = obj(item, WORD_KEYS, loc)
        head = string(w, "word", loc)
        loc += f"({head})"
        key = head.casefold()
        unique(names, head, loc + ".word")
        check(re.fullmatch(r"[A-Za-z]+(?:[- ][A-Za-z]+)*", head), f"{loc} 词头格式错误")
        wid = string(w, "id", loc)
        unique(ids, wid, loc + ".id")
        check(wid == "w_" + re.sub("[- ]", "_", key), f"{loc} ID 与词头不符")
        cat = string(w, "category", loc)
        counts[cat] += 1
        check(CATEGORIES.get(cat) == string(w, "category_label", loc, True),
              f"{loc} 分类或标签不匹配")
        freq = w.get("freq")
        if type(freq) is int and freq in (3, 4, 5):
            levels[freq] += 1
        else:
            errors.append(f"{loc}.freq 只能是整数 3、4、5")
        ipa = string(w, "ipa", loc)
        # æ, ð, ŋ and θ are outside the Unicode IPA Extensions block.
        check(re.fullmatch(r"/[a-zæðŋθɐ-ʯˈˌː.\u0300-\u036f]+/", ipa)
              and re.search(r"[aeiouæɑɒɔəɛɚɜɝɪʊʌ]", ipa), f"{loc}.ipa 音标格式错误")
        pos = string(w, "pos", loc)
        string(w, "cn", loc, True)
        plain = string(w, "plain_cn", loc, True)
        unique(plains, plain, loc + ".plain_cn")
        check(12 <= len(HAN.findall(plain)) <= 40 and len(plain) <= 48,
              f"{loc}.plain_cn 长度须为 12–40 汉字且总长 ≤48（实际 {len(HAN.findall(plain))} 汉字 / {len(plain)} 字符）")
        check(not PLAIN_BAN_PREFIX.search(plain), f"{loc}.plain_cn 禁止使用模板套话开头")
        unique(notes, string(w, "exam_note", loc, True), loc + ".exam_note")
        en = string(w, "sentence_en", loc)
        zh = string(w, "sentence_zh", loc, True)
        unique(sentences, re.sub(r"[^\w]+", " ", en), loc + ".sentence_en")
        unique(translations, zh, loc + ".sentence_zh")
        tokens = TOKEN.findall(en)
        lengths.append(len(tokens))
        check(12 <= len(tokens) <= 28 and not HAN.search(en),
              f"{loc} 英文例句应为 12–28 词，实际 {len(tokens)}")
        # Check actual lexical boundaries, not just the first five letters.
        variants = sorted(forms(key, pos), key=len, reverse=True)
        match = re.compile(r"\b(?:" + "|".join(map(re.escape, variants)) + r")\b", re.I)
        if re.search(r"\b" + re.escape(key) + r"\b", en, re.I):
            exact += 1
        elif not match.search(en):
            misses.append(head)
        if key[:5] not in en.casefold():
            stem_misses.append(head)
        frame = re.sub(r"\W+", " ", match.sub("_term_", en))
        unique(frames, frame, loc + ".例句句式")

        local = set()
        for j, item2 in enumerate(array(w, "morphemes", loc, 1)):
            here = f"{loc}.morphemes[{j}]"
            part = obj(item2, "part meaning", here)
            name = string(part, "part", here)
            unique(local, name, here)
            string(part, "meaning", here, True)
            parts += 1
            if name.casefold() in affixes:
                used.add(name.casefold())
                mapped_parts += 1
        linked += bool(local & affixes)

        coll = set()
        for j, item2 in enumerate(array(w, "collocations", loc, 2)):
            here = f"{loc}.collocations[{j}]"
            phrase = obj(item2, "en zh", here)
            text = string(phrase, "en", here)
            check(len(TOKEN.findall(text)) >= 2 and not HAN.search(text), f"{here} 英文搭配无效")
            check(match.search(text), f"{here} 搭配未命中目标词或词形")
            unique(coll, text, here)
            string(phrase, "zh", here, True)
            collocations += 1

        peers = set()
        for j, item2 in enumerate(array(w, "confusables", loc, 1)):
            here = f"{loc}.confusables[{j}]"
            peer = obj(item2, "word diff", here)
            target = string(peer, "word", here)
            unique(peers, target, here)
            check(key != target.casefold(), f"{here} 易混词自指")
            string(peer, "diff", here, True)
            edges.add((key, target.casefold()))

    for cat in CATEGORIES:
        check(counts[cat] >= 25, f"{cat} 仅 {counts[cat]} 词，至少需要 25 词")
    for a, b in sorted(edges):
        check(b in names, f"{a} 指向未收录的易混词 {b}")
        check((b, a) in edges, f"缺少反向辨析 {b} → {a}")
    required = {tuple(sorted(pair)) for group in GROUPS
                for pair in combinations(group.split(), 2)}
    pairs = {(a, b) for a, b in edges if a < b and (b, a) in edges}
    for a, b in sorted(required - pairs):
        errors.append(f"重点词组缺少双向辨析 {a} ↔ {b}")
    n = len(words)
    if misses:
        errors.append("例句未命中整词或词形 " + ", ".join(misses))
    if stem_misses:
        errors.append("例句未命中前五字符 " + ", ".join(stem_misses))
    report = [
        f"词条 {n}，去重词头 {len(names)}，词素 {len(morphs)}，双语搭配 {collocations}",
        f"重复 ID {n + len(morphs) - len(ids)}，重复 affix {len(morphs) - len(affixes)}，"
        f"去重译文 {len(translations)}，去重考点 {len(notes)}",
        " | ".join(f"{label} {counts[c]}" for c, label in CATEGORIES.items()),
        "频级 " + "，".join(f"{f} 级 {levels[f]}" for f in (5, 4, 3)),
        f"例句原词 {pct(exact, n)}，含词形 {pct(n-len(misses), n)}，"
        f"前五字符 {pct(n-len(stem_misses), n)}，未匹配 {len(set(misses + stem_misses))}",
        f"英文例句去重 {len(sentences)}，句长 {min(lengths, default=0)}–{max(lengths, default=0)} 词",
        f"含可反查词素的词条 {pct(linked, n)}，词素引用命中 {pct(mapped_parts, parts)}，"
        f"词素表被引用 {pct(len(used), len(morphs))}",
        f"双向易混词对 {len(pairs)}（有向引用 {len(edges)}），"
        f"指定 {len(GROUPS)} 组覆盖 {pct(len(required & pairs), len(required))}",
    ]
    return report, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, nargs="?", default=DEFAULT)
    path = parser.parse_args().path
    try:
        report, errors = validate(parse(path.read_bytes()))
    except (OSError, ValueError, RecursionError) as exc:
        report, errors = [], [f"{path} 无法读取为标准 UTF-8 JSON，{exc}"]
    status = f"FAIL ({len(errors)} 项)" if errors else "PASS"
    output = "\n".join(report + [f"ERROR {err}" for err in errors] + [status, ""])
    sys.stdout.buffer.write(output.encode("utf-8", errors="backslashreplace"))
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
