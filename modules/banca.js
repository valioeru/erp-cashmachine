"use strict";
// Modulul Bancă — importă extrasul de cont (CSV exportat din internet
// banking: BT, BCR, ING, BRD, Raiffeisen etc.) și potrivește automat
// tranzacțiile cu facturile din ERP.
//
// De ce import de extras și nu conexiune directă la bancă: accesul
// programatic la conturile bancare (PSD2/open banking) e permis doar
// furnizorilor licențiați AISP — o firmă nu poate apela direct API-ul
// băncii cu user/parolă. Calea directă există prin agregatori licențiați
// (ex. GoCardless Bank Account Data, Smart Fintech), care acoperă băncile
// mari din România, și se poate integra ulterior dacă îți faci cont la unul
// din ei. Până atunci, exportul CSV din internet banking + importul de aici
// dă exact același rezultat, cu 2 minute de efort pe săptămână.
//
// Potrivirea automată (tranzacție ↔ factură) folosește trei semnale:
//   1. suma tranzacției == restul de încasat/plătit al facturii (±1 ban);
//   2. numele partenerului apare în descrierea tranzacției;
//   3. numărul documentului apare în descriere.
// O potrivire se propune automat doar dacă e UNICĂ și are cel puțin
// semnalul de sumă + unul dintre celelalte două; altfel tranzacția rămâne
// „nepotrivită" și se leagă manual, dintr-o listă de candidați. Nimic nu
// devine plată în ERP fără confirmare — banii nu se ghicesc.
const db = require("../lib/db");
const crypto = require("crypto");
const { esc, money, layout, table } = require("../lib/render");
const { perioadaDin, chipuriPerioada } = require("../lib/perioada");
const { rezumatPeLuni, aduna } = require("../lib/rezumat-zile");
const { send, redirect } = require("../lib/router");
const { parseFisier, normalizeHeader, parseNumar, parseData } = require("../lib/import-utils");
const EB = require("../lib/extras-brd");
const EI = require("../lib/extrase-istoric");
const EBC = require("../lib/extras-bcr");
const EBT = require("../lib/extras-bt");
const ERZ = require("../lib/extras-raiffeisen");
const BIV = require("../lib/banca-invatate");
const BN = require("../lib/banca-note");
const { subnavFinanciar } = require("../lib/render");

const SUB_TOTAL =
  "(SELECT factura_id, SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva,0) / 100.0)) AS total FROM facturi_linii GROUP BY factura_id)";
const SUB_PLATIT = "(SELECT factura_id, SUM(suma) AS platit FROM (SELECT * FROM plati WHERE activ = 1) plati GROUP BY factura_id)";

function azi() {
  return new Date().toISOString().slice(0, 10);
}

function normalizeazaText(s) {
  return String(s || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Cuvintele "de umplutură" din denumirile de firme — nu contează la potrivire.
const STOPWORDS = new Set(["SRL", "SA", "S", "R", "L", "A", "PFA", "II", "SRLD", "COM", "IMPEX", "PROD", "THE", "RO"]);

function cuvinteCheie(nume) {
  return normalizeazaText(nume)
    .split(" ")
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

// Deschide facturile cu rest de plată, pregătite pentru potrivire.
async function facturiDeschise() {
  const randuri = await db
    .prepare(
      `SELECT f.id, f.directie, f.serie, f.numar, f.document_extern, f.data_emiterii,
              p.id AS partener_id, p.nume AS partener_nume, p.cui AS partener_cui,
              COALESCE(l.total,0) AS total, COALESCE(pl.platit,0) AS platit,
              COALESCE(l.total,0) - COALESCE(pl.platit,0) AS rest
       FROM (SELECT * FROM facturi WHERE activ = 1) f
       JOIN parteneri p ON p.id = f.partener_id
       LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
       LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
       WHERE f.status NOT IN ('anulata','necunoscut','platita') AND f.inchis_istoric IS NULL
         AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5`
    )
    .all();
  for (const f of randuri) {
    f.cuvinte = cuvinteCheie(f.partener_nume);
    f.docNorm = normalizeazaText(f.document_extern || `${f.serie}${f.numar}`).replace(/ /g, "");
    f.numarText = String(f.numar);
    f.cuiCifre = String(f.partener_cui || "").replace(/\D/g, "");
  }
  return randuri;
}

// Caută candidații pentru o tranzacție. Întoarce {precise, aproximative}.
function candidatiPentru(tranzactie, facturi) {
  const directieCautata = tranzactie.suma >= 0 ? "vanzare" : "achizitie";
  const sumaAbs = Math.abs(tranzactie.suma);
  // Descrierea, plus numele partenerului așa cum îl dă extrasul (BRD și BCR îl dau separat).
  const descNorm = normalizeazaText(`${tranzactie.descriere || ""} ${tranzactie.partener_nume || ""}`);
  const descFaraSpatii = descNorm.replace(/ /g, "");
  const cuiTranz = String(tranzactie.partener_cui || "").replace(/\D/g, "");

  const precise = [];
  const aproximative = [];
  for (const f of facturi) {
    if (f.directie !== directieCautata) continue;
    const sumaOk = Math.abs(Number(f.rest) - sumaAbs) <= 0.01;
    const numeOk = f.cuvinte.length > 0 && f.cuvinte.some((w) => descNorm.includes(w));
    const docOk = (f.docNorm.length >= 4 && descFaraSpatii.includes(f.docNorm)) || (f.numarText.length >= 3 && descNorm.includes(f.numarText));
    // CUI-ul din extras e cel mai tare semn: e chiar partenerul facturii, nu o asemănare de nume.
    const invOk = Number(tranzactie.partener_invatat) > 0 && Number(f.partener_id) === Number(tranzactie.partener_invatat);
    const cuiOk = (cuiTranz.length >= 4 && cuiTranz === f.cuiCifre) || invOk;
    if (sumaOk && (cuiOk || numeOk || docOk)) precise.push({ f, motiv: `sumă exactă + ${invOk ? "partener ținut minte dintr-o legare făcută de mână" : cuiOk ? "CUI-ul partenerului din extras" : numeOk ? "nume partener" : "număr document"}${cuiOk && docOk ? " + număr document" : ""}` });
    else if (sumaOk || (numeOk && docOk) || (cuiOk && docOk)) aproximative.push({ f, motiv: sumaOk ? "doar suma se potrivește" : "partener + document în descriere, sumă diferită" });
    else if (cuiOk) aproximative.push({ f, motiv: "același partener (CUI), altă sumă" });
  }
  return { precise, aproximative };
}

function register(router) {
  // ---- Pagina principală -------------------------------------------------
  router.get("/banca", async (ctx) => {
    const filtru = String(ctx.query.status || "de_lucrat");
    // Extrasul se lucreaza de obicei pe luna curenta, dar tot istoricul e la un
    // click — presetarile sunt aceleasi ca peste tot in aplicatie.
    // Filtrele de perioadă pe zi, lună și an și filtrul de cont (Vali, 22.12.2026). Butoanele de perioadă
    // bat; apoi ziua / luna / anul alese; apoi perioada ținută de la pagina dinainte.
    const qf = Object.assign({}, ctx.query || {});
    const ziF = /^\d{4}-\d{2}-\d{2}$/.test(String(qf.zi || "")) ? String(qf.zi) : "";
    const lunaF = /^\d{4}-\d{2}$/.test(String(qf.luna || "")) ? String(qf.luna) : "";
    const anF = /^\d{4}$/.test(String(qf.an || "")) ? String(qf.an) : "";
    let felPer = "";
    if (!qf.perioada) {
      if (ziF) { felPer = "zi"; Object.assign(qf, { perioada: "custom", de_la: ziF, pana_la: ziF }); }
      else if (lunaF) { felPer = "luna"; const [a, l] = lunaF.split("-").map(Number); Object.assign(qf, { perioada: "custom", de_la: `${lunaF}-01`, pana_la: `${lunaF}-${String(new Date(Date.UTC(a, l, 0)).getUTCDate()).padStart(2, "0")}` }); }
      else if (anF) { felPer = "an"; Object.assign(qf, { perioada: "custom", de_la: `${anF}-01-01`, pana_la: `${anF}-12-31` }); }
      else if (qf.tine) qf.perioada = String(qf.tine);
    }
    const per = perioadaDin(qf, "tot");
    if (felPer === "zi") per.eticheta = ziF.split("-").reverse().join(".");
    if (felPer === "luna") per.eticheta = "luna " + lunaF.split("-").reverse().join(".");
    if (felPer === "an") per.eticheta = "anul " + anF;
    const conturiFiltru = await db.prepare(
      `SELECT c.cont, MAX(e.banca) AS banca, MAX(e.valuta) AS valuta, MAX(f.nume) AS firma, c.n
         FROM (SELECT COALESCE(cont, '') AS cont, COUNT(*) AS n FROM tranzactii_banca GROUP BY COALESCE(cont, '')) c
         LEFT JOIN extrase_banca e ON e.cont = c.cont
         LEFT JOIN firme f ON f.id = e.firma_id
        GROUP BY c.cont, c.n ORDER BY MAX(f.nume), MAX(e.banca), c.cont`
    ).all().catch(() => []);
    const contF = String(qf.cont || "");
    const contAles = contF === "-" ? "" : conturiFiltru.some((c) => c.cont && c.cont === contF) ? contF : null;
    const conditii = [];
    const condCont = contAles === null ? "" : " AND COALESCE(t.cont, '') = ?";
    const argeCont = contAles === null ? [] : [contAles];
    if (filtru === "de_lucrat") conditii.push("t.status IN ('nepotrivita', 'potrivita')");
    else if (filtru !== "toate")
      conditii.push(`t.status = '${["nepotrivita", "potrivita", "confirmata", "ignorata", "nota"].includes(filtru) ? filtru : "nepotrivita"}'`);
    conditii.push("t.data >= ?", "t.data <= ?");
    if (contAles !== null) conditii.push("COALESCE(t.cont, '') = ?");
    const argePer = [per.de, per.la + " 23:59:59", ...argeCont];
    const where = "WHERE " + conditii.join(" AND ");

    const tranzactii = await db
      .prepare(
        `SELECT t.*, f.document_extern, f.serie, f.numar, p.nume AS factura_partener
         FROM tranzactii_banca t
         LEFT JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = t.factura_id
         LEFT JOIN parteneri p ON p.id = f.partener_id
         ${where}
         ORDER BY t.data DESC, t.id DESC LIMIT 300`
      )
      .all(...argePer);
    // Totalul perioadei, pe zile: încasări (intrări) și plăți (ieșiri). Ia
    // toată perioada, oricare ar fi filtrul de status al listei („de lucrat"
    // ar arăta doar nepotrivitele) — fără tranzacțiile ignorate.
    const peZile = await db
      .prepare(
        `SELECT SUBSTRING(t.data, 1, 10) AS data,
                COUNT(*) AS tranzactii,
                COALESCE(SUM(CASE WHEN t.suma > 0 THEN t.suma ELSE 0 END), 0) AS intrari,
                COALESCE(SUM(CASE WHEN t.suma < 0 THEN -t.suma ELSE 0 END), 0) AS iesiri,
                COALESCE(SUM(t.suma), 0) AS net
         FROM tranzactii_banca t
         WHERE t.status <> 'ignorata' AND t.data >= ? AND t.data <= ?${condCont}
         GROUP BY SUBSTRING(t.data, 1, 10)
         ORDER BY data DESC`
      )
      .all(...argePer);
    const COLOANE_ZILE = [
      { camp: "tranzactii", eticheta: "Tranzacții", tip: "nr" },
      { camp: "intrari", eticheta: "Încasări", tip: "bani" },
      { camp: "iesiri", eticheta: "Plăți", tip: "bani" },
      { camp: "net", eticheta: "Net", tip: "bani" },
    ];
    const tPer = aduna(peZile, COLOANE_ZILE);
    // Nota de bancă a fiecărei tranzacții (dacă are) și propunerea de conturi pentru cele fără.
    const noteBanca = new Map();
    if (tranzactii.length)
      for (const n of await db.prepare(`SELECT id, sursa_id, cont_debit, cont_credit FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id IN (${tranzactii.map((t) => Number(t.id)).join(",")})`).all().catch(() => []))
        noteBanca.set(Number(n.sursa_id), n);
    const CB = await BN.context();
    const NCT = await require("../lib/nume-conturi").incarca();
    // Conturile din extrase pentru care ERP-ul nu știe analiticul de bancă din Conta: omul îl alege o dată.
    const nelamurite = await BN.conturiNelamurite(CB);
    const scurt = (iban) => `${String(iban).slice(0, 8)}…${String(iban).slice(-4)}`;
    const blocConturi = nelamurite.length
      ? `<div class="detail-box" data-cont-conta style="border-color:#e2b93b"><h2 style="margin-top:0">Ce cont din SmartBill Conta e fiecare cont de bancă?</h2>
          <p style="font-size:13px;color:var(--text-muted)">În Conta sunt mai multe conturi 5121 / 5124 și ERP-ul nu ghicește care e al cărei bănci. Alege o dată; de aici înainte toate notele de pe contul ăsta îl folosesc.</p>
          ${nelamurite.map((x) => `<form method="post" action="/banca/cont-conta" class="filtre"><input type="hidden" name="iban" value="${esc(x.cont)}"><strong>${esc(scurt(x.cont))}</strong> <span style="font-size:12px;color:var(--text-muted)">(${x.tranzactii} tranzacții)</span>
            <select name="simbol" required><option value="">— alege contul —</option>${x.alegeri.map((c) => `<option value="${esc(c.simbol)}">${esc(c.simbol)} — ${esc(String(c.denumire || "").slice(0, 70))}</option>`).join("")}</select>
            <button class="btn small" type="submit">Ține minte</button></form>`).join("")}</div>`
      : "";
    const sigure = Number((await db.prepare("SELECT COUNT(*) AS n FROM tranzactii_banca t LEFT JOIN note_contabile n ON n.sursa_tip = 'banca' AND n.sursa_id = t.id WHERE n.id IS NULL AND t.status IN ('nepotrivita', 'confirmata')").get().catch(() => ({ n: 0 }))).n);
    const contoare = await db.prepare("SELECT status, COUNT(*) AS n, COALESCE(SUM(suma),0) AS s FROM tranzactii_banca GROUP BY status").all();
    const cnt = Object.fromEntries(contoare.map((r) => [r.status, r]));
    const v = (st, camp) => Number((cnt[st] || {})[camp] || 0);

    const STATUS_LABEL = {
      nepotrivita: '<span class="badge rosu">nepotrivită</span>',
      potrivita: '<span class="badge galben">potrivire propusă</span>',
      confirmata: '<span class="badge verde">confirmată</span>',
      ignorata: '<span class="badge gri">ignorată</span>',
      nota: '<span class="badge albastru">notă validată</span>',
    };
    const celulaNota = (t) => {
      const n = noteBanca.get(Number(t.id));
      if (n) return `<a href="/financiar/note-contabile/${n.id}" data-nota-banca="${n.id}">${NCT.html(n.cont_debit, t.firma_id || CB.implicita)} = ${NCT.html(n.cont_credit, t.firma_id || CB.implicita)}</a>`;
      if (t.status === "ignorata") return "—";
      const p = BN.propune(t, CB, null);
      const cuTitlu = (c) => (c ? `<span title="${esc(NCT.nume(c, t.firma_id || CB.implicita))}">${esc(c)}</span>` : "?");
      return `<span style="font-size:12px;color:var(--text-muted)" data-nota-propusa>${cuTitlu(p.debit)} = ${cuTitlu(p.credit)}</span>`;
    };

    // Istoricul extraselor, pe conturi: ce e urcat, ce lipsește, unde e fișierul în Drive.
    const ro = (d) => String(d || "").slice(0, 10).split("-").reverse().join(".");
    const perioada = (g) => (g.de_la === g.pana_la ? ro(g.de_la) : `${ro(g.de_la)} – ${ro(g.pana_la)}`);
    const conturi = await EI.peConturi();
    const stareNote = await BN.stareaPeConturi();
    const notePeCont = (g) => {
      const s = stareNote.get(g.cont || "");
      if (!s || !s.tranzactii) return "";
      return s.fara_nota
        ? `<p data-note-ramase style="margin:6px 0"><span class="badge galben">note de generat</span> ${s.fara_nota} din ${s.tranzactii} tranzacții n-au încă notă contabilă, prima din ${ro(s.prima_fara)}${s.ultima_cu ? "" : " — nicio notă generată încă"}.</p>`
        : `<p data-note-la-zi style="margin:6px 0"><span class="badge verde">note la zi</span> toate cele ${s.tranzactii} tranzacții au notă contabilă, până la ${ro(s.ultima_cu)} inclusiv.</p>`;
    };
    const istoric = conturi.length
      ? conturi
          .map((g) => {
            const titlu = g.cont ? `${esc(g.firma || "")} · ${esc([g.banca, g.cont, g.valuta].filter(Boolean).join(" "))}` : "Extrase CSV / Excel (fără cont în fișier)";
            const lipsa = !g.cont
              ? ""
              : g.goluri.length || g.rupturi.length
              ? `<p data-extrase-lipsa style="margin:6px 0"><span class="badge rosu">de urcat</span> ${g.goluri.map((x) => esc(perioada(x))).join(", ")}${
                  g.rupturi.length ? `${g.goluri.length ? "; " : ""}soldurile nu se leagă între ${g.rupturi.map((x) => `${ro(x.dupa)} și ${ro(x.inainte)}`).join(", ")} — lipsesc tranzacții` : ""
                }</p>`
              : `<p data-extrase-la-zi style="margin:6px 0"><span class="badge verde">la zi</span> urcat până la ${ro(g.pana_la)} inclusiv, sold ${money(g.sold)}</p>`;
            return `<div data-extrase-cont style="margin-top:14px"><h3 style="margin:0 0 4px">${titlu}</h3>${lipsa}${notePeCont(g)}${table(
              ["Perioada", "Sold inițial", "Sold final", "Tranzacții", "Urcat", "Fișier"],
              g.extrase.map((e) => [
                esc(perioada(e)),
                e.sold_initial == null ? "—" : money(e.sold_initial),
                e.sold_final == null ? "—" : money(e.sold_final),
                String(e.tranzactii || 0),
                `<span style="font-size:12px">${esc(String(e.urcat_la || "").slice(0, 16))}${e.urcat_de_nume ? " · " + esc(e.urcat_de_nume) : ""}</span>`,
                e.drive_link
                  ? `<a href="${esc(e.drive_link)}" target="_blank" rel="noopener">în Drive</a>`
                  : `<span style="font-size:12px;color:var(--warn)" title="${esc(e.drive_motiv || "")}">nu e în Drive${e.drive_motiv ? " — " + esc(String(e.drive_motiv).slice(0, 60)) : ""}</span>`,
              ])
            )}</div>`;
          })
          .join("")
      : `<p style="font-size:13px;color:var(--text-muted)" data-extrase-gol>Niciun extras urcat încă. După primul, aici apar perioadele urcate pe fiecare cont și ce mai lipsește.</p>`;

    const eticheteCont = new Map(conturiFiltru.filter((c) => c.cont).map((c) => [c.cont, `${c.banca || ""} ${c.valuta || ""} …${String(c.cont).slice(-4)}`.trim()]));
    const q = ctx.query || {};
    const mesajImport =
      q.importate !== undefined
        ? `<p class="flash" role="status" data-mesaj-import>${q.extras ? esc(String(q.extras)) + " " : ""}Import terminat: <strong>${Number(q.importate) || 0}</strong> tranzacții noi, din care ${Number(q.propuse) || 0} potrivite singure cu o factură; ${Number(q.sarite) || 0} existau deja și au fost sărite.${q.drive === "1" ? " Fișierul e salvat în Drive." : q.drive === "0" ? " <strong>Fișierul nu a ajuns în Drive</strong> — vezi motivul în istoricul de mai jos." : ""}</p>`
        : "";
    const body = `
      ${subnavFinanciar("/banca", ctx.user)}
      ${mesajImport}
      <div class="cards">
        <div class="card"><div class="label">Potriviri propuse (de confirmat)</div><div class="value">${v("potrivita", "n")}</div></div>
        <div class="card"><div class="label">Nepotrivite (manual)</div><div class="value" style="color:${v("nepotrivita", "n") ? "var(--warn)" : "inherit"}">${v("nepotrivita", "n")}</div></div>
        <div class="card"><div class="label">Confirmate (devenite plăți)</div><div class="value">${v("confirmata", "n")}</div></div>
        <div class="card"><div class="label">Sold net importat</div><div class="value">${money(v("nepotrivita", "s") + v("potrivita", "s") + v("confirmata", "s"))}</div></div>
      </div>

      <div class="detail-box">
        <h2 style="margin-top:0">Încarcă extrasul de cont</h2>
        <p style="font-size:13px;color:var(--text-muted)">Export CSV din internet banking (BT, BCR, ING, BRD, Raiffeisen…). Coloanele (dată, descriere, debit/credit sau sumă) sunt recunoscute automat. Tranzacțiile deja importate sunt sărite (amprentă pe dată+sumă+descriere), deci poți încărca extrase suprapuse fără grijă.</p>
        <p style="font-size:13px;color:var(--text-muted)" data-pdf-brd><strong>BRD:</strong> urcă direct PDF-ul „Extras de cont” din BRD@ffice (merge și cel tipărit în engleză, „Statement”). Se citesc toate tranzacțiile și se verifică la ban cu soldurile și totalurile din extras; dacă nu se potrivesc, nu se importă nimic.</p>
        <p style="font-size:13px;color:var(--text-muted)" data-csv-bcr><strong>BCR:</strong> urcă CSV-ul extrasului din George Business, câte un fișier pe cont (RON, EUR, USD). Se citesc contul, perioada, partenerul și codul lui fiscal și se verifică soldul de început + încasări − plăți = soldul final.</p>
        <form method="post" action="/banca/import" enctype="multipart/form-data" class="filtre">
          <input type="file" name="fisier" accept=".csv,.xls,.xlsx,.pdf,.zip" multiple required>
          <button class="btn" type="submit">Importă și potrivește automat</button>
        </form>
      </div>

      <div class="detail-box" data-extrase-istoric>
        <h2 style="margin-top:0">Extrase urcate, pe conturi</h2>
        <p style="font-size:13px;color:var(--text-muted)">Fiecare extras urcat rămâne aici, cu perioada și soldurile lui, iar fișierul se salvează singur în Drive (Extrase bancă / firmă / cont / an). „De urcat” = zilele de la ${ro(EI.START)} până ieri care nu sunt în niciun extras al contului.</p>
        ${istoric}
      </div>

      <form class="filtre perioade" method="get" action="/banca">
        <span class="perioade-titlu">Perioada</span>
        ${chipuriPerioada(per.cheie)}
        <span class="perioade-custom">
          <input type="date" name="de_la" value="${esc(per.de)}">
          <span class="perioade-sageata">→</span>
          <input type="date" name="pana_la" value="${esc(per.la)}">
          <button class="chip${per.cheie === "custom" && !felPer ? " activ" : ""}" type="submit" name="perioada" value="custom">Aplică</button>
        </span>
        <input type="hidden" name="tine" value="${felPer ? "" : esc(per.cheie)}">
        <span data-filtru-zi-luna-an style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap">
          <label style="font-size:12px;color:var(--text-muted)">zi <input type="date" name="zi" value="${felPer === "zi" ? esc(ziF) : ""}" onchange="banFiltru(this)"></label>
          <label style="font-size:12px;color:var(--text-muted)">lună <input type="month" name="luna" value="${felPer === "luna" ? esc(lunaF) : ""}" onchange="banFiltru(this)"></label>
          <label style="font-size:12px;color:var(--text-muted)">an <select name="an" onchange="banFiltru(this)"><option value="">—</option>${[0, 1, 2, 3].map((k) => String(new Date().getFullYear() - k)).map((a) => `<option value="${a}"${felPer === "an" && anF === a ? " selected" : ""}>${a}</option>`).join("")}</select></label>
        </span>
        <select name="cont" onchange="this.form.submit()" data-filtru-cont aria-label="Contul">
          <option value="">toate conturile</option>
          ${conturiFiltru.map((c) => c.cont
            ? `<option value="${esc(c.cont)}"${contAles === c.cont ? " selected" : ""}>${esc([c.firma, c.banca, c.valuta].filter(Boolean).join(" · ") || "cont")} …${esc(String(c.cont).slice(-6))} (${Number(c.n)})</option>`
            : `<option value="-"${contAles === "" ? " selected" : ""}>fără cont în fișier (${Number(c.n)})</option>`).join("")}
        </select>
        <script>function banFiltru(el){var f=el.form;["zi","luna","an"].forEach(function(n){var e=f.elements[n];if(e&&e!==el)e.value="";});f.elements["tine"].value="";f.submit();}</script>
        <select name="status" onchange="this.form.submit()">
          <option value="de_lucrat"${filtru === "de_lucrat" ? " selected" : ""}>De lucrat (propuse + nepotrivite)</option>
          <option value="toate"${filtru === "toate" ? " selected" : ""}>Toate</option>
          <option value="confirmata"${filtru === "confirmata" ? " selected" : ""}>Confirmate</option>
          <option value="nota"${filtru === "nota" ? " selected" : ""}>Cu notă validată</option>
          <option value="ignorata"${filtru === "ignorata" ? " selected" : ""}>Ignorate</option>
        </select>
      </form>
      ${
        // Formularul de confirmare sta separat: un <form> in alt <form> nu e
        // HTML valid, iar browserul il arunca — butonul ar fi trimis filtrul.
        v("potrivita", "n") > 0
          ? `<form method="post" action="/banca/confirma-toate" class="filtre" onsubmit="return confirm('Confirmi toate cele ${v("potrivita", "n")} potriviri propuse? Fiecare devine o plată în ERP.')">
              <button class="btn" type="submit">✓ Confirmă toate potrivirile propuse (${v("potrivita", "n")})</button>
            </form>`
          : ""
      }

      ${blocConturi}
      <div class="filtre" data-actiuni-banca style="gap:10px;align-items:center">
        <form method="post" action="/banca/potriveste-din-nou" class="inline-form"><button class="btn secondary" type="submit">⟳ Potrivește din nou cu facturile</button></form>
        ${sigure ? `<form method="post" action="/banca/note-sigure" class="inline-form"><button class="btn" type="submit" data-note-sigure>Generează notele sigure</button></form>` : ""}
        <span style="font-size:12px;color:var(--text-muted)">Notele sigure = comisioanele băncii (627 = 5121) și încasările / plățile confirmate pe o factură, când partenerul are analitic în SmartBill Conta. Restul se validează una câte una, din „Generează nota contabilă”. Nota validată aici apare în Note contabile gata validată și pleacă în Conta la următoarea trimitere.</span>
      </div>
      ${q.note !== undefined ? `<p class="flash" role="status" data-mesaj-note>${Number(q.note) || 0} note de bancă generate și validate${q.ramase !== undefined ? `; ${Number(q.ramase) || 0} tranzacții au rămas de validat de mână` : ""}.</p>` : ""}
      ${q.potrivite !== undefined ? `<p class="flash" role="status" data-mesaj-potrivite>${Number(q.potrivite) || 0} tranzacții potrivite acum cu o factură — verifică-le și confirmă-le.</p>` : ""}
      ${q.eroare ? `<p class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</p>` : ""}

      <div class="cards">
        <div class="card"><div class="label">Încasări — ${esc(per.eticheta)}</div><div class="value" style="color:var(--success)">${money(tPer.intrari)}</div></div>
        <div class="card"><div class="label">Plăți — ${esc(per.eticheta)}</div><div class="value" style="color:var(--danger)">${money(tPer.iesiri)}</div></div>
        <div class="card"><div class="label">Net</div><div class="value">${money(tPer.net)}</div></div>
        <div class="card"><div class="label">Tranzacții</div><div class="value">${Number(tPer.tranzactii || 0).toLocaleString("ro-RO")}</div></div>
      </div>
      ${table(
        ["Data", "Cont", "Suma", "Descriere", "Factura potrivită", "Motiv", "Notă contabilă", "Status", "Acțiuni"],
        tranzactii.map((t) => [
          esc(t.data),
          `<span style="font-size:12px;white-space:nowrap" data-cont-tranzactie>${esc(eticheteCont.get(t.cont || "") || "—")}</span>`,
          `<span style="color:${t.suma >= 0 ? "var(--success)" : "var(--danger)"}">${money(t.suma)}</span>`,
          `<span style="font-size:12px">${esc(String(t.descriere || "").slice(0, 90))}</span>`,
          t.factura_id ? `<a href="/facturi/${t.factura_id}">${esc(t.document_extern || `${t.serie}-${t.numar}`)}</a><br><span style="font-size:12px">${esc(t.factura_partener || "")}</span>` : "—",
          `<span style="font-size:12px;color:var(--text-muted)">${esc(t.potrivire_motiv || "—")}</span>`,
          celulaNota(t),
          STATUS_LABEL[t.status] || esc(t.status),
          t.status === "potrivita"
            ? `<form method="post" action="/banca/${t.id}/confirma" class="inline-form"><button class="link-btn" type="submit">✓ Confirmă</button></form>
               <form method="post" action="/banca/${t.id}/desparte" class="inline-form"><button class="link-btn danger" type="submit">✗ Nu e ea</button></form>`
            : t.status === "nepotrivita"
            ? `<a class="link-btn" href="/banca/${t.id}">Leagă manual</a>
               <a class="link-btn" href="/banca/${t.id}/nota" data-genereaza-nota="${t.id}">Generează nota contabilă</a>`
            : t.status === "ignorata"
            ? ""
            : `<a class="link-btn" href="/banca/${t.id}/nota">${noteBanca.has(Number(t.id)) ? "Modifică nota" : "Generează nota contabilă"}</a>`,
        ])
      )}
      <p style="font-size:12px;color:var(--text-muted)">
        Conectarea directă la bancă (fără export manual) e posibilă doar printr-un agregator licențiat PSD2 (ex. GoCardless Bank
        Account Data, Smart Fintech) — se poate integra ulterior, cu cont la unul dintre ei. Importul de extras de mai sus face
        exact aceeași treabă, cu un export CSV pe săptămână.
      </p>
      ${rezumatPeLuni(peZile, COLOANE_ZILE, { titlu: "Încasări și plăți pe luni", eticheta: per.eticheta })}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Bancă — extras & reconciliere", active: "/banca", body }));
  });

  // ---- Import extras -------------------------------------------------------
  // ---- Financiar → Extrase: extrasele pe luni, pe firme, bănci și conturi -------
  // Vali, 17.12.2026 (lib/extrase-luni.js).
  router.get("/financiar/extrase", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const EL = require("../lib/extrase-luni");
    const q = ctx.query || {};
    const luna = EL.lunaBuna(q.luna);
    const d = await EL.peLuna(luna);
    const ro = (z) => String(z || "").slice(0, 10).split("-").reverse().join(".");
    const numeLuna = (l) => { const [a, m] = l.split("-"); return ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"][Number(m) - 1] + " " + a; };
    const perioada = (g) => (g.de_la === g.pana_la ? ro(g.de_la) : `${ro(g.de_la)} – ${ro(g.pana_la)}`);
    const firmaAleasa = Number(q.firma) || 0;
    const sumar = { conturi: 0, incasari: 0, plati: 0, tranzactii: 0 };
    const contHtml = (c) => {
      // Totalurile de sus se adună doar pe lei: valutele nu se amestecă.
      if (!c.valuta || String(c.valuta).toUpperCase() === "RON") { sumar.incasari += c.incasari; sumar.plati += c.plati; }
      sumar.conturi++; sumar.tranzactii += c.tranzactii;
      const stare = !c.extrase.length
        ? `<span class="badge rosu">niciun extras pe ${esc(numeLuna(luna))}</span>`
        : c.goluri.length
        ? `<span class="badge galben">de urcat</span> ${c.goluri.map((g) => esc(perioada(g))).join(", ")}`
        : `<span class="badge verde">${c.completa ? "luna întreagă" : "la zi"}</span> urcat până la ${ro(c.acoperit)} inclusiv`;
      const verif = !c.verificare
        ? ""
        : c.verificare.bun
        ? `<span class="badge verde" data-extras-se-inchide>se închide la ban</span>`
        : `<span class="badge rosu" data-extras-nu-se-inchide>nu se închide</span> din tranzacții ies ${money(c.verificare.socotit)}, extrasul spune ${money(c.soldCapat)} (diferență ${money(c.verificare.diferenta)})`;
      return `<div class="detail-box" data-extras-cont="${esc(c.cont)}" style="margin-top:12px">
          <h3 style="margin:0 0 6px">${esc([c.banca, c.valuta].filter(Boolean).join(" · "))} <span style="font-weight:400;font-size:13px;color:var(--text-muted)">${esc(c.cont)}</span></h3>
          <div class="cards" style="margin:6px 0">
            <div class="card"><div class="label">Sold la ${ro(d.prima)}</div><div class="value" style="font-size:18px">${c.soldInceput == null ? "—" : money(c.soldInceput)}</div></div>
            <div class="card"><div class="label">Încasări</div><div class="value" style="font-size:18px">${money(c.incasari)}</div></div>
            <div class="card"><div class="label">Plăți</div><div class="value" style="font-size:18px">${money(c.plati)}</div></div>
            <div class="card"><div class="label">Sold la ${c.acoperit ? ro(c.acoperit) : "—"}</div><div class="value" style="font-size:18px">${c.soldCapat == null ? "—" : money(c.soldCapat)}</div></div>
          </div>
          <p style="margin:6px 0;font-size:13px">${stare}${verif ? " · " + verif : ""} · ${c.tranzactii} ${c.tranzactii === 1 ? "tranzacție" : "tranzacții"}</p>
          ${c.extrase.length
            ? `<details><summary style="cursor:pointer;font-size:13px">Extrasele urcate (${c.extrase.length})</summary>${table(
                ["Perioada", "Sold inițial", "Sold final", "Tranzacții", "Urcat", "Fișier"],
                c.extrase.map((e) => [
                  esc(perioada(e)),
                  e.sold_initial == null ? "—" : money(e.sold_initial),
                  e.sold_final == null ? "—" : money(e.sold_final),
                  String(e.tranzactii || 0),
                  `<span style="font-size:12px">${esc(String(e.urcat_la || "").slice(0, 16))}${e.urcat_de_nume ? " · " + esc(e.urcat_de_nume) : ""}</span>`,
                  e.drive_link ? `<a href="${esc(e.drive_link)}" target="_blank" rel="noopener">în Drive</a>` : `<span style="font-size:12px;color:var(--text-muted)">${esc(e.fisier || "nu e în Drive")}</span>`,
                ])
              )}</details>`
            : ""}
          ${c.toateTranzactiile.length
            ? `<details data-extras-tranzactii><summary style="cursor:pointer;font-size:13px">Tranzacțiile lunii (${c.toateTranzactiile.length})</summary>${table(
                ["Data", "Partener", "Detalii", "Încasare", "Plată", ""],
                c.toateTranzactiile.map((t) => [
                  esc(ro(t.data)),
                  esc(t.partener_nume || "—"),
                  `<span style="font-size:12px">${esc(String(t.descriere || "").slice(0, 160))}</span>`,
                  Number(t.suma) > 0 ? money(t.suma) : "",
                  Number(t.suma) < 0 ? money(-Number(t.suma)) : "",
                  `<a href="/banca/${t.id}" style="font-size:12px">deschide</a>`,
                ])
              )}</details>`
            : ""}
        </div>`;
    };
    const firmeHtml = d.firme
      .filter((f) => !firmaAleasa || Number(f.firma.id) === firmaAleasa)
      // Cele două firme de lucru apar mereu (Vali: „pe cele două firme"); celelalte din grup doar dacă au vreun extras.
      .filter((f) => f.conturi.length || firmaAleasa || /cash machine|warehouse all/i.test(String(f.firma.nume || "")))
      .map((f) => `<section data-extras-firma="${Number(f.firma.id)}" style="margin-top:22px">
          <h2 style="margin-bottom:2px">${esc(f.firma.nume)}</h2>
          ${f.conturi.length
            ? f.conturi.map(contHtml).join("")
            : `<p style="color:var(--text-muted)" data-extras-fara-conturi>Niciun extras urcat încă pentru această firmă. Urcă-l mai jos: ERP-ul recunoaște firma și contul din fișier.</p>`}
        </section>`)
      .join("");
    const body = `
      ${subnavFinanciar("/financiar/extrase", ctx.user)}
      <h1>Extrase de cont — ${esc(numeLuna(luna))}</h1>
      <p class="explic" style="max-width:900px">Extrasele urcate, citite și așezate pe luni: fiecare firmă, fiecare bancă, fiecare cont. Sumele lunii se adună din tranzacții, ținute o singură dată fiecare:
        un extras nou care se suprapune cu unul vechi aduce doar ce e nou și <strong>nu suprascrie nimic</strong>. Evidența începe cu decembrie 2026.</p>
      ${q.importate !== undefined ? `<p class="flash" role="status" data-mesaj-import>${q.extras ? esc(String(q.extras)) + " " : ""}Extras urcat: <strong>${Number(q.importate) || 0}</strong> tranzacții noi, ${Number(q.sarite) || 0} erau deja urcate și au fost sărite.${q.drive === "0" ? " Fișierul n-a ajuns în Drive." : ""}</p>` : ""}
      <form class="filtre" method="get" action="/financiar/extrase">
        <select name="luna" onchange="this.form.submit()" aria-label="Luna">${EL.luni().map((l) => `<option value="${l}"${l === luna ? " selected" : ""}>${esc(numeLuna(l))}</option>`).join("")}</select>
        <select name="firma" onchange="this.form.submit()" aria-label="Firma"><option value="">toate firmele</option>${d.firme.filter((f) => f.firma.id).map((f) => `<option value="${Number(f.firma.id)}"${Number(f.firma.id) === firmaAleasa ? " selected" : ""}>${esc(f.firma.nume)}</option>`).join("")}</select>
        <noscript><button class="btn small" type="submit">Arată</button></noscript>
      </form>
      __SUMAR__
      ${firmeHtml}
      ${d.faraCont.length ? `<p style="margin-top:18px;font-size:13px;color:var(--text-muted)" data-extras-fara-cont>${d.faraCont.length} tranzacții din ${esc(numeLuna(luna))} au venit din fișiere fără cont (CSV simplu) și nu se pot pune pe o bancă; le găsești în <a href="/banca">Bancă</a>.</p>` : ""}
      <div class="detail-box" style="margin-top:22px" data-extras-urca>
        <h2 style="margin-top:0">Urcă un extras</h2>
        <p style="font-size:13px;color:var(--text-muted)">PDF-ul „Extras de cont” de la BRD, CSV-ul din George Business de la BCR arhiva ZIP cu CSV-uri din BT24 (Banca Transilvania), urcată întreagă, cum o dă banca, sau Excel-ul din Raiffeisen Online. Firma, banca, contul și perioada se citesc din fișier. Poți urca extrase suprapuse: tranzacțiile deja urcate sunt sărite.</p>
        <form method="post" action="/banca/import" enctype="multipart/form-data" class="filtre">
          <input type="hidden" name="inapoi" value="extrase">
          <input type="file" name="fisier" accept=".csv,.xls,.xlsx,.pdf,.zip" multiple required>
          <button class="btn" type="submit">Urcă extrasul</button>
        </form>
        <p style="font-size:12px;color:var(--text-muted)">Potrivirea cu facturile și notele contabile se fac în <a href="/banca">Bancă</a>.</p>
      </div>`.replace("__SUMAR__", () => `<div class="cards" data-extrase-sumar>
        <div class="card"><div class="label">Conturi</div><div class="value">${sumar.conturi}</div></div>
        <div class="card"><div class="label">Încasări în lei</div><div class="value">${money(sumar.incasari)}</div></div>
        <div class="card"><div class="label">Plăți în lei</div><div class="value">${money(sumar.plati)}</div></div>
        <div class="card"><div class="label">Tranzacții</div><div class="value">${sumar.tranzactii}</div></div>
      </div>`);
    send(ctx.res, 200, layout({ user: ctx.user, title: "Extrase de cont", active: "/financiar", body }));
  });

  router.post("/banca/import", async (ctx) => {
    const files = (ctx.body.__files && ctx.body.__files.fisier) || [];
    if (!files[0]) return redirect(ctx.res, "/banca");
    // Arhiva ZIP din BT24 (lib/extras-bt.js) și mai multe fișiere alese deodată: fiecare extras trece pe rând prin
    // același import. Titularul extraselor BT e doar în numele arhivei.
    const deUrcat = [];
    try {
      for (const f of files) {
        if (/\.zip$/i.test(String(f.filename || "")) && EBT.eZip(f.data)) {
          const titular = EBT.titularDinNume(f.filename);
          for (const x of EBT.dezarhiveaza(f.data)) if (/\.(csv|pdf)$/i.test(x.nume)) deUrcat.push({ filename: x.nume, data: x.data, type: /\.pdf$/i.test(x.nume) ? "application/pdf" : "text/csv", titularArhiva: titular, arhiva: f.filename });
        } else deUrcat.push(f);
      }
    } catch (e) {
      return send(ctx.res, 200, layout({ user: ctx.user, title: "Eroare", active: "/banca", body: `<p>${esc(e.message)}</p><a class="btn" href="/banca">Înapoi</a>` }));
    }
    if (!deUrcat.length) return send(ctx.res, 200, layout({ user: ctx.user, title: "Arhivă fără extrase", active: "/banca", body: `<p>În arhivă nu e niciun fișier CSV sau PDF.</p><a class="btn" href="/banca">Înapoi</a>` }));
    const unul = deUrcat.length === 1;
    const rezultate = [];
    for (const f of deUrcat) rezultate.push(Object.assign(await importaUnFisier(ctx, f), { fisier: f.filename }));
    // Încasările din registrul de alocări BRD Factoring își caută rândul în extrasul abia urcat (lib/factoring-alocari.js).
    await require("../lib/factoring-alocari").leagaExtras().catch((e) => console.error("[banca] legarea alocărilor de factoring:", e.message));
    if (unul && rezultate[0].pagina) return send(ctx.res, 200, layout(Object.assign({ user: ctx.user, active: "/banca" }, rezultate[0].pagina)));
    if (unul) return redirect(ctx.res, rezultate[0].spre);
    // Mai multe extrase: un singur rezumat, cu ce n-a intrat spus pe nume.
    const bune = rezultate.filter((r) => !r.pagina);
    const rele = rezultate.filter((r) => r.pagina);
    const sumaDe = (k) => bune.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const conturi = new Set(bune.map((r) => r.extras && r.extras.cont).filter(Boolean));
    const banci = [...new Set(bune.map((r) => r.extras && r.extras.banca).filter(Boolean))].join(", ");
    const titulari = [...new Set(bune.map((r) => r.extras && r.extras.titular).filter(Boolean))].join(", ");
    const zile = bune.map((r) => r.extras && r.extras.la).filter(Boolean).sort();
    const roZ = (d) => String(d || "").split("-").reverse().join(".");
    const text = `${bune.length} extrase ${banci} ${titulari} pe ${conturi.size} ${conturi.size === 1 ? "cont" : "conturi"}${zile.length ? ", până la " + roZ(zile[zile.length - 1]) : ""}, fiecare verificat la ban cu soldurile lui.` +
      (sumaDe("corectate") ? ` ${sumaDe("corectate")} tranzacții urcate mai demult cu descrierea greșită au fost îndreptate.` : "") + (sumaDe("dubluriScoase") ? ` ${sumaDe("dubluriScoase")} dubluri scoase.` : "") +
      (rele.length ? ` NEURCATE (${rele.length}): ${rele.map((r) => `${r.fisier.replace(/[A-Z]{2}\d{2}[A-Z0-9]{10,30}/g, (m) => "…" + m.slice(-4))} — ${String(r.motiv || "necitit").slice(0, 160)}`).join("; ")}` : "");
    const drive = bune.some((r) => r.driveNota === "&drive=0") ? "&drive=0" : bune.some((r) => r.driveNota === "&drive=1") ? "&drive=1" : "";
    const luna = String(zile[zile.length - 1] || "").slice(0, 7);
    if (String((ctx.body || {}).inapoi || "") === "extrase") return redirect(ctx.res, `/financiar/extrase?${luna ? "luna=" + luna + "&" : ""}importate=${sumaDe("importate")}&sarite=${sumaDe("sarite")}${drive}&extras=${encodeURIComponent(text)}`);
    redirect(ctx.res, `/banca?importate=${sumaDe("importate")}&propuse=${sumaDe("propuse")}&sarite=${sumaDe("sarite")}${drive}&extras=${encodeURIComponent(text)}`);
  });

  // Un fișier de extras. Întoarce { pagina: { title, body }, motiv } când nu s-a putut urca, altfel numerele și
  // adresa la care se întoarce omul (`spre`).
  async function importaUnFisier(ctx, file) {
    const pagina = (title, body, motiv) => ({ pagina: { title, body }, motiv: motiv || title });

    let rows;
    // Extrasul BRD vine doar ca PDF (lib/extras-brd.js): îl citim și îl dăm mai departe în aceeași formă ca un CSV.
    let extras = null;
    try {
      if (/\.pdf$/i.test(String(file.filename || "")) || Buffer.from(file.data).subarray(0, 5).toString("latin1") === "%PDF-") {
        extras = EB.citeste(Buffer.from(file.data));
        rows = EB.caRanduri(extras);
      } else if (ERZ.eRaiffeisen(file.data, file.filename)) {
        // Extrasul Raiffeisen din Raiffeisen Online (Excel, lib/extras-raiffeisen.js).
        extras = ERZ.citeste(Buffer.from(file.data));
        if (extras.gol) return pagina("Extras fără mișcări", `<p data-extras-gol>Extrasul Raiffeisen nu are nicio tranzacție în perioada lui, deci nu e nimic de urcat.</p><a class="btn" href="/financiar/extrase">Înapoi</a>`, "fără mișcări");
        rows = ERZ.caRanduri(extras);
      } else if (EBT.eBt(file.data)) {
        // Extrasul BT din BT24 (lib/extras-bt.js). Titularul nu e în fișier: numele arhivei, apoi contul urcat
        // altă dată, apoi firma aleasă la urcare.
        let titular = file.titularArhiva || "";
        const brut = EBT.citeste(Buffer.from(file.data), {});
        if (!titular) {
          const vechi = await db.prepare("SELECT titular FROM extrase_banca WHERE cont = ? AND COALESCE(titular, '') <> '' ORDER BY id DESC LIMIT 1").get(brut.cont).catch(() => null);
          titular = (vechi && vechi.titular) || "";
        }
        if (!titular && Number((ctx.body || {}).firma_id) > 0) {
          const fr = await db.prepare("SELECT nume FROM firme WHERE id = ?").get(Number(ctx.body.firma_id)).catch(() => null);
          titular = (fr && fr.nume) || "";
        }
        if (!titular) return pagina("Extras BT fără firmă", `<p data-extras-bt-fara-firma>Extrasul BT „${esc(String(file.filename || "").replace(/[A-Z]{2}\d{2}[A-Z0-9]{10,30}/g, (m) => "…" + m.slice(-4)))}” nu spune al cui e contul. Urcă arhiva ZIP întreagă, cum o dă BT24 (numele firmei e în numele arhivei).</p><a class="btn" href="/financiar/extrase">Înapoi</a>`, "nu se știe firma contului");
        extras = Object.assign(brut, { titular });
        if (extras.gol) return pagina("Extras fără mișcări", `<p data-extras-gol>Extrasul BT nu are nicio tranzacție în perioada lui, deci nu e nimic de urcat.</p><a class="btn" href="/financiar/extrase">Înapoi</a>`, "fără mișcări");
        rows = EBT.caRanduri(extras);
      } else if (EBC.eBcr(file.data)) {
        // Extrasul BCR din George Business (CSV cu antet în engleză, lib/extras-bcr.js).
        extras = EBC.citeste(Buffer.from(file.data));
        if (extras.gol)
          return pagina("Extras fără mișcări", `<p data-extras-gol>Extrasul BCR „${esc(file.filename)}” nu are nicio tranzacție în perioada lui (are doar soldul disponibil), deci nu e nimic de importat. Fișierul nu spune nici contul, așa că nu apare în istoricul extraselor.</p><a class="btn" href="/banca">Înapoi</a>`, "fără mișcări");
        rows = EBC.caRanduri(extras);
      } else rows = parseFisier(file.filename, file.data);
    } catch (e) {
      return pagina("Eroare", `<p>${esc(e.message)}</p><a class="btn" href="/banca">Înapoi</a>`, e.message);
    }

    // Recunoaștem coloanele: dată, descriere, apoi fie o coloană de sumă
    // semnată, fie perechea debit/credit (formatul uzual la băncile RO).
    const CHEI = {
      data: ["data", "datatranzactiei", "datavalutei", "dataoperatiunii", "dataprocesarii"],
      descriere: ["descriere", "detalii", "detaliitranzactie", "explicatii", "descrieretranzactie", "beneficiarordonator", "denumire"],
      suma: ["suma", "valoare", "amount"],
      debit: ["debit", "iesiri", "plati", "sumadebit"],
      credit: ["credit", "intrari", "incasari", "sumacredit"],
      referinta: ["referinta", "reference", "nrtranzactie", "idtranzactie"],
    };
    let randHeader = -1;
    const idx = {};
    for (let i = 0; i < Math.min(rows.length, 25); i++) {
      const norm = (rows[i] || []).map(normalizeHeader);
      const gaseste = (chei) => norm.findIndex((h) => h && chei.some((k) => h.includes(k)));
      const iData = gaseste(CHEI.data);
      const iDesc = gaseste(CHEI.descriere);
      const iSuma = gaseste(CHEI.suma);
      const iDebit = gaseste(CHEI.debit);
      const iCredit = gaseste(CHEI.credit);
      if (iData !== -1 && iDesc !== -1 && (iSuma !== -1 || (iDebit !== -1 && iCredit !== -1))) {
        randHeader = i;
        Object.assign(idx, { data: iData, descriere: iDesc, suma: iSuma, debit: iDebit, credit: iCredit, referinta: gaseste(CHEI.referinta) });
        break;
      }
    }
    if (randHeader === -1) {
      return pagina("Coloane nerecunoscute", `<h1>N-am recunoscut formatul extrasului</h1><p>Primele rânduri:</p><pre style="background:var(--surface);padding:12px;border-radius:8px;overflow-x:auto">${esc(
            rows.slice(0, 6).map((r, i) => `${i + 1}: ${r.join(" | ")}`).join("\n")
          )}</pre><p>Trimite-mi un extras exemplu și adaug formatul băncii tale.</p><a class="btn" href="/banca">Înapoi</a>`, "format nerecunoscut");
    }

    const existente = new Set((await db.prepare("SELECT amprenta FROM tranzactii_banca").all()).map((r) => r.amprenta));
    // Extrasul BRD dă fiecărei tranzacții o referință (client/bancă). Aceeași tranzacție urcată a doua oară cu alt
    // text (un extras mai vechi îi citise greșit descrierea) nu se mai pune încă o dată: se recunoaște după cont,
    // zi, sumă și referință, i se îndreaptă textul, iar dublura neatinsă de nimeni se scoate (Vali, 23.12.2026: „fără duplicări").
    const dupaRef = new Map();
    const cheieRef = (data, suma, ref) => `${String(data).slice(0, 10)}|${Number(suma).toFixed(2)}|${String(ref || "").trim()}`;
    if (extras && extras.banca === "BRD" && extras.cont) {
      for (const x of await db.prepare("SELECT id, data, suma, referinta, amprenta, status, factura_id, potrivire_motiv FROM tranzactii_banca WHERE cont = ? ORDER BY id").all(extras.cont).catch(() => [])) {
        if (!String(x.referinta || "").trim()) continue;
        const k = cheieRef(x.data, x.suma, x.referinta);
        if (!dupaRef.has(k)) dupaRef.set(k, []);
        dupaRef.get(k).push(x);
      }
    }
    let corectate = 0, dubluriScoase = 0;
    // Firma extrasului, după numele titularului („CASH MACHINE SRL" = „Cash Machine SRL").
    let firmaExtras = null;
    if (extras) {
      const cheie = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/(srl|sa)$/, "");
      const firme = await db.prepare("SELECT id, nume FROM firme").all().catch(() => []);
      const f = firme.find((x) => cheie(x.nume) && cheie(x.nume) === cheie(extras.titular));
      firmaExtras = f ? Number(f.id) : null;
    }
    const facturi = await facturiDeschise();
    const hartaInvatate = await BIV.incarca();

    let importate = 0;
    let sarite = 0;
    let propuse = 0;
    let primaZi = null;
    let ultimaZi = null;
    let randuriBune = 0;
    for (let r = randHeader + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.every((c) => String(c ?? "").trim() === "")) continue;
      const data = parseData(row[idx.data]);
      if (!data) continue; // rânduri de subsol/total
      const descriere = String(row[idx.descriere] || "").trim();
      let suma;
      if (idx.suma !== -1 && String(row[idx.suma] || "").trim() !== "") {
        suma = parseNumar(row[idx.suma]);
      } else {
        const debit = idx.debit !== -1 ? Math.abs(parseNumar(row[idx.debit])) : 0;
        const credit = idx.credit !== -1 ? Math.abs(parseNumar(row[idx.credit])) : 0;
        suma = credit - debit;
      }
      if (!suma) continue;
      const zi = String(data).slice(0, 10);
      if (!primaZi || zi < primaZi) primaZi = zi;
      if (!ultimaZi || zi > ultimaZi) ultimaZi = zi;
      randuriBune++;

      const amprenta = crypto.createHash("sha1").update(`${data}|${suma.toFixed(2)}|${normalizeazaText(descriere)}`).digest("hex");
      const refRand = idx.referinta !== -1 ? String(row[idx.referinta] || "").trim() : "";
      const aceleasi = refRand ? dupaRef.get(cheieRef(data, suma, refRand)) || [] : [];
      if (aceleasi.length) {
        const xr = extras.tranzactii[r - randHeader - 1] || {};
        // Rămâne rândul pe care a lucrat cineva (notă validată, plată confirmată, ignorat); altfel cel mai vechi.
        const atinse = [];
        for (const x of aceleasi) {
          const n = await db.prepare("SELECT 1 AS x FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ? AND stare <> 'propusa'").get(x.id).catch(() => null);
          if (n || ["confirmata", "ignorata", "nota"].includes(String(x.status))) atinse.push(x);
        }
        const ramane = atinse[0] || aceleasi[0];
        if (ramane.amprenta !== amprenta) {
          await db.prepare("UPDATE tranzactii_banca SET descriere = ?, amprenta = ?, tip = ?, data_valuta = ?, partener_nume = ?, partener_cui = ?, partener_iban = ? WHERE id = ?")
            .run(descriere, amprenta, xr.tip || null, xr.data_valuta || null, xr.partener || null, xr.cui || null, xr.iban || null, ramane.id);
          ramane.amprenta = amprenta;
          corectate++;
        }
        for (const x of aceleasi) {
          if (x === ramane || atinse.includes(x)) continue; // două rânduri lucrate de oameni nu se ating: rămân de văzut
          if (x.factura_id && !ramane.factura_id && String(ramane.status) === "nepotrivita") {
            await db.prepare("UPDATE tranzactii_banca SET factura_id = ?, status = ?, potrivire_motiv = ? WHERE id = ?").run(x.factura_id, x.status, x.potrivire_motiv || null, ramane.id);
            Object.assign(ramane, { factura_id: x.factura_id, status: x.status });
          }
          await db.prepare("DELETE FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ? AND stare = 'propusa'").run(x.id);
          await db.prepare("DELETE FROM tranzactii_banca WHERE id = ?").run(x.id);
          dubluriScoase++;
        }
        dupaRef.set(cheieRef(data, suma, refRand), [ramane].concat(atinse.filter((x) => x !== ramane)));
        existente.add(amprenta);
        sarite++;
        continue;
      }
      if (existente.has(amprenta)) {
        sarite++;
        continue;
      }
      existente.add(amprenta);

      const xt = extras ? extras.tranzactii[r - randHeader - 1] : null;
      const t = { data, suma, descriere, partener_nume: xt ? xt.partener : "", partener_cui: xt ? xt.cui : "", partener_iban: xt ? xt.iban : "", firma_id: firmaExtras };
      t.partener_invatat = BIV.partenerPentru(t, hartaInvatate, firmaExtras);
      const { precise } = candidatiPentru(t, facturi);
      let facturaId = null;
      let status = "nepotrivita";
      let motiv = null;
      if (precise.length === 1) {
        facturaId = precise[0].f.id;
        status = "potrivita";
        motiv = precise[0].motiv;
        // factura potrivită iese din lista de candidați pentru restul rulării
        const poz = facturi.indexOf(precise[0].f);
        if (poz !== -1) facturi.splice(poz, 1);
        propuse++;
      } else if (precise.length > 1) {
        motiv = `${precise.length} facturi candidate — alege manual`;
      }

      await db
        .prepare(
          "INSERT INTO tranzactii_banca (data, suma, descriere, referinta, factura_id, status, potrivire_motiv, fisier, amprenta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(data, suma, descriere, idx.referinta !== -1 ? String(row[idx.referinta] || "").trim() || null : null, facturaId, status, motiv, file.filename, amprenta);
      importate++;
      // Din PDF-ul BRD știm și contul, firma, tipul operațiunii și partenerul: le ținem pe tranzacție, pentru notele de bancă.
      if (extras) {
        const x = extras.tranzactii[r - randHeader - 1];
        if (x)
          await db
            .prepare("UPDATE tranzactii_banca SET cont = ?, firma_id = ?, tip = ?, data_valuta = ?, partener_nume = ?, partener_cui = ?, partener_iban = ? WHERE amprenta = ?")
            .run(extras.cont || null, firmaExtras, x.tip || null, x.data_valuta || null, x.partener || null, x.cui || null, x.iban || null, amprenta);
      }
    }

    // Extrasul rămâne în istoric, iar fișierul pleacă în Drive. Dacă Drive nu răspunde, importul rămâne făcut.
    let driveNota = "";
    if (randuriBune > 0 || extras) {
      try {
        const idExtras = await EI.noteaza({
          firma_id: firmaExtras,
          titular: extras ? extras.titular : null,
          banca: extras ? extras.banca : null,
          cont: extras ? extras.cont : null,
          valuta: extras ? extras.valuta : null,
          de_la: extras ? extras.de : primaZi,
          pana_la: extras ? extras.la : ultimaZi,
          sold_initial: extras ? extras.sold_initial : null,
          sold_final: extras ? extras.sold_final : null,
          tranzactii: extras ? extras.tranzactii.length : randuriBune,
          importate,
          sarite,
          fisier: file.filename,
          user: ctx.user,
        });
        const d = await EI.inDrive(idExtras, { nume: file.filename, mime: extras && extras.banca === "BRD" ? "application/pdf" : extras && extras.banca === "Raiffeisen" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : extras ? "text/csv" : file.type || "application/octet-stream", continut: Buffer.from(file.data) });
        driveNota = d.inDrive ? "&drive=1" : "&drive=0";
      } catch (e) {
        driveNota = "&drive=0";
      }
    }

    const lei = (n) => Number(n).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const ro = (d) => String(d || "").split("-").reverse().join(".");
    const despre = extras ? `&extras=${encodeURIComponent(`Extras ${extras.banca} ${extras.titular}, ${ro(extras.de)} – ${ro(extras.la)}: ${extras.tranzactii.length} tranzacții, sold final ${lei(extras.sold_final)} ${extras.valuta}, verificat la ban cu totalurile din extras.${corectate ? ` ${corectate} tranzacții urcate mai demult cu descrierea greșită au fost îndreptate.` : ""}${dubluriScoase ? ` ${dubluriScoase} dubluri scoase.` : ""}`)}` : "";
    // Urcat din Financiar → Extrase: omul se întoarce acolo, pe luna extrasului.
    if (String((ctx.body || {}).inapoi || "") === "extrase") {
      const lunaExtras = String((extras ? extras.la : ultimaZi) || "").slice(0, 7);
      return { spre: `/financiar/extrase?${lunaExtras ? "luna=" + lunaExtras + "&" : ""}importate=${importate}&sarite=${sarite}${driveNota}${despre}`, importate, sarite, propuse, driveNota, extras, corectate, dubluriScoase };
    }
    return { spre: `/banca?importate=${importate}&propuse=${propuse}&sarite=${sarite}${driveNota}${despre}`, importate, sarite, propuse, driveNota, extras, corectate, dubluriScoase };
  }

  // ---- Confirmare / respingere --------------------------------------------
  async function confirmaTranzactia(t, userNume) {
    if (!t || t.status !== "potrivita" || !t.factura_id) return false;
    await db
      .prepare("INSERT INTO plati (factura_id, suma, data, metoda, observatii) VALUES (?, ?, ?, 'banca', ?)")
      .run(t.factura_id, Math.abs(t.suma), t.data, `Reconciliere extras bancar (${t.fisier || "import"}) — confirmată de ${userNume}`);
    await db.prepare("UPDATE tranzactii_banca SET status = 'confirmata' WHERE id = ?").run(t.id);
    // actualizăm statusul facturii
    const f = await db
      .prepare(
        `SELECT COALESCE(l.total,0) AS total, COALESCE(pl.platit,0) AS platit FROM (SELECT * FROM facturi WHERE activ = 1) f
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id WHERE f.id = ?`
      )
      .get(t.factura_id);
    if (f) {
      const status = Number(f.platit) >= Number(f.total) - 0.01 ? "platita" : "platita_partial";
      await db.prepare("UPDATE facturi SET status = ? WHERE id = ? AND status NOT IN ('anulata','ciorna') AND inchis_istoric IS NULL").run(status, t.factura_id);
    }
    // Tranzacția confirmată pe o factură își face și nota de bancă, dacă se știu sigur conturile (lib/banca-note.js).
    await BN.dacaESigura(Object.assign({}, t, { status: "confirmata" }), null, { nume: userNume }).catch((e) => console.error("[banca] nota:", e.message));
    return true;
  }

  // ---- Potrivire din nou, notele sigure, nota scrisă de om ------------------
  router.post("/banca/potriveste-din-nou", async (ctx) => {
    const facturi = await facturiDeschise();
    const libere = await db.prepare("SELECT * FROM tranzactii_banca WHERE status = 'nepotrivita' ORDER BY data, id").all();
    let potrivite = 0;
    const hartaInvatate = await BIV.incarca();
    for (const t of libere) {
      t.partener_invatat = BIV.partenerPentru(t, hartaInvatate, t.firma_id);
      const { precise } = candidatiPentru(t, facturi);
      if (precise.length !== 1) continue;
      await db.prepare("UPDATE tranzactii_banca SET factura_id = ?, status = 'potrivita', potrivire_motiv = ? WHERE id = ?").run(precise[0].f.id, precise[0].motiv, t.id);
      const poz = facturi.indexOf(precise[0].f);
      if (poz !== -1) facturi.splice(poz, 1);
      potrivite++;
    }
    redirect(ctx.res, `/banca?potrivite=${potrivite}`);
  });

  router.post("/banca/cont-conta", async (ctx) => {
    const r = await BN.tineMinte(ctx.body.iban, ctx.body.simbol, ctx.user);
    redirect(ctx.res, r.ok ? "/banca" : `/banca?eroare=${encodeURIComponent(r.eroare)}`);
  });

  router.post("/banca/note-sigure", async (ctx) => {
    const r = await BN.genereazaSigure(ctx.user);
    redirect(ctx.res, `/banca?note=${r.facute}&ramase=${r.ramase}`);
  });

  router.get("/banca/:id/nota", async (ctx) => {
    const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(ctx.params.id);
    if (!t) return redirect(ctx.res, "/banca");
    const nota = await db.prepare("SELECT * FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ?").get(t.id).catch(() => null);
    const C = await BN.context();
    const p = BN.propune(t, C, await BN.facturaTranzactiei(t));
    const v = nota ? { debit: nota.cont_debit, credit: nota.cont_credit, explicatie: nota.explicatie } : p;
    // Întâi conturile de bancă ale firmei, apoi conturile fără partener, apoi analiticele de clienți și furnizori.
    const firmaT = C.firme.get(Number(t.firma_id || C.implicita));
    const cifT = firmaT ? String(firmaT.cui || "").replace(/\D/g, "") : "";
    const conta = BN.conturiBanca(C, t.firma_id)
      .concat(await db.prepare("SELECT DISTINCT simbol, denumire FROM conta_conturi WHERE partener_cif IS NULL AND firma_cif = ? AND simbol NOT LIKE '512%' ORDER BY simbol LIMIT 3000").all(cifT).catch(() => []))
      .concat(await db.prepare("SELECT DISTINCT simbol, denumire FROM conta_conturi WHERE partener_cif IS NOT NULL AND firma_cif = ? AND (simbol LIKE '401.%' OR simbol LIKE '4111.%') ORDER BY simbol LIMIT 6000").all(cifT).catch(() => []));
    const plan = await db.prepare("SELECT simbol, denumire FROM plan_conturi WHERE COALESCE(activ, 1) = 1 ORDER BY simbol").all().catch(() => []);
    const vazute = new Set(conta.map((c) => c.simbol));
    const lista = conta.concat(plan.filter((c) => !vazute.has(c.simbol)));
    const q = ctx.query || {};
    const body = `
      ${subnavFinanciar("/banca", ctx.user)}
      ${q.eroare ? `<p class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</p>` : ""}
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Data</div>${esc(String(t.data).slice(0, 10))}</div>
          <div><div class="k">Suma</div><strong style="color:${t.suma >= 0 ? "var(--success)" : "var(--danger)"}">${money(t.suma)}</strong></div>
          <div><div class="k">Fel</div>${t.suma >= 0 ? "Încasare" : "Plată"}${t.tip ? " · " + esc(t.tip) : ""}</div>
          <div><div class="k">Partener în extras</div>${esc(t.partener_nume || "—")}${t.partener_cui ? " · CUI " + esc(t.partener_cui) : ""}</div>
        </div>
        <p style="margin-top:10px;white-space:pre-wrap;font-size:13px">${esc(t.descriere || "")}</p>
      </div>
      <datalist id="conturi-banca">${lista.map((c) => `<option value="${esc(c.simbol)}">${esc(c.denumire)}</option>`).join("")}</datalist>
      <form class="form" method="post" action="/banca/${t.id}/nota" style="max-width:720px" data-form-nota-banca>
        <p style="font-size:13px;color:var(--text-muted)">${nota ? "Nota există deja; o poți corecta." : "Conturile de mai jos sunt propunerea ERP-ului; schimbă-le dacă e cazul."} ${t.suma >= 0 ? "La o încasare, banca e pe debit." : "La o plată, banca e pe credit."} Scrie numărul contului sau o parte din numele lui (ex. „aectra”, „comision”, „BRD”): dedesubt apar conturile care se potrivesc și explicația celui ales.</p>
        <label class="field"><span>Cont debit</span><input name="cont_debit" value="${esc(v.debit || "")}" list="conturi-banca" required autofocus></label>
        <label class="field"><span>Cont credit</span><input name="cont_credit" value="${esc(v.credit || "")}" list="conturi-banca" required></label>
        <label class="field"><span>Explicație</span><input name="explicatie" value="${esc(v.explicatie || "")}" maxlength="300"></label>
        <div><button class="btn" type="submit">✓ Validează nota</button> <a class="btn secondary" href="/banca">Renunță</a>${t.status === "nepotrivita" ? ` <a class="btn secondary" href="/banca/${t.id}">Leagă de o factură</a>` : ""}</div>
      </form>
      ${require("../lib/nume-conturi").scriptAjutor()}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Nota contabilă a tranzacției", active: "/banca", body }));
  });

  router.post("/banca/:id/nota", async (ctx) => {
    const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(ctx.params.id);
    if (!t) return redirect(ctx.res, "/banca");
    const C = await BN.context();
    const p = BN.propune(t, C, await BN.facturaTranzactiei(t));
    const r = await BN.scrie(t, { debit: ctx.body.cont_debit, credit: ctx.body.cont_credit, explicatie: ctx.body.explicatie, operatiune: p.operatiune, partener_id: p.partener_id, firma_id: p.firma_id, deOm: true }, ctx.user);
    if (!r.ok) return redirect(ctx.res, `/banca/${t.id}/nota?eroare=${encodeURIComponent(r.eroare)}`);
    redirect(ctx.res, "/banca?note=1");
  });

  router.post("/banca/:id/confirma", async (ctx) => {
    const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(ctx.params.id);
    await confirmaTranzactia(t, ctx.user ? ctx.user.nume : "utilizator");
    redirect(ctx.res, "/banca");
  });

  router.post("/banca/confirma-toate", async (ctx) => {
    const propuse = await db.prepare("SELECT * FROM tranzactii_banca WHERE status = 'potrivita'").all();
    for (const t of propuse) await confirmaTranzactia(t, ctx.user ? ctx.user.nume : "utilizator");
    redirect(ctx.res, "/banca");
  });

  router.post("/banca/:id/desparte", async (ctx) => {
    await db.prepare("UPDATE tranzactii_banca SET status = 'nepotrivita', factura_id = NULL, potrivire_motiv = 'respinsă manual' WHERE id = ?").run(ctx.params.id);
    redirect(ctx.res, "/banca");
  });

  router.post("/banca/:id/ignora", async (ctx) => {
    await db.prepare("UPDATE tranzactii_banca SET status = 'ignorata' WHERE id = ?").run(ctx.params.id);
    redirect(ctx.res, "/banca");
  });

  // ---- Legare manuală ------------------------------------------------------
  router.get("/banca/:id", async (ctx) => {
    const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(ctx.params.id);
    if (!t) return redirect(ctx.res, "/banca");
    const facturi = await facturiDeschise();
    t.partener_invatat = BIV.partenerPentru(t, await BIV.incarca(), t.firma_id);
    const { precise, aproximative } = candidatiPentru(t, facturi);
    const candidati = [...precise, ...aproximative].slice(0, 20);
    const directie = t.suma >= 0 ? "vanzare" : "achizitie";
    const toate = facturi.filter((f) => f.directie === directie).sort((a, b) => Math.abs(a.rest - Math.abs(t.suma)) - Math.abs(b.rest - Math.abs(t.suma))).slice(0, 30);

    const rand = (c, motiv) => `<tr>
      <td><a href="/facturi/${c.id}">${esc(c.document_extern || `${c.serie}-${c.numar}`)}</a></td>
      <td>${esc(c.partener_nume)}</td>
      <td>${esc((c.data_emiterii || "").slice(0, 10))}</td>
      <td>${money(c.rest)}</td>
      <td style="font-size:12px;color:var(--text-muted)">${esc(motiv || "")}</td>
      <td><form method="post" action="/banca/${t.id}/leaga" class="inline-form">
        <input type="hidden" name="factura_id" value="${c.id}">
        <button class="btn small" type="submit">Leagă & confirmă</button>
      </form></td>
    </tr>`;

    const body = `
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Data</div>${esc(t.data)}</div>
          <div><div class="k">Suma</div><strong style="color:${t.suma >= 0 ? "var(--success)" : "var(--danger)"}">${money(t.suma)}</strong></div>
          <div><div class="k">Tip</div>${t.suma >= 0 ? "Încasare (caut facturi emise)" : "Plată (caut facturi de furnizor)"}</div>
        </div>
        <p style="margin-top:10px;white-space:pre-wrap;font-size:13px">${esc(t.descriere || "")}</p>
      </div>

      ${candidati.length ? `<h2>Candidați detectați</h2><table class="table"><tr><th>Document</th><th>Partener</th><th>Data</th><th>Rest</th><th>Motiv</th><th></th></tr>${candidati.map((c) => rand(c.f, c.motiv)).join("")}</table>` : ""}

      <h2>Toate facturile deschise (${directie === "vanzare" ? "emise" : "de furnizor"}), cele mai apropiate ca sumă</h2>
      <table class="table"><tr><th>Document</th><th>Partener</th><th>Data</th><th>Rest</th><th></th><th></th></tr>${toate.map((c) => rand(c, "")).join("")}</table>
      <p><a class="btn secondary" href="/banca">← Înapoi la extras</a></p>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Leagă tranzacția de o factură", active: "/banca", body }));
  });

  router.post("/banca/:id/leaga", async (ctx) => {
    const facturaId = parseInt(ctx.body.factura_id, 10);
    if (facturaId) {
      await db
        .prepare("UPDATE tranzactii_banca SET factura_id = ?, status = 'potrivita', potrivire_motiv = 'legată manual' WHERE id = ?")
        .run(facturaId, ctx.params.id);
      const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(ctx.params.id);
      await confirmaTranzactia(t, ctx.user ? ctx.user.nume : "utilizator");
      // Legătura făcută de mână se ține minte: același plătitor / beneficiar = același partener (lib/banca-invatate.js).
      const fl = await db.prepare("SELECT partener_id FROM facturi WHERE id = ?").get(facturaId).catch(() => null);
      if (t && fl) await require("../lib/banca-invatate").invataPartener(t, fl.partener_id, ctx.user);
    }
    redirect(ctx.res, "/banca");
  });
}

module.exports = { register };
