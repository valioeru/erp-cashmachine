"use strict";
// Ambalarea pe comandă și etichetele de palet (Vali, 09.12.2026):
// „Aici vreau să pot introduce mod ambalare, nr. paleți și pe fiecare etichetă
// «paletul x din y», la nivel de comandă. Și câte cutii pe palet; calculezi și
// pui pe etichetă câte produse pe cutie (seturi de câte x) și câte cutii pe
// palet […] și imprimă și o etichetă pentru fiecare palet. Poți și reprinta
// orice." · „Și în depozit poate imprima etichete, aceleași, sau reprint,
// pentru că o comandă poate fi parțial produsă și parțial livrată din stoc."
//
// O ambalare (ambalari_paleti) ține de o comandă de producție, ori de o linie a
// comenzii de vânzare (marfa luată din stoc). Se scriu: modul de ambalare,
// câte bucăți într-o cutie, câte cutii pe palet. Cutiile și paleții se
// calculează din cantitate și se pot corecta de mână. Etichetele sunt pe
// formatul Zebra, 100 × 150 mm, una pe palet.
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const intreg = (v) => Math.max(0, Math.round(nr(v)));
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const cant = (n) => { const x = Math.round(nr(n) * 1000) / 1000; return String(x).replace(".", ","); };
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);

const MODURI = ["cutii pe palet", "baxuri pe palet", "role pe palet, fără cutii", "saci pe palet", "vrac pe palet", "colete, fără palet"];

// Socoteala: din cantitate și „câte într-o cutie" ies cutiile; din cutii și
// „câte cutii pe palet" ies paleții. Ce a scris omul de mână (cutii, paleți)
// are întâietate. `pePaleti`: ce stă pe fiecare palet, ultimul cu restul.
function socoteste(a) {
  const cantitate = Math.max(0, nr(a.cantitate));
  const bucPeCutie = Math.max(0, nr(a.buc_pe_cutie));
  const cutiiPePalet = intreg(a.cutii_pe_palet);
  const cutiiCalc = bucPeCutie > 0 && cantitate > 0 ? Math.ceil(cantitate / bucPeCutie - 1e-9) : 0;
  const cutii = intreg(a.cutii_total) || cutiiCalc;
  const paletiCalc = cutiiPePalet > 0 && cutii > 0 ? Math.ceil(cutii / cutiiPePalet) : 0;
  const paleti = intreg(a.paleti) || paletiCalc;
  const pePaleti = [];
  let restCutii = cutii, restBuc = cantitate;
  for (let i = 1; i <= paleti; i++) {
    const ultim = i === paleti;
    let c = 0;
    // Paleți scriși de mână, alții decât cei calculați: cutiile se împart egal.
    if (cutii > 0) c = ultim ? restCutii : Math.min(restCutii, cutiiPePalet > 0 && paleti === paletiCalc ? cutiiPePalet : Math.ceil(cutii / paleti));
    let b = 0;
    if (cantitate > 0) {
      if (cutii > 0 && bucPeCutie > 0) b = ultim ? restBuc : Math.min(restBuc, c * bucPeCutie);
      else b = ultim ? restBuc : Math.min(restBuc, Math.round((cantitate / paleti) * 1000) / 1000);
    }
    restCutii = Math.max(0, restCutii - c);
    restBuc = Math.max(0, Math.round((restBuc - b) * 1000) / 1000);
    pePaleti.push({ nr: i, din: paleti, cutii: c, bucati: b });
  }
  return { cantitate, bucPeCutie, cutiiPePalet, cutii, cutiiCalc, paleti, paletiCalc, pePaleti };
}

// ---- De unde vine marfa ----------------------------------------------------
async function dinProductie(cpId) {
  const cp = await db
    .prepare(
      `SELECT cp.id, cp.numar, cp.tip_produs, cp.cantitate, cp.um, cp.comanda_id, cp.tip_ambalare, cp.client_text,
              p.nume AS client, c.numar AS comanda_numar
         FROM comenzi_productie cp LEFT JOIN parteneri p ON p.id = cp.partener_id LEFT JOIN comenzi c ON c.id = cp.comanda_id
        WHERE cp.id = ?`
    )
    .get(Number(cpId) || 0)
    .catch(() => null);
  if (!cp) return null;
  return {
    comanda_productie_id: Number(cp.id), comanda_id: cp.comanda_id ? Number(cp.comanda_id) : null, comanda_linie_id: null,
    produs: cp.tip_produs || "", client: cp.client || cp.client_text || "", comanda_numar: cp.comanda_numar || cp.numar || "#" + cp.id,
    productie_numar: cp.numar || "#" + cp.id, cantitate: nr(cp.cantitate), um: cp.um || "buc", mod_propus: cp.tip_ambalare || "",
  };
}
async function dinLinie(linieId) {
  const l = await db
    .prepare(
      `SELECT l.id, l.comanda_id, l.cantitate, COALESCE(pr.denumire, '') AS produs, COALESCE(NULLIF(pr.unitate_masura, ''), 'buc') AS um,
              c.numar AS comanda_numar, p.nume AS client
         FROM comenzi_linii l JOIN comenzi c ON c.id = l.comanda_id LEFT JOIN produse pr ON pr.id = l.produs_id LEFT JOIN parteneri p ON p.id = c.partener_id
        WHERE l.id = ?`
    )
    .get(Number(linieId) || 0)
    .catch(() => null);
  if (!l) return null;
  return {
    comanda_productie_id: null, comanda_id: Number(l.comanda_id), comanda_linie_id: Number(l.id),
    produs: l.produs, client: l.client || "", comanda_numar: l.comanda_numar || "#" + l.comanda_id, cantitate: nr(l.cantitate), um: l.um, mod_propus: "",
  };
}

const una = (id) => db.prepare("SELECT * FROM ambalari_paleti WHERE id = ?").get(Number(id) || 0).catch(() => null);
const aProductiei = (cpId) => db.prepare("SELECT * FROM ambalari_paleti WHERE comanda_productie_id = ? ORDER BY id DESC LIMIT 1").get(Number(cpId) || 0).catch(() => null);
const aLiniei = (linieId) => db.prepare("SELECT * FROM ambalari_paleti WHERE comanda_linie_id = ? AND comanda_productie_id IS NULL ORDER BY id DESC LIMIT 1").get(Number(linieId) || 0).catch(() => null);

// Toate ambalările unei comenzi de vânzare: ale comenzilor ei de producție și
// cele făcute în depozit, pe linii.
async function aleComenzii(comandaId) {
  const id = Number(comandaId) || 0;
  if (!id) return [];
  return db
    .prepare(
      `SELECT a.*, cp.numar AS productie_numar
         FROM ambalari_paleti a LEFT JOIN comenzi_productie cp ON cp.id = a.comanda_productie_id
        WHERE a.comanda_id = ? OR a.comanda_productie_id IN (SELECT id FROM comenzi_productie WHERE comanda_id = ?)
        ORDER BY a.id`
    )
    .all(id, id)
    .catch(() => []);
}

// Salvează (sau schimbă) ambalarea. `sursa`: { productie: id } ori { linie: id }.
async function salveaza(sursa, corp, user) {
  const b = corp || {};
  const baza = sursa && sursa.productie ? await dinProductie(sursa.productie) : sursa && sursa.linie ? await dinLinie(sursa.linie) : null;
  if (!baza) return { ok: false, eroare: "Comanda nu a fost găsită." };
  const mod = String(b.mod_ambalare || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const cantitate = String(b.cantitate === undefined ? "" : b.cantitate).trim() === "" ? baza.cantitate : nr(b.cantitate);
  const v = { cantitate, buc_pe_cutie: nr(b.buc_pe_cutie), cutii_pe_palet: intreg(b.cutii_pe_palet), cutii_total: intreg(b.cutii_total), paleti: intreg(b.paleti) };
  if (cantitate <= 0) return { ok: false, eroare: "Scrie cantitatea care se ambalează." };
  if (v.buc_pe_cutie < 0 || v.buc_pe_cutie > 1e6 || v.cutii_pe_palet > 5000 || v.cutii_total > 100000 || v.paleti > 500) return { ok: false, eroare: "Numerele scrise la ambalare sunt prea mari." };
  const s = socoteste(v);
  if (!s.paleti) return { ok: false, eroare: "Scrie câte bucăți intră într-o cutie/bax și câte cutii/baxuri pe palet, ori direct numărul de paleți." };
  const veche = baza.comanda_productie_id ? await aProductiei(baza.comanda_productie_id) : await aLiniei(baza.comanda_linie_id);
  const cine = (user && (user.nume || user.email)) || "";
  // „Cutii în total" și „Număr de paleți" se țin doar dacă le-a scris omul;
  // altfel se calculează de fiecare dată (socoteste), ca să urmeze schimbările.
  const valori = [baza.produs, baza.client, baza.comanda_numar, cantitate, baza.um, mod || null, v.buc_pe_cutie || null, v.cutii_pe_palet || null, v.cutii_total || null, v.paleti || null, String(b.observatii || "").replace(/\s+/g, " ").trim().slice(0, 200) || null];
  if (veche) {
    await db
      .prepare("UPDATE ambalari_paleti SET produs = ?, client = ?, comanda_numar = ?, cantitate = ?, um = ?, mod_ambalare = ?, buc_pe_cutie = ?, cutii_pe_palet = ?, cutii_total = ?, paleti = ?, observatii = ?, modificat_la = ? WHERE id = ?")
      .run(...valori, acumRo(), veche.id);
    return { ok: true, id: Number(veche.id), socoteala: s };
  }
  const r = await db
    .prepare(
      `INSERT INTO ambalari_paleti (comanda_id, comanda_linie_id, comanda_productie_id, produs, client, comanda_numar, cantitate, um, mod_ambalare, buc_pe_cutie, cutii_pe_palet, cutii_total, paleti, observatii, creat_de, creat_la)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .get(baza.comanda_id, baza.comanda_linie_id, baza.comanda_productie_id, ...valori, cine, acumRo());
  return { ok: true, id: Number(r.id), socoteala: s };
}

async function notaTiparire(id) {
  await db.prepare("UPDATE ambalari_paleti SET tiparit_la = ?, tipariri = COALESCE(tipariri, 0) + 1 WHERE id = ?").run(acumRo(), Number(id) || 0).catch(() => null);
}

// ---- Pe pagină --------------------------------------------------------------
function rezumat(a) {
  const s = socoteste(a);
  const um = a.um || "buc";
  const parti = [];
  if (a.mod_ambalare) parti.push(esc(a.mod_ambalare));
  if (s.bucPeCutie > 0) parti.push(`${cant(s.bucPeCutie)} ${esc(um)} pe cutie/bax`);
  if (s.cutii > 0) parti.push(`<strong>${s.cutii}</strong> ${s.cutii === 1 ? "cutie/bax" : "cutii/baxuri"}`);
  if (s.cutiiPePalet > 0) parti.push(`${s.cutiiPePalet} cutii/baxuri pe palet`);
  parti.push(`<strong>${s.paleti}</strong> ${s.paleti === 1 ? "palet" : "paleți"}`);
  return parti.join(" · ");
}

// Formularul. `actiune`: unde se trimite; `baza`: din dinProductie/dinLinie;
// `a`: ambalarea salvată (sau null); `mare`: butoane mari, pentru touch.
function formular({ actiune, baza, a, mare }) {
  const v = a || {};
  const um = esc(baza.um || "buc");
  const cls = mare ? "btn et-mare" : "btn small";
  const camp = (eticheta, nume, val, extra) =>
    `<label style="display:flex;flex-direction:column;gap:3px;font-size:13px">${eticheta}<input name="${nume}" value="${esc(val == null ? "" : val)}" autocomplete="off" ${extra || 'inputmode="decimal" style="width:120px"'}></label>`;
  return `<form method="post" action="${esc(actiune)}" data-ambalare-form style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end">
      <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Mod de ambalare
        <input name="mod_ambalare" list="moduri-ambalare" value="${esc(v.mod_ambalare || baza.mod_propus || "")}" autocomplete="off" style="width:220px"></label>
      <datalist id="moduri-ambalare">${MODURI.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>
      ${camp(`Cantitate (${um})`, "cantitate", cant(v.cantitate != null ? v.cantitate : baza.cantitate))}
      ${camp(`${um} pe cutie/bax (seturi de câte)`, "buc_pe_cutie", v.buc_pe_cutie ? cant(v.buc_pe_cutie) : "")}
      ${camp("Cutii/baxuri pe palet", "cutii_pe_palet", v.cutii_pe_palet || "", 'inputmode="numeric" style="width:110px"')}
      ${camp("Cutii/baxuri în total", "cutii_total", v.cutii_total || "", 'inputmode="numeric" style="width:110px" placeholder="se calculează"')}
      ${camp("Număr de paleți", "paleti", v.paleti || "", 'inputmode="numeric" style="width:110px" placeholder="se calculează"')}
      <button class="${cls}" type="submit">${a ? "Schimbă ambalarea" : "Salvează ambalarea"}</button>
    </form>
    <p class="mic" style="margin:6px 0 0;color:var(--text-muted)">Cutiile/baxurile ies din cantitate împărțită la câte intră într-o cutie/bax, iar paleții din cutii/baxuri împărțite la câte stau pe palet. Lasă goale „Cutii/baxuri în total” și „Număr de paleți” ca să le calculez; scrie-le doar dacă sunt altele.</p>
    <script>
      (function () {
        var f = document.currentScript.previousElementSibling.previousElementSibling;
        if (!f || !f.matches("[data-ambalare-form]")) return;
        var n = function (x) { var v = parseFloat(String(f.elements[x].value || "").replace(/\\s/g, "").replace(",", ".")); return isFinite(v) && v > 0 ? v : 0; };
        function calc() {
          var c = n("cantitate"), b = n("buc_pe_cutie"), p = n("cutii_pe_palet");
          var cutii = b && c ? Math.ceil(c / b - 1e-9) : 0;
          f.elements.cutii_total.placeholder = cutii ? String(cutii) : "se calculează";
          var ct = n("cutii_total") || cutii;
          f.elements.paleti.placeholder = p && ct ? String(Math.ceil(ct / p)) : "se calculează";
        }
        f.addEventListener("input", calc); calc();
      })();
    </script>`;
}

// Butoanele de tipărit: toate etichetele, ori doar paleții bifați (retipărire).
function tiparire({ a, caleEtichete, mare }) {
  const s = socoteste(a);
  const cls = mare ? "btn et-mare" : "btn small";
  const cls2 = mare ? "btn secondary et-mare" : "btn small secondary";
  return `<div data-ambalare-tipar="${a.id}">
      <p style="margin:8px 0">${rezumat(a)}${a.tiparit_la ? ` <span class="badge verde">etichete tipărite ${esc(String(a.tiparit_la).slice(8, 10) + "." + String(a.tiparit_la).slice(5, 7) + " " + String(a.tiparit_la).slice(11, 16))}${Number(a.tipariri) > 1 ? `, de ${Number(a.tipariri)} ori` : ""}</span>` : ""}</p>
      <form method="get" action="${esc(caleEtichete)}" target="_blank" style="display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center">
        <button class="${cls}" type="submit" data-tipar-toate>Tipărește etichetele pentru ${s.paleti === 1 ? "palet" : `cei ${s.paleti} paleți`}</button>
        <details style="flex-basis:100%"><summary style="cursor:pointer">Retipărește doar anumiți paleți</summary>
          <div style="display:flex;flex-wrap:wrap;gap:6px 14px;margin:8px 0">
            ${s.pePaleti.map((p) => `<label style="display:flex;align-items:center;gap:5px;font-weight:400"><input type="checkbox" name="palet" value="${p.nr}" style="width:auto"> ${p.nr} din ${p.din}${p.cutii ? ` · ${p.cutii} cutii/baxuri` : ""}</label>`).join("")}
          </div>
          <button class="${cls2}" type="submit" data-tipar-alese>Tipărește paleții bifați</button>
        </details>
      </form>
      <p class="mic" style="margin:6px 0 0;color:var(--text-muted)">Etichetele ies pe formatul Zebra, 100 × 150 mm, una pe palet. Imprimanta se alege în fereastra de tipărire a browserului: Zebra pentru etichete, HP pentru avize.</p>
    </div>`;
}

// Pagina de tipărit: o etichetă 100 × 150 mm pe palet.
function paginaEtichete(a, alese) {
  const s = socoteste(a);
  const vrea = new Set((Array.isArray(alese) ? alese : alese ? [alese] : []).flatMap((x) => String(x).split(",")).map((x) => parseInt(x, 10)).filter(Boolean));
  const paleti = s.pePaleti.filter((p) => !vrea.size || vrea.has(p.nr));
  const um = a.um || "buc";
  const eticheta = (p) => `<section class="et">
      <div class="sus"><div class="firma">CASH MACHINE</div><div class="cmd">Comanda ${esc(a.comanda_numar || "")}</div></div>
      <div class="client">${esc(a.client || "")}</div>
      <div class="produs">${esc(a.produs || "")}</div>
      <div class="palet"><span>PALET</span><b>${p.nr}</b><span>din</span><b>${p.din}</b></div>
      <table>
        ${p.cutii ? `<tr><td>Cutii/baxuri pe palet</td><td><b>${p.cutii}</b></td></tr>` : ""}
        ${s.bucPeCutie > 0 ? `<tr><td>${esc(um)} pe cutie/bax</td><td><b>${cant(s.bucPeCutie)}</b></td></tr>` : ""}
        ${p.bucati ? `<tr><td>Total pe palet</td><td><b>${cant(p.bucati)} ${esc(um)}</b></td></tr>` : ""}
        <tr><td>Total comandă</td><td>${cant(s.cantitate)} ${esc(um)}${s.cutii ? ` · ${s.cutii} cutii/baxuri` : ""} · ${s.paleti} ${s.paleti === 1 ? "palet" : "paleți"}</td></tr>
        ${a.mod_ambalare ? `<tr><td>Ambalare</td><td>${esc(a.mod_ambalare)}</td></tr>` : ""}
      </table>
    </section>`;
  return `<!doctype html><html lang="ro"><head><meta charset="utf-8"><title>Etichete paleți · ${esc(a.comanda_numar || "")}</title>
    <style>
      @page { size: 100mm 150mm; margin: 0; }
      * { box-sizing: border-box; }
      body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; }
      .bara { padding: 10px 14px; background: #f3f4f6; border-bottom: 1px solid #d1d5db; font-size: 14px; }
      .bara button { font-size: 16px; padding: 8px 18px; margin-right: 10px; }
      .et { width: 100mm; height: 150mm; padding: 5mm; display: flex; flex-direction: column; page-break-after: always; break-after: page; overflow: hidden; }
      .et:last-child { page-break-after: auto; break-after: auto; }
      .sus { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 0.6mm solid #000; padding-bottom: 1.5mm; }
      .firma { font-weight: 800; font-size: 12pt; letter-spacing: .04em; }
      .cmd { font-size: 11pt; font-weight: 700; }
      .client { font-size: 15pt; font-weight: 800; margin-top: 3mm; line-height: 1.1; }
      .produs { font-size: 11pt; margin-top: 2mm; line-height: 1.2; max-height: 22mm; overflow: hidden; }
      .palet { margin: 4mm 0; border: 0.8mm solid #000; text-align: center; padding: 2mm 0 3mm; display: flex; justify-content: center; align-items: baseline; gap: 3mm; }
      .palet span { font-size: 14pt; font-weight: 700; }
      .palet b { font-size: 54pt; line-height: 1; }
      table { width: 100%; border-collapse: collapse; font-size: 11pt; margin-top: auto; }
      td { border-top: 0.3mm solid #000; padding: 1.6mm 0; vertical-align: top; }
      td:last-child { text-align: right; }
      td b { font-size: 15pt; }
      @media screen { .et { border: 1px dashed #9ca3af; margin: 10px auto; } }
      @media print { .bara { display: none; } }
    </style></head><body>
    <div class="bara"><button onclick="window.print()">Tipărește</button>${paleti.length} ${paleti.length === 1 ? "etichetă" : "etichete"} de palet, 100 × 150 mm. Alege imprimanta de etichete (Zebra) în fereastra de tipărire.</div>
    ${paleti.map(eticheta).join("")}
    <script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 300); });</script>
    </body></html>`;
}

module.exports = { MODURI, socoteste, dinProductie, dinLinie, una, aProductiei, aLiniei, aleComenzii, salveaza, notaTiparire, rezumat, formular, tiparire, paginaEtichete, cant };
