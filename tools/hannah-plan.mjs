#!/usr/bin/env node
/* Plan de Hannah → app "Hannah & Carlos · 90"
   Fuente única: artefacto "Tagesplan Hannah – Woche A & B" (https://claude.ai/artifact/QDexKr7Wk4xQtWcu2EFpK6).
   Solo se lee; nunca se edita (Hannah lo cambia en sus proyectos Pferdi y Colegio).

   Uso:
     node tools/hannah-plan.mjs <artefacto.html> [--from AAAA-MM-DD] [--out carpeta] [--state archivo.json] [--send --box <ID del buzón>]

   1. Guarde el HTML actual del artefacto en un archivo (leerlo SIEMPRE fresco).
   2. El script arma la semana A, la semana B y los días con cambios desde --from (hoy en Alemania si no se da),
      y los parte en items "op_" de menos de 28 000 caracteres para el buzón de Jarvis.
   3. Con --state compara con la última vez y escribe qué cambió.
   4. Con --send --box los manda al buzón (Firestore REST, la misma vía de la Revisión de la mañana).
      La app los aplica al abrirse en cualquiera de los dos teléfonos. */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const src = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--send"));
if (!src) { console.error("Falta el archivo HTML del artefacto."); process.exit(1); }
const html = fs.readFileSync(src, "utf8");

/* ---------- leer los datos del artefacto (solo los literales, en un contexto vacío) ---------- */
const script = html.split("<script>")[1]?.split("</script>")[0] || "";
function literal(name, next) {
  const a = script.indexOf(`const ${name} = `);
  if (a < 0) throw new Error(`No encontré ${name} en el artefacto. ¿Cambió el formato? Revisar a mano.`);
  const from = a + `const ${name} = `.length;
  const b = script.indexOf(next, from);
  const txt = script.slice(from, b).trim().replace(/;\s*$/, "");
  return vm.runInNewContext("(" + txt + ")", Object.create(null), { timeout: 1000 });
}
const DAYS = literal("DAYS", "\nfunction blocksFor");
const EXAMS = literal("EXAMS", "\nconst NOTES");
const NOTES = literal("NOTES", "\nconst PLAN");
const PLAN = literal("PLAN", "\nconst TIPS");
const SUBJ = literal("SUBJ", "\nconst EXAMS");
const endM = /END\s*=\s*parseIso\("(\d{4}-\d{2}-\d{2})"\)/.exec(script);
const END = endM ? endM[1] : null;

const strip = (s) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const WORKOUTS = {};
for (const m of html.matchAll(/<div class="wo">\s*<h3>([\s\S]*?)<\/h3>\s*<ul>([\s\S]*?)<\/ul>/g)) {
  const head = strip(m[1]), k = /Tag ([ABC])\b/.exec(head);
  if (k) WORKOUTS[k[1]] = { head, lines: [...m[2].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => strip(x[1])) };
}

// Reglas del gym ("So trainierst du"), debajo de los ejercicios de cada rutina
const rulesM = /<h2>So trainierst du[^<]*<\/h2>\s*<ul>([\s\S]*?)<\/ul>/.exec(html);
const GYM_RULES = rulesM ? [...rulesM[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => "Regel: " + strip(x[1])) : [];

/* ---------- misma lógica que el artefacto ---------- */
const mins = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const hm = (x) => String(Math.floor(x / 60)).padStart(2, "0") + ":" + String(x % 60).padStart(2, "0");
const parseIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function isoWeek(d) { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const w = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - w); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return Math.ceil(((t - y) / 864e5 + 1) / 7); }
const weekOf = (d) => (isoWeek(d) % 2 === 1 ? "B" : "A");
const blocksFor = (day, week) => day.blocks.filter((b) => b.w.includes(week));
function dayPlan(date) {
  const ds = iso(date), week = weekOf(date), day = DAYS.find((x) => x.key === date.getDay());
  const p = PLAN[ds] || {}, extras = (p["+"] || []).map((x) => ({ s: x.s, e: x.e, type: "lernen", title: "Zusatz-Lernblock", items: x.items, extra: true, w: "AB" }));
  let out = [];
  const repl = (p["~"] || []).map((x) => ({ ...x, w: "AB" }));
  const tpl = blocksFor(day, week).filter((b) => !repl.some((r) => mins(b.s) < mins(r.e) && (b.e ? mins(b.e) : mins(b.s) + 1) > mins(r.s)));
  out = out.concat(repl);
  tpl.forEach((b) => {
    if (b.type === "frei" && b.e && extras.length) {
      let pieces = [[mins(b.s), mins(b.e)]];
      extras.forEach((x) => { const xs = mins(x.s), xe = mins(x.e); pieces = pieces.flatMap(([a, z]) => (xe <= a || xs >= z) ? [[a, z]] : [[a, xs], [xe, z]].filter(([u, v]) => v - u >= 10)); });
      pieces.forEach(([a, z]) => out.push({ ...b, s: hm(a), e: hm(z) }));
    } else {
      const nb = { ...b };
      if ((b.type === "lernen" || b.type === "silentium") && p[b.s]) nb.items = p[b.s];
      out.push(nb);
    }
  });
  return out.concat(extras).sort((a, b) => mins(a.s) - mins(b.s));
}

/* ---------- al formato de la app ---------- */
const CAT = { unterricht: "study", lernen: "study", silentium: "study", bewegung: "train", essen: "health", kochen: "health", ag: "social", frei: "rest" };
function toApp(b, ds) {
  const s = mins(b.s), e = b.e ? mins(b.e) : 1440;
  const out = { t: b.title, s, e: e > s ? e : Math.min(1440, s + 30), c: CAT[b.type] || "personal" };
  if (b.meta) out.n = b.meta;
  if (Array.isArray(b.items) && b.items.length) {
    let t = s;
    out.x = b.items.map(([m, k, txt]) => { const a = t; t += m; return `${hm(a)}–${hm(t)} ${SUBJ[k] ? SUBJ[k].n : k} · ${txt}`; });
  }
  const g = /^Gym\b.*?(?:Tag|Einheit)\s+([ABC])\b/.exec(b.title);
  if (g && WORKOUTS[g[1]]) out.x = (out.x || []).concat(WORKOUTS[g[1]].lines, GYM_RULES).slice(0, 16);
  if (ds && b.type === "unterricht") {
    const ex = EXAMS.find((x) => x.d === ds && x.code === b.title && !x.done);
    if (ex) out.t = `Klausur: ${ex.t} (${b.title})`;
  }
  return out;
}
function noteOf(ds) {
  const parts = EXAMS.filter((e) => e.d === ds).map((e) => `${e.done ? "Erledigt" : "Heute"}: ${e.t}${e.note ? " – " + e.note : ""}`);
  if (NOTES[ds]) parts.push(NOTES[ds]);
  return parts.join("\n");
}

const berlinToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
const FROM = opt("--from") || berlinToday;
const tpl = { A: {}, B: {} };
for (const ab of ["A", "B"]) for (const day of DAYS) tpl[ab][day.key] = blocksFor(day, ab).map((b) => toApp(b, null));
const dated = new Set([...Object.keys(PLAN), ...Object.keys(NOTES), ...EXAMS.map((e) => e.d)].filter((k) => k >= FROM && (!END || k <= END)));
const days = {};
for (const ds of [...dated].sort()) {
  const blocks = dayPlan(parseIso(ds)).map((b) => toApp(b, ds));
  days[ds] = { blocks };
  const n = noteOf(ds);
  if (n) days[ds].note = n;
}
const lastDay = [...dated].sort().pop() || FROM;
const TO = END && END > lastDay ? END : lastDay;

/* ---------- partir en items del buzón (< 28 000 caracteres cada uno) ---------- */
const sid = "h" + Date.now().toString(36);
const ops = [{ hannah: { sid, tpl: { A: tpl.A } } }, { hannah: { sid, tpl: { B: tpl.B } } }];
let cur = {};
for (const [k, v] of Object.entries(days)) {
  const tryCur = { ...cur, [k]: v };
  if (JSON.stringify({ hannah: { sid, days: tryCur } }).length > 28000 && Object.keys(cur).length) { ops.push({ hannah: { sid, days: cur } }); cur = { [k]: v }; }
  else cur = tryCur;
}
if (Object.keys(cur).length) ops.push({ hannah: { sid, days: cur } });
ops.push({ hannah: { sid, range: { from: FROM, to: TO } } });
for (const o of ops) { const n = JSON.stringify(o).length; if (n > 29500) { console.error(`Un item quedó de ${n} caracteres (máx. 30 000). Revisar.`); process.exit(1); } }

const out = opt("--out");
if (out) { fs.mkdirSync(out, { recursive: true }); ops.forEach((o, i) => fs.writeFileSync(path.join(out, `op_${sid}${String(i).padStart(2, "0")}.json`), JSON.stringify(o))); }

/* ---------- qué cambió desde la última vez ---------- */
const snap = { tpl, days };
const stateFile = opt("--state");
const changes = [];
if (stateFile && fs.existsSync(stateFile)) {
  const old = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  for (const ab of ["A", "B"]) for (const wd of Object.keys(tpl[ab])) if (JSON.stringify(old.tpl?.[ab]?.[wd]) !== JSON.stringify(tpl[ab][wd])) changes.push(`Woche ${ab}, ${WD[wd]}: Vorlage geändert`);
  for (const ds of Object.keys(days)) {
    if (!old.days?.[ds]) changes.push(`${ds}: neuer Tag mit Änderungen`);
    else if (JSON.stringify(old.days[ds]) !== JSON.stringify(days[ds])) changes.push(`${ds}: geändert`);
  }
  for (const ds of Object.keys(old.days || {})) if (ds >= FROM && !days[ds]) changes.push(`${ds}: Änderungen entfernt (jetzt wieder Woche ${weekOf(parseIso(ds))})`);
}
if (stateFile) fs.writeFileSync(stateFile, JSON.stringify(snap));

/* ---------- mandar al buzón ---------- */
if (args.includes("--send")) {
  const box = opt("--box") || process.env.HC_BOX;
  if (!box || !/^[a-z0-9-]{24,64}$/.test(box)) { console.error("Falta el código del buzón (--box o HC_BOX)."); process.exit(1); }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const key = /apiKey:\s*"([^"]+)"/.exec(fs.readFileSync(path.join(here, "..", "dd-src", "app.js"), "utf8"))?.[1];
  let i = 0;
  for (const o of ops) {
    const id = `op_${sid}${String(i++).padStart(2, "0")}`;
    const url = `https://firestore.googleapis.com/v1/projects/nuestros-90-dias/databases/(default)/documents/inbox/${box}/items/${id}?key=${key}&currentDocument.exists=false`;
    const body = { fields: { json: { stringValue: JSON.stringify(o) }, created: { integerValue: String(Date.now()) } } };
    const r = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) { console.error(`${id}: error ${r.status} ${await r.text()}`); process.exit(1); }
  }
}

console.log(JSON.stringify({
  sid, from: FROM, to: TO, woche_heute: weekOf(parseIso(berlinToday)), items: ops.length,
  tage_mit_aenderungen: Object.keys(days), gym: Object.fromEntries(Object.entries(WORKOUTS).map(([k, v]) => [k, v.head])), gym_regeln: GYM_RULES.length,
  gesendet: args.includes("--send"), aenderungen: stateFile ? changes : undefined
}, null, 2));
