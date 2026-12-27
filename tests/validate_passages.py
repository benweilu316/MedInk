"""Validate the MedInk translation bank using only the standard library."""

import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path


BANK = Path(__file__).resolve().parents[1] / "data" / "fudan_passages.json"
TOPICS = {
    "csc_time": "肿瘤干细胞与可塑性",
    "tumor_immuno": "肿瘤免疫与微环境",
    "clinical_general": "NEJM/Lancet 临床综合",
}
QUOTAS = {
    "csc_time": {"sentence": 4, "abstract": 2},
    "tumor_immuno": {"sentence": 4, "abstract": 2},
    "clinical_general": {"sentence": 8, "abstract": 4},
}
LIMITS = {"sentence": (34, 65, 1, 1), "abstract": (85, 145, 3, 5)}
ITEM_KEYS = {
    "id", "type", "topic", "topic_label", "title", "journal_style",
    "difficulty", "grammar_points", "en", "skeleton", "key_terms",
    "examiner_lens", "zh",
}
# A hyphenated compound, a contraction or a marker such as PD-1 counts once.
WORD = re.compile(r"[A-Za-z0-9]+(?:[-'’][A-Za-z0-9]+)*\+?")
END = re.compile(r"[.!?]+(?=\s|$)")
HAN = re.compile(r"[\u3400-\u9fff]")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique_object(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, f"duplicate JSON key {key!r}")
        obj[key] = value
    return obj


def reject_constant(value):
    raise ValueError(f"invalid JSON constant {value}")


def fields(obj, keys, path):
    require(isinstance(obj, dict), f"{path}: expected an object")
    delta = set(obj) ^ set(keys)
    require(not delta, f"{path}: missing or unexpected keys {sorted(delta)}")


def string(value, path, *, chinese=False):
    require(isinstance(value, str) and value.strip(), f"{path}: empty or not a string")
    require(value == value.strip(), f"{path}: stray surrounding whitespace")
    if chinese:
        require(HAN.search(value), f"{path}: expected Chinese text")
    return value


def array(value, path, minimum, exact=False):
    require(isinstance(value, list), f"{path}: expected an array")
    size = len(value)
    expect = "exactly" if exact else "at least"
    require(size == minimum if exact else size >= minimum,
            f"{path}: expected {expect} {minimum} entries, found {size}")
    return value


def register(seen, value, path):
    key = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
    require(key not in seen, f"{path}: duplicate of {seen.get(key)}")
    seen[key] = path


def points(values, path, minimum):
    seen = {}
    for i, value in enumerate(array(values, path, minimum)):
        here = f"{path}[{i}]"
        register(seen, string(value, here), here)


def validate_content(item, path):
    en = item["en"]
    low, high, few, many = LIMITS[item["type"]]
    count = len(WORD.findall(en))
    require(low <= count <= high, f"{path}.en: {count} words, expected {low}-{high}")
    require(len(en.splitlines()) == 1 and en.endswith((".", "?", "!")),
            f"{path}.en: expected one paragraph with terminal punctuation")
    n = len(END.findall(en))
    require(few <= n <= many, f"{path}.en: {n} sentences, expected {few}-{many}")

    points(item["grammar_points"], path + ".grammar_points", 2)
    parts = []
    for i, block in enumerate(array(item["skeleton"], path + ".skeleton", 3)):
        here = f"{path}.skeleton[{i}]"
        fields(block, {"role", "text", "note"}, here)
        string(block["role"], here + ".role")
        string(block["note"], here + ".note", chinese=True)
        parts.append(string(block["text"], here + ".text"))
    require(" ".join(parts) == en, f"{path}.skeleton: blocks do not reconstruct en")

    seen = {}
    for i, entry in enumerate(array(item["key_terms"], path + ".key_terms", 3)):
        here = f"{path}.key_terms[{i}]"
        fields(entry, {"term", "meaning", "trap"}, here)
        term = string(entry["term"], here + ".term")
        register(seen, term, here + ".term")
        require(WORD.search(term) and re.search(r"(?<!\w)" + re.escape(term) + r"(?!\w)", en),
                f"{here}.term: {term!r} absent or not a complete term in en")
        for key in ("meaning", "trap"):
            string(entry[key], f"{here}.{key}", chinese=True)

    lens = item["examiner_lens"]
    here = path + ".examiner_lens"
    fields(lens, {"why_selected", "scoring_points"}, here)
    string(lens["why_selected"], here + ".why_selected", chinese=True)
    points(lens["scoring_points"], here + ".scoring_points", 3)
    return count


def validate(raw):
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object,
                      parse_constant=reject_constant)
    fields(data, {"meta", "topics", "items"}, "root")
    meta = data["meta"]
    fields(meta, {"name", "version", "total_count", "examiner_playbook"}, "meta")
    require(meta["name"] == "复旦临床考博·顶刊长难句与摘要精译库", "meta.name: mismatch")
    require(meta["version"] == "1.0.0", "meta.version: expected 1.0.0")
    require(type(meta["total_count"]) is int and meta["total_count"] == 24,
            "meta.total_count: expected integer 24")
    for i, hint in enumerate(array(meta["examiner_playbook"], "meta.examiner_playbook", 3, True)):
        path = f"meta.examiner_playbook[{i}]"
        fields(hint, {"title", "detail"}, path)
        for key in ("title", "detail"):
            string(hint[key], f"{path}.{key}", chinese=True)
    require(data["topics"] == [{"id": k, "label": v} for k, v in TOPICS.items()],
            "topics: expected the three specified ids and labels in order")

    seen = {key: {} for key in ("id", "title", "en")}
    lengths = {kind: [] for kind in LIMITS}
    counts = {topic: Counter() for topic in TOPICS}
    for i, item in enumerate(array(data["items"], "items", 24, True)):
        path = f"items[{i}]"
        fields(item, ITEM_KEYS, path)
        for key in ("id", "type", "topic", "topic_label", "title", "journal_style", "en", "zh"):
            string(item[key], f"{path}.{key}", chinese=key in ("title", "zh"))
        for key in seen:
            register(seen[key], item[key], f"{path}.{key}")
        path += f" ({item['id']})"
        topic, kind = item["topic"], item["type"]
        require(topic in TOPICS, f"{path}.topic: unknown topic")
        require(item["topic_label"] == TOPICS[topic], f"{path}.topic_label: wrong label")
        require(kind in LIMITS, f"{path}.type: unknown type")
        require(type(item["difficulty"]) is int and 1 <= item["difficulty"] <= 5,
                f"{path}.difficulty: expected integer 1-5")
        require(item["journal_style"].endswith("风格"), f"{path}.journal_style: missing style label")
        counts[topic][kind] += 1
        lengths[kind].append(validate_content(item, path))
    for topic, quota in QUOTAS.items():
        require(counts[topic] == quota, f"{topic}: expected {quota}, found {dict(counts[topic])}")
    return lengths, counts


def main():
    try:
        lengths, counts = validate(BANK.read_bytes())
    except (OSError, ValueError) as exc:
        sys.stderr.buffer.write(f"FAIL: {exc}\n".encode("utf-8", errors="backslashreplace"))
        return 1
    for kind, sizes in lengths.items():
        print(f"{kind}: {len(sizes)} items, {min(sizes)}-{max(sizes)} words")
    for topic, tally in counts.items():
        print(f"{topic}: {tally.total()} ({tally['sentence']} sentence + {tally['abstract']} abstract)")
    print(f"PASS: {sum(map(len, lengths.values()))}/24 passages validated")
    return 0


if __name__ == "__main__":
    sys.exit(main())
