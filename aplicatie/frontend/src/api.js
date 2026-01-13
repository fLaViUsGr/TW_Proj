// Baza URL pentru API: .env sau proxy-ul Vite
// .env exemplu: VITE_API_URL=http://localhost:4000/api
const API_BASE = import.meta.env.VITE_API_URL || '/api';

/* ===================== OPERATOR ===================== */

export async function uploadAndMatch({ file, programId, studentName }) {
  const form = new FormData();
  form.append('xlsx', file);
  form.append('program_id', programId);
  form.append('student_name', studentName || '');
  const r = await fetch(`${API_BASE}/match`, { method: 'POST', body: form });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function fetchRunCourses(runId) {
  const r = await fetch(`${API_BASE}/runs/${runId}/courses`);
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function saveOverrides(runId, items) {
  const r = await fetch(`${API_BASE}/runs/${runId}/overrides`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items })
  });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function exportDocx(runId) {
  const r = await fetch(`${API_BASE}/export/${runId}`, { method: 'POST' });
  if (!r.ok) throw new Error(await r.text());
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `echivalare_${runId}.docx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ====================== ADMIN ======================= */

export async function createFaculty(name) {
  const r = await fetch(`${API_BASE}/faculties`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function listFaculties() {
  const r = await fetch(`${API_BASE}/faculties`);
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function createProgram(faculty_id, name) {
  const r = await fetch(`${API_BASE}/programs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ faculty_id, name })
  });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function listPrograms(facultyId) {
  const r = await fetch(`${API_BASE}/programs?facultyId=${encodeURIComponent(facultyId)}`);
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function uploadTemplate({ file, programId, version }) {
  const form = new FormData();
  form.append('template', file);
  form.append('program_id', programId);
  form.append('version', version || '1');
  const r = await fetch(`${API_BASE}/templates`, { method: 'POST', body: form });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function listTemplates(programId) {
  const r = await fetch(`${API_BASE}/templates?programId=${encodeURIComponent(programId)}`);
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function activateTemplate(templateId) {
  const r = await fetch(`${API_BASE}/templates/${templateId}/activate`, { method: 'PUT' });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function importAliases(pairs) {
  const r = await fetch(`${API_BASE}/aliases/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairs })
  });
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}

export async function listAliases() {
  const r = await fetch(`${API_BASE}/aliases`);
  if (!r.ok) throw new Error(await r.text());
  return await r.json();
}
