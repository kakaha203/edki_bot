import glob
import json
import re
from pathlib import Path

import pymupdf


ROOT = Path(__file__).resolve().parents[2]
PDF_DIR = ROOT / "backend" / "pdf-parser"
OUTPUT = Path(__file__).resolve().parents[1] / "src" / "data" / "tests.json"


def is_bold(span):
    font = (span.get("font") or "").lower()
    flags = span.get("flags") or 0
    return "bold" in font or "black" in font or "heavy" in font or "demi" in font or bool(flags & 16)


def extract_lines(page, page_number):
    result = []
    for block in page.get_text("dict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            parts = []
            for span in line.get("spans", []):
                text = (span.get("text") or "").strip()
                if text:
                    parts.append((text, is_bold(span)))
            if not parts:
                continue
            full_text = re.sub(r"\s+", " ", " ".join(text for text, _ in parts)).strip()
            if not full_text:
                continue
            bold_chars = sum(len(text) for text, bold in parts if bold)
            total_chars = sum(len(text) for text, _ in parts)
            result.append({
                "page": page_number,
                "text": full_text,
                "bold": "*" in full_text or (total_chars > 0 and bold_chars / total_chars >= 0.5),
            })
    return result


def clean_option(text):
    text = re.sub(
        r"^[A-EАБВГДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ0][\.\),\-–—]?\s*",
        "",
        text,
        flags=re.IGNORECASE,
    )
    text = re.sub(r"\s*\*+\s*$", "", text)
    return re.sub(r"\s+", " ", text).strip()


def parse_pdf(pdf_path, booklet_number, start_id):
    document = pymupdf.open(pdf_path)
    lines = []
    for page_index in range(1, len(document)):
        lines.extend(extract_lines(document[page_index], page_index + 1))

    question_only = re.compile(r"^(\d{1,3})\s*[.\),]\s*$")
    question_inline = re.compile(r"^(\d{1,3})\s*[.\),]\s+(.+)$")
    option_start = re.compile(
        r"^([A-EАБВГДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ0])[\.\)]\s*(.*)$",
        re.IGNORECASE,
    )

    questions = []
    question = None
    option = None

    def save_current():
        nonlocal question, option
        if question is None:
            return
        if option is not None:
            question["options"].append(option)
            option = None

        text = re.sub(r"\s+", " ", question["text"]).strip()
        options = []
        correct_index = None
        for raw in question["options"]:
            cleaned = clean_option(raw["text"])
            if not cleaned:
                continue
            if raw["correct"] and correct_index is None:
                correct_index = len(options)
            options.append(cleaned)

        if text and len(options) == 5 and correct_index is not None:
            questions.append({
                "id": f"booklet-{booklet_number}-q-{int(question['number']):03d}",
                "text": text,
                "options": options,
                "correctIndex": correct_index,
            })
        else:
            print(
                f"SKIP booklet {booklet_number} question {question['number']}: "
                f"options={len(options)}, correct={'yes' if correct_index is not None else 'no'}"
            )
        question = None

    for item in lines:
        text = item["text"]
        bold = item["bold"]

        number_only = question_only.match(text)
        if number_only:
            save_current()
            number = int(number_only.group(1))
            if 1 <= number <= 200:
                question = {"number": number, "text": "", "options": []}
            else:
                question = None
            continue

        number_inline = question_inline.match(text)
        if number_inline:
            number = int(number_inline.group(1))
            if 1 <= number <= 200:
                save_current()
                question = {
                    "number": number,
                    "text": number_inline.group(2),
                    "options": [],
                }
                continue

        option_match = option_start.match(text)
        if option_match is None and re.match(r"^Б\s*,", text):
            option_match = re.match(r"^(Б)\s*,\s*(.*)$", text)
        if option_match is None:
            d_spaced = re.match(r"^D\s*[.\)]?\s*(.*)$", text)
            if d_spaced is not None and text.startswith("D"):
                option_match = re.match(r"^(D)\s*[.\)]?\s*(.*)$", text)
        if option_match is None and re.fullmatch(r"[A-EАВСДЕ0]\s*", text):
            option_match = re.match(r"^([A-EАВСДЕ0])\s*(.*)$", text)
        if option_match and question is not None:
            if option is not None:
                question["options"].append(option)
            option = {
                "text": text,
                "correct": bold,
            }
            continue

        if question is not None:
            if option is not None:
                option["text"] += " " + text
                if bold:
                    option["correct"] = True
            else:
                question["text"] += (" " + text) if question["text"] else text

    save_current()
    return questions


tests = []
for booklet_number in range(1, 6):
    pdf_path = PDF_DIR / f"test{booklet_number}.pdf"
    questions = parse_pdf(pdf_path, booklet_number, 1)
    tests.append({
        "id": f"booklet-{booklet_number}",
        "title": f"ЄДКІ — Буклет {booklet_number}",
        "category": "Медсестринство",
        "timeLimitSec": 9000,
        "questions": questions,
    })
    print(f"test{booklet_number}: {len(questions)} перевірених питань")

OUTPUT.parent.mkdir(parents=True, exist_ok=True)
OUTPUT.write_text(json.dumps(tests, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"Збережено у {OUTPUT}")
