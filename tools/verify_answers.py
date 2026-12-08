#!/usr/bin/env python3
"""Check that every answer in docs/data/questions.js matches the source pages word for word.

Usage:  python3 tools/verify_answers.py PATH/TO/resources

For each question it rebuilds the correct answer(s) from the question bank and
checks them against Moodle's "The correct answer is: ..." text in BOTH the saved
HTML page and the PDF (needs `pdftotext`, from poppler-utils). Nothing may be
missing and nothing extra may be left over. Exits non-zero on any mismatch.
"""
import glob, html, json, re, subprocess, sys
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit(__doc__)
R = sys.argv[1]
BANKF = Path(__file__).resolve().parent.parent / 'docs' / 'data' / 'questions.js'
s = open(BANKF, encoding='utf-8').read()
bank = json.loads(s[s.index('['):s.rindex(']') + 1])


def pdf_text(path):
    return subprocess.run(['pdftotext', path, '-'], check=True, capture_output=True, text=True).stdout


def txt(h):
    h = re.sub(r'<br\s*/?>', ' ', h); h = re.sub(r'<[^>]+>', ' ', h)
    return re.sub(r'\s+', ' ', html.unescape(h).replace('\xa0', ' ')).strip()


def squash(t):  # compare ignoring whitespace (PDF line wraps, sub/superscripts)
    return re.sub(r'\s+', '', t).lower()


files = {'carb': 'Carbohydrate', 'fats': 'Fats', 'prot': 'Protein'}
# HTML right answers (independent simple regex, not the extractor's parser)
html_ans = {}
for pre, name in files.items():
    h = open(glob.glob(f'{R}/{name}*.html')[0], encoding='utf-8').read()
    for m in re.finditer(r'<span class="qno">(\d+)</span>.*?<div class="rightanswer">(.*?)</div></div></div>', h, re.S):
        html_ans[f'{pre}-{int(m.group(1)):02d}'] = txt(m.group(2))
# PDF right-answer blocks: i-th "The correct answer" block belongs to the i-th question;
# each block ends where the next question's text (or the page footer) begins.
pdf_ans = {}
for pre, name in files.items():
    raw = pdf_text(glob.glob(f'{R}/{name}*.pdf')[0])
    raw = re.sub(r'(?m)^\s*(\d+/\d+/\d+, .*|https?://\S+|.*Attempt review \| NSULA.*|\d+/\d+)\s*$', '', raw).replace('\f', '\n')
    qs = [q for q in bank if q['id'].startswith(pre)]
    chunks = re.split(r'The correct answers? (?:is|are):', raw)[1:]
    assert len(chunks) == len(qs), (pre, len(chunks), len(qs))
    for i, (q, ch) in enumerate(zip(qs, chunks)):
        sq = squash(ch)
        cuts = [len(sq)]
        for marker in ('question' + str(q['num'] + 1), 'jumptoactivity', '\u25c4'):
            j = sq.find(marker)
            if j >= 0: cuts.append(j)
        if i + 1 < len(qs):
            stem = squash(txt(qs[i + 1]['html']))[:20]
            j = sq.find(stem)
            if j >= 0: cuts.append(j)
        pdf_ans[q['id']] = sq[:min(cuts)]
bad = 0
for q in bank:
    if q['type'] == 'match':
        items = [txt(p) + ' → ' + txt(q['choices'][a]) for p, a in zip(q['prompts'], q['answers'])]
    else:
        items = [txt(q['options'][i]) for i in q['correct']]
    h = re.sub(r'^The correct answers? (is|are):\s*', '', html_ans[q['id']])
    # 1) HTML: every item present, and nothing left over except separators
    rest = h
    for it in sorted(items, key=len, reverse=True):
        if it not in rest: print('HTML MISSING', q['id'], repr(it)); bad += 1
        rest = rest.replace(it, '', 1)
    if re.sub(r'[\s,]', '', rest): print('HTML LEFTOVER', q['id'], repr(rest)); bad += 1
    # 2) PDF: same, comparing with whitespace removed
    p = pdf_ans.get(q['id'])
    if p is None: print('PDF BLOCK NOT FOUND', q['id']); bad += 1; continue
    rest = p
    for it in sorted(items, key=len, reverse=True):
        si = squash(it)
        if si not in rest: print('PDF MISSING', q['id'], repr(it), '| pdf:', p[:200]); bad += 1
        rest = rest.replace(si, '', 1)
    if re.sub(r'[,→\uf057\uf058]|question\d+|correct|incorrect|partiallycorrect|marked|points?outof[\d.]+|flagquestion|[\d.]+', '', rest): print('PDF LEFTOVER', q['id'], repr(rest[:200])); bad += 1
print(f'checked {len(bank)} questions; html blocks {len(html_ans)}, pdf blocks {len(pdf_ans)}; problems: {bad}')
sys.exit(1 if bad else 0)
