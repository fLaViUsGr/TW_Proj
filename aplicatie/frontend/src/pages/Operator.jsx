// src/pages/Operator.jsx
import { useEffect, useRef, useState } from "react";
import {
  listFaculties,
  listPrograms,
  uploadAndMatch,
  fetchRunCourses,
  saveOverrides,
  exportDocx,
} from "../api";

// rândul-enunț care NU e materie
const SKIP_UI_REGEX =
  /disciplina echivalata din planul de invatamant|disciplina echivalată din planul de învățământ/i;

// ——— helpers UI ———
function splitByYear(rows) {
  const clean = (rows || []).filter(
    (r) => !(r?.course_name && SKIP_UI_REGEX.test(r.course_name))
  );
  const getYear = (r) =>
    r?.year_of_study ?? r?.year ?? null; // suportă ambele nume de câmp
  return {
    y1: clean.filter((r) => getYear(r) === 1),
    y2: clean.filter((r) => getYear(r) === 2),
    clean,
  };
}

export default function OperatorPage() {
  // --- Selectoare facultate/specializare ---
  const [faculties, setFaculties] = useState([]);
  const [programs, setPrograms] = useState([]);
  const [facultyId, setFacultyId] = useState("");
  const [programId, setProgramId] = useState("");

  // --- Upload + match ---
  const [studentName, setStudentName] = useState("");
  const [file, setFile] = useState(null);
  const fileInputRef = useRef(null);

  // --- Rezultat + editare ---
  const [run, setRun] = useState(null);
  const [saving, setSaving] = useState(false);

  // La mount: ia facultățile
  useEffect(() => {
    (async () => {
      try {
        const facs = await listFaculties();
        setFaculties(facs);
      } catch (e) {
        console.error(e);
        alert("Nu pot încărca lista de facultăți.");
      }
    })();
  }, []);

  // Când se schimbă facultatea: ia programele pentru ea
  const onPickFaculty = async (fid) => {
    setFacultyId(fid);
    setProgramId("");
    setPrograms([]);
    if (!fid) return;
    try {
      const progs = await listPrograms(fid);
      setPrograms(progs);
    } catch (e) {
      console.error(e);
      alert("Nu pot încărca specializările pentru această facultate.");
    }
  };

  // Match
  const onUpload = async () => {
    if (!programId) return alert("Alege mai întâi facultatea și specializarea.");
    if (!file) return alert("Încarcă foaia matricolă (.xlsx sau .csv).");
    try {
      const data = await uploadAndMatch({ file, programId, studentName });
      setRun(data);
    } catch (e) {
      console.error(e);
      alert("Eroare la /api/match: " + (e?.message || ""));
    }
  };

  // Refresh rânduri din DB
  const refresh = async () => {
    if (!run) return;
    const data = await fetchRunCourses(run.run_id);
    setRun({ ...run, ...data });
  };

  // Schimbare manuală pe o linie
  const onChangeLine = (course_id, transcript_line_id) => {
    setRun((r) => ({
      ...r,
      rows: r.rows.map((row) =>
        row.course_id === course_id
          ? {
              ...row,
              transcript_line_id,
              grade:
                r.transcript_lines.find((l) => l.id == transcript_line_id)
                  ?.grade ?? null,
            }
          : row
      ),
    }));
  };

  // Salvare overrides
  const onSave = async () => {
    if (!run) return;
    setSaving(true);
    try {
      const items = run.rows.map((r) => ({
        course_id: r.course_id,
        transcript_line_id: r.transcript_line_id || null,
      }));
      await saveOverrides(run.run_id, items);
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  // ——— derivări pentru UI (după skip + split) ———
  const rowsAll = run?.rows || [];
  const { y1, y2, clean } = splitByYear(rowsAll);
  const matched = clean.filter((r) => r.transcript_line_id != null).length;
  const total = clean.length;
  
  const noYear = y1.length === 0 && y2.length === 0 && clean.length > 0;


  // rander pentru un tabel (folosește exact structura ta de rând)
  const renderTableFor = (rows, showYearCol = true) => (
  <div className="overflow-auto border rounded">
    <table className="min-w-full text-sm">
      <thead className="bg-gray-50">
        <tr>
          {showYearCol && <th className="px-3 py-2 text-left">An</th>}
          <th className="px-3 py-2 text-left">Sem</th>
          <th className="px-3 py-2 text-left">Disciplina (programă)</th>
          <th className="px-3 py-2 text-left">ECTS</th>
          <th className="px-3 py-2 text-left">Alege din foaia studentului</th>
          <th className="px-3 py-2 text-left">Notă</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const selected = run.transcript_lines.find((l) => l.id === row.transcript_line_id);
          return (
            <tr key={row.course_id} className={row.transcript_line_id ? "bg-white" : "bg-yellow-50"}>
              {showYearCol && <td className="px-3 py-2">{row.year ?? row.year_of_study ?? ""}</td>}
              <td className="px-3 py-2">{row.semester ?? ""}</td>
              <td className="px-3 py-2 font-medium">{row.course_name}</td>
              <td className="px-3 py-2">{row.ects ?? ""}</td>
              <td className="px-3 py-2">
                <select
                  className="border rounded px-2 py-1 w-full"
                  value={row.transcript_line_id || ""}
                  onChange={(e) => onChangeLine(row.course_id, e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">- (neechivalat)</option>
                  {run.transcript_lines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} {l.grade ?? l.grade === 0 ? `(nota ${l.grade})` : ""}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-3 py-2">{selected?.grade ?? "-"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);


  return (
    <div className="p-6 space-y-6">
      <h1 className="text-2xl font-bold">Echivalare – Operator</h1>

      {/* Selectoare + upload */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
        {/* Facultate */}
        <div>
          <label className="block text-sm font-semibold">Selectează facultatea</label>
          <select
            className="mt-1 w-full border rounded px-3 py-2"
            value={facultyId}
            onChange={(e) => onPickFaculty(e.target.value)}
          >
            <option value="">— alege —</option>
            {faculties.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>

        {/* Specializare (program) */}
        <div>
          <label className="block text-sm font-semibold">Specializare</label>
          <select
            className="mt-1 w-full border rounded px-3 py-2"
            value={programId}
            onChange={(e) => setProgramId(e.target.value)}
            disabled={!facultyId || programs.length === 0}
          >
            <option value="">— alege —</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Student (opțional) */}
        <div>
          <label className="block text-sm font-semibold">Student (opțional)</label>
          <input
            className="mt-1 w-full border rounded px-3 py-2"
            value={studentName}
            onChange={(e) => setStudentName(e.target.value)}
            placeholder="Nume student (optional)"
          />
        </div>

        {/* Upload vizibil */}
        <div className="flex flex-col gap-2">
          <label className="block text-sm font-semibold">Foaie matricolă (.xlsx/.csv)</label>

          <input
            type="file"
            accept=".xlsx,.csv"
            ref={fileInputRef}
            className="hidden"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
          />

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium shadow"
            >
              Încarcă fișier
            </button>
            <span className="text-sm text-gray-700 truncate max-w-[16rem]">
              {file ? file.name : "Niciun fișier"}
            </span>
          </div>
        </div>

        {/* Rulează match */}
        <div className="md:col-span-4">
          <button
            onClick={onUpload}
            className="w-full h-12 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-semibold shadow"
          >
            Rulează match
          </button>
        </div>
      </div>

      {/* Rezultate */}
      {run && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="text-lg">
              Echivalate: <span className="font-semibold">{matched}</span> / {total}
            </div>
            <div className="space-x-2">
              <button
                onClick={onSave}
                disabled={saving}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-lg"
              >
                Salvează modificările
              </button>
              <button
                onClick={() => exportDocx(run.run_id)}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg"
              >
                Export .docx
              </button>
            </div>
          </div>

          {/* Tabele separate pe ani */}
          <section className="space-y-10">
            {/* Fallback: dacă template-ul nu are anul setat, afișează toate materiile */}
            {noYear && (
              <div>
                <h2 className="text-lg font-semibold mb-3">Materii (fără an în template)</h2>
                {renderTableFor(clean)}
              </div>
            )}

            {/* Anul I */}
            {y1.length > 0 && (
              <div>
                <h2 className="text-lg font-semibold mb-3">Anul I</h2>
                {renderTableFor(y1)}
              </div>
            )}

            {/* Anul II */}
            {y2.length > 0 && (
              <div>
                <h2 className="text-lg font-semibold mb-3">Anul II</h2>
                {renderTableFor(y2)}
              </div>
            )}
          </section>

        </div>
      )}
    </div>
  );
}
