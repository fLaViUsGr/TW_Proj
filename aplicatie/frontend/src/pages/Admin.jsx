import { useEffect, useState } from "react";
import {
  createFaculty, listFaculties,
  createProgram, listPrograms,
  uploadTemplate, listTemplates, activateTemplate,
  importAliases, listAliases
} from "../api";

export default function AdminPage() {
  const [faculties, setFaculties] = useState([]);
  const [facultyName, setFacultyName] = useState("");
  const [facultyId, setFacultyId] = useState("");

  const [programs, setPrograms] = useState([]);
  const [programName, setProgramName] = useState("");
  const [programId, setProgramId] = useState("");

  const [tplFile, setTplFile] = useState(null);
  const [version, setVersion] = useState("1");
  const [templates, setTemplates] = useState([]);

  const [aliasesText, setAliasesText] = useState('["English Language I","lang1"]\n["Limba Engleza I","lang1"]');
  const [aliases, setAliases] = useState([]);

  useEffect(() => {
    (async () => {
      const facs = await listFaculties();
      setFaculties(facs);
      const als = await listAliases();
      setAliases(als);
    })().catch(console.error);
  }, []);

  const refreshPrograms = async (fid) => {
    if (!fid) { setPrograms([]); setProgramId(""); return; }
    const progs = await listPrograms(fid);
    setPrograms(progs);
  };
  const refreshTemplates = async (pid) => {
    if (!pid) return setTemplates([]);
    const t = await listTemplates(pid);
    setTemplates(t);
  };

  return (
    <div className="p-6 space-y-8">
      <h1 className="text-2xl font-bold">Admin</h1>

      {/* Facultăți / Programe */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
        <div className="border rounded p-3 space-y-2">
          <div className="font-medium">Facultăți</div>
          <div className="flex gap-2">
            <input className="border rounded px-2 py-1 flex-1" placeholder="Nume facultate" value={facultyName} onChange={e=>setFacultyName(e.target.value)} />
            <button className="px-3 py-1 bg-black text-white rounded"
              onClick={async ()=>{ if (!facultyName) return; await createFaculty(facultyName); setFacultyName(''); setFaculties(await listFaculties()); }}>
              Adaugă
            </button>
          </div>
          <select className="w-full border rounded px-2 py-2 mt-2" value={facultyId} onChange={async e=>{ setFacultyId(e.target.value); await refreshPrograms(e.target.value); }}>
            <option value="">— alege —</option>
            {faculties.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>

        <div className="border rounded p-3 space-y-2">
          <div className="font-medium">Programe</div>
          <div className="flex gap-2">
            <input className="border rounded px-2 py-1 flex-1" placeholder="Nume program" value={programName} onChange={e=>setProgramName(e.target.value)} />
            <button className="px-3 py-1 bg-black text-white rounded"
              onClick={async ()=>{ if (!facultyId || !programName) return; await createProgram(facultyId, programName); setProgramName(''); await refreshPrograms(facultyId); }}>
              Adaugă
            </button>
          </div>
          <select className="w-full border rounded px-2 py-2 mt-2" value={programId} onChange={async e=>{ setProgramId(e.target.value); await refreshTemplates(e.target.value); }}>
            <option value="">— alege —</option>
            {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      </div>

      {/* Template .docx */}
      <div className="border rounded p-4 space-y-3">
        <div className="font-medium">Template program (.docx)</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <input type="file" accept=".docx" onChange={e=>setTplFile(e.target.files?.[0]||null)} />
          <input className="border rounded px-3 py-2" placeholder="Versiune (ex: 1)" value={version} onChange={e=>setVersion(e.target.value)} />
          <button className="px-4 py-2 bg-emerald-600 text-white rounded"
            onClick={async ()=>{
              if (!programId || !tplFile) return alert("Alege program + template");
              await uploadTemplate({ file: tplFile, programId, version });
              await refreshTemplates(programId);
              alert("Template încărcat și cursuri populate");
            }}>
            Upload & Parse
          </button>
        </div>

        <div className="overflow-auto">
          <table className="min-w-full text-sm">
            <thead><tr><th className="px-2 py-2 text-left">ID</th><th className="px-2 py-2 text-left">Version</th><th className="px-2 py-2 text-left">Active</th><th></th></tr></thead>
            <tbody>
              {templates.map(t => (
                <tr key={t.id}>
                  <td className="px-2 py-2">{t.id}</td>
                  <td className="px-2 py-2">{t.version}</td>
                  <td className="px-2 py-2">{t.is_active ? 'DA' : 'NU'}</td>
                  <td className="px-2 py-2">
                    {!t.is_active && <button className="px-3 py-1 bg-indigo-600 text-white rounded" onClick={async ()=>{ await activateTemplate(t.id); await refreshTemplates(programId); }}>Activează</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Aliasuri */}
      <div className="border rounded p-4 space-y-3">
        <div className="font-medium">Aliasuri discipline</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="text-sm text-gray-600 mb-1">Pune câte o pereche JSON pe rând: <code>["alias","identifier"]</code></div>
            <textarea className="w-full h-40 border rounded p-2 font-mono text-xs"
                      value={aliasesText} onChange={e=>setAliasesText(e.target.value)} />
            <button className="mt-2 px-4 py-2 bg-black text-white rounded"
              onClick={async ()=>{
                const lines = aliasesText.split('\n').map(s=>s.trim()).filter(Boolean);
                const pairs = [];
                for (const line of lines) { try { pairs.push(JSON.parse(line)); } catch { return alert("Format invalid la o linie."); } }
                await importAliases(pairs);
                setAliases(await listAliases());
                alert("Aliasuri importate");
              }}>
              Importă
            </button>
          </div>
          <div>
            <div className="text-sm text-gray-600 mb-1">Aliasuri existente</div>
            <div className="h-40 overflow-auto border rounded p-2 text-sm">
              {aliases?.length ? aliases.map(a => (
                <div key={a.id}>• <span className="font-mono">{a.alias_name}</span> → <span className="font-mono">{a.identifier}</span></div>
              )) : <div className="text-gray-400">— nimic —</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
