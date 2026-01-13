import subprocess
import time
import requests
import json
import re
import difflib
from docx import Document
from docx.shared import Pt


LM_STUDIO_URL = "http://localhost:1234/v1/chat/completions"
MODEL_NAME = "google/gemma-3-12b" 
CSV_FILE = 'Templates/cioara(DID058-FoaieMatricolaPartiala).csv'
TEMPLATE_FILE = 'Templates/IR3.docx'
OUTPUT_FILE = 'Templates/Filled_Decizie_Complete_1.docx'

def read_file_robust(file_path):
    """Reads file with fallback encodings for Romanian characters."""
    encodings = ['utf-8', 'utf-8-sig', 'cp1250', 'latin-1']
    for enc in encodings:
        try:
            with open(file_path, 'r', encoding=enc) as f:
                return f.read()
        except UnicodeDecodeError:
            continue
    return None

def clean_csv_content(raw_text):
    """Reduces token count by removing empty lines."""
    cleaned = []
    for line in raw_text.splitlines():
        if not re.match(r'^[, \t]+$', line) and line.strip():
            cleaned.append(line)
    return "\n".join(cleaned)

def get_data_from_llm(cleaned_csv):
    """
    Extracție strictă pe ani pentru a asigura ordinea corectă.
    """
    system_prompt = """
    Ești un asistent de extragere date academice. 
    1. Extrage antetul.
    2. Extrage TOATE cursurile promovate (nota >= 5).
    3. Grupează-le STRICT pe ani (year1, year2, year3) conform foii matricole.
    4. Ordoneaza cursurile in ordinea in care apar pe IR3.docx
    5. Repară diacriticele (Ș, Ț, Ă, Î, Â).
    
    IMPORTANT: Returnează un obiect JSON cu această structură exactă:
    {
        "headers": { ... },
        "year1": [{"name": "...", "grade": "...", "credits": "...", "hours": "..."}],
        "year2": [...],
        "year3": [...]
    }
    """

    payload = {
        "model": MODEL_NAME,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": f"Transcript:\n{cleaned_csv}"}
        ],
        "temperature": 0
    }

    try:
        response = requests.post(LM_STUDIO_URL, json=payload)
        content = response.json()['choices'][0]['message']['content']
        if "```" in content: content = content.split("```json")[-1].split("```")[0].strip()
        return json.loads(content)
    except: return None

def fill_header(doc, headers):
    
    replacements = {
        "{{header_1}}": headers.get("student_name", ""),
        "{{header_2}}": headers.get("program", ""),
        "{{header_3}}": headers.get("old_matricol", ""),
        "{{header_4}}": headers.get("program", ""), 
        "{{header_5}}": headers.get("new_matricol", headers.get("old_matricol", "")),
        "{{header_6}}": "Anul III", 
        "{{header_7}}": "" 
    }

    print(" > Filling Header using placeholders...")

    for paragraph in doc.paragraphs:
        for placeholder, value in replacements.items():
            if placeholder in paragraph.text:
                paragraph.text = paragraph.text.replace(placeholder, str(value))
                print(f"   Replaced {placeholder} -> {value}")

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for placeholder, value in replacements.items():
                    if placeholder in cell.text:
                        cell.text = cell.text.replace(placeholder, str(value))

def find_best_match(target_name, course_list, used_indices):
   
    target_clean = target_name.lower().strip()
    
    for i, course in enumerate(course_list):
        if i in used_indices: continue
        course_clean = course['name'].lower().strip()
        
        if course_clean == target_clean:
            used_indices.add(i)
            return course

    for i, course in enumerate(course_list):
        if i in used_indices: continue
        course_name = course['name'].lower()
        
        for roman in [' i', ' ii', ' iii']:
            if roman in target_clean and roman not in course_name:
                continue 
            
        if target_clean in course_name or course_name in target_clean:
            used_indices.add(i)
            return course
            
    return None

def fill_tables(doc, data):
    """
    Înlocuiește markerii folosind datele grupate pe ani.
    Previne dispariția tabelelor prin manipularea directă a textului celulei.
    """
    print(" > Se completează tabelele pe ani...")
    
    year_map = {
        "year1": "class_year1_",
        "year2": "class_year2_",
        "year3": "class_year3_"
    }

    for year_key, prefix in year_map.items():
        courses = data.get(year_key, [])
        for i, course_data in enumerate(courses, 1):
            placeholder = f"{{{{{prefix}{i}}}}}"
            found = False
            
            for table in doc.tables:
                for row in table.rows:
                    for idx, cell in enumerate(row.cells):
                        if placeholder in cell.text:

                            cell.text = cell.text.replace(placeholder, course_data.get('name', ''))
                            
                            if len(row.cells) > idx + 3:
                                row.cells[idx+1].text = str(course_data.get('hours', ''))
                                row.cells[idx+2].text = str(course_data.get('grade', ''))
                                row.cells[idx+3].text = str(course_data.get('credits', ''))
                            
                            if len(row.cells) > 9:
                                row.cells[8].text = str(course_data.get('grade', ''))
                                row.cells[9].text = str(course_data.get('credits', ''))
                            
                            found = True
                            break
                    if found: break
                if found: break

def main():

    subprocess.run(["lms", "server", "start"], check=True)
    time.sleep(2) 
    subprocess.run(["lms", "load", MODEL_NAME, "--gpu", "max", "--context-length", "18000"], check=True)
    time.sleep(2) 

    raw_csv = read_file_robust(CSV_FILE)
    clean_csv = clean_csv_content(raw_csv)
    
    data = get_data_from_llm(clean_csv)
    print(data)
    if not data:
        print("Failed to get data from AI.")
        return

    doc = Document(TEMPLATE_FILE)

    if "headers" in data:
        fill_header(doc, data["headers"])
    
    fill_tables(doc, data)

    doc.save(OUTPUT_FILE)
    print(f"\nDone! Saved to {OUTPUT_FILE}")

    subprocess.run(["lms", "unload", MODEL_NAME], check=True)
    time.sleep(2)
    subprocess.run(["lms", "server", "stop"], check=True)
    time.sleep(2) 

if __name__ == "__main__":
    main()
