"""Read-only checks for the MedInk CSC/TIME supplement. Python 3, standard library.

Usage: python tests/validate_addon.py [addon.json] [--core core.json]
The frequency levels are editorial. These checks cannot establish authorship,
the accuracy of a translation or the pronunciation of a novel compound.
"""

import argparse
import itertools
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
META = {
    "name": "肿瘤干细胞与免疫微环境专精词库",
    "version": "1.0.0",
    "word_count": 100,
}
CATEGORIES = [
    {"id": "csc_plasticity", "label": "肿瘤干细胞与可塑性",
     "desc": "肿瘤干性、细胞可塑性、休眠耐药、细胞死亡与微环境生态位"},
    {"id": "tumor_immunity", "label": "肿瘤免疫与微环境",
     "desc": "T细胞耗竭、抗原提呈、免疫逃逸、髓系极化与三级淋巴结构"},
]
LABELS = {cat["id"]: cat["label"] for cat in CATEGORIES}
WORD_FIELDS = ("id word ipa pos cn plain_cn exam_note category category_label freq morphemes "
               "collocations sentence_en sentence_zh confusables")
PLAIN_BAN_PREFIX = re.compile(r"^(?:通俗来说|简单来说|简单说就是|说白了就是|指的是|是指|也就是|即)")

# Reviewed non-drug vocabulary for v1, grouped by stressed vowel. A new head
# requires review even if it has no INN stem (e.g. a brand name). The vowel
# is an independent check against plausible-looking but misplaced IPA.
STRESS_GROUPS = {
    "ɛ": """stemness quiescence asymmetric symmetric mesenchymal angiogenesis
            lymphangiogenesis senescence epigenetic effector regulatory memory
            immunoediting checkpoint epitope repertoire chimeric""",
    "ɪ": """plasticity lineage stiffness residual chemoresistance radioresistance
            signature inhibitory dendritic cytotoxicity lymphoid elicit""",
    "æ": """refractory enhancer anergy challenge neoantigen clonality
            granzyme chemotaxis trafficking inflammasome""",
    "ɑː": "remodeling autophagy orthotopic self-tolerance compartment monocyte complement adoptive",
    "ɔː": "dormancy organoid exhaustion",
    "eɪ": """differentiation dedifferentiation transdifferentiation heterogeneity matrix
             intravasation extravasation colonization methylation acetylation evasion
             surveillance infiltration blockade costimulation presentation
             cross-presentation activation polarization""",
    "oʊ": """pluripotency clonal subclonal stroma pyroptosis ferroptosis necroptosis
             chromatin reprogramming phagocytosis homing""",
    "uː": "self-renewal exclusion neutrophil recruit",
    "iː": "epithelial niche seeding xenograft naive",
    "aɪ": "microenvironment fibroblast bystander priming myeloid lysis",
    "ʌ": "mechanotransduction",
    "ɝ": "confer perforin tertiary germinal",
}
REVIEWED = {word: vowel for vowel, group in STRESS_GROUPS.items() for word in group.split()}
# Also scan free text, including example sentences. This extra screen is
# deliberately separate from the closed vocabulary check for headwords.
DRUG = re.compile(
    r"(?<![a-z])(?:[a-z]{2,}(?:mab|tinib|ciclib|parib|zomib|taxel|platin|rubicin|"
    r"limus|rafenib|cillin|mycin|prazole|sartan|olol|statin|navir|virin|gliptin)|"
    r"aspirin|ibuprofen|tamoxifen|fluorouracil|capecitabine|gemcitabine|methotrexate|"
    r"cyclophosphamide|irinotecan|etoposide|dexamethasone|metformin|letrozole|"
    r"keytruda|opdivo|taxol|taxotere|herceptin|avastin|tecentriq|yervoy|imfinzi|"
    r"lynparza|tagrisso|gleevec|5-fu)(?![a-z])|"
    r"单抗|替尼|帕利|顺铂|卡铂|奥沙利铂|紫杉醇|多西他赛|阿霉素|多柔比星|"
    r"氟尿嘧啶|他莫昔芬|环磷酰胺|可瑞达|欧狄沃|赫赛汀|安维汀|阿司匹林",
    re.I,
)
TRAPS = {
    "plasticity": ("可塑性",), "niche": ("生态位",), "naive": ("初始", "治疗"),
    "presentation": ("提呈", "临床表现"), "exhaustion": ("耗竭",),
    "priming": ("启动", "致敏"), "challenge": ("攻毒", "激发"),
    "compartment": ("细胞群", "间质区"), "signature": ("特征谱",),
    "exclusion": ("免疫排斥", "荒漠"), "quiescence": ("静息",),
    "refractory": ("耐药", "难治"), "stroma": ("间质", "基质"),
}
TOKEN = re.compile(r"[A-Za-z0-9]+(?:[-'’][A-Za-z0-9]+)*")
HAN = re.compile(r"[\u3400-\u9fff]")
JUNK = re.compile(r"\b(?:tbd|todo|fixme|placeholder|lorem ipsum|xxx+|n/a)\b|"
                  r"待填|待补|待定|占位符|暂无|示例句子|\ufffd|锟斤拷|\?{2,}", re.I)
CONSONANT = r"[pbtdkɡfvθðszʃʒhmnŋlrjw]"
VOWEL = r"(?:aɪ|aʊ|eɪ|oʊ|ɔɪ|ɑː|ɔː|iː|uː|[æʌʊəɪɛɝɚiu])"
# A consonant may close the preceding syllable before a stress mark.
SOUND_GROUP = rf"(?:{CONSONANT}*{VOWEL})+{CONSONANT}*"
IPA = re.compile(rf"/[ˈˌ]?{SOUND_GROUP}(?:[ˈˌ]{SOUND_GROUP})*/")
PRIMARY = re.compile(rf"ˈ{CONSONANT}*({VOWEL})")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    row = {}
    for key, value in pairs:
        require(key not in row, f"duplicate JSON key {key!r}")
        row[key] = value
    return row


def invalid_constant(value):
    raise ValueError(f"non-JSON numeric literal {value}")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_object,
                      parse_constant=invalid_constant)


def norm(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def fields(row, keys, loc):
    require(isinstance(row, dict), f"{loc}: expected an object")
    diff = set(keys.split()) ^ row.keys()
    require(not diff, f"{loc}: missing or unexpected fields {sorted(diff)}")


def string(value, loc, chinese=0):
    require(isinstance(value, str) and value and value.strip() == value
            and value.isprintable() and not JUNK.search(value), f"{loc}: invalid text")
    require(len(HAN.findall(value)) >= chinese, f"{loc}: insufficient Chinese text")
    found = DRUG.search(norm(value))
    if found:
        raise ValueError(f"{loc}: possible drug name {found[0]!r}")
    return value


def array(value, loc, low, high=None):
    require(isinstance(value, list) and len(value) >= low
            and (high is None or len(value) <= high), f"{loc}: wrong array size or type")
    return value


def add_unique(seen, value, loc):
    key = norm(value)
    require(key not in seen, f"{loc}: duplicate or core overlap {value!r}")
    seen.add(key)


def tokens(text):
    return TOKEN.findall(norm(text))


def check_ipa(head, ipa):
    # A standalone monosyllable can omit stress, as in the core lexicon.
    require(IPA.fullmatch(ipa) and ipa.count("ˈ") <= 1, f"{head}: invalid IPA {ipa!r}")
    nuclei = re.findall(VOWEL, ipa)
    primary = PRIMARY.search(ipa)
    if primary:
        stressed = primary[1]
    else:
        require(len(nuclei) == 1 and "ˌ" not in ipa, f"{head}: missing primary stress")
        stressed = nuclei[0]
    require(stressed == REVIEWED[head], f"{head}: unexpected stressed vowel {stressed}")


def check_parts(head, parts, used):
    """Check spelling, including a-/an-, linking vowels and -ing changes."""
    choices, names = [], set()
    for i, item in enumerate(array(parts, f"{head}.morphemes", 1)):
        loc = f"{head}.morphemes[{i}]"
        fields(item, "part meaning", loc)
        part = string(item["part"], loc + ".part")
        string(item["meaning"], loc + ".meaning", 1)
        require(re.fullmatch(r"-?[a-z]+-?|a-/an-", part), f"{loc}: invalid part")
        add_unique(names, part, loc)
        used.add(part)
        choices.append([p.strip("-") for p in part.split("/")])
    forms = set()
    for variant in itertools.product(*choices):
        stem, ending = "".join(variant[:-1]), variant[-1]
        if ending == "oid" and stem.endswith("o"):
            stem = stem[:-1]
        elif ending == "ing":
            if stem.endswith("e"):
                stem = stem[:-1]
            elif stem.endswith("ic"):
                stem += "k"
            elif stem.endswith("program"):
                stem += "m"
        forms.add(stem + ending)
    require(head.replace("-", "") in forms, f"{head}: parts do not reconstruct the headword")


def check_morphemes(items, core, ids):
    known = {norm(s).strip("-") for item in core["morphemes"]
             for s in item["affix"].split("/")}
    added = set()
    for i, item in enumerate(array(items, "morphemes", 12, 18)):
        loc = f"morphemes[{i}]"
        fields(item, "id affix type meaning origin note", loc)
        affix = string(item["affix"], loc + ".affix")
        kind = string(item["type"], loc + ".type")
        require(kind in ("prefix", "root", "suffix"), f"{loc}: invalid type")
        pattern = r"-[a-z]+" if kind == "suffix" else r"[a-z]+-"
        require(re.fullmatch(pattern, affix), f"{loc}: malformed affix {affix}")
        stem = affix.strip("-")
        add_unique(known, stem, loc + ".affix")
        require(item["id"] == "m_" + stem, f"{loc}: inconsistent id")
        add_unique(ids, item["id"], loc + ".id")
        string(item["meaning"], loc + ".meaning", 1)
        origin = string(item["origin"], loc + ".origin")
        require(re.search(r"[A-Za-z]{2,}", origin), f"{loc}: missing origin")
        string(item["note"], loc + ".note", 8)
        added.add(affix)
    return added


def check_collocations(head, collocations):
    en, zh = set(), set()
    for i, pair in enumerate(array(collocations, f"{head}.collocations", 2, 2)):
        loc = f"{head}.collocations[{i}]"
        fields(pair, "en zh", loc)
        phrase = string(pair["en"], loc + ".en")
        words = tokens(phrase)
        require(len(words) >= 2 and head in words and not HAN.search(phrase),
                f"{loc}: expected English phrase containing {head!r}")
        add_unique(en, " ".join(words), loc + ".en")
        add_unique(zh, string(pair["zh"], loc + ".zh", 2), loc + ".zh")


def validate(addon, core):
    array(core["words"], "core.words", 350, 350)
    array(core["morphemes"], "core.morphemes", 85, 85)
    fields(addon, "meta categories morphemes words", "root")
    require(addon["meta"] == META and type(addon["meta"]["word_count"]) is int,
            "meta: expected the three requested fields and values")
    require(addon["categories"] == CATEGORIES, "categories: invalid module definitions")
    rows = array(addon["words"], "words", 100, 100)
    ids = {norm(item["id"]) for section in ("words", "morphemes") for item in core[section]}
    added = check_morphemes(addon["morphemes"], core, ids)
    heads = {norm(w["word"]) for w in core["words"]}
    sentences = {" ".join(tokens(w["sentence_en"])) for w in core["words"]}
    translations = {norm(w["sentence_zh"]) for w in core["words"]}
    notes = {norm(w["exam_note"]) for w in core["words"]}
    plains = {norm(w["plain_cn"]) for w in core["words"] if w.get("plain_cn")}
    counts, lengths = Counter(), []
    used, frames, edges = set(), set(), set()

    for i, w in enumerate(rows):
        loc = f"words[{i}]"
        fields(w, WORD_FIELDS, loc)
        head = string(w["word"], loc + ".word")
        add_unique(heads, head, loc + ".word")
        require(head in REVIEWED, f"{loc}: unreviewed or non-domain headword {head!r}")
        require(w["id"] == "w_" + head.replace("-", "_"), f"{head}: inconsistent id")
        add_unique(ids, w["id"], head + ".id")
        cat = string(w["category"], head + ".category")
        require(cat in LABELS and w["category_label"] == LABELS[cat],
                f"{head}: unknown or mislabeled module")
        counts[cat] += 1
        check_ipa(head, string(w["ipa"], head + ".ipa"))
        require(w["pos"] in ("n.", "adj.", "v."), f"{head}: invalid part of speech")
        require(type(w["freq"]) is int and w["freq"] in (3, 4, 5), f"{head}: invalid freq")
        cn_val = string(w["cn"], head + ".cn", 2)
        require(not re.search(r"（[^（）]{15,}）$", cn_val), f"{head}: cn still has verbose trailing parenthesis")
        plain = string(w["plain_cn"], head + ".plain_cn", 12)
        require(len(HAN.findall(plain)) <= 40 and len(plain) <= 48, f"{head}: plain_cn too long ({len(plain)})")
        require(not PLAIN_BAN_PREFIX.search(plain), f"{head}: plain_cn starts with banned template phrase")
        add_unique(plains, plain, head + ".plain_cn")
        note = string(w["exam_note"], head + ".exam_note", 10)
        add_unique(notes, note, head + ".exam_note")
        for key in TRAPS.get(head, ()):
            require(key in note, f"{head}: exam_note missing {key!r}")
        check_parts(head, w["morphemes"], used)
        check_collocations(head, w["collocations"])

        en = string(w["sentence_en"], head + ".sentence_en")
        zh = string(w["sentence_zh"], head + ".sentence_zh", 10)
        require(re.fullmatch(r"[A-Z][A-Za-z0-9 ,’'()–-]+\.", en) and zh.endswith("。"),
                f"{head}: expected a complete English sentence and Chinese translation")
        # Hyphenated forms count as single words. A substring or inflection
        # cannot substitute for the lemma, even in a longer hyphenated form.
        terms = tokens(en)
        require(14 <= len(terms) <= 24, f"{head}: {len(terms)} words, expected 14-24")
        require(head in terms, f"{head}: missing exact lemma in sentence_en")
        lengths.append(len(terms))
        add_unique(sentences, " ".join(terms), head + ".sentence_en")
        add_unique(translations, zh, head + ".sentence_zh")
        frame = " ".join("_" if t == head else t for t in terms)
        add_unique(frames, frame, head + ".sentence template")

        for j, pair in enumerate(array(w["confusables"], head + ".confusables", 1)):
            at = f"{head}.confusables[{j}]"
            fields(pair, "word diff", at)
            peer = string(pair["word"], at + ".word")
            require(peer != head and (head, peer) not in edges, f"{at}: self or duplicate link")
            string(pair["diff"], at + ".diff", 8)
            edges.add((head, peer))

    require(counts == {cat: 50 for cat in LABELS}, f"wrong module totals: {dict(counts)}")
    require(added <= used, f"unreferenced new morphemes: {sorted(added - used)}")
    for a, b in sorted(edges):
        require((b, a) in edges, f"unresolved or one-way confusable: {a} -> {b}")
    n = len(rows)
    return [
        f"Core: {len(core['words'])} headwords, {len(core['morphemes'])} morphemes",
        f"Add-on: {n} unique words, {len(added)} new morphemes (all referenced)",
        " | ".join(f"{cat}={counts[cat]}" for cat in LABELS),
        "Duplicates: 0 | core overlaps: 0 | drug names flagged: 0",
        f"IPA format and stress: {n}/{n} | bilingual collocations: {2*n}",
        f"Unique sentence pairs: {len(lengths)} | {min(lengths)}-{max(lengths)} words "
        f"| exact lemmas: {n}/{n}",
        f"Morpheme spelling: {n}/{n} | reciprocal confusable pairs: {len(edges)//2}",
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, nargs="?", default=DATA / "med_csc_time_addon.json")
    parser.add_argument("--core", type=Path, default=DATA / "med_core.json")
    args = parser.parse_args()
    try:
        report = validate(read_json(args.path), read_json(args.core))
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
        sys.stdout.buffer.write(f"FAIL: {exc}\n".encode("utf-8", errors="backslashreplace"))
        return 1
    sys.stdout.buffer.write(("\n".join(report) + "\nPASS (100%)\n").encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
