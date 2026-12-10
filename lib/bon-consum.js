"use strict";
// Bonul de consum intern, emis de pe comandă (Vali, 10.12.2026): „La comenzi,
// jos undeva, să se poată emite și bon de consum intern, cu cod de bare etc."
//
// Bonul e DOCUMENTUL: ce marfă se dă pe consum intern, pentru ce și cine o
// cere, cu număr (BC-AAAALLZZ-NNN), cod de bare și semnături. Se emite din
// pagina comenzii, cu produsele și cantitățile ei propuse. Stocul NU se mișcă
// la emitere: scade când depozitul scoate marfa de pe paleți (Depozit →
// Ieșire marfă, „Consum intern", ori ieșirea pe comanda de mostre).
// Codul de bare al bonului e cel al comenzii (CMD-<id>, lib/scan.js): scanat,
// deschide comanda, unde bonul stă jos. Fiecare rând are codul produsului.
const db = require("./db");
const codbare = require("./codbare");
const SCAN = require("./scan");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const curat = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 200);
const cant = (n) => String(Math.round(nr(n) * 1000) / 1000).replace(".", ",");
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/); return m ? `${m[3]}.${m[2]}.${m[1]}${m[4] ? " " + m[4] : ""}` : ""; };

const comanda = (id) =>
  db.prepare("SELECT c.id, c.numar, c.status, c.mostre, p.nume AS client, u.nume AS agent FROM comenzi c LEFT JOIN parteneri p ON p.id = c.partener_id LEFT JOIN utilizatori u ON u.id = c.agent_id WHERE c.id = ?").get(Number(id) || 0).catch(() => null);

const liniileComenzii = (id) =>
  db
    .prepare(
      `SELECT l.id, l.produs_id, l.cantitate, COALESCE(pr.denumire, '') AS denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod,
              COALESCE(NULLIF(pr.unitate_masura, ''), 'buc') AS um
         FROM comenzi_linii l LEFT JOIN produse pr ON pr.id = l.produs_id WHERE l.comanda_id = ? ORDER BY l.id`
    )
    .all(Number(id) || 0)
    .catch(() => []);

const aleComenzii = (id) => db.prepare("SELECT * FROM bonuri_consum WHERE comanda_id = ? ORDER BY id DESC").all(Number(id) || 0).catch(() => []);
async function unul(id) {
  const b = await db.prepare("SELECT * FROM bonuri_consum WHERE id = ?").get(Number(id) || 0).catch(() => null);
  if (!b) return null;
  b.linii = await db.prepare("SELECT * FROM bonuri_consum_linii WHERE bon_id = ? ORDER BY id").all(b.id).catch(() => []);
  return b;
}

// Emite bonul. `corp`: motiv, solicitant, observatii, cant_<id linie comandă>.
async function emite(comandaId, corp, user) {
  const c = await comanda(comandaId);
  if (!c) return { ok: false, eroare: "Comanda nu a fost găsită." };
  if (["anulata", "ciorna"].includes(String(c.status))) return { ok: false, eroare: "Pe o comandă anulată sau ciornă nu se emite bon de consum." };
  const b = corp || {};
  const motiv = curat(b.motiv, 300);
  if (motiv.length < 3) return { ok: false, eroare: "Scrie pentru ce e consumul." };
  const solicitant = curat(b.solicitant, 120) || (user && user.nume) || "";
  const linii = [];
  for (const l of await liniileComenzii(c.id)) {
    const scris = b["cant_" + l.id];
    if (scris === undefined || String(scris).trim() === "") continue;
    const q = nr(scris);
    if (q < 0) return { ok: false, eroare: "Cantitățile nu pot fi negative." };
    if (q > 0) linii.push({ produs_id: l.produs_id, denumire: l.denumire, cod: l.cod, cantitate: Math.round(q * 1000) / 1000, um: l.um });
  }
  if (!linii.length) return { ok: false, eroare: "Scrie cantitatea la cel puțin un produs." };
  const acum = acumRo();
  const zi = acum.slice(0, 10).replace(/-/g, "");
  const cate = await db.prepare("SELECT COUNT(*) AS n FROM bonuri_consum WHERE numar LIKE ?").get(`BC-${zi}-%`).catch(() => ({ n: 0 }));
  const numar = `BC-${zi}-${String(Number((cate && cate.n) || 0) + 1).padStart(3, "0")}`;
  const r = await db
    .prepare("INSERT INTO bonuri_consum (numar, comanda_id, comanda_numar, client, motiv, solicitant, observatii, emis_de, emis_de_id, emis_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
    .get(numar, c.id, c.numar || "#" + c.id, c.client || null, motiv, solicitant, curat(b.observatii, 300) || null, (user && user.nume) || null, (user && user.id) || null, acum);
  for (const l of linii) {
    await db.prepare("INSERT INTO bonuri_consum_linii (bon_id, produs_id, denumire, cod, cantitate, um) VALUES (?, ?, ?, ?, ?, ?)").run(r.id, l.produs_id || null, l.denumire, l.cod || null, l.cantitate, l.um);
  }
  return { ok: true, id: Number(r.id), numar };
}

// Bon emis din greșeală: îl anulează cine l-a emis sau administratorul. Rămâne în listă, tăiat.
async function anuleaza(id, user) {
  const b = await unul(id);
  if (!b) return { ok: false, eroare: "Bonul nu a fost găsit." };
  if (b.anulat_la) return { ok: true, bon: b };
  if (!user || (user.rol !== "admin" && Number(user.id) !== Number(b.emis_de_id))) return { ok: false, eroare: "Bonul îl anulează cine l-a emis sau administratorul." };
  await db.prepare("UPDATE bonuri_consum SET anulat_la = ?, anulat_de = ? WHERE id = ?").run(acumRo(), user.nume || null, b.id);
  return { ok: true, bon: b };
}

// Secțiunea de jos a paginii comenzii.
async function bloc(user, c, query) {
  try {
    if (!user || !c || ["anulata", "ciorna"].includes(String(c.status))) return "";
    const linii = await liniileComenzii(c.id);
    const bonuri = await aleComenzii(c.id);
    const q = query || {};
    const lista = bonuri.length
      ? `<table class="table" style="max-width:860px;margin:6px 0 10px"><thead><tr><th>Bon</th><th>Emis</th><th>Pentru ce</th><th>Cerut de</th><th></th></tr></thead><tbody>${bonuri
          .map(
            (b) => `<tr${b.anulat_la ? ' style="opacity:.55;text-decoration:line-through"' : ""}><td><strong>${esc(b.numar)}</strong></td><td>${esc(dataRo(b.emis_la))}<div class="mic" style="color:var(--text-muted)">${esc(b.emis_de || "")}</div></td>
              <td style="white-space:normal">${esc(b.motiv || "")}</td><td>${esc(b.solicitant || "")}</td>
              <td style="text-decoration:none;white-space:nowrap">${
                b.anulat_la
                  ? '<span class="badge gri">anulat</span>'
                  : `<a class="btn small" target="_blank" data-bon-tipar="${b.id}" href="/comenzi/${c.id}/bon-consum/${b.id}">Tipărește</a>
                     ${user.rol === "admin" || Number(user.id) === Number(b.emis_de_id) ? `<form method="post" action="/comenzi/${c.id}/bon-consum/${b.id}/anuleaza" class="inline-form" onsubmit="return confirm('Anulezi bonul ${esc(b.numar)}?')"><button class="btn small secondary" type="submit">Anulează</button></form>` : ""}`
              }</td></tr>`
          )
          .join("")}</tbody></table>`
      : "";
    return `<div class="detail-box" id="bon-consum" data-bon-consum style="margin-top:18px;max-width:900px">
      <h3 style="margin:0 0 4px;font-size:16px">Bon de consum intern</h3>
      ${q.bon_eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.bon_eroare))}</div>` : ""}
      ${lista}
      ${
        linii.length
          ? `<details${bonuri.length ? "" : ""}><summary style="cursor:pointer">Emite un bon de consum</summary>
        <form method="post" action="/comenzi/${c.id}/bon-consum" style="margin-top:8px" data-bon-form>
          <table class="table" style="max-width:860px"><thead><tr><th>Produs</th><th>Pe comandă</th><th>Pe bon</th></tr></thead><tbody>${linii
            .map((l) => `<tr><td style="white-space:normal">${l.cod ? `<span class="badge gri">${esc(l.cod)}</span> ` : ""}${esc(l.denumire)}</td><td>${cant(l.cantitate)} ${esc(l.um)}</td>
              <td><input name="cant_${l.id}" value="${cant(l.cantitate)}" inputmode="decimal" autocomplete="off" style="width:110px"> ${esc(l.um)}</td></tr>`)
            .join("")}</tbody></table>
          <div style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;margin-top:8px">
            <label style="display:flex;flex-direction:column;gap:3px;font-size:13px;flex:1;min-width:260px">Pentru ce e consumul (obligatoriu)<input name="motiv" required minlength="3" maxlength="300" value="${Number(c.mostre) === 1 ? esc("Mostre pentru " + (c.client || "client")) : ""}"></label>
            <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Cine îl cere<input name="solicitant" maxlength="120" value="${esc(user.nume || "")}" style="width:200px"></label>
            <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Observații<input name="observatii" maxlength="300" style="width:220px"></label>
            <button class="btn" type="submit" data-bon-emite>Emite bonul</button>
          </div>
          <p class="mic" style="margin:6px 0 0;color:var(--text-muted)">Lasă gol sau 0 la produsele care nu intră pe bon. Bonul e documentul, cu cod de bare; stocul scade când depozitul scoate marfa de pe paleți.</p>
        </form></details>`
          : '<p class="mic">Comanda n-are produse.</p>'
      }
    </div>`;
  } catch (e) {
    console.error("[bon-consum] blocul:", e.message);
    return "";
  }
}

// Pagina de tipărit, A4.
function pagina(b) {
  const AV = require("./aviz");
  const F = AV.FURNIZOR;
  const codCmd = SCAN.codComanda(b.comanda_id);
  const randuri = b.linii
    .map((l, i) => {
      const cod = SCAN.codProdus(l.cod, l.produs_id);
      return `<tr><td class="c">${i + 1}</td><td><div class="den">${esc(l.denumire || "")}</div>${cod ? `<div class="codp">${codbare.svg(cod, { inalt: 6, modul: 0.3, latimeMax: 60 })}</div>` : ""}</td>
        <td class="c">${esc(l.um || "")}</td><td class="r"><b>${cant(l.cantitate)}</b></td><td></td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="ro"><head><meta charset="utf-8"><title>Bon de consum ${esc(b.numar)}</title>
  <style>
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; font-size: 10.5pt; }
    .bara { padding: 10px 14px; background: #f3f4f6; border-bottom: 1px solid #d1d5db; margin-bottom: 10px; }
    .bara button { font-size: 16px; padding: 8px 18px; margin-right: 10px; }
    .foaie { max-width: 190mm; margin: 0 auto; }
    .sus { display: flex; justify-content: space-between; gap: 10mm; align-items: flex-start; }
    .firma { font-size: 9pt; line-height: 1.35; }
    .firma b { font-size: 12pt; }
    .codb { text-align: right; }
    h1 { font-size: 17pt; margin: 6mm 0 1mm; text-align: center; letter-spacing: .03em; }
    .nr { text-align: center; font-size: 11pt; margin-bottom: 5mm; }
    .date { border: 0.3mm solid #000; padding: 2.5mm 3mm; margin-bottom: 4mm; line-height: 1.5; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 0.3mm solid #000; padding: 1.8mm 2mm; vertical-align: top; }
    th { background: #eee; font-size: 9.5pt; }
    .c { text-align: center; } .r { text-align: right; }
    .den { font-weight: 600; } .codp { margin-top: 1mm; }
    .semn { display: flex; gap: 8mm; margin-top: 12mm; }
    .semn div { flex: 1; border-top: 0.3mm solid #000; padding-top: 1.5mm; font-size: 9.5pt; min-height: 22mm; }
    .anulat { border: 1mm solid #b91c1c; color: #b91c1c; font-size: 20pt; font-weight: 800; text-align: center; padding: 3mm; margin: 0 0 5mm; }
    @media print { .bara { display: none; } }
  </style></head><body>
  <div class="bara"><button onclick="window.print()">Tipărește</button>Bon de consum, A4. Alege imprimanta în fereastra de tipărire.</div>
  <div class="foaie">
    ${b.anulat_la ? `<div class="anulat">ANULAT</div>` : ""}
    <div class="sus">
      <div class="firma"><b>${esc(F.nume)}</b><br>CIF ${esc(F.cif)} · ${esc(F.regCom)}<br>${esc(F.adresa)}</div>
      <div class="codb">${codCmd ? codbare.svg(codCmd, { inalt: 11, modul: 0.33, latimeMax: 70 }) : ""}</div>
    </div>
    <h1>BON DE CONSUM</h1>
    <div class="nr">nr. <b>${esc(b.numar)}</b> din ${esc(dataRo(b.emis_la).slice(0, 10))}</div>
    <div class="date">
      <div>Comanda: <b>${esc(b.comanda_numar || "")}</b>${b.client ? ` · ${esc(b.client)}` : ""}</div>
      <div>Pentru ce: <b>${esc(b.motiv || "")}</b></div>
      <div>Cerut de: <b>${esc(b.solicitant || "")}</b> · Emis de: ${esc(b.emis_de || "")}, ${esc(dataRo(b.emis_la))}</div>
      ${b.observatii ? `<div>Observații: ${esc(b.observatii)}</div>` : ""}
    </div>
    <table><thead><tr><th style="width:9mm">Nr.</th><th>Produs</th><th style="width:16mm">UM</th><th style="width:28mm">Cantitate cerută</th><th style="width:28mm">Cantitate dată</th></tr></thead><tbody>${randuri}</tbody></table>
    <div class="semn"><div>Cerut de (nume, semnătură)</div><div>Aprobat</div><div>Predat din depozit</div><div>Primit</div></div>
  </div>
  <script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 300); });</script>
  </body></html>`;
}

module.exports = { emite, anuleaza, unul, aleComenzii, bloc, pagina };
