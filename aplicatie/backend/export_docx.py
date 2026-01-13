# backend/export_docx.py
import sys, json, unicodedata, re
from docx import Document
from docx.shared import Pt

def norm(s: str) -> str:
    if s is None:
        return ""
    s = unicodedata.normalize("NFKD", str(s))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower()
    # păstrăm doar litere/cifre/spații
    s = "".join(ch if (ch.isalnum() or ch.isspace()) else " " for ch in s)
    return " ".join(s.split())

# mapă “an” → indexul tabelului (le detectăm după headere)
HEADER_LEFT  = "disciplina promovata"       # “Disciplina promovată conform planului…”
HEADER_RIGHT = "disciplina echivalata"      # “Disciplina echivalată din planul…”
HEADER_ECTS  = "credite"                    # “Credite ECTS”
HEADER_NOTE  = "nota"                       # “Nota obținută / Nota echivalentă”

def read_payload():
    # IMPORTANT: citim explicit UTF-8 ca să nu stricăm diacriticele
    raw = sys.stdin.buffer.read()
    data = json.loads(raw.decode("utf-8"))
    # index.js: export_docx.py <out_path> | stdin = { template_path, rows }
    if len(sys.argv) < 2:
        print("Missing output path", file=sys.stderr)
        sys.exit(1)
    out_path = sys.argv[1]
    return data, out_path

def table_has_program_headers(table):
    # căutăm în primul rând de header “Disciplina promovată …” și “Disciplina echivalată …”
    if not table.rows:
        return False
    head_txts = [norm(c.text) for c in table.rows[0].cells]
    joined = " | ".join(head_txts)
    return ("disciplina promovata" in joined and "disciplina echivalata" in joined) or \
           ("disciplina promovata conform" in joined and "disciplina echivalata" in joined)

def header_map(table):
    """Returnează un dict cu indici de coloane pentru câmpuri uzuale."""
    if not table.rows:
        return {}
    # Unele template-uri au header pe 2 rânduri: folosim primul rând “larg”
    headers = [norm(c.text) for c in table.rows[0].cells]
    col = {}
    # identificăm coloane prin conținut parțial
    for i, h in enumerate(headers):
        if "disciplina promovata" in h or "conform planului" in h:
            col["left_name"] = i
        if "disciplina echivalata" in h:
            col["right_name"] = i
        if HEADER_ECTS in h:
            # există câte o coloană ECTS la fiecare bloc (stânga/dreapta). O detectăm mai jos pe rând.
            pass
        if HEADER_NOTE in h and "obtinuta" in h:
            col["left_grade"] = i
        if HEADER_NOTE in h and "echivalenta" in h:
            col["right_grade"] = i
    # fallback dacă nu găsim gradele separat: vom lăsa goale, dar măcar numele intră sigur
    return col

def build_match_index(rows):
    """
    rows vine din backend: fiecare element are
      - course_name (programă actuală; target)
      - year (1/2) – dacă există; altfel None
      - student_course_name, student_grade, student_ects (pot fi None)
    Întoarcem:
      - per_year: {1: {name_norm -> match}, 2: {...}}
    """
    per_year = {1: {}, 2: {}}
    for r in rows:
        cname = norm(r.get("course_name"))
        y = r.get("year", None)
        # Acceptăm și year_of_study dacă vine alias
        y = r.get("year_of_study", y)
        match = {
            "course_name": r.get("course_name"),
            "student_course_name": r.get("student_course_name"),
            "student_grade": r.get("student_grade"),
            "student_ects": r.get("student_ects"),
            "ects": r.get("ects"),
            "year": y
        }
        if y in (1, 2):
            per_year[y][cname] = match
        else:
            # dacă nu are an, îl introducem în ambele dicționare,
            # iar potrivirea se va face doar dacă numele coincide 1-la-1
            per_year[1].setdefault(cname, match)
            per_year[2].setdefault(cname, match)
    return per_year

def set_cell_text(cell, text):
    # curăță run-urile existente și setează un singur run cu font standard
    for p in cell.paragraphs:
        for r in list(p.runs):
            r.clear()
        p.text = ""
    # scriem într-un singur paragraf primul
    p = cell.paragraphs[0] if cell.paragraphs else cell.add_paragraph()
    run = p.add_run("" if text is None else str(text))
    # font simplu (lasă template-ul să dicteze în rest)
    font = run.font
    font.size = Pt(11)

def fill_program_table(table, year_index, per_year):
    """
    Parcurgem toate rândurile (exceptând header) și, pentru fiecare rând,
    luăm textul din coloana “Disciplina echivalată …” (programă) → căutăm match în dicționarul per_year.
    Dacă găsim, populăm coloana “Disciplina promovată …” + note/credite.
    """
    cols = header_map(table)
    if "right_name" not in cols or "left_name" not in cols:
        # dacă nu le detectăm, ieșim fără a strica nimic
        return

    right_i = cols["right_name"]
    left_i  = cols["left_name"]
    left_grade_i  = cols.get("left_grade", None)
    right_grade_i = cols.get("right_grade", None)

    matches = per_year.get(year_index, {})

    # identificăm ECTS pe stânga/dreapta dacă există în header (uneori sunt coloane separate)
    # Heuristic: căutăm cea mai apropiată coloană cu “credite” din stânga și din dreapta
    def nearest_ects_index(start, step):
        # caută din start în direcția step o coloană cu “credite”
        header_cells = [norm(c.text) for c in table.rows[0].cells]
        j = start
        while 0 <= j < len(header_cells):
            if HEADER_ECTS in header_cells[j]:
                return j
            j += step
        return None

    left_ects_i  = nearest_ects_index(left_i,  -1)
    right_ects_i = nearest_ects_index(right_i, +1)

    # pentru fiecare rând de date
    for row in table.rows[1:]:
        cells = row.cells
        # citim numele din programă (coloana “Disciplina echivalată …”)
        prog_name = norm(cells[right_i].text)
        if not prog_name:
            # rând gol → îl lăsăm gol
            continue

        m = matches.get(prog_name)
        if not m:
            # fără match perfect după normalizare → nu completăm
            continue

        # populăm “Disciplina promovată …” (numele din foaia studentului)
        set_cell_text(cells[left_i], m.get("student_course_name") or "-")

        # nota obținută (stânga)
        if left_grade_i is not None:
            set_cell_text(cells[left_grade_i], m.get("student_grade"))

        # ECTS la stânga (dacă avem coloană ECTS și student_ects)
        if left_ects_i is not None and m.get("student_ects") is not None:
            set_cell_text(cells[left_ects_i], m.get("student_ects"))

        # nota echivalentă (dreapta) – dacă ai o regulă, pune aici; altfel lăsăm blank
        if right_grade_i is not None:
            # de obicei, se trece aceeași notă sau o transformare; aici lăsăm aceeași
            set_cell_text(cells[right_grade_i], m.get("student_grade"))

        # ECTS la dreapta – de regulă egale cu ECTS-ul din programă
        if right_ects_i is not None and m.get("ects") is not None:
            set_cell_text(cells[right_ects_i], m.get("ects"))

def find_program_tables(doc):
    """
    Identifică cele două tabele “Anul I / Anul II” din template,
    bazându-ne pe headerele de coloană (rândul 1).
    Returnează o listă în ordinea apariției [tabel_An_I, tabel_An_II]
    (dacă găsește unul singur, îl pune primul).
    """
    program_tables = []
    for t in doc.tables:
        if table_has_program_headers(t):
            program_tables.append(t)
    return program_tables[:2]

def main():
    data, out_path = read_payload()
    tpl_path = data["template_path"]
    rows = data["rows"]  # listă de rânduri din backend (courses + match)

    doc = Document(tpl_path)

    # Nu mai adăugăm NICIUN tabel nou; doar populăm pe cele existente
    # Construim un index pentru match-uri per an
    per_year = build_match_index(rows)

    # Găsim tabelele de programă din template
    program_tables = find_program_tables(doc)

    # dacă găsim exact 2 tabele, presupunem [An I, An II] în ordinea din document
    if program_tables:
        if len(program_tables) >= 1:
            fill_program_table(program_tables[0], 1, per_year)
        if len(program_tables) >= 2:
            fill_program_table(program_tables[1], 2, per_year)

    # Salvăm DOCX-ul la calea primită ca argument
    doc.save(out_path)

if __name__ == "__main__":
    main()
