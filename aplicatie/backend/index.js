// backend/index.js
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

// Python command cross-platform
const PY = process.platform === 'win32' ? 'python' : 'python3';

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ---------- DB ----------
const DB_PATH = path.join(__dirname, 'data.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS faculties (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS programs (
  id INTEGER PRIMARY KEY,
  faculty_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  FOREIGN KEY(faculty_id) REFERENCES faculties(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS program_templates (
  id INTEGER PRIMARY KEY,
  program_id INTEGER NOT NULL,
  version TEXT,
  is_active INTEGER DEFAULT 0,
  docx_path TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(program_id) REFERENCES programs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL,
  year INTEGER,
  semester INTEGER,
  name TEXT NOT NULL,
  name_norm TEXT,
  ects REAL,
  identifier TEXT,
  UNIQUE(template_id, name_norm),
  FOREIGN KEY(template_id) REFERENCES program_templates(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS course_aliases (
  id INTEGER PRIMARY KEY,
  identifier TEXT NOT NULL,
  alias_name TEXT NOT NULL,
  alias_norm TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  template_id INTEGER NOT NULL,
  student_name TEXT,
  xlsx_path TEXT,
  status TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(template_id) REFERENCES program_templates(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS transcript_lines (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_norm TEXT,
  ects REAL,
  grade REAL,
  FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS course_matches (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL,
  course_id INTEGER NOT NULL,
  transcript_line_id INTEGER,
  confidence REAL,
  source TEXT NOT NULL DEFAULT 'auto',
  decided_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(run_id, course_id),
  FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE,
  FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
);
`);

const insTranscriptLine = db.prepare(`
  INSERT INTO transcript_lines(run_id, name, name_norm, ects, grade)
  VALUES (?, ?, ?, ?, ?)
`);

const upsertMatchStmt = db.prepare(`
  INSERT INTO course_matches(run_id, course_id, transcript_line_id, confidence, source)
  VALUES (@run_id, @course_id, @transcript_line_id, @confidence, @source)
  ON CONFLICT(run_id, course_id) DO UPDATE SET
    transcript_line_id=excluded.transcript_line_id,
    confidence=excluded.confidence,
    source=excluded.source,
    decided_at=CURRENT_TIMESTAMP
`);

// ---------- helpers ----------
function getTemplateCourses(templateId) {
  return db.prepare(`
    SELECT id, name, name_norm, ects, year, semester, identifier
    FROM courses
    WHERE template_id=?
    ORDER BY year, semester, id
  `).all(templateId);
}

function tokenSim(a, b) {
  const toTok = s => new Set((s || '').split(/\s+/g).filter(Boolean));
  const A = toTok(a), B = toTok(b);
  if (!A.size || !B.size) return 0;
  const inter = [...A].filter(x => B.has(x)).length;
  const uni = new Set([...A, ...B]).size;
  return inter / uni; // 0..1
}

// ---------- UPLOADS ----------
const upBase = path.join(__dirname, 'uploads');
const upStudents = path.join(upBase, 'students');
const upTemplates = path.join(upBase, 'templates');
const upOutputs = path.join(upBase, 'outputs');
for (const p of [upBase, upStudents, upTemplates, upOutputs]) fs.mkdirSync(p, { recursive: true });
const uploadStudents = multer({ dest: upStudents });
const uploadTemplates = multer({ dest: upTemplates });
app.use('/uploads', express.static(upBase));

// ---------- ADMIN API ----------
app.post('/api/faculties', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  const r = db.prepare(`INSERT INTO faculties(name) VALUES (?)`).run(name);
  res.json({ id: r.lastInsertRowid, name });
});

app.get('/api/faculties', (req, res) => {
  res.json(db.prepare(`SELECT * FROM faculties ORDER BY id`).all());
});

app.post('/api/programs', (req, res) => {
  const { faculty_id, name } = req.body;
  if (!faculty_id || !name) return res.status(400).json({ error: 'faculty_id & name required' });
  const r = db.prepare(`INSERT INTO programs(faculty_id, name) VALUES (?, ?)`).run(faculty_id, name);
  res.json({ id: r.lastInsertRowid, faculty_id, name });
});

app.get('/api/programs', (req, res) => {
  const { facultyId } = req.query;
  if (!facultyId) return res.json([]);
  res.json(db.prepare(`SELECT * FROM programs WHERE faculty_id=? ORDER BY id`).all(facultyId));
});

// Upload template .docx + parse -> populate courses
app.post('/api/templates', uploadTemplates.single('template'), (req, res) => {
  const { program_id, version } = req.body;
  if (!req.file || !program_id) {
    return res.status(400).json({ error: 'template & program_id required' });
  }

  const r = db.prepare(
    `INSERT INTO program_templates(program_id, version, is_active, docx_path)
     VALUES (?, ?, 0, ?)`
  ).run(program_id, version || '1', req.file.path);
  const templateId = r.lastInsertRowid;

  // parse cu python
  const py = spawn(PY, [path.join(__dirname, 'parse_template_docx.py')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });

  py.stdin.write(JSON.stringify({ template_path: req.file.path }));
  py.stdin.end();

  let out = '', err = '';
  py.stdout.on('data', d => (out += d.toString('utf8')));
  py.stderr.on('data', d => (err += d.toString('utf8')));

  py.on('close', code => {
    if (code !== 0) {
      return res.status(500).json({ error: 'parse template failed', details: err });
    }

    let parsed;
    try {
      parsed = JSON.parse(out); // { courses: [...] }
    } catch (e) {
      return res.status(500).json({ error: 'Invalid JSON from docx parser', out, err });
    }

    // UPSERT în courses (actualizează year/semester/ects/identifier)
    const tx = db.transaction(() => {
      for (const c of parsed.courses) {
        db.prepare(`
          INSERT INTO courses (template_id, year, semester, name, name_norm, ects, identifier)
          VALUES (
            ?, ?, ?, ?,
            LOWER(REPLACE(REPLACE(REPLACE(?,'-',' '),'.',' '),',',' ')),
            ?, ?
          )
          ON CONFLICT(template_id, name_norm) DO UPDATE SET
            year       = excluded.year,
            semester   = excluded.semester,
            ects       = excluded.ects,
            identifier = COALESCE(excluded.identifier, courses.identifier)
        `).run(
          templateId,
          c.year || null,
          c.semester || null,
          c.name,
          c.name,
          c.ects || null,
          c.identifier || null
        );
      }
    });
    tx();

    res.json({ template_id: templateId, inserted: parsed.courses.length });
  });
});

app.get('/api/templates', (req, res) => {
  const { programId } = req.query;
  if (!programId) return res.json([]);
  res.json(db.prepare(`SELECT * FROM program_templates WHERE program_id=? ORDER BY id DESC`).all(programId));
});

app.put('/api/templates/:id/activate', (req, res) => {
  const tplId = Number(req.params.id);
  const tpl = db.prepare(`SELECT * FROM program_templates WHERE id=?`).get(tplId);
  if (!tpl) return res.status(404).json({ error: 'not found' });
  const tx = db.transaction(() => {
    db.prepare(`UPDATE program_templates SET is_active=0 WHERE program_id=?`).run(tpl.program_id);
    db.prepare(`UPDATE program_templates SET is_active=1 WHERE id=?`).run(tplId);
  });
  tx();
  res.json({ ok: true });
});

// aliasuri
app.get('/api/aliases', (req, res) => {
  res.json(db.prepare(`SELECT * FROM course_aliases ORDER BY id DESC`).all());
});

app.post('/api/aliases/import', (req, res) => {
  const pairs = req.body.pairs || [];
  const tx = db.transaction(() => {
    for (const [alias, identifier] of pairs) {
      const alias_norm = (alias || '').toLowerCase()
        .normalize('NFKD').replace(/[^\w\s]/g,' ').replace(/\s+/g,' ').trim();
      db.prepare(`INSERT INTO course_aliases(identifier, alias_name, alias_norm) VALUES (?, ?, ?)`)
        .run(identifier || null, alias || '', alias_norm || '');
    }
  });
  tx();
  res.json({ inserted: pairs.length });
});

// ---------- OPERATOR FLOW ----------

// MATCH: upload .xlsx/.csv -> parse -> auto match -> răspuns cu tabel
app.post('/api/match', uploadStudents.single('xlsx'), (req, res) => {
  const { program_id, student_name } = req.body;
  if (!req.file || !program_id) return res.status(400).json({ error: 'xlsx & program_id required' });

  if (!req.file.size || req.file.size < 1024) {
    return res.status(400).json({ error: 'Uploaded file is empty or too small. Re-save as .xlsx or .csv and try again.' });
  }

  let tpl = db.prepare(`SELECT * FROM program_templates WHERE program_id=? AND is_active=1`).get(program_id);
  if (!tpl) {
    const asTemplate = db.prepare(`SELECT * FROM program_templates WHERE id=? AND is_active=1`).get(program_id);
    if (asTemplate) tpl = asTemplate;
  }
  if (!tpl) return res.status(400).json({ error: 'program has no active template' });

  const run = db.prepare(`
    INSERT INTO runs(template_id, student_name, xlsx_path, status)
    VALUES (?, ?, ?, 'processing')
  `).run(tpl.id, student_name || '', req.file.path);
  const runId = run.lastInsertRowid;

  // Python: parse xlsx/csv -> transcript_lines
  const py = spawn(PY, [path.join(__dirname, 'matching_algorithm.py')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });

  py.stdin.write(JSON.stringify({ mode: 'match', xlsx_path: req.file.path }));
  py.stdin.end();

  let out = '', err = '';
  py.stdout.on('data', d => out += d.toString('utf8'));
  py.stderr.on('data', d => err += d.toString('utf8'));

  py.on('close', code => {
    if (code !== 0) {
      db.prepare(`UPDATE runs SET status='error' WHERE id=?`).run(runId);
      return res.status(500).json({ error: 'Python match failed', details: err });
    }

    let result;
    try {
      result = JSON.parse(out); // { transcript_lines: [...] }
    } catch (e) {
      db.prepare(`UPDATE runs SET status='error' WHERE id=?`).run(runId);
      return res.status(500).json({ error: 'Invalid JSON from matcher', out, err });
    }

    // Inserăm transcript_lines în DB și mapăm id local -> id DB
    const idMap = new Map();
    const txIns = db.transaction(() => {
      for (const line of result.transcript_lines || []) {
        const r = insTranscriptLine.run(
          runId,
          line.name,
          line.name_norm,
          line.ects ?? null,
          line.grade ?? null
        );
        idMap.set(line.id, r.lastInsertRowid);
      }
    });
    txIns();

    const courses = getTemplateCourses(tpl.id);

    // aliasuri
    const aliases = db.prepare(`SELECT identifier, alias_norm FROM course_aliases`).all();
    const byIdent = new Map();
    for (const c of courses) {
      if (!c.identifier) continue;
      if (!byIdent.has(c.identifier)) byIdent.set(c.identifier, []);
      byIdent.get(c.identifier).push(c.id);
    }

    // helpers de normalizare
    const normalize = s =>
      (s || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\w\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const romanToArabic = s =>
      s.replace(/\biii\b/g, '3').replace(/\bii\b/g, '2').replace(/\bi\b/g, '1');

    function altCourseKeys(course) {
      const keys = new Set();
      const base = normalize(course.name);
      keys.add(base);
      keys.add(romanToArabic(base));

      const paren = [...(course.name.match(/\(([^)]+)\)/g) || [])]
        .map(seg => seg.replace(/[()]/g, ''))
        .map(s => normalize(s))
        .map(s => romanToArabic(s));
      for (const k of paren) if (k) keys.add(k);

      if (course.identifier) keys.add(normalize(course.identifier));
      return [...keys];
    }

    // candidați (alias DB + chei alternative + token overlap)
    const candidates = [];
    const THRESH = 0.5;

    for (const line of result.transcript_lines || []) {
      const lineDbId = idMap.get(line.id);
      const ln = romanToArabic(normalize(line.name));

      // aliasuri → identifiers
      const hitIdents = new Set();
      for (const a of aliases) {
        if (a.alias_norm && ln.includes(a.alias_norm)) hitIdents.add(a.identifier);
      }
      for (const ident of hitIdents) {
        for (const cid of (byIdent.get(ident) || [])) {
          candidates.push({ transcript_line_id: lineDbId, course_id: cid, confidence: 0.97 });
        }
      }

      for (const course of courses) {
        const keys = altCourseKeys(course);

        let added = false;
        for (const k of keys) {
          if (k && k.length >= 3 && ln.includes(k)) {
            candidates.push({ transcript_line_id: lineDbId, course_id: course.id, confidence: 0.93 });
            added = true;
            break;
          }
        }
        if (added) continue;

        const sBest = Math.max(...keys.map(k => tokenSim(ln, k)));
        if (sBest >= THRESH) {
          candidates.push({ transcript_line_id: lineDbId, course_id: course.id, confidence: sBest });
        }
      }
    }

    // greedy
    candidates.sort((a,b)=> b.confidence - a.confidence);
    const usedLines = new Set();
    const bestByCourse = new Map();
    for (const cand of candidates) {
      if (usedLines.has(cand.transcript_line_id)) continue;
      if (!bestByCourse.has(cand.course_id)) {
        bestByCourse.set(cand.course_id, cand);
        usedLines.add(cand.transcript_line_id);
      }
    }

    const txSave = db.transaction(() => {
      for (const course of courses) {
        const pick = bestByCourse.get(course.id);
        if (pick) upsertMatchStmt.run({ run_id: runId, course_id: course.id, transcript_line_id: pick.transcript_line_id, confidence: pick.confidence, source: 'auto' });
        else upsertMatchStmt.run({ run_id: runId, course_id: course.id, transcript_line_id: null, confidence: 0, source: 'auto' });
      }
      db.prepare(`UPDATE runs SET status='ready' WHERE id=?`).run(runId);
    });
    txSave();

    // răspuns: fără inferență; doar aliasăm year -> year_of_study pentru UI
    const rows = db.prepare(`
      SELECT c.id as course_id, c.name as course_name, c.year, c.semester, c.ects, c.identifier,
             m.transcript_line_id, m.confidence, m.source,
             tl.grade
      FROM courses c
      LEFT JOIN course_matches m ON m.course_id=c.id AND m.run_id=?
      LEFT JOIN transcript_lines tl ON tl.id=m.transcript_line_id
      WHERE c.template_id = ?
      ORDER BY c.year, c.semester, c.id
    `).all(runId, tpl.id);

    const rowsWithYear = rows.map(r => ({ ...r, year_of_study: r.year }));

    const tls = db.prepare(`SELECT id, name, grade, ects FROM transcript_lines WHERE run_id=?`).all(runId);
    const matched = rowsWithYear.filter(r => r.transcript_line_id != null).length;

    res.json({
      run_id: runId,
      template_id: tpl.id,
      student_name: student_name || '',
      total: rowsWithYear.length,
      matched,
      rows: rowsWithYear,
      transcript_lines: tls
    });
  });
});

// listă rânduri (pt refresh UI)
app.get('/api/runs/:runId/courses', (req, res) => {
  const runId = Number(req.params.runId);
  const run = db.prepare(`SELECT * FROM runs WHERE id=?`).get(runId);
  if (!run) return res.status(404).json({ error: 'run not found' });

  const rows = db.prepare(`
    SELECT c.id as course_id, c.name as course_name, c.year, c.semester, c.ects, c.identifier,
           m.transcript_line_id, m.confidence, m.source,
           tl.grade
    FROM courses c
    LEFT JOIN course_matches m ON m.course_id=c.id AND m.run_id=?
    LEFT JOIN transcript_lines tl ON tl.id=m.transcript_line_id
    WHERE c.template_id = ?
    ORDER BY c.year, c.semester, c.id
  `).all(runId, run.template_id);

  const rowsWithYear = rows.map(r => ({ ...r, year_of_study: r.year }));

  const tls = db.prepare(`SELECT id, name, grade, ects FROM transcript_lines WHERE run_id=?`).all(runId);
  const matched = rowsWithYear.filter(r => r.transcript_line_id != null).length;

  res.json({ run_id: runId, total: rowsWithYear.length, matched, rows: rowsWithYear, transcript_lines: tls });
});

// override manual (salvare din tabel)
app.post('/api/runs/:runId/overrides', (req, res) => {
  const runId = Number(req.params.runId);
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const tx = db.transaction(() => {
    for (const it of items) {
      upsertMatchStmt.run({
        run_id: runId,
        course_id: it.course_id,
        transcript_line_id: it.transcript_line_id || null,
        confidence: it.transcript_line_id ? 1 : 0,
        source: 'manual'
      });
    }
  });
  tx();
  res.json({ ok: true });
});

// EXPORT
app.post('/api/export/:runId', (req, res) => {
  const runId = Number(req.params.runId);
  const run = db.prepare(`SELECT * FROM runs WHERE id=?`).get(runId);
  if (!run) return res.status(404).json({ error:'run not found' });
  const tpl = db.prepare(`SELECT docx_path FROM program_templates WHERE id=?`).get(run.template_id);
  if (!tpl || !tpl.docx_path) return res.status(400).json({ error:'template path missing' });

  const rows = db.prepare(`
    SELECT c.id as course_id, c.name as course_name, c.year, c.semester, c.ects,
           m.transcript_line_id,
           tl.name as student_course_name, tl.grade as student_grade, tl.ects as student_ects
    FROM courses c
    LEFT JOIN course_matches m ON m.course_id=c.id AND m.run_id=?
    LEFT JOIN transcript_lines tl ON tl.id=m.transcript_line_id
    WHERE c.template_id = ?
    ORDER BY c.year, c.semester, c.id
  `).all(runId, run.template_id);

  const outName = `echivalare_run_${runId}.docx`;
  const outPath = path.join(upOutputs, outName);

  const py = spawn(PY, [path.join(__dirname, 'export_docx.py'), outPath]);
  let out = '', err = '';
  py.stdout.on('data', d => out += d.toString());
  py.stderr.on('data', d => err += d.toString());
  py.on('close', code => {
    if (code !== 0) return res.status(500).json({ error:'export failed', details: err });
    res.download(outPath, outName);
  });

  py.stdin.write(JSON.stringify({ template_path: tpl.docx_path, rows }));
  py.stdin.end();
});

// ---------- START ----------
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log('API on :' + PORT));
