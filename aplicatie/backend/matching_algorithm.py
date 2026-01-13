# backend/matching_algorithm.py
import sys
import json
import os
import zipfile
import unicodedata


try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

# optional: nu e obligatoriu instalat
try:
    import openpyxl
except Exception:
    openpyxl = None


# ---------- utils ----------
def norm(s: str) -> str:
    """lowercase, elimina diacritice, pastreaza doar litere/cifre/spatii, compacteaza spatiile"""
    if s is None:
        return ""
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii")
    return " ".join("".join(ch for ch in s.lower() if ch.isalnum() or ch.isspace()).split())


def is_header_from_values(values_norm: list[str]) -> bool:
    """decide daca un rand arata a header (are 'disc/materie/denumire' etc.)"""
    s = " ".join(values_norm)
    return ("disc" in s) or ("materie" in s) or ("denumire" in s)


def index_headers(values_norm: list[str]) -> dict:
    """dintr-un rand de header normat, extrage indicii utili"""
    h = {}
    for i, v in enumerate(values_norm):
        if ("disc" in v) or ("materie" in v) or ("denumire" in v):
            h["name"] = i
        if ("ects" in v) or ("cred" in v):
            h["ects"] = i
        if ("nota" in v) or ("grade" in v) or ("punctaj" in v):
            h["grade"] = i
    return h


def to_float(x):
    try:
        s = str(x).strip().replace(",", ".")
        if s in ("", "-", "nan", "None"):
            return None
        return float(s)
    except Exception:
        return None


def load_any(path):
    # dacă e XLSX (ZIP), mergi pe parserul de xlsx
    if zipfile.is_zipfile(path) or path.lower().endswith(".xlsx"):
        return parse_xlsx(path)

    # altfel tratează-l ca CSV (chiar dacă snifferul nu-l recunoaște din prima)
    # lăsăm parse_csv să încerce mai multe encoding-uri/delimitere
    return parse_csv(path)


# -------------------------
# ---------- CSV ----------
def parse_csv(path): 
    import csv
    import re

    def _detect_year_from_text(txt_norm):
        import re
        m = re.search(r"\banul\s+([ivx]+|\d)\b", txt_norm)
        if not m:
            return None
        token = m.group(1).lower()
        roman = {
            "i": 1, "ii": 2, "iii": 3, "iv": 4,
            "v": 5, "vi": 6, "vii": 7, "viii": 8
        }
        if token.isdigit():
            return int(token)
        return roman.get(token)

    def looks_like_header(normed_row):
        joined = " ".join(normed_row)
        return (
            "disciplina de invatamant" in joined
            or "denumirea disciplinei" in joined
            or "disciplina" in joined
        )

    # ---- citire tolerantă + detecție delimiter ----
    encodings = ("utf-8-sig", "utf-8", "cp1250", "latin-1")
    rows = None
    last_err = None
    for enc in encodings:
        try:
            with open(path, "r", encoding=enc, newline="") as f:
                sample = f.read(8192)
                f.seek(0)
                try:
                    dialect = csv.Sniffer().sniff(sample, delimiters=";,|\t,")
                except Exception:
                    class _D(csv.excel):
                        pass
                    _D.delimiter = ";" if sample.count(";") > sample.count(",") else ","
                    dialect = _D
                reader = csv.reader(f, dialect)
                rows = list(reader)
            break
        except Exception as e:
            last_err = e
            rows = None
    if rows is None:
        raise ValueError(f"Nu am putut citi CSV-ul cu nicio encodare: {last_err}")

    headers = {}
    current_year = 1
    seen_headers = 0
    lines = []
    _id = 0

    # ---- parcurgere rânduri ----
    for row in rows:
        vals = [str(x or "") for x in row]
        normed = [norm(x) for x in vals]
        joined = " ".join(normed).strip()

        # 1) detectează "Anul I/II/..." dacă apare
        y = _detect_year_from_text(joined)
        if y:
            current_year = y  # nu dăm continue; uneori anul e pe același rând cu alt text

        # 2) detectează header (extins) – poate apărea de mai multe ori
        if is_header_from_values(normed) or looks_like_header(normed):
            seen_headers += 1
            headers = index_headers(normed)  # funcția ta existentă

            # ---- fallback-uri robuste dacă index_headers nu identifică tot ----
            # name
            if "name" not in headers:
                # caută prima coloană care conține "disciplina"
                name_idx = next((i for i, c in enumerate(normed) if "disciplina" in c), None)
                if name_idx is None and len(row) > 0:
                    name_idx = 0  # ultimul fallback
                if name_idx is not None:
                    headers["name"] = name_idx

            # ects
            if "ects" not in headers:
                ects_idx = next(
                    (i for i, c in enumerate(normed)
                     if "ects" in c or "credite" in c or "puncte credit" in c or "credite transferabile" in c),
                    None
                )
                if ects_idx is not None:
                    headers["ects"] = ects_idx

            # grade
            if "grade" not in headers:
                grade_idx = next(
                    (i for i, c in enumerate(normed)
                     if "nota" in c or "calificativ" in c),
                    None
                )
                if grade_idx is not None:
                    headers["grade"] = grade_idx

            # dacă avem mai multe secțiuni și nu s-a extras anul explicit, marchează măcar >1
            if seen_headers >= 2 and _detect_year_from_text(joined) is None:
                current_year = max(current_year, 2)

            continue  # treci la rândurile de date

        # 3) dacă n-avem încă headere utile, sari
        if not headers or "name" not in headers:
            continue

        # 4) rând de date
        name_idx = headers["name"]
        name = vals[name_idx].strip() if name_idx < len(vals) else ""
        if not name or not norm(name):
            continue

        ects = None
        if "ects" in headers and headers["ects"] < len(vals):
            ects = to_float(vals[headers["ects"]])

        grade = None
        if "grade" in headers and headers["grade"] < len(vals):
            grade = to_float(vals[headers["grade"]])

        _id += 1
        lines.append({
            "id": _id,
            "name": name,
            "name_norm": norm(name),
            "ects": ects,
            "grade": grade,
            "year_of_study": current_year,
        })

    return lines



# ---------- XLSX ----------
def parse_xlsx(path):
    if openpyxl is None:
        raise Exception("openpyxl is not installed on server")

    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb.active

    current_year = 1
    seen_headers = 0
    headers = {}
    lines = []
    _id = 0

    def _looks_like_header(normed_row):
        joined = " ".join(normed_row)
        return ("disciplina de invatamant" in joined) or ("denumirea disciplinei" in joined) or ("disciplina" in joined) or is_header_from_values(normed_row)

    for r in range(1, ws.max_row + 1):
        row_vals = [ws.cell(row=r, column=c).value for c in range(1, ws.max_column + 1)]
        normed = [norm(v if isinstance(v, str) else ("" if v is None else str(v))) for v in row_vals]
        joined = " ".join(normed)

        # detectează header (tolerant)
        if _looks_like_header(normed):
            seen_headers += 1

            hdr0 = index_headers(normed)  # 0-based
            if "name" not in hdr0:
                # încearcă să găsești o coloană care conține "disciplina"
                idx_name = next((i for i, c in enumerate(normed) if "disciplina" in c), None)
                if idx_name is None and ws.max_column >= 1:
                    idx_name = 0
                hdr0["name"] = idx_name

            # convertește TOATE câmpurile la 1-based pentru openpyxl
            headers = {k: (v + 1 if v is not None else None) for k, v in hdr0.items()}

            # marchează măcar Anul II dacă apare un al doilea tabel
            if seen_headers >= 2:
                current_year = max(current_year, 2)

            continue

        # dacă nu avem headere valide încă, sari
        if not headers or "name" not in headers or headers["name"] is None:
            continue

        # rând de date
        name_col = headers["name"]
        name = ws.cell(row=r, column=name_col).value if name_col else None
        if not name:
            continue
        name = str(name).strip()
        if not norm(name):
            continue

        ects = None
        if headers.get("ects"):
            ects = ws.cell(row=r, column=headers["ects"]).value
        grade = None
        if headers.get("grade"):
            grade = ws.cell(row=r, column=headers["grade"]).value

        ects = to_float(ects) if ects is not None else None
        grade = to_float(grade) if grade is not None else None

        _id += 1
        lines.append({
            "id": _id,
            "name": name,
            "name_norm": norm(name),
            "ects": ects,
            "grade": grade,
            "year_of_study": current_year,
        })

    return lines


# ---------- orchestrare ----------
def parse_transcript(path):
    # debug util în stderr (apare în consola backend)
    try:
        size = os.path.getsize(path)
    except FileNotFoundError:
        size = -1
    iszip = zipfile.is_zipfile(path)
    sys.stderr.write("matcher.py: v2 loaded\n")
    sys.stderr.write(f"DEBUG path={path} size={size} iszip={iszip}\n")

    if size < 1024:
        raise Exception(
            f"File too small ({size} bytes). Open in Google Sheets/Excel si salveaza ca .xlsx sau .csv, apoi reincarca."
        )

    # Dacă e zip, încercăm openpyxl (.xlsx)
    if iszip:
        try:
            return parse_xlsx(path)
        except Exception:
            # re-raise pentru a vedea cauza reala in logs
            raise

    # Dacă NU e zip, încercăm CSV
    try:
        return parse_csv(path)
    except Exception as e:
        raise Exception(
            f"Nu am putut citi fișierul ca CSV: {e}. "
            "Deschide în Google Sheets/Excel și salvează ca .xlsx sau .csv, apoi reîncarcă."
        )


if __name__ == "__main__":
    data = json.loads(sys.stdin.read() or "{}")
    if data.get("mode") == "match":
        xlsx_path = data["xlsx_path"]
        try:
            lines = parse_transcript(xlsx_path)
        except Exception as e:
            sys.stderr.write(str(e))
            sys.exit(1)
        sys.stdout.buffer.write(
            json.dumps({"transcript_lines": lines}, ensure_ascii=False).encode("utf-8")
        )
        sys.stdout.flush()
        sys.exit(0)

    sys.stdout.buffer.write(json.dumps({"error": "unknown mode"}).encode("utf-8"))
    sys.stdout.flush()
    sys.exit(1)
