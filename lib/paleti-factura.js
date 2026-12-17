"use strict";
// Paleții de lemn la facturare: îi facturăm clientului sau îi recuperăm.
//
// CE A CERUT VALI, 17.12.2026:
//   „La facturare să întrebe dacă facturează palet și de care sau dacă recuperăm
//    paleții; în cazul în care se facturează, se scad din stoc paleții."
//   „Și se adaugă linie separată pe factură, iar paleții îi luăm din stoc cu
//    marjă peste de 20%."
//
// CE FACE.
//   • Pagina de facturare a comenzii (`/comenzi/:id/facturare`,
//     lib/facturare-comenzi.js) întreabă, obligatoriu: paleții îi RECUPERĂM, îi
//     FACTURĂM, sau marfa pleacă FĂRĂ paleți. Fără răspuns nu se face factura.
//   • La „facturăm" se alege tipul (produsele din categoria „Paleți lemn") și
//     câte bucăți; pot fi până la trei tipuri pe aceeași factură.
//   • Pe factura ciornă intră câte un RÂND SEPARAT pentru fiecare tip, la
//     prețul din stoc + 20%. Prețul din stoc e al celui mai vechi palet (FIFO)
//     din CT-Park care are tipul acela; dacă în CT-Park nu e niciunul, ultimul
//     preț de intrare al produsului. Fără niciun preț știut, îl scrie omul.
//   • Stocul se scade LA VALIDAREA facturii, nu la ciornă (ciorna se poate
//     șterge sau reface): „Stocuri inventar" scade ca la orice rând de factură
//     (modules/facturi.js), iar din CT-Park paleții ies FIFO, pe comanda
//     facturii, fără aviz. Dacă în CT-Park sunt mai puțini decât pe factură,
//     ies câți sunt și validarea spune câți au lipsit — factura nu se oprește.
//   • Ieșirile acestea poartă `ct_iesiri.paleti_factura_id` și NU se numără la
//     „cât a ieșit din comandă" (lib/iesit-comanda.js): altfel un palet de lemn
//     ar putea fi luat drept marfa unei linii din comandă.
const db = () => require("./db");

const MARJA = 20;
const RANDURI = 3;
const MODURI = { recuperam: "Paleții se recuperează", facturam: "Paleții se facturează", fara: "Fără paleți" };
const bani = (v) => Math.round(Number(v) * 100) / 100;
const cuMarja = (cost) => bani(Number(cost) * (1 + MARJA / 100));
const lei = (v) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function numar(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim().replace(/\s/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Coada FIFO din CT-Park pentru niște produse: rândurile de pe paleții încă în depozit.
async function coada(ids) {
  const curate = [...new Set((ids || []).map(Number).filter((x) => x > 0))];
  if (!curate.length) return [];
  return db().prepare(
    `SELECT pl.id AS linie_id, pl.produs_id, pl.cantitate, pl.pret_unitar, p.id AS palet_id, p.cod
       FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
      WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND pl.cantitate > 0 AND pl.produs_id IN (${curate.join(",")})
      ORDER BY p.data_intrare, p.id, pl.id`
  ).all().catch(() => []);
}

// Tipurile de paleți: produsele din categoria „Paleți lemn", cu stocul din
// CT-Park, prețul din stoc și prețul de vânzare (+20%).
async function tipuri() {
  const pr = await db().prepare(
    `SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, unitate_masura, cota_tva, pret_intrare, pret_achizitie
       FROM produse
      WHERE LOWER(COALESCE(categorie, '')) LIKE 'palet%' AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL
      ORDER BY denumire, id LIMIT 80`
  ).all().catch(() => []);
  const q = await coada(pr.map((p) => p.id));
  return pr.map((p) => {
    const ale = q.filter((x) => Number(x.produs_id) === Number(p.id));
    const stoc = ale.reduce((s, x) => s + Number(x.cantitate), 0);
    const fifo = ale.find((x) => Number(x.pret_unitar) > 0);
    const cost = fifo ? Number(fifo.pret_unitar) : Number(p.pret_intrare) > 0 ? Number(p.pret_intrare) : Number(p.pret_achizitie) > 0 ? Number(p.pret_achizitie) : 0;
    return {
      id: Number(p.id), denumire: p.denumire, cod: p.cod || "", um: p.unitate_masura || "buc", cota_tva: Number(p.cota_tva) > 0 ? Number(p.cota_tva) : 21,
      stoc: Math.round(stoc * 1000) / 1000, cost: bani(cost), pret: cost > 0 ? cuMarja(cost) : 0, dinStoc: Boolean(fifo),
    };
  }).sort((a, b) => (b.stoc > 0) - (a.stoc > 0) || a.denumire.localeCompare(b.denumire, "ro"));
}

// Ce a scris omul în formular.
function citeste(body) {
  const b = body || {};
  const mod = Object.prototype.hasOwnProperty.call(MODURI, String(b.paleti_mod || "")) ? String(b.paleti_mod) : "";
  const randuri = [];
  for (let i = 1; i <= RANDURI; i++) {
    const produs_id = Number(b["paleti_tip_" + i]) || 0;
    const cantitate = numar(b["paleti_buc_" + i]);
    const pret = numar(b["paleti_pret_" + i]);
    if (!produs_id && !(cantitate > 0)) continue;
    randuri.push({ produs_id, cantitate: cantitate || 0, pret: pret || 0 });
  }
  return { mod, randuri: mod === "facturam" ? randuri : [] };
}

// De ce nu se poate merge mai departe, sau "" dacă e în regulă. Completează pe
// fiecare rând prețul și costul cu care intră pe factură.
function eroare(citit, tip) {
  if (!citit || !citit.mod) return "Spune ce facem cu paleții: îi recuperăm, îi facturăm clientului sau marfa pleacă fără paleți.";
  if (citit.mod !== "facturam") return "";
  if (!citit.randuri.length) return "Ai ales că paleții se facturează: alege tipul de palet și scrie câte bucăți.";
  const vazute = new Set();
  for (const r of citit.randuri) {
    const t = (tip || []).find((x) => x.id === r.produs_id);
    if (!t) return "Alege tipul de palet din listă pentru fiecare rând cu bucăți.";
    if (!(r.cantitate > 0)) return `Scrie câte bucăți de „${t.denumire}” se facturează.`;
    if (vazute.has(t.id)) return `„${t.denumire}” e ales de două ori: scrie-l o singură dată, cu toate bucățile.`;
    vazute.add(t.id);
    if (t.pret > 0) { r.cost = t.cost; r.pret = t.pret; }
    else if (r.pret > 0) r.cost = 0;
    else return `„${t.denumire}” n-are preț de intrare în ERP, deci nu pot socoti prețul + ${MARJA}%. Scrie prețul de vânzare pe bucată.`;
    r.denumire = t.denumire; r.cota_tva = t.cota_tva;
  }
  return "";
}

// Câmpurile din pagina de facturare.
function campuri({ esc, tip, ales }) {
  const a = ales || {};
  const lista = tip || [];
  const opt = (sel) => `<option value="">— alege tipul —</option>` + lista.map((t) =>
    `<option value="${t.id}" data-pret="${t.pret}"${Number(sel) === t.id ? " selected" : ""}>${esc(t.denumire)}${t.cod ? " · " + esc(t.cod) : ""} — ${t.pret > 0 ? lei(t.pret) + " lei/buc" : "fără preț de intrare"} · ${t.stoc > 0 ? "în CT-Park: " + t.stoc.toLocaleString("ro-RO") : "0 în CT-Park"}</option>`).join("");
  const rand = (i) => `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:6px" data-palet-rand="${i}">
        <select name="paleti_tip_${i}" style="max-width:520px" aria-label="Tipul de palet ${i}">${opt(a["paleti_tip_" + i])}</select>
        <input name="paleti_buc_${i}" value="${esc(String(a["paleti_buc_" + i] || ""))}" inputmode="numeric" placeholder="bucăți" style="width:90px;text-align:right" aria-label="Bucăți ${i}">
        <input name="paleti_pret_${i}" value="${esc(String(a["paleti_pret_" + i] || ""))}" inputmode="decimal" placeholder="preț/buc, lei" style="width:120px;text-align:right;display:none" aria-label="Preț pe bucată ${i}" data-palet-pret>
      </div>`;
  const radio = (v, text, nota) => `<label style="display:flex;gap:8px;align-items:flex-start;margin:4px 0"><input type="radio" name="paleti_mod" value="${v}" required${a.paleti_mod === v ? " checked" : ""} style="width:auto;margin-top:3px"><span><b>${text}</b><span style="color:var(--text-muted);font-size:13px"> — ${nota}</span></span></label>`;
  return `<div data-paleti-facturare style="border:1px solid var(--border,#e5e7eb);border-radius:8px;padding:10px 14px;margin-top:16px">
      <h2 style="margin:0 0 4px">Paleții <span style="color:var(--danger)">*</span></h2>
      ${radio("recuperam", "Îi recuperăm", "paleții rămân ai noștri și se întorc; pe factură nu apare nimic")}
      ${radio("facturam", "Îi facturăm clientului", `rând separat pe factură, la prețul din stoc + ${MARJA}%; la validare se scad din stoc`)}
      <div data-paleti-tipuri style="display:none;margin:2px 0 8px 26px">
        ${lista.length ? Array.from({ length: RANDURI }, (_, k) => rand(k + 1)).join("") + `<div style="color:var(--text-muted);font-size:12px;margin-top:4px">Până la ${RANDURI} tipuri pe aceeași factură. Prețul de vânzare e socotit de ERP; îl scrii tu doar la tipul fără preț de intrare.</div>`
          : `<div style="color:var(--danger)" data-fara-tipuri>Nu e niciun produs în categoria „Paleți lemn”. Pune paleții în nomenclator, în categoria aceasta, apoi revino.</div>`}
      </div>
      ${radio("fara", "Fără paleți", "marfa pleacă în colete, role sau pe paletul clientului")}
    </div>
    <script>(function(){
      var s=document.currentScript, box=s.previousElementSibling, f=s.closest('form'); if(!f||!box) return;
      var t=box.querySelector('[data-paleti-tipuri]');
      function arata(){ var r=f.querySelector('input[name=paleti_mod]:checked'); t.style.display=(r&&r.value==='facturam')?'':'none';
        box.querySelectorAll('[data-palet-rand]').forEach(function(d){ var o=d.querySelector('select').selectedOptions[0], p=d.querySelector('[data-palet-pret]');
          p.style.display=(o&&o.value&&!(Number(o.getAttribute('data-pret'))>0))?'':'none'; }); }
      f.addEventListener('change', arata); arata();
    })();</script>`;
}

// Scrie răspunsul pe factura ciornă și pune rândurile de paleți. `citit` a
// trecut prin eroare(). Întoarce valoarea pusă pe factură.
async function adaugaPeFactura(facturaId, comanda, citit, user) {
  const d = db();
  if (!(Number(facturaId) > 0) || !citit || !citit.mod) return 0;
  await d.prepare("UPDATE facturi SET paleti_mod = ? WHERE id = ?").run(citit.mod, facturaId);
  let total = 0;
  for (const r of citit.randuri) {
    if (!(r.cantitate > 0) || !(r.pret > 0)) continue;
    const l = await d.prepare("INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
      .run(facturaId, r.produs_id, r.denumire, r.cantitate, r.pret, r.cota_tva || 21);
    await d.prepare("INSERT INTO facturi_paleti (factura_id, comanda_id, produs_id, cantitate, cost_unitar, pret_unitar, linie_id, creat_de, creat_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(facturaId, comanda ? comanda.id : null, r.produs_id, r.cantitate, r.cost > 0 ? r.cost : null, r.pret, l.lastInsertRowid, (user && user.nume) || null, new Date().toISOString().slice(0, 19).replace("T", " "));
    total += r.cantitate * r.pret;
  }
  return bani(total);
}

// Paleții de pe o factură, pentru pagina ei.
async function peFactura(facturaId) {
  return db().prepare(
    `SELECT fp.*, p.denumire FROM facturi_paleti fp LEFT JOIN produse p ON p.id = fp.produs_id WHERE fp.factura_id = ? ORDER BY fp.id`
  ).all(Number(facturaId)).catch(() => []);
}
function text(factura, randuri) {
  const mod = String((factura && factura.paleti_mod) || "");
  if (!MODURI[mod]) return "";
  if (mod !== "facturam") return MODURI[mod];
  const r = (randuri || []).map((x) => {
    const scazut = x.scazut_la ? (Number(x.scazut) + 0.0005 < Number(x.cantitate) ? ` (din CT-Park au ieșit ${Number(x.scazut || 0).toLocaleString("ro-RO")})` : " (scoși din CT-Park)") : "";
    return `${Number(x.cantitate).toLocaleString("ro-RO")} × ${x.denumire || "palet"} la ${lei(x.pret_unitar)} lei${scazut}`;
  }).join("; ");
  return MODURI[mod] + (r ? ": " + r : "");
}

// Ciorna ștearsă sau refăcută: răspunsul ei dispare (rândurile nescăzute).
async function uita(facturaId) {
  await db().prepare("DELETE FROM facturi_paleti WHERE factura_id = ? AND scazut_la IS NULL").run(Number(facturaId)).catch(() => null);
}

// LA VALIDARE: paleții facturați ies din CT-Park, FIFO, pe comanda facturii,
// fără aviz. Întoarce { scosi, lipsa, mesaj }. Nu aruncă și nu oprește validarea.
async function scadeDinStoc(factura, user) {
  const d = db();
  const randuri = (await peFactura(factura.id)).filter((r) => !r.scazut_la);
  if (!randuri.length) return { scosi: 0, lipsa: 0, mesaj: "" };
  const CT = require("../modules/ct-park");
  const doc = `factura ${[factura.serie, factura.numar].filter(Boolean).join(" ") || "#" + factura.id}`;
  let scosi = 0, lipsa = 0;
  const lipsuri = [];
  for (const r of randuri) {
    // Rândul de pe ciornă a putut fi schimbat de mână înainte de validare: se scade cât e pe factură.
    const linie = r.linie_id ? await d.prepare("SELECT cantitate FROM facturi_linii WHERE id = ? AND factura_id = ?").get(r.linie_id, factura.id).catch(() => null) : null;
    const deScos = r.linie_id ? (linie ? Number(linie.cantitate) || 0 : 0) : Number(r.cantitate) || 0;
    let ramas = deScos, iesit = 0;
    const comandaId = Number(r.comanda_id) || Number(factura.comanda_id) || 0;
    if (comandaId && ramas > 0) {
      for (const x of await coada([r.produs_id])) {
        if (ramas <= 0.0005) break;
        const pe = Number(x.cantitate) || 0;
        const iau = Math.min(pe, ramas);
        const corp = { destinatie: "comanda", comanda_id: comandaId, observatii: `Paleți facturați, ${doc}`, faraAviz: true };
        corp["pleaca_" + x.linie_id] = String(iau);
        corp["ramane_" + x.linie_id] = String(Math.round((pe - iau) * 1000) / 1000);
        const y = await CT.iesirePartiala(user, x.palet_id, corp).catch((e) => ({ eroare: e.message }));
        if (!y || y.eroare || !y.iesireId) { console.error("[paleti-factura] ieșire:", (y && y.eroare) || "fără ieșire"); continue; }
        await d.prepare("UPDATE ct_iesiri SET paleti_factura_id = ? WHERE id = ?").run(factura.id, y.iesireId);
        ramas = Math.round((ramas - iau) * 1000) / 1000;
        iesit += iau;
      }
    }
    await d.prepare("UPDATE facturi_paleti SET cantitate = ?, scazut = ?, scazut_la = ? WHERE id = ?").run(deScos, iesit, new Date().toISOString().slice(0, 19).replace("T", " "), r.id);
    scosi += iesit;
    if (ramas > 0.0005) { lipsa += ramas; lipsuri.push(`${ramas.toLocaleString("ro-RO")} × ${r.denumire || "palet"}`); }
  }
  const mesaj = lipsuri.length
    ? `Paleți facturați care nu erau în CT-Park (stocul din CT-Park n-a putut scădea pentru ei): ${lipsuri.join("; ")}.`
    : scosi > 0 ? `Paleții facturați (${scosi.toLocaleString("ro-RO")} buc) au ieșit din CT-Park.` : "";
  return { scosi, lipsa, mesaj };
}

module.exports = { MARJA, RANDURI, MODURI, cuMarja, tipuri, citeste, eroare, campuri, adaugaPeFactura, peFactura, text, uita, scadeDinStoc, coada };
