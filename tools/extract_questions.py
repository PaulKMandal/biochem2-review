#!/usr/bin/env python3
"""Extract quiz questions from saved Moodle "attempt review" pages.

Usage:  python3 tools/extract_questions.py PATH/TO/resources

Writes docs/data/questions.js (window.QUESTION_BANK = [...]) and copies the
question images into docs/img/. Only the question text, choices and the
official correct answers are kept -- no names, grades or session data.

The correct answers come from Moodle's "The correct answer is: ..." block,
never from what the student picked (some saved attempts were wrong).
"""
import html
import json
import re
import shutil
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JS = ROOT / "docs" / "data" / "questions.js"
IMG_DIR = ROOT / "docs" / "img"

# file name prefix -> (id prefix, topic label)
TOPICS = [
    ("Carbohydrate", "carb", "Carbohydrates"),
    ("Fats", "fats", "Lipids & Fats"),
    ("Protein", "prot", "Protein Catabolism"),
]

ALLOWED_TAGS = {"p", "br", "img", "sub", "sup", "b", "i", "strong", "em",
                "ul", "ol", "li", "u", "span", "table", "tr", "td", "th",
                "tbody", "thead"}
VOID_TAGS = {"br", "img"}


class Sanitizer(HTMLParser):
    """Keep a small whitelist of tags, drop all attributes except img src/alt."""

    def __init__(self, img_map):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.img_map = img_map

    def handle_starttag(self, tag, attrs):
        if tag not in ALLOWED_TAGS:
            return
        if tag == "img":
            a = dict(attrs)
            src = self.img_map(a.get("src", ""))
            alt = html.escape(a.get("alt") or "question image", quote=True)
            self.out.append(f'<img src="{src}" alt="{alt}">')
        elif tag == "span":
            return
        else:
            self.out.append(f"<{tag}>")

    def handle_endtag(self, tag):
        if tag in ALLOWED_TAGS and tag not in VOID_TAGS and tag != "span":
            self.out.append(f"</{tag}>")

    def handle_data(self, data):
        self.out.append(html.escape(data, quote=False))


def text_of(fragment):
    t = re.sub(r"<br\s*/?>", " ", fragment)
    t = re.sub(r"<[^>]+>", " ", t)
    t = html.unescape(t).replace("\xa0", " ")
    return re.sub(r"\s+", " ", t).strip()


def norm(s):
    return re.sub(r"\s+", " ", s).strip().lower()


def balanced_div(s, start):
    """Return the inner HTML of the <div ...> that starts at index `start`."""
    open_end = s.index(">", start) + 1
    depth = 1
    pos = open_end
    for m in re.compile(r"<(/?)div\b[^>]*>").finditer(s, open_end):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return s[open_end:m.start()]
        pos = m.end()
    raise ValueError("unbalanced div")


def find_div(block, cls):
    m = re.search(r'<div[^>]*class="%s"[^>]*>' % re.escape(cls), block)
    if not m:
        return None
    return balanced_div(block, m.start())


def clean_html(fragment, img_map):
    s = Sanitizer(img_map)
    s.feed(fragment)
    s.close()
    out = "".join(s.out)
    out = re.sub(r"<p>\s*(<br>)?\s*</p>", "", out)
    out = re.sub(r"(<br>\s*)+</p>", "</p>", out)
    return out.strip()


def split_items(answer_text, known):
    """Find which known strings appear (comma separated) in answer_text.

    Options can themselves contain commas, so instead of splitting on commas
    we greedily match known option strings from the left, longest first.
    """
    rest = norm(answer_text)
    found = []
    cands = sorted(set(known), key=lambda k: -len(norm(k)))
    while rest:
        for k in cands:
            nk = norm(k)
            if nk and rest.startswith(nk) and (len(rest) == len(nk) or rest[len(nk)] in ", "):
                found.append(k)
                rest = rest[len(nk):].lstrip(" ,")
                break
        else:
            return None
    return found


def parse_file(path, prefix, topic, files_dir):
    s = path.read_text(encoding="utf-8")
    starts = [m.start() for m in re.finditer(r'<div id="question-[\d-]+" class="que ', s)]
    questions = []

    def img_map(src):
        name = Path(html.unescape(src)).name
        if not (files_dir / name).exists():
            raise SystemExit(f"missing image {name}")
        slug = prefix + "-" + re.sub(r"[^a-z0-9]+", "-", Path(name).stem.lower()).strip("-")
        dest = slug + Path(name).suffix.lower()
        IMG_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(files_dir / name, IMG_DIR / dest)
        return "img/" + dest

    for idx, st in enumerate(starts):
        block = balanced_div(s, st)
        qno = int(re.search(r'<span class="qno">(\d+)</span>', block).group(1))
        qid = f"{prefix}-{qno:02d}"
        qtype = re.search(r'class="que (\w+)', s[st:st + 200]).group(1)
        qtext = find_div(block, "qtext")
        right = find_div(block, "rightanswer")
        if qtext is None or right is None:
            raise SystemExit(f"{qid}: missing question text or right answer")
        rec = {"id": qid, "topic": topic, "num": qno, "html": clean_html(qtext, img_map)}
        rtext = re.sub(r"^The correct answers? (is|are):\s*", "", text_of(right))

        if qtype == "multichoice":
            answer = find_div(block, "answer")
            rows = re.findall(
                r'<input type="(radio|checkbox)"[^>]*>.*?data-region="answer-label">'
                r'<span class="answernumber">[^<]*</span>\s*<div class="flex-fill ms-1">(.*?)</div></div>',
                answer, re.S)
            if not rows:
                raise SystemExit(f"{qid}: no options found")
            options = [text_of(r[1]) for r in rows]
            opts_html = [clean_html(r[1], img_map) for r in rows]
            kinds = {r[0] for r in rows}
            items = split_items(rtext, options)
            if not items:
                raise SystemExit(f"{qid}: could not match right answer {rtext!r} to {options}")
            correct = sorted({options.index(i) for i in items})
            rec.update(type="multi" if "checkbox" in kinds else "single",
                       options=opts_html, correct=correct)
        elif qtype == "match":
            prompts_html = re.findall(r'<td class="text"[^>]*>(.*?)</td>', block, re.S)
            prompts = [text_of(p) for p in prompts_html]
            first_select = re.search(r"<select.*?</select>", block, re.S).group(0)
            choices = [text_of(c) for v, c in re.findall(r'<option[^>]*value="(\d+)"[^>]*>(.*?)</option>', first_select) if v != "0"]
            pairs = {}
            rest = norm(rtext)
            for _ in range(len(prompts)):
                for i, p in enumerate(prompts):
                    if i in pairs:
                        continue
                    key = norm(p) + " → "
                    if rest.startswith(key):
                        rest = rest[len(key):]
                        for c in sorted(choices, key=lambda c: -len(c)):
                            nc = norm(c)
                            if rest.startswith(nc) and (len(rest) == len(nc) or rest[len(nc)] == ","):
                                pairs[i] = choices.index(c)
                                rest = rest[len(nc):].lstrip(" ,")
                                break
                        else:
                            raise SystemExit(f"{qid}: no choice matches after {p!r}: {rest[:80]!r}")
                        break
                else:
                    raise SystemExit(f"{qid}: could not parse match answer at {rest[:80]!r}")
            if rest or len(pairs) != len(prompts):
                raise SystemExit(f"{qid}: leftover match text {rest!r}")
            rec.update(type="match",
                       prompts=[clean_html(p, img_map) for p in prompts_html],
                       choices=[html.escape(c, quote=False) for c in choices],
                       answers=[pairs[i] for i in range(len(prompts))])
        else:
            raise SystemExit(f"{qid}: unsupported question type {qtype}")
        questions.append(rec)
    return questions


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    res = Path(sys.argv[1])
    if IMG_DIR.exists():
        shutil.rmtree(IMG_DIR)
    bank = []
    for file_prefix, id_prefix, topic in TOPICS:
        matches = sorted(res.glob(f"{file_prefix}*.html"))
        if len(matches) != 1:
            raise SystemExit(f"expected one {file_prefix}*.html in {res}, found {len(matches)}")
        f = matches[0]
        files_dir = f.with_name(f.stem + "_files")
        qs = parse_file(f, id_prefix, topic, files_dir)
        counts = {}
        for q in qs:
            counts[q["type"]] = counts.get(q["type"], 0) + 1
        print(f"{topic}: {len(qs)} questions {counts}")
        bank.extend(qs)
    OUT_JS.parent.mkdir(parents=True, exist_ok=True)
    OUT_JS.write_text(
        "// Generated by tools/extract_questions.py -- do not edit by hand.\n"
        "window.QUESTION_BANK = " + json.dumps(bank, ensure_ascii=False, indent=1) + ";\n",
        encoding="utf-8")
    print(f"Total: {len(bank)} questions -> {OUT_JS.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
