# backend/parse_template_docx.py
import sys, json, unicodedata, re
from docx import Document

def norm(s: str) -> str:
    if not s:
        return ""
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = "".join(ch if (ch.isalnum() or ch.isspace()) else " " for ch in s.lower())
    return " ".join(s.split())

SKIP_PATTERNS = [
    "Disciplina echivalată din planul de învățământ al promoției în care se reînmatriculează",
    "Disciplina echivalata din planul de invatamant",
    "Disciplina echivalata din planul de invatamant al promotiei in care se reinmatriculeaza",
    "Disciplina echivalata",
    "Disciplina echivalată",
]

YEAR_HEADINGS = {
    "anul i": 1, "anul 1": 1, "an i": 1, "an 1": 1,
    "anul ii": 2, "anul 2": 2, "an ii": 2, "an 2": 2,
}

def extract_int(value):
    if value is None: return None
    m = re.search(r"\d+", str(value))
    return int(m.group(0)) if m else None

def parse_docx(path: str):
    doc = Document(path)
    current_year = None
    courses = []

    # mergem prin paragrafe + tabele în ordinea din document
    from docx.text.paragraph import Paragraph
    from docx.table import Table
    body = doc._body._element
    for child in body.iterchildren():
        # heading de tip "Anul I/II"
        if child.tag.endswith('p'):
            p = Paragraph(child, doc)
            n = norm((p.text or "").strip())
            if n in YEAR_HEADINGS:
                current_year = YEAR_HEADINGS[n]
            continue

        if not child.tag.endswith('tbl'):
            continue

        table = Table(child, doc)

        # uneori primul rând din tabel conține "Anul I/II"
        if current_year is None:
            try:
                maybe_head = norm(table.rows[0].cells[0].text)
                if maybe_head in YEAR_HEADINGS:
                    current_year = YEAR_HEADINGS[maybe_head]
            except Exception:
                pass

        # mapăm headerele
        headers = {}
        head_cells = [c.text.strip() for c in table.rows[0].cells]
        for idx, txt in enumerate(head_cells):
            n = norm(txt)
            if not n:
                continue
            if n.startswith("disc") or "materie" in n or "curs" in n or "denumire" in n:
                headers["name"] = idx
            if "ects" in n or "cred" in n:
                headers["ects"] = idx
            if n in ("an", "anul") or n.startswith("an"):
                headers["year"] = idx
            if "sem" in n:
                headers["semester"] = idx
            if "identif" in n or n == "id":
                headers["identifier"] = idx

        if "name" not in headers:
            headers["name"] = 0  # fallback

        # datele
        for r in table.rows[1:]:
            cells = [c.text.strip() for c in r.cells]

            def val(h):
                i = headers.get(h)
                return (cells[i].strip() if i is not None and i < len(cells) else None)

            name = val("name") or ""
            if not name:
                continue
            if any(norm(name).startswith(norm(p)) for p in SKIP_PATTERNS):
                continue

            ects = extract_int(val("ects"))
            sem  = extract_int(val("semester"))
            ident = (val("identifier") or "").strip() or None

            # folosim cu prioritate coloana "An"; altfel heading-ul curent
            y = extract_int(val("year")) or current_year

            courses.append({
                "year": y,
                "semester": sem,
                "name": name,
                "ects": ects,
                "identifier": ident,
            })

    return courses

if __name__ == "__main__":
    data = json.loads(sys.stdin.read() or "{}")
    tpl = data.get("template_path")
    out = parse_docx(tpl)
    print(json.dumps({"courses": out}, ensure_ascii=False))
