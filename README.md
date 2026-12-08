# 🧬 Biochem II Final Review

Flashcards, an Anki-style smart review, and practice quizzes built from the
**Carbohydrate exam**, **Fats exam** and **Protein catabolism quiz** (66 questions).

## ▶ Easiest way: just open the website

**https://paulkmandal.github.io/biochem2-review/**

Nothing to install. Works on laptops, tablets and phones. Your progress is saved in
that web browser on that device. It stays there when you close the page.

---

## 💻 Or run it on your own computer

Running it from your computer also saves your progress in a file in the folder,
so it survives clearing your browser history.

### 1. Download it
On the GitHub page, click the green **Code** button, then **Download ZIP**.
Find the ZIP in your Downloads folder and unzip it: on Windows right-click → **Extract All…**,
on a Mac double-click it.

### 2. Start it

| Your computer | What to do |
|---|---|
| **Windows** | Open the unzipped folder and double-click **`Start-Windows.bat`**. If Windows shows "Windows protected your PC", click **More info** → **Run anyway**. |
| **Mac** | Open the unzipped folder, **right-click** **`Start-Mac.command`** → **Open** → **Open**. You only need to right-click the first time; after that a double-click works. |
| **Linux** | Run `./start-linux.sh` in the folder. |

The website opens in your browser by itself. **Keep the black window open while you study.**
Close it when you're done.

- If Python isn't installed, the Windows script installs it for you the first time (it can take a few minutes; click **Yes** if asked).
- On a Mac, if a box asks to install "command line developer tools", click **Install**, wait, then start it again.
- If anything goes wrong, the scripts open the site in **simple mode** instead. It works the same, and saves progress in your browser.
- You can also just double-click `docs/index.html` at any time to use simple mode.

---

## 📚 How to study with it

- **Flashcards**: go through every card in order or shuffled. Question on the front;
  click the card (or press **Space**) to flip it and see the answer. "Got it / Missed it" is optional.
- **Smart Review**: like Anki, but short-term. After each answer, rate yourself:
  - **Again**: the card comes back in about 3 cards
  - **Hard**: comes back in about 6 cards
  - **Good**: comes back in about 10 cards; once you get it right twice it's spaced out to later today or tomorrow
  - **Easy**: put away for a day or more

  Each card gets a *mastery* score, a weighted average of your answers where **recent answers
  count much more than older ones** and old answers slowly fade. The weakest and newest cards
  come up first. Quiz and flashcard answers count too.
- **Quiz**: pick topics and how many questions, answer them, then see your score and every
  answer explained. Questions you miss jump to the front of Smart Review. "Retry the ones I missed"
  starts a quiz with just those questions.
- **My Progress**: mastery per topic, your weakest cards, plus **Export / Import** to back up your
  progress or move it to another computer or browser.

Keyboard shortcuts: **Space** flip · **1–4** grade in Smart Review · **← →** previous/next.

---

## For maintainers

```
docs/                     the website (served by GitHub Pages from main → /docs)
  index.html styles.css app.js
  data/questions.js       generated question bank
  img/                    question images
server.py                 local server, Python standard library only; saves progress/progress.json
tools/extract_questions.py  rebuilds docs/data/questions.js from saved Moodle review pages
tools/verify_answers.py     checks every answer against the saved HTML pages and PDFs
Start-Windows.bat  Start-Mac.command  start-linux.sh
```

Regenerate the questions from saved Moodle "Attempt review" pages (Save Page As → complete):

```
python3 tools/extract_questions.py path/to/folder-with-the-saved-pages
```

The correct answers are copied word for word from Moodle's "The correct answer is" text, not
from what was picked in the attempt. To confirm every answer still matches both the saved HTML
pages and the PDFs (needs `pdftotext`):

```
python3 tools/verify_answers.py path/to/folder-with-the-saved-pages-and-pdfs
```

The saved pages themselves are not committed because they contain personal account details.

Server options: `python3 server.py --port 8123 --no-browser`.
