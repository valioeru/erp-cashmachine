"use strict";
// Financiar → Note contabile (lib/note-contabile.js). Notele propuse de ERP
// pentru operațiunile din depozit și producție, pe planul de conturi românesc;
// le pot modifica și valida adminii și oamenii de la financiar.
const db = require("../lib/db");
const { esc, money, layout, table, subnavFinanciar } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const NC = require("../lib/note-contabile");
const FF = require("../lib/filtru-financiar");

const poate = (u) => !!(u && ["admin", "financiar"].includes(u.rol));
const dataRo = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || "")) ? String(s).slice(0, 10).split("-").reverse().join(".") : "");
const STARI = { propusa: '<span class="badge gri">propusă</span>', modificata: '<span class="badge galben">modificată</span>', validata: '<span class="badge albastru">validată</span>' };
// Culorile stării (Vali, 15.12.2026): „de verificat" roșu deschis, propusă ca până acum, validată albastru deschis,
// scrisă în SmartBill Conta verde. „De verificat" = nota nu poate pleca așa: n-are valoare ori are un cont de lămurit (473).
const deLamurit = (d, c) => /^473(\.|$)/.test(String(d || "")) || /^473(\.|$)/.test(String(c || "")) || !String(d || "").trim() || !String(c || "").trim();
const DE_VERIFICAT = '<span class="badge rosu" data-stare-nota="de-verificat">de verificat</span>';
const LA_RAND = '<span class="badge galben" data-stare-nota="la-rand" title="Așteaptă să fie scrisă în SmartBill Conta; devine «scrisă» doar după ce chiar e scrisă.">la rând pentru Conta</span>';
const nescrisa = (x) => `<div style="font-size:11px;color:#b3261e" data-nescrisa>nescrisă în Conta${x.mesaj ? ": " + esc(x.mesaj) : ""}</div>`;
const SUMA_MARE = '<span class="badge rosu" data-stare-nota="de-verificat" data-suma-mare title="Peste 300.000 lei: se verifică de om înainte să plece în Conta.">de verificat — sumă mare</span>';
const FARA_PRET = '<span class="badge rosu" data-stare-nota="de-verificat" data-fara-pret title="Recepția din producție are un rând fără preț: valoarea notei nu e de crezut și nu pleacă în Conta.">de verificat — recepție fără preț</span>';
// Recepțiile din producție fără preț, puse aici de pagină la fiecare cerere (NC.receptiiFaraPret).
let faraPretAcum = new Set();
function stareaNotei(n, scrise, lucru) {
  if (!scrise.has(Number(n.id)) && NC.eFaraPret(n, faraPretAcum)) return FARA_PRET;
  if (Math.abs(Number(n.suma)) > NC.PRAG_MARE && !n.mare_verificata_de && !scrise.has(Number(n.id)) && !deLamurit(n.cont_debit, n.cont_credit)) return SUMA_MARE;
  const l = lucru && lucru.get(Number(n.id));
  if (l && l.stare === "la_rand") return LA_RAND;
  if (l && l.stare === "eroare" && !scrise.has(Number(n.id))) return stareaNotei(n, scrise, null) + nescrisa(l);
  if (scrise.has(Number(n.id))) return `<span class="badge verde" data-stare-nota="scrisa" title="Documentul din Conta: ${esc(scrise.get(Number(n.id)) || "")}">scrisă în Conta</span>`;
  if (!(Math.abs(Number(n.suma)) >= 0.005) || deLamurit(n.cont_debit, n.cont_credit)) return DE_VERIFICAT;
  return STARI[n.stare] || esc(n.stare);
}
function stareaGrupei(g, scrise, lucru) {
  const toateScrise = (g.ids || []).length > 0 && g.ids.every((id) => scrise.has(id));
  if (!toateScrise && ["produse_finite", "inchidere_in_curs"].includes(g.operatiune) && (g.receptii || []).some((id) => faraPretAcum.has(id))) return FARA_PRET;
  if (Math.abs(g.suma) > NC.PRAG_MARE && !g.mareVerificata && !toateScrise && !deLamurit(g.cont_debit, g.cont_credit)) return SUMA_MARE;
  const inLucru = lucru ? (g.ids || []).map((id) => lucru.get(id)).filter(Boolean) : [];
  if (inLucru.some((x) => x.stare === "la_rand")) return LA_RAND;
  if (inLucru.some((x) => x.stare === "eroare") && !(g.ids || []).every((id) => scrise.has(id))) return stareaGrupei(g, scrise, null) + nescrisa(inLucru.find((x) => x.stare === "eroare"));
  const cate = (g.ids || []).filter((id) => scrise.has(id)).length;
  if (cate && cate === g.note) return '<span class="badge verde" data-stare-nota="scrisa">scrise în Conta</span>';
  if (!(Math.abs(g.suma) >= 0.005) || deLamurit(g.cont_debit, g.cont_credit)) return DE_VERIFICAT;
  if (cate) return `<span class="badge verde" data-stare-nota="scrisa-parte">${cate} din ${g.note} scrise în Conta</span>`;
  if (g.validate === g.note) return '<span class="badge albastru">validate</span>';
  if (g.validate || g.modificate) return `<span class="badge galben">${g.validate} validate${g.modificate ? ", " + g.modificate + " modificate" : ""} din ${g.note}</span>`;
  return '<span class="badge gri">propuse</span>';
}
// Ordinea listei (Vali, 15.12.2026): sus ce e de modificat (roșu, „de verificat"), apoi propusele, apoi validatele,
// apoi cele la rând pentru Conta și la urmă cele scrise în Conta; în fiecare treaptă pe categorii (felul operațiunii,
// în ordinea din NC.OPERATIUNI), iar în categorie zilele descrescător, cea mai recentă notă prima.
function treapta(html) {
  if (html.includes('data-stare-nota="de-verificat"')) return 0;
  if (html.includes('data-stare-nota="scrisa"')) return 4;
  if (html.includes('data-stare-nota="la-rand"')) return 3;
  if (html.includes('class="badge albastru"')) return 2;
  return 1;
}
function inOrdine(randuri, stareHtml, ziua) {
  const categorii = Object.keys(NC.OPERATIUNI);
  const loc = (op) => { const i = categorii.indexOf(op); return i < 0 ? categorii.length : i; };
  return randuri
    .map((r, i) => ({ r, i, rosu: treapta(stareHtml(r)), cat: loc(r.operatiune), zi: String(ziua(r) || "") }))
    .sort((a, b) => a.rosu - b.rosu || a.cat - b.cat || (a.zi < b.zi ? 1 : a.zi > b.zi ? -1 : 0) || a.i - b.i)
    .map((x) => x.r);
}
const BAZA = "/financiar/note-contabile";
const CT = require("../lib/conta-trimitere");

async function conturiCunoscute(firmaId) {
  // Întâi conturile din SmartBill Conta ALE FIRMEI NOTEI (fiecare firmă are planul ei: același simbol e alt partener
  // în altă firmă), cu analiticele de clienți, furnizori și bănci, apoi planul general.
  const firma = Number(firmaId) ? await db.prepare("SELECT cui FROM firme WHERE id = ?").get(Number(firmaId)).catch(() => null) : null;
  const cif = firma ? String(firma.cui || "").replace(/\D/g, "") : "";
  const conta = cif
    ? await db.prepare("SELECT simbol, denumire FROM conta_conturi WHERE firma_cif = ? ORDER BY simbol LIMIT 9000").all(cif).catch(() => [])
    : await db.prepare("SELECT DISTINCT simbol, denumire FROM conta_conturi WHERE partener_cif IS NULL AND simbol NOT LIKE '%.%' ORDER BY simbol LIMIT 1500").all().catch(() => []);
  const plan = await db.prepare("SELECT simbol, denumire FROM plan_conturi WHERE COALESCE(activ, 1) = 1 ORDER BY simbol").all().catch(() => []);
  const vazute = new Set(conta.map((c) => c.simbol));
  const r = conta.concat(plan.filter((c) => !vazute.has(c.simbol)));
  return `<datalist id="conturi-plan">${r.map((c) => `<option value="${esc(c.simbol)}">${esc(c.denumire)}</option>`).join("")}</datalist>`;
}

function register(router) {
  router.get("/financiar/note-contabile", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const q = ctx.query || {};
    // Planul de conturi din SmartBill Conta (analiticele furnizorilor) se reîmprospătează cel mult o dată pe zi.
    const SC = require("../lib/smartbill-conta");
    await SC.aducePlanurile(24).catch((e) => console.error("[note-contabile] planul din Conta:", e.message));
    // Modelul de conturi (ce folosește contabilitatea în lunile trecute) se învață o dată, în fundal; durează câteva minute.
    let invatare = await SC.stareInvatare().catch(() => ({ potriviri: 0 }));
    if (!invatare.potriviri && !invatare.ruleaza && (await SC.stare().catch(() => ({}))).conectat) { SC.invataInFundal(3); invatare = await SC.stareInvatare().catch(() => invatare); }
    // Propunerile se aduc la zi la fiecare deschidere; ce a modificat omul rămâne neatins.
    await require("../lib/pret-completare").dacaETimpul(6);
    // Recepțiile din producție rămase fără preț pe rând își iau costul real sau pe cel din rețetă.
    await require("../lib/receptie-cost-productie").dacaETimpul(30).catch((e) => console.error("[note-contabile] costul recepțiilor din producție:", e.message));
    const gen = await NC.genereaza().catch((e) => { console.error("[note-contabile] generarea:", e.message); return { eroare: e.message }; });
    // Analiticul partenerului pe orice notă rămasă pe 4111 / 401 / 408 goale (lib/conta-parteneri.js).
    await require("../lib/conta-parteneri").completeazaAnalitice().catch((e) => console.error("[note-contabile] analiticele:", e.message));
    // Facturile sosite cu alt preț decât recepția lor (lib/pret-intrare.js); notele tocmai au legat recepțiile de facturi.
    await require("../lib/pret-intrare").dacaETimpul(20).catch((e) => console.error("[note-contabile] prețul de intrare:", e.message));
    const f = await FF.citeste(q, null, { implicit: "luna", faraCumulat: true });
    const operatiune = NC.OPERATIUNI[q.operatiune] ? String(q.operatiune) : "";
    const stare = STARI[q.stare] ? String(q.stare) : "";
    const AFISATE = 3000;
    // Din oficiu notele se văd STRÂNSE PE PRODUS (Vali, 14.12.2026); „pe paleți" arată fiecare mișcare.
    const pePaleti = String(q.vedere || "") === "paleti";
    const scrise = await CT.noteScrise().catch(() => new Map());
    const lucru = await CT.noteInLucru().catch(() => new Map());
    faraPretAcum = await NC.receptiiFaraPret();
    const NCT = await require("../lib/nume-conturi").incarca();
    const note = inOrdine(pePaleti ? await NC.lista({ firma: f.firma, de: f.de, la: f.la, operatiune, stare, limita: AFISATE }) : [], (n) => stareaNotei(n, scrise, lucru), (n) => n.data);
    faraPretAcum = await NC.receptiiFaraPret();
    const mariVazute = new Set((await db.prepare("SELECT id FROM note_contabile WHERE mare_verificata_de IS NOT NULL").all().catch(() => [])).map((x) => Number(x.id)));
    const stranse = inOrdine((pePaleti ? [] : await NC.peProdus({ firma: f.firma, de: f.de, la: f.la, operatiune, stare })).map((g) => Object.assign(g, { mareVerificata: (g.ids || []).length > 0 && g.ids.every((id) => mariVazute.has(id)) })), (g) => stareaGrupei(g, scrise, lucru), (g) => g.la);
    // Butoanele rândului: „Validează" la ce e propus și în regulă, „Trimite în Conta" la ce e validat și nescris.
    const butoane = (id, ids, html, toateValidate) => {
      const t = treapta(html);
      const forma = (cale, eticheta, atribut) => `<form method="post" action="${BAZA}/${id}/${cale}" class="inline-form"><input type="hidden" name="inapoi" value="${esc(coada + (pePaleti ? "&vedere=paleti" : ""))}">${ids ? `<input type="hidden" name="ids" value="${ids.join(",")}">` : ""}<button class="btn small" type="submit" ${atribut}>${eticheta}</button></form>`;
      if (html.includes("data-suma-mare")) return forma("valideaza", "Am verificat, validează", `data-valideaza-mare="${id}" name="mare" value="1"`);
      if (t === 1) return forma("valideaza", "Validează", `data-valideaza-rand="${id}"`);
      if (t === 2 && toateValidate) return forma("trimite", "Trimite în Conta", `data-trimite-rand="${id}"`);
      return "";
    };
    const rez = await NC.rezumat({ firma: f.firma, de: f.de, la: f.la, operatiune, stare });
    const total = rez.suma;
    const centr = rez.centralizator;
    const faraValoare = rez.fara;
    const reguli = await NC.reguli();
    const sterse = await NC.reguliSterse();
    const conturiFacturi = await NC.conturiFacturi();

    const coada = `${FF.coada(f)}${operatiune ? "&operatiune=" + operatiune : ""}${stare ? "&stare=" + stare : ""}`;
    const blocConta = await blocTrimitereConta(ctx, f, coada);
    // Partenerii cu note, dar fără analitic în Conta: se adaugă acolo ca parteneri, iar Conta le face conturile.
    const faraAn = await require("../lib/conta-parteneri").faraAnalitic(f.firma || (await NC.firmaImplicita())).catch(() => []);
    const blocAnalitice = faraAn.length
      ? `<details class="detail-box" data-fara-analitic style="max-width:980px;margin:6px 0 12px;border-left:4px solid var(--warn)">
           <summary style="cursor:pointer;font-weight:600">${faraAn.length} ${faraAn.length === 1 ? "partener n-are" : "parteneri n-au"} încă analitic în SmartBill Conta</summary>
           <p class="mic" style="margin:8px 0">Notele lor stau pe 4111 / 401 fără analitic. Se adaugă în Conta ca parteneri (Nomenclatoare → Parteneri), iar Conta le face singură conturile 4111, 401, 408 cu următorul cod și numele lor; apoi notele de aici își iau analiticul. Îi adaugă agentul care scrie în Conta din oră în oră.</p>
           ${table(["Partener", "CUI", "Conturi", "Note", "Sumă"], faraAn.slice(0, 80).map((p) => [`<a href="/parteneri/${p.partener_id}">${esc(p.nume || "")}</a>`, p.cu_cui ? esc(p.cui) : '<span class="badge rosu">fără CUI — de pus pe fișă</span>', esc(p.conturi.join(", ")), p.note, money(p.suma)]))}
         </details>`
      : "";

    const inPlus = `
      <label>Operațiune <select name="operatiune"><option value="">toate</option>${Object.entries(NC.OPERATIUNI).map(([k, t]) => `<option value="${k}"${operatiune === k ? " selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      <label>Stare <select name="stare"><option value="">toate</option>${Object.keys(STARI).map((k) => `<option value="${k}"${stare === k ? " selected" : ""}>${k === "propusa" ? "propuse" : k === "modificata" ? "modificate" : "validate"}</option>`).join("")}</select></label>`;

    const body = `
      ${subnavFinanciar(BAZA, ctx.user)}
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      ${q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}
      ${gen.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">Notele n-au putut fi aduse la zi: ${esc(gen.eroare)}</div>` : ""}
      <div class="detail-box" style="max-width:980px">
        <strong>Note contabile propuse de ERP</strong>, începând cu ${dataRo(NC.START)}: facturile emise și cele de la furnizori (cu TVA), recepțiile, materia dată în producție
        (consum și producție în curs), produsele finite intrate în depozit, consumul intern. Analiticele clienților și furnizorilor și conturile de venit și de cheltuială
        sunt cele folosite în SmartBill Conta; ce nu se poate deduce stă pe 473 „în curs de clarificare”. Orice notă se poate modifica și valida.
        <div style="font-size:12px;color:var(--text-muted);margin-top:4px" data-model-conta>Sunt propuneri: conturile trebuie văzute de contabilă.
          Modelul din SmartBill Conta: ${invatare.ruleaza ? '<span class="badge galben">se învață acum, durează câteva minute — reîncarcă pagina mai târziu</span>' : invatare.potriviri ? `învățat la ${esc(String(invatare.la || "").slice(0, 16))}, ${invatare.potriviri} potriviri de conturi` : '<span class="badge rosu">neînvățat</span>'}
          ${invatare.ultima && invatare.ultima.stare === "eroare" ? ` · ultima încercare a dat eroare: ${esc(invatare.ultima.mesaj)}` : ""}
          <form method="post" action="${BAZA}/invata" class="inline-form"><button class="link-btn" type="submit"${invatare.ruleaza ? " disabled" : ""}>Învață din nou din SmartBill Conta</button></form>
        </div>
      </div>
      ${FF.html(BAZA, f, {}, inPlus)}
      <form method="post" action="${BAZA}/actualizeaza" class="inline-form" style="margin:6px 0 10px">
        <input type="hidden" name="inapoi" value="${esc(coada)}">
        <button class="btn" type="submit" data-actualizeaza-note>⟳ Actualizează tot</button>
        <span style="font-size:12px;color:var(--text-muted)">Aduce din SmartBill Conta planul de conturi la zi, reia învățarea conturilor și reface notele propuse din tot ce e nou în ERP (facturi, recepții, producție, consum). Notele modificate sau validate rămân neatinse.</span>
      </form>
      ${blocConta}
      ${blocAnalitice}
      <div class="cards">
        <div class="card"><div class="label">Note în perioadă · ${esc(f.firmaNume)}</div><div class="value" data-cate-note>${rez.note}</div><div style="font-size:12px">${dataRo(f.de)} – ${dataRo(f.la)}</div></div>
        <div class="card"><div class="label">Valoare totală</div><div class="value">${money(total)}</div></div>
        <div class="card"><div class="label">Fără valoare</div><div class="value"${faraValoare ? ' style="color:#b3261e"' : ""}>${faraValoare}</div><div style="font-size:12px">paleți fără preț de intrare sau cost necalculat</div></div>
        <div class="card"><div class="label">Aduse la zi acum</div><div class="value">${gen.eroare ? "—" : (gen.noi || 0) + (gen.actualizate || 0)}</div><div style="font-size:12px">${gen.eroare ? "" : `${gen.noi || 0} noi, ${gen.actualizate || 0} recalculate, ${gen.neatinse || 0} ținute de om`}</div></div>
      </div>

      <h2 style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap">Notele
        <span style="font-size:13px;font-weight:400" data-vedere>${pePaleti ? `<a href="${BAZA}?${coada}">strânse pe produs</a> · <strong>pe paleți</strong>` : `<strong>strânse pe produs</strong> · <a href="${BAZA}?${coada}&vedere=paleti">pe paleți (fiecare mișcare)</a>`}</span>
        <a class="btn small secondary" href="${BAZA}/export.xlsx?${coada}" data-export-xlsx>Descarcă Excel</a> <a class="btn small secondary" href="${BAZA}/export.csv?${coada}">Descarcă CSV</a> <a class="btn small secondary" href="${BAZA}/noua?${FF.coada(f)}">+ Notă scrisă de mână</a></h2>
      ${
        !pePaleti && stranse.length
          ? `<p style="font-size:13px;color:var(--text-muted);margin:0 0 6px"><span data-ordine-note>Sus e ce e de verificat (roșu), apoi propusele, validatele, cele la rând pentru Conta și la urmă cele scrise în Conta; în fiecare treaptă pe categorii, cu cea mai recentă zi prima. „Trimite în Conta” pune nota la rând: devine „scrisă” doar după ce chiar e scrisă acolo, iar dacă nu se poate scrie, rămâne validată cu motivul sub ea.</span> O linie pe operațiune, produs și pereche de conturi, cu suma tuturor paleților din perioadă. Așa pleacă și în SmartBill Conta. Conturile se schimbă la „pe paleți” sau din regulile de mai jos.</p>` +
            table(
              ["Perioada", "Operațiune", "Produs", "Debit", "Credit", "Note", "Sumă", "Stare", ""],
              stranse.map((g) => [
                g.de === g.la ? dataRo(g.de) : `${dataRo(g.de)} – ${dataRo(g.la)}`,
                esc(NC.OPERATIUNI[g.operatiune] || g.operatiune),
                g.produs ? esc(g.produs) : `<span style="font-size:12.5px">${esc(g.document || "")}${g.explicatie ? " · " + esc(String(g.explicatie).slice(0, 110)) : ""}</span>`,
                NCT.html(g.cont_debit, g.firma_id),
                NCT.html(g.cont_credit, g.firma_id),
                g.note,
                Math.abs(g.suma) >= 0.005 ? money(g.suma) + (g.fara ? `<div style="font-size:11px;color:#b3261e">${g.fara} fără valoare</div>` : "") : '<span class="badge rosu">fără valoare</span>',
                stareaGrupei(g, scrise, lucru),
                (g.note === 1 ? `<a class="btn small secondary" href="${BAZA}/${g.prima}?${coada}">Modifică</a>` : `<a class="btn small secondary" href="${BAZA}/${g.prima}?${coada}&grup=${g.ids.slice(0, 400).join(".")}" data-modifica-grup="${g.prima}" title="Schimbă conturile tuturor celor ${g.note} mișcări ale produsului">Modifică</a> <a class="link-btn" href="${BAZA}?${coada}&vedere=paleti" title="Vezi fiecare mișcare">paleții</a>`) + " " + butoane(g.prima, g.ids, stareaGrupei(g, scrise, lucru), g.validate === g.note),
              ]),
              { filtre: "note-contabile-produs", cauta: true }
            )
          : ""
      }
      ${!pePaleti && !stranse.length ? '<p style="color:var(--text-muted)">Nicio notă în perioada aleasă.</p>' : ""}
      ${pePaleti && rez.note > note.length ? `<p style="font-size:13px;color:var(--text-muted)" data-doar-primele>Se văd cele mai noi ${note.length} din ${rez.note} note; totalurile și centralizatorul le cuprind pe toate. Îngustează filtrul sau descarcă CSV-ul pentru restul.</p>` : ""}
      ${
        note.length
          ? table(
              ["Data", "Document", "Operațiune", "Explicație", "Debit", "Credit", "Sumă", "Firma", "Stare", ""],
              note.map((n) => [
                dataRo(n.data),
                esc(n.document || "—") + (n.factura_id ? `<div style="font-size:11.5px" data-factura-asociata><a href="/facturi/${n.factura_id}">factura ${esc(n.factura_asociata || "#" + n.factura_id)}</a></div>` : ""),
                esc(NC.OPERATIUNI[n.operatiune] || n.operatiune),
                `<span style="font-size:12.5px">${esc(n.explicatie || "")}</span>`,
                NCT.html(n.cont_debit, n.firma_id),
                NCT.html(n.cont_credit, n.firma_id),
                Math.abs(Number(n.suma)) >= 0.005 ? (Number(n.suma) < 0 ? `<span style="color:#b3261e">${money(n.suma)}</span>` : money(n.suma)) : '<span class="badge rosu">fără valoare</span>',
                esc(n.firma || "—"),
                stareaNotei(n, scrise, lucru) + (n.modificat_de ? `<div style="font-size:11px;color:var(--text-muted)">${esc(n.modificat_de)}, ${esc(String(n.modificat_la || "").slice(0, 16))}</div>` : ""),
                `<a class="btn small secondary" href="${BAZA}/${n.id}?${coada}" data-modifica-nota="${n.id}">Modifică</a> ` + butoane(n.id, null, stareaNotei(n, scrise, lucru), n.stare === "validata"),
              ]),
              { filtre: "note-contabile", cauta: true }
            )
          : ""
      }

      <h2 id="centralizator" data-centralizator-dupa-note style="margin-top:22px">Centralizator pe conturi</h2>
      ${centr.length ? table(["Debit", "Credit", "Note", "Sumă"], centr.map((c) => [NCT.html(c.debit, f.firma), NCT.html(c.credit, f.firma), c.note, money(c.suma)])) : '<p style="color:var(--text-muted)">Nicio notă în perioada aleasă.</p>'}

      <details style="margin-top:22px" data-reguli-note${q.reguli ? " open" : ""}>
        <summary style="cursor:pointer;font-weight:600;font-size:16px">Regulile de conturi (pe tip de operațiune și fel de marfă)</summary>
        <p class="explic" style="font-size:13px">De aici își iau conturile notele propuse. Schimbi o regulă o dată și toate notele încă nemodificate de om o urmează. Poți scrie și analitic (ex. 401.00012).</p>
        ${await conturiCunoscute()}
        ${table(
          ["Operațiune", "Fel de marfă", "Debit", "Credit", ""],
          reguli.map((r) => [
            esc(NC.OPERATIUNI[r.operatiune] || r.operatiune),
            esc(NC.FELURI[r.fel] || r.fel),
            `<input form="regula-${esc(r.cheie)}" name="cont_debit" value="${esc(r.debit)}" list="conturi-plan" style="width:120px" required>`,
            `<input form="regula-${esc(r.cheie)}" name="cont_credit" value="${esc(r.credit)}" list="conturi-plan" style="width:120px" required>`,
            `<form id="regula-${esc(r.cheie)}" method="post" action="${BAZA}/reguli" class="inline-form"><input type="hidden" name="cheie" value="${esc(r.cheie)}"><button class="btn small secondary" type="submit">Salvează</button></form>
             <form method="post" action="${BAZA}/reguli/scoate" class="inline-form" onsubmit="return confirm('Ștergi regula „${esc(NC.OPERATIUNI[r.operatiune] || r.operatiune)} / ${esc(NC.FELURI[r.fel] || r.fel)}”? Operațiunea nu va mai face note pe felul ăsta de marfă; notele ei propuse dispar. O poți pune înapoi.')"><input type="hidden" name="cheie" value="${esc(r.cheie)}"><button class="btn small secondary" type="submit" data-sterge-regula="${esc(r.cheie)}" style="color:var(--danger)">Șterge</button></form>${r.adaugata ? ' <span class="badge albastru">adăugată' + (r.de ? " de " + esc(r.de) : "") + "</span>" : ""}${r.schimbat ? ` <span class="badge galben" title="din oficiu: ${esc(r.implicit.join(" = "))}">schimbată${r.de ? " de " + esc(r.de) : ""}</span>` : ""}`,
          ])
        )}
        <form method="post" action="${BAZA}/reguli/adauga" class="detail-box" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end" data-adauga-regula>
          <strong style="width:100%">+ Regulă nouă</strong>
          <label>Operațiune <select name="operatiune" required>${NC.OPERATIUNI_CU_REGULI.map((o) => `<option value="${o}">${esc(NC.OPERATIUNI[o] || o)}</option>`).join("")}</select></label>
          <label>Fel de marfă <select name="fel" required>${Object.entries(NC.FELURI).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join("")}</select></label>
          <label>Debit <input name="cont_debit" list="conturi-plan" style="width:120px" required></label>
          <label>Credit <input name="cont_credit" list="conturi-plan" style="width:120px" required></label>
          <button class="btn small" type="submit">Adaugă regula</button>
          <span style="font-size:12px;color:var(--text-muted);width:100%">O regulă e o pereche operațiune + fel de marfă. Dacă perechea nu e în tabel (a fost ștearsă sau n-a existat), o adaugi de aici, cu conturile ei.</span>
        </form>
        <h3 style="margin:18px 0 4px;font-size:15px" id="conturi-facturi">Conturile facturilor</h3>
        <p class="explic" style="font-size:13px">Conturile de venit și de TVA de pe notele facturilor. Un cont schimbat aici trece înaintea celui învățat din SmartBill Conta și se pune pe toate notele încă propuse;
          notele validate, modificate sau scrise în Conta rămân cum sunt. Clientul (4111), furnizorul (401) și facturile nesosite (408) își iau singure analiticul din Conta.</p>
        ${table(
          ["Unde se folosește", "Cont", "Din oficiu", ""],
          conturiFacturi.map((c) => [
            esc(c.text),
            `<input form="cont-factura-${esc(c.cheie)}" name="cont" value="${esc(c.cont)}" list="conturi-plan" style="width:120px" required data-cont-factura="${esc(c.cheie)}">`,
            esc(c.implicit) + (c.schimbat ? ` <span style="font-size:12px;color:var(--text-muted)">— schimbat de ${esc(c.de || "?")}${c.la ? ", " + esc(dataRo(c.la)) : ""}</span>` : ""),
            `<form id="cont-factura-${esc(c.cheie)}" method="post" action="${BAZA}/conturi-facturi" class="inline-form"><input type="hidden" name="cheie" value="${esc(c.cheie)}"><button class="btn small secondary" type="submit">Salvează</button></form>`,
          ])
        )}
        ${
          sterse.length
            ? `<div style="margin-top:10px;font-size:13px" data-reguli-sterse><strong>Reguli șterse</strong> (nu mai fac note):
                 ${sterse.map((r) => `<form method="post" action="${BAZA}/reguli/repune" class="inline-form" style="margin:2px 8px 2px 0"><input type="hidden" name="cheie" value="${esc(r.cheie)}">${esc(NC.OPERATIUNI[r.operatiune] || r.operatiune)} / ${esc(NC.FELURI[r.fel] || r.fel)} (${esc(r.implicit.join(" = "))})${r.de ? `, ștearsă de ${esc(r.de)}` : ""} <button class="link-btn" type="submit">pune înapoi</button></form>`).join("")}
               </div>`
            : ""
        }
      </details>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Note contabile", active: "/financiar", body }));
  });

  // ---- Trimiterea în SmartBill Conta (lib/conta-trimitere.js) -----------------------------
  const lunaRo = (l) => String(l || "").split("-").reverse().join(".");
  const json = (ctx, cod, obiect) => send(ctx.res, cod, JSON.stringify(obiect), { "Content-Type": "application/json; charset=utf-8" });
  async function blocTrimitereConta(ctx, f, coada) {
    try {
      const q = ctx.query || {};
      const luni = CT.luni();
      // Din oficiu: luna filtrului, dacă filtrul e pe o singură lună; altfel luna curentă.
      const dinFiltru = String(f.de || "").slice(0, 7) === String(f.la || "").slice(0, 7) ? String(f.de).slice(0, 7) : "";
      if (/^\d{4}-\d{2}$/.test(dinFiltru) && dinFiltru >= CT.LUNA_START && !luni.includes(dinFiltru)) luni.unshift(dinFiltru);
      const luna = luni.includes(String(q.conta_luna || "")) ? String(q.conta_luna) : luni.includes(dinFiltru) ? dinFiltru : luni[0];
      const firma = f.firma || (await NC.firmaImplicita());
      const numeFirma = (f.firme.find((x) => Number(x.id) === Number(firma)) || {}).nume || "";
      const p = await CT.deTrimis({ firma, luna });
      const fost = await CT.aFostTrimis(firma, luna);
      const lot = await CT.ultimulLot(firma, luna);
      const st = await CT.lunaInConta(firma, luna);
      const inLucru = lot && ["in_asteptare", "ruleaza"].includes(lot.stare);
      const s = p.sarite || {};
      const blocataErp = st && Number(st.blocata) === 1;
      const formaLuna = (redeschide, text, clasa, intrebare) => `<form method="post" action="${BAZA}/conta/inchide-luna" class="inline-form" style="margin:6px 0" data-inchide-luna onsubmit="return confirm('${intrebare}')">
          <input type="hidden" name="firma" value="${firma}"><input type="hidden" name="luna" value="${luna}"><input type="hidden" name="inapoi" value="${esc(coada)}">${redeschide ? '<input type="hidden" name="redeschide" value="1">' : ""}
          <button class="btn small ${clasa}" type="submit">${text}</button></form>`;
      const blocInchidere = blocataErp
        ? `<div data-luna-blocata style="margin:8px 0;padding:8px 10px;border-left:4px solid var(--danger);background:var(--bg-subtle,#f6f7f9)"><strong>Luna ${lunaRo(luna)} e ÎNCHISĂ din ERP</strong> de ${esc(st.blocata_de || "?")}, la ${esc(String(st.blocata_la || "").slice(0, 16))}. Notele ei nu se mai modifică, nu se mai validează și nu mai pleacă nimic în SmartBill Conta. O redeschide doar proprietarul, din contul lui.
             ${CT.eProprietar(ctx.user) ? formaLuna(true, "Redeschide luna " + lunaRo(luna), "secondary", "Redeschizi luna? Notele ei se vor putea modifica și trimite din nou în Conta.") : ""}</div>`
        : `<div data-luna-de-inchis style="margin:8px 0">${formaLuna(false, "Închide luna " + lunaRo(luna) + " în Conta", "secondary", "Închizi luna " + lunaRo(luna) + " pe " + numeFirma.replace(/'/g, "") + "? După închidere notele ei nu se mai modifică și nu mai pleacă nimic în Conta; o redeschide doar proprietarul.")}
             <span class="mic">După închidere nimic din luna asta nu se mai modifică și nu mai pleacă în Conta.${st && st.deblocata_la ? ` Redeschisă ultima dată de ${esc(st.deblocata_de || "?")}, la ${esc(String(st.deblocata_la).slice(0, 16))}.` : ""}</span></div>`;
      const stareLuna = blocataErp
        ? '<span class="badge rosu">luna e ÎNCHISĂ din ERP — nu se scrie nimic în ea</span>'
        : !st
        ? '<span class="badge gri">starea lunii în Conta: neverificată încă — se verifică înainte de prima notă</span>'
        : Number(st.deschisa)
          ? `<span class="badge verde">luna e deschisă în Conta</span> <span class="mic">(văzut la ${esc(String(st.vazuta_la || "").slice(0, 16))})</span>`
          : `<span class="badge rosu">luna e ÎNCHISĂ în Conta — nu se scrie nimic în ea</span> <span class="mic">(văzut la ${esc(String(st.vazuta_la || "").slice(0, 16))})</span>`;
      const bara = lot
        ? `<div data-lot-conta="${lot.lot}" data-stare="${esc(lot.stare)}" style="margin-top:10px">
             <div style="display:flex;justify-content:space-between;font-size:13px"><span>${inLucru ? "Trimitere în lucru" : "Ultima trimitere"} — lotul #${lot.lot}, pornit de ${esc(lot.pornit_de || "?")} la ${esc(String(lot.pornit_la || "").slice(0, 16))}</span><strong data-procent>${lot.procent}%</strong></div>
             <div style="height:12px;background:var(--bg-subtle,#eef0f4);border-radius:6px;overflow:hidden;margin:4px 0"><div data-bara style="height:100%;width:${lot.procent}%;background:${lot.erori ? "var(--warn,#b5760b)" : "var(--ok,#1a7f4b)"};transition:width .4s"></div></div>
             <div class="mic" data-text-lot>${lot.facute} din ${lot.total} note scrise${lot.erori ? `, ${lot.erori} cu eroare` : ""}${lot.stare === "in_asteptare" ? " — așteaptă să fie preluat de cel care scrie în SmartBill Conta" : ""}${lot.mesaj ? " · " + esc(lot.mesaj) : ""}</div>
             ${inLucru ? `<form method="post" action="${BAZA}/conta/opreste" class="inline-form" style="margin-top:6px" onsubmit="return confirm('Oprești trimiterea? Ce nu s-a scris rămâne nescris și intră în următoarea trimitere.')"><input type="hidden" name="lot" value="${lot.lot}"><input type="hidden" name="inapoi" value="${esc(coada)}"><button class="btn small secondary" type="submit">Oprește trimiterea</button></form>` : ""}
           </div>`
        : "";
      // Butonul la vedere: tot ce e validat pleacă în Conta dintr-o apăsare (Vali, 15.12.2026).
      const validate = p.eroare ? [] : p.deTrimis.filter((x) => x.toateValidate);
      const lunaInchisa = st && !Number(st.deschisa);
      const butonValidate = p.eroare
        ? ""
        : `<form method="post" action="${BAZA}/conta/porneste" class="inline-form" style="margin:0 0 8px" data-trimite-validate
                 onsubmit="return confirm('Trimit în SmartBill Conta cele ${validate.length} note validate, pe ${esc(numeFirma)}, luna ${lunaRo(luna)}? Se scrie doar în luna asta și doar dacă e deschisă în Conta.')">
             <input type="hidden" name="firma" value="${firma}"><input type="hidden" name="luna" value="${luna}"><input type="hidden" name="doar_validate" value="1"><input type="hidden" name="inapoi" value="${esc(coada)}">
             <button class="btn" type="submit"${validate.length && !inLucru && !lunaInchisa ? "" : " disabled"}>Trimite în Conta tot ce e validat (${validate.length})</button>
             <span class="mic">${esc(numeFirma)}, ${esc(lunaRo(luna))} — ${
               inLucru ? "e o trimitere în lucru; așteaptă să se termine" : lunaInchisa ? "luna e închisă în Conta" : validate.length ? `${validate.reduce((t, x) => t + x.note, 0)} note validate din ERP, strânse în ${validate.length} de scris; cele nevalidate rămân pe loc` : "nicio notă validată care să nu fie deja în Conta"
             }.</span>
           </form>`;
      return `${butonValidate}<details class="detail-box" data-trimite-conta style="max-width:980px;margin:6px 0 12px"${q.conta || inLucru ? " open" : ""}>
        <summary style="cursor:pointer;font-weight:600">${fost ? "Update în SmartBill Conta" : "Trimite în SmartBill Conta"} — ${esc(numeFirma)}, ${esc(lunaRo(luna))}${inLucru ? ` · <span class="badge galben">în lucru ${lot.procent}%</span>` : ""}</summary>
        ${q.conta && q.eroare ? `<p class="flash" role="alert" data-mesaj-conta style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger);margin:10px 0 0">${esc(String(q.eroare))}</p>` : ""}
        ${q.conta && q.ok ? `<p class="flash" role="status" data-mesaj-conta style="margin:10px 0 0">${esc(String(q.ok))}</p>` : ""}
        <form method="get" action="${BAZA}" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0 6px">
          <input type="hidden" name="firma" value="${esc(f.firma || "")}"><input type="hidden" name="de" value="${esc(f.de)}"><input type="hidden" name="la" value="${esc(f.la)}"><input type="hidden" name="conta" value="1">
          <label>Luna în care se varsă notele <select name="conta_luna" onchange="this.form.submit()">${luni.map((l) => `<option value="${l}"${l === luna ? " selected" : ""}>${lunaRo(l)}</option>`).join("")}</select></label>
          ${stareLuna}
        </form>
        ${blocInchidere}
        ${
          p.eroare
            ? `<p class="badge rosu" style="white-space:normal">${esc(p.eroare)}</p>`
            : `<p style="margin:6px 0"><strong data-de-trimis>${p.deTrimis.length}</strong> ${p.deTrimis.length === 1 ? "notă de scris" : "note de scris"} în Conta
                 (${p.deTrimis.filter((x) => x.actiune === "noua").length} noi, ${p.deTrimis.filter((x) => x.actiune === "corecteaza").length} de corectat${p.deTrimis.some((x) => x.actiune === "scoate") ? `, ${p.deTrimis.filter((x) => x.actiune === "scoate").length} de scos` : ""}),
                 strânse din ${p.deTrimis.reduce((t, x) => t + x.note, 0)} note ale ERP-ului; luna are ${p.total} note.
                 <span class="mic">În Conta pleacă totalul lunii pe operațiune, produs și pereche de conturi — o singură notă pentru toți paleții, nu câte una pe palet sau pe zi.</span></p>
               <ul class="mic" style="margin:0 0 8px 18px">
                 <li${s.fara_valoare ? ' style="color:#b3261e"' : ""}>${s.fara_valoare || 0} fără valoare — rămân de rezolvat (paleți fără preț, cost necalculat); nu se trimit până n-au valoare</li>
                 ${s.suma_mare ? `<li style="color:#b3261e" data-sarite-mari>${s.suma_mare} cu sumă peste 300.000 lei — rămân la verificat până le validează un om, una câte una</li>` : ""}
                 ${s.fara_pret ? `<li style="color:#b3261e" data-sarite-fara-pret>${s.fara_pret} de produse finite pe recepții din producție fără preț — nu se trimit până nu are recepția preț</li>` : ""}
                 <li${s.de_lamurit ? ' style="color:#b3261e"' : ""}>${s.de_lamurit || 0} cu un cont „de lămurit” (473) — rămân de rezolvat; pleacă după ce li se pune contul</li>
                 <li>${s.trimise_neschimbate || 0} trimise deja și neschimbate — se ignoră</li>
                 <li>Facturile emise și cele de la furnizori pleacă și ele de aici, fiecare cu nota ei: nu se mai urcă în Conta din SmartBill Facturare, ca să nu ajungă de două ori.</li>${s.operatiune_nebifata ? `
                 <li>${s.operatiune_nebifata} din operațiuni nebifate la această trimitere</li>` : ""}
               </ul>
               <form method="post" action="${BAZA}/conta/porneste" class="inline-form" onsubmit="return confirm('${fost ? "Trimiți modificările" : "Trimiți notele"} în SmartBill Conta, pe ${esc(numeFirma)}, luna ${lunaRo(luna)}? Se scrie doar în luna asta și doar dacă e deschisă în Conta.')">
                 <input type="hidden" name="firma" value="${firma}"><input type="hidden" name="luna" value="${luna}"><input type="hidden" name="inapoi" value="${esc(coada)}">
                 <button class="btn" type="submit" data-trimite-conta-buton>${fost ? "Update în Conta" : "Trimite în Conta"}</button>
                 <span class="mic">Scrie ce lipsește și corectează ce s-a modificat. Notele se scriu în SmartBill Conta din browserul conectat acolo (API-ul public al Conta e doar de citire); progresul se vede aici.</span>
               </form>`
        }
        ${bara}
        <script>(function(){var el=document.querySelector('[data-lot-conta]');if(!el)return;var st=el.getAttribute('data-stare');if(st!=='in_asteptare'&&st!=='ruleaza')return;
          function ia(){fetch('${BAZA}/conta/stare.json?lot='+el.getAttribute('data-lot-conta'),{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(s){if(!s||!s.lot)return;
            el.querySelector('[data-procent]').textContent=s.procent+'%';el.querySelector('[data-bara]').style.width=s.procent+'%';
            el.querySelector('[data-text-lot]').textContent=s.facute+' din '+s.total+' note scrise'+(s.erori?', '+s.erori+' cu eroare':'')+(s.stare==='in_asteptare'?' — așteaptă să fie preluat de cel care scrie în SmartBill Conta':'')+(s.mesaj?' · '+s.mesaj:'');
            if(s.stare==='in_asteptare'||s.stare==='ruleaza')setTimeout(ia,4000);else location.reload();}).catch(function(){setTimeout(ia,8000)});}
          setTimeout(ia,4000);})();</script>
      </details>`;
    } catch (e) {
      // Orice problemă se spune pe pagină (Vali, 14.12.2026: „orice problemă ar fi, să dea cel puțin un mesaj cu ce se întâmplă").
      console.error("[note-contabile] blocul de trimitere în Conta:", e.message);
      return `<div class="detail-box" data-trimite-conta style="max-width:980px;margin:6px 0 12px;border-left:4px solid var(--danger)"><strong>Trimiterea în SmartBill Conta nu se poate afișa acum.</strong> <span style="color:var(--danger)">${esc(e.message)}</span></div>`;
    }
  }
  const inapoiConta = (ctx, cheie, mesaj) => {
    const cerut = String((ctx.body || {}).inapoi || "");
    const coada = /^[a-z_]+=[^<>"']*$/i.test(cerut) ? cerut : "";
    redirect(ctx.res, `${BAZA}?${coada}&conta=1&${cheie}=${encodeURIComponent(mesaj)}`);
  };
  router.post(BAZA + "/conta/porneste", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const r = await CT.porneste({ firma: b.firma, luna: String(b.luna || ""), user: ctx.user, doarValidate: String(b.doar_validate || "") === "1" }).catch((e) => { console.error("[note-contabile] pornirea trimiterii:", e.message); return { ok: false, eroare: "Trimiterea n-a putut porni: " + e.message }; });
    inapoiConta(ctx, r.ok ? "ok" : "eroare", r.ok ? `Trimiterea a pornit: ${r.total} note la rând (lotul #${r.lot}). Se scriu în SmartBill Conta din browserul conectat acolo; până e preluat, lotul stă „în așteptare”. Progresul se vede mai jos.` : r.eroare);
  });
  router.post(BAZA + "/conta/opreste", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const r = await CT.opreste((ctx.body || {}).lot, "", ctx.user).catch((e) => ({ ok: false, eroare: "Trimiterea n-a putut fi oprită: " + e.message }));
    inapoiConta(ctx, r.ok ? "ok" : "eroare", r.ok ? "Trimiterea a fost oprită. Ce nu s-a scris rămâne nescris." : r.eroare);
  });
  // Prețul de intrare scris din panoul notei, pe rândul unei recepții finalizate fără preț (lib/pret-intrare.js).
  // Trece prin modificarea recepției, deci rămâne în istoricul ei și ajunge pe paleți; apoi notele se refac.
  router.post(BAZA + "/receptie-pret", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const notaId = parseInt(b.nota, 10) || 0;
    const inapoi = (m) => redirect(ctx.res, notaId ? `${BAZA}/${notaId}?mesaj=${encodeURIComponent(m)}` : `${BAZA}?mesaj=${encodeURIComponent(m)}`);
    const l = await db.prepare("SELECT l.id, l.receptie_id, l.produs_id, l.pret_unitar FROM receptii_linii l WHERE l.id = ?").get(parseInt(b.linie, 10) || 0).catch(() => null);
    if (!l) return inapoi("Rândul recepției nu mai există.");
    if (Number(l.pret_unitar) > 0) return inapoi("Rândul are deja preț; se schimbă de pe pagina recepției, cu motiv.");
    const pret = Number(String(b.pret || "").trim().replace(/\s/g, "").replace(",", "."));
    if (!(pret > 0) || pret > 1e7) return inapoi("Prețul trebuie să fie un număr mai mare ca zero.");
    const om = Object.assign({}, ctx.user, { rol: ["admin", "depozit", "productie", "financiar", "achizitii"].includes(String(ctx.user.rol)) ? ctx.user.rol : "financiar" });
    const r = await require("../lib/receptie-modificari").modificaLinie(l.receptie_id, l.id, { pret_unitar: String(pret), motiv_modificare: "Preț de intrare scris din nota contabilă" }, om);
    if (!r.ok) return inapoi("N-am putut pune prețul: " + (r.eroare || "?"));
    const cand = require("../lib/pret-intrare").acumRo();
    await db.prepare("UPDATE receptii_linii SET pret_din = 'manual', pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ?").run(ctx.user.nume || "?", cand, l.id);
    // Paleții rândului care aveau doar o estimare iau și ei prețul scris.
    if (l.produs_id) {
      const sursa = `preț scris pe recepție de ${ctx.user.nume || "?"}`;
      await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE receptie_id = ? AND produs_id = ? AND (pret_unitar IS NULL OR pret_unitar = 0 OR pret_sursa LIKE 'estimat:%' OR pret_sursa LIKE 'costul din rețetă%' OR pret_sursa LIKE 'costul de producție de pe produs%' OR pret_sursa LIKE 'preț de achiziție de pe produs%')").run(pret, sursa, l.receptie_id, l.produs_id).catch(() => {});
      await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE produs_id = ? AND palet_id IN (SELECT id FROM ct_paleti WHERE receptie_id = ?) AND (pret_unitar IS NULL OR pret_unitar = 0 OR pret_sursa LIKE 'estimat:%' OR pret_sursa LIKE 'costul din rețetă%' OR pret_sursa LIKE 'costul de producție de pe produs%' OR pret_sursa LIKE 'preț de achiziție de pe produs%')").run(pret, sursa, l.produs_id, l.receptie_id).catch(() => {});
    }
    await NC.genereaza().catch((e) => console.error("[note-contabile] refacerea după preț:", e.message));
    console.log(`[note-contabile] ${ctx.user.nume || "?"} a pus prețul ${pret} pe rândul ${l.id} al recepției ${l.receptie_id}`);
    inapoi(`Prețul de intrare ${String(pret).replace(".", ",")} lei a fost pus pe recepție și pe paleții ei, acceptat de ${ctx.user.nume || "?"}. Notele recepției s-au refăcut.`);
  });

  // Toate notele cu valoare ale lunii devin „validate": cineva le-a văzut și sunt bune de trimis.
  router.post(BAZA + "/conta/valideaza-luna", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const luna = String(b.luna || "");
    if (!/^\d{4}-\d{2}$/.test(luna) || luna < CT.LUNA_START || !(Number(b.firma) > 0)) return inapoiConta(ctx, "eroare", "Alege firma și luna.");
    const r = await db
      .prepare("UPDATE note_contabile SET stare = 'validata', modificat_de = ?, modificat_la = ? WHERE firma_id = ? AND SUBSTR(data, 1, 7) = ? AND stare <> 'validata' AND ABS(suma) >= 0.005")
      .run(ctx.user.nume || null, new Date().toISOString().slice(0, 19).replace("T", " "), Number(b.firma), luna);
    inapoiConta(ctx, "ok", `${r.changes || 0} note validate pe luna ${lunaRo(luna)}. Notele validate nu mai sunt schimbate de generarea automată.`);
  });
  router.get(BAZA + "/conta/stare.json", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    const s = await CT.stare((ctx.query || {}).lot);
    json(ctx, s ? 200 : 404, s || { eroare: "Lotul nu există." });
  });
  // Pentru cine scrie în SmartBill Conta: ce e la rând, starea lunii văzută acolo, rezultatul fiecărei note.
  // Partenerii de adăugat în Conta și raportul după adăugare (lib/conta-parteneri.js).
  router.get(BAZA + "/conta/parteneri.json", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    const CP = require("../lib/conta-parteneri");
    const firma = Number((ctx.query || {}).firma) || (await NC.firmaImplicita());
    await CP.completeazaAnalitice(firma).catch(() => null);
    const lista = await CP.faraAnalitic(firma);
    json(ctx, 200, { firma, parteneri: lista.map((p) => ({ partener_id: p.partener_id, nume: p.nume, cui: p.cui, cu_cui: p.cu_cui, conturi: p.conturi, note: p.note })) });
  });
  router.post(BAZA + "/conta/parteneri/raport", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    const firma = Number((ctx.body || {}).firma) || (await NC.firmaImplicita());
    const r = await require("../lib/conta-parteneri").dupaCreare(firma).catch((e) => ({ eroare: e.message }));
    console.log(`[note-contabile] parteneri adăugați în Conta, raportat de ${(ctx.user && ctx.user.nume) || "?"}: ${JSON.stringify(r).slice(0, 300)}`);
    json(ctx, r.eroare ? 400 : 200, r);
  });
  router.get(BAZA + "/conta/coada.json", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    json(ctx, 200, { loturi: await CT.coada((ctx.query || {}).lot) });
  });
  // Luna închisă / redeschisă din ERP (lib/conta-trimitere.js).
  router.post(BAZA + "/conta/inchide-luna", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const r = String(b.redeschide || "") === "1" ? await CT.redeschideLuna(b.firma, String(b.luna || ""), ctx.user) : await CT.inchideLuna(b.firma, String(b.luna || ""), ctx.user);
    const lr = String(b.luna || "").split("-").reverse().join(".");
    redirect(ctx.res, `${BAZA}?${inapoiBun(b.inapoi)}&conta=1&conta_luna=${encodeURIComponent(String(b.luna || ""))}&${r.ok ? "ok=" + encodeURIComponent(String(b.redeschide || "") === "1" ? `Luna ${lr} e din nou deschisă.` : `Luna ${lr} e închisă: notele ei nu se mai modifică și nu mai pleacă în Conta.`) : "eroare=" + encodeURIComponent(r.eroare)}`);
  });
  router.post(BAZA + "/conta/luna", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    const b = ctx.body || {};
    const r = await CT.scrieLuna(b.firma, String(b.luna || ""), String(b.deschisa) === "1" || b.deschisa === true, ctx.user);
    json(ctx, r.ok ? 200 : 400, r);
  });
  router.post(BAZA + "/conta/raport", async (ctx) => {
    if (!poate(ctx.user)) return json(ctx, 403, { eroare: "Fără acces." });
    const b = ctx.body || {};
    const r = await CT.raporteaza({ lot: b.lot, rand: b.rand, ok: String(b.ok) === "1" || b.ok === true, ref: b.ref, mesaj: b.mesaj, user: ctx.user });
    json(ctx, r.ok ? 200 : 400, r);
  });

  // Notele în Excel (Vali, 14.12.2026: „să poți exporta notele în xls"): foaia cu notele filtrului,
  // una cu centralizatorul pe conturi și una care spune ce filtru s-a folosit. Sumele sunt numere.
  router.get(BAZA + "/export.xlsx", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const XLS = require("../lib/export-xlsx");
    const q = ctx.query || {};
    const f = await FF.citeste(q, null, { implicit: "luna", faraCumulat: true });
    const operatiune = NC.OPERATIUNI[q.operatiune] ? String(q.operatiune) : "";
    const stare = STARI[q.stare] ? String(q.stare) : "";
    const note = await NC.lista({ firma: f.firma, de: f.de, la: f.la, operatiune, stare });
    const rez = await NC.rezumat({ firma: f.firma, de: f.de, la: f.la, operatiune, stare });
    const numeStare = { propusa: "propusă", modificata: "modificată", validata: "validată" };
    const foi = [
      {
        nume: "Note contabile",
        coloane: [
          { titlu: "Data", cheie: "data", tip: "data", latime: 12 }, { titlu: "Document", cheie: "document", latime: 22 }, { titlu: "Operațiune", cheie: "operatiune", latime: 30 },
          { titlu: "Explicație", cheie: "explicatie", latime: 60 }, { titlu: "Cont debit", cheie: "debit", latime: 14 }, { titlu: "Cont credit", cheie: "credit", latime: 14 },
          { titlu: "Sumă", cheie: "suma", tip: "bani", latime: 16 }, { titlu: "Partener", cheie: "partener", latime: 30 }, { titlu: "Factura asociată", cheie: "factura", latime: 18 },
          { titlu: "Firma", cheie: "firma", latime: 22 }, { titlu: "Stare", cheie: "stare", latime: 12 }, { titlu: "Modificată de", cheie: "de", latime: 18 },
        ],
        randuri: note.map((n) => ({ data: n.data, document: n.document || "", operatiune: NC.OPERATIUNI[n.operatiune] || n.operatiune, explicatie: n.explicatie || "", debit: n.cont_debit, credit: n.cont_credit, suma: Number(n.suma) || 0, partener: n.partener || "", factura: n.factura_id ? n.factura_asociata || "#" + n.factura_id : "", firma: n.firma || "", stare: numeStare[n.stare] || n.stare, de: n.modificat_de || "" })),
      },
      {
        nume: "Centralizator",
        coloane: [{ titlu: "Cont debit", cheie: "debit", latime: 14 }, { titlu: "Cont credit", cheie: "credit", latime: 14 }, { titlu: "Note", cheie: "note", tip: "numar", latime: 10 }, { titlu: "Sumă", cheie: "suma", tip: "bani", latime: 18 }],
        randuri: rez.centralizator.map((c) => ({ debit: c.debit, credit: c.credit, note: c.note, suma: c.suma })),
      },
      {
        nume: "Filtru",
        coloane: [{ titlu: "Ce", cheie: "ce", latime: 26 }, { titlu: "Valoare", cheie: "val", latime: 60 }],
        randuri: [
          { ce: "Scos din", val: "ERP Cash Machine, Financiar → Note contabile" },
          { ce: "Data și ora", val: new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16) },
          { ce: "Scos de", val: (ctx.user && (ctx.user.nume || ctx.user.email)) || "" },
          { ce: "Firma", val: f.firmaNume }, { ce: "Perioada", val: `${dataRo(f.de)} – ${dataRo(f.la)}` },
          { ce: "Operațiune", val: operatiune ? NC.OPERATIUNI[operatiune] : "toate" }, { ce: "Stare", val: stare ? numeStare[stare] : "toate" },
          { ce: "Note în fișier", val: String(note.length) }, { ce: "Valoare totală", val: String(rez.suma.toFixed(2)).replace(".", ",") + " lei" },
          { ce: "De știut", val: "Notele sunt propuneri ale ERP-ului; conturile trebuie văzute de contabilă." },
        ],
      },
    ];
    const buf = XLS.carte(foi);
    send(ctx.res, 200, buf, XLS.antete(`note-contabile-${f.de}-${f.la}`, buf.length));
  });

  router.get(BAZA + "/export.csv", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const q = ctx.query || {};
    const f = await FF.citeste(q, null, { implicit: "luna", faraCumulat: true });
    const note = await NC.lista({ firma: f.firma, de: f.de, la: f.la, operatiune: q.operatiune, stare: q.stare });
    const c = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const linii = [["Data", "Document", "Operatiune", "Explicatie", "Cont debit", "Cont credit", "Suma", "Firma", "Stare"].join(";")].concat(
      note.map((n) => [n.data, c(n.document), c(NC.OPERATIUNI[n.operatiune] || n.operatiune), c(n.explicatie), n.cont_debit, n.cont_credit, String(Number(n.suma || 0).toFixed(2)).replace(".", ","), c(n.firma), n.stare].join(";"))
    );
    ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="note-contabile-${f.de}-${f.la}.csv"` });
    ctx.res.end("﻿" + linii.join("\r\n"));
  });

  // DOCUMENTUL NOTEI, LÂNGĂ FORMULAR (Vali, 15.12.2026: „când dai Modifică să se deschidă în dreapta și informațiile
  // documentului, ce s-a facturat, suma, data, tot, ca să poți valida ușor tot acolo, nu să mergi în altă parte").
  const panouDocument = async (n) => {
    if (!n.id) return "";
    const rand = (k, v) => (v ? `<div><div class="k">${k}</div>${v}</div>` : "");
    const tabel = (cap, randuri) => (randuri.length ? table(cap, randuri) : "");
    let corp = "";
    // Factura: a notei (sursa) sau cea asociată.
    const facturaId = n.sursa_tip === "factura" ? Number(n.sursa_id) : Number(n.factura_id) || 0;
    if (facturaId) {
      const f = await db.prepare("SELECT f.*, p.nume AS partener, p.cui FROM facturi f LEFT JOIN parteneri p ON p.id = f.partener_id WHERE f.id = ?").get(facturaId).catch(() => null);
      if (f) {
        const linii = await db.prepare("SELECT denumire, cantitate, pret_unitar, cota_tva FROM facturi_linii WHERE factura_id = ? ORDER BY id LIMIT 60").all(facturaId).catch(() => []);
        const net = linii.reduce((t, l) => t + Number(l.cantitate) * Number(l.pret_unitar), 0);
        const tva = linii.reduce((t, l) => t + (Number(l.cantitate) * Number(l.pret_unitar) * Number(l.cota_tva || 0)) / 100, 0);
        corp += `<h3 style="margin:0 0 6px">${f.directie === "achizitie" ? "Factură de la furnizor" : "Factură emisă"} <a href="/facturi/${f.id}" target="_blank" rel="noopener">${esc(String(f.document_extern || "").trim() || `${f.serie || ""}-${f.numar || ""}`)}</a></h3>
          <div class="detail-grid" data-doc-factura>${rand("Partener", esc(f.partener || "—") + (f.cui ? ` · CUI ${esc(f.cui)}` : ""))}${rand("Data", dataRo(String(f.data_emiterii || "").slice(0, 10)))}${rand("Scadența", f.data_scadenta ? dataRo(String(f.data_scadenta).slice(0, 10)) : "—")}${rand("Stare", esc(f.status || ""))}
            ${rand("Fără TVA", `<strong>${money(net)}</strong>`)}${rand("TVA", money(tva))}${rand("Total", `<strong>${money(net + tva)}</strong>`)}</div>
          ${tabel(["Ce s-a facturat", "Cant.", "Preț", "TVA", "Valoare"], linii.map((l) => [esc(l.denumire || ""), Number(l.cantitate).toLocaleString("ro-RO"), money(l.pret_unitar), `${Number(l.cota_tva || 0)}%`, money(Number(l.cantitate) * Number(l.pret_unitar))]))}`;
      }
    }
    if (n.sursa_tip === "receptie") {
      const r = await db.prepare("SELECT r.*, p.nume AS partener, p.cui FROM receptii r LEFT JOIN parteneri p ON p.id = r.partener_id WHERE r.id = ?").get(Number(n.sursa_id)).catch(() => null);
      if (r) {
        const linii = await db.prepare("SELECT l.produs_id, COALESCE(NULLIF(TRIM(l.produs_text), ''), pr.denumire) AS produs, l.id, l.cantitate_primita, l.cantitate_asteptata, l.um, l.pret_unitar, l.pret_nota, l.pret_din, l.pret_acceptat_de, l.pret_acceptat_la FROM receptii_linii l LEFT JOIN produse pr ON pr.id = l.produs_id WHERE l.receptie_id = ? ORDER BY l.id LIMIT 60").all(r.id).catch(() => []);
        // Recepția fără rânduri (marfa intrată direct pe paleți): arătăm paleții ei, strânși pe produs și preț.
        if (!linii.length)
          for (const x of await db.prepare("SELECT COALESCE(NULLIF(TRIM(c.produs_text), ''), pr.denumire) AS produs, SUM(COALESCE(c.cantitate_intrare, c.cantitate)) AS cantitate_primita, c.um, c.pret_unitar FROM ct_paleti c LEFT JOIN produse pr ON pr.id = c.produs_id WHERE c.receptie_id = ? GROUP BY 1, c.um, c.pret_unitar ORDER BY 1 LIMIT 60").all(r.id).catch(() => []))
            linii.push(x);
        const formaPret = (l, rr) =>
          l.faraPretPeRand && rr.stare === "finalizata"
            ? `<form method="post" action="${BAZA}/receptie-pret" style="display:flex;gap:4px;align-items:center;margin-top:4px" data-scrie-pret>
                 <input type="hidden" name="linie" value="${l.id}"><input type="hidden" name="nota" value="${n.id}">
                 <input name="pret" inputmode="decimal" required placeholder="preț / ${esc(l.um || "UM")}" style="width:96px;padding:2px 6px" title="Prețul de intrare, fără TVA. Trece pe recepție și pe paleții ei; se ține minte cine l-a scris.">
                 <button class="btn small" type="submit">Pune prețul</button>
               </form>`
            : "";
        const cant = (l) => Number(l.cantitate_primita != null ? l.cantitate_primita : l.cantitate_asteptata) || 0;
        // Suma notei vine de pe PALEȚII recepției, nu de pe rândurile ei (Vali, 15.12.2026: „de unde ia suma
        // aici? și de ce nu are la intrare?"). La marfa făcută de noi rândul recepției n-are preț: costul e scris
        // pe paleți (din rețetă sau estimat). Unde rândul e gol, se arată costul paleților, cu sursa lui.
        const peNume = new Map();
        for (const x of await db.prepare("SELECT COALESCE(NULLIF(TRIM(c.produs_text), ''), pr.denumire) AS produs, SUM(COALESCE(c.cantitate_intrare, c.cantitate)) AS cantitate, SUM(COALESCE(c.cantitate_intrare, c.cantitate) * COALESCE(c.pret_unitar, 0)) AS valoare, SUM(CASE WHEN COALESCE(c.pret_unitar, 0) > 0 THEN 0 ELSE 1 END) AS fara, MAX(c.pret_sursa) AS sursa, MAX(c.produs_id) AS produs_id FROM ct_paleti c LEFT JOIN produse pr ON pr.id = c.produs_id WHERE c.receptie_id = ? GROUP BY 1").all(r.id).catch(() => [])) {
          peNume.set(String(x.produs || "").trim().toLowerCase(), x);
          if (x.produs_id) peNume.set("#" + x.produs_id, x);
        }
        const faraPretL = linii.filter((l) => !(Number(l.pret_unitar) > 0));
        const grupeP = [...new Set(peNume.values())];
        // Rândul fără preț: aici se poate scrie prețul, fără drum până la recepție (Vali, 15.12.2026).
        for (const l of linii) l.faraPretPeRand = l.id && !(Number(l.pret_unitar) > 0);
        for (const l of linii) {
          if (Number(l.pret_unitar) > 0) continue;
          // După produs, apoi după nume; un singur rând fără preț și un singur produs pe paleți sunt același lucru.
          const p = (l.produs_id && peNume.get("#" + l.produs_id)) || peNume.get(String(l.produs || "").trim().toLowerCase()) || (faraPretL.length === 1 && grupeP.length === 1 ? grupeP[0] : null);
          if (!p || !(Number(p.valoare) > 0) || !(Number(p.cantitate) > 0)) continue;
          l.pret_unitar = Number(p.valoare) / Number(p.cantitate);
          l.cantitate_primita = Number(p.cantitate);
          l.dinPaleti = `costul de pe paleți${p.sursa ? ": " + p.sursa : ""}${Number(p.fara) ? ` (${p.fara} fără cost)` : ""}`;
        }
        const total = linii.reduce((t, l) => t + cant(l) * (Number(l.pret_unitar) || 0), 0);
        corp += `<h3 style="margin:${corp ? "14px" : "0"} 0 6px">Recepția ${esc(r.numar || "#" + r.id)}</h3>
          <div class="detail-grid" data-doc-receptie>${rand("Furnizor", esc(r.partener || "—") + (r.cui ? ` · CUI ${esc(r.cui)}` : ""))}${rand("Data", dataRo(String(r.data || r.finalizata_la || r.creata_la || "").slice(0, 10)))}${rand("Documentul furnizorului", esc(r.document_extern || "—"))}${rand("Valoare recepție", `<strong>${money(total)}</strong>`)}</div>
          ${tabel(["Ce a intrat", "Cant.", "UM", "Preț", "Valoare"], linii.map((l) => [esc(l.produs || ""), cant(l).toLocaleString("ro-RO"), esc(l.um || ""), l.pret_unitar != null ? money(l.pret_unitar) + (!l.dinPaleti && String(l.pret_nota || "").startsWith("calculat:") ? `<div data-pret-calculat style="font-size:11px;color:var(--text-muted)">${esc(l.pret_nota)}</div>` : "") + (l.dinPaleti ? `<div data-pret-din-paleti style="font-size:11px;color:var(--text-muted)">${esc(l.dinPaleti)}; pe rândul recepției nu e scris preț</div>` : "") + (!l.faraPretPeRand && l.pret_acceptat_de ? `<div data-pret-acceptat style="font-size:11px;color:var(--text-muted)">${l.pret_din === "comanda" ? "din comandă" : l.pret_din === "factura" ? "de pe factură" : l.pret_din === "calculat" ? "calculat" : "scris de mână"} · acceptat de ${esc(l.pret_acceptat_de)}, ${esc(dataRo(String(l.pret_acceptat_la || "").slice(0, 10)))} ${esc(String(l.pret_acceptat_la || "").slice(11, 16))}</div>` : "") + formaPret(l, r) : '<span class="badge rosu">fără preț</span>' + (String(l.pret_nota || "").startsWith("fără cost: ") ? `<div data-fara-cost-motiv style="font-size:11px;color:var(--text-muted)">${esc(String(l.pret_nota).slice(11))}</div>` : "") + formaPret(l, r), money(cant(l) * (Number(l.pret_unitar) || 0))]))}`;
      }
    }
    if (n.sursa_tip === "banca") {
      const t = await db.prepare("SELECT * FROM tranzactii_banca WHERE id = ?").get(Number(n.sursa_id)).catch(() => null);
      if (t)
        corp += `<h3 style="margin:${corp ? "14px" : "0"} 0 6px">Tranzacția din extras</h3>
          <div class="detail-grid" data-doc-banca>${rand("Data", dataRo(String(t.data).slice(0, 10)))}${rand("Suma", `<strong>${money(t.suma)}</strong>`)}${rand("Fel", esc(t.tip || (t.suma >= 0 ? "Încasare" : "Plată")))}${rand("Partener în extras", esc(t.partener_nume || "—") + (t.partener_cui ? ` · CUI ${esc(t.partener_cui)}` : ""))}</div>
          <p style="font-size:13px;white-space:pre-wrap">${esc(t.descriere || "")}</p><a href="/banca/${t.id}/nota">deschide în Bancă</a>`;
    }
    // Celelalte note ale aceluiași document: se vede dintr-o privire cum arată toată înregistrarea.
    const surori = n.sursa_tip !== "manual" ? await db.prepare("SELECT id, firma_id, operatiune, cont_debit, cont_credit, suma, stare FROM note_contabile WHERE sursa_tip = ? AND sursa_id = ? AND id <> ? ORDER BY id LIMIT 30").all(n.sursa_tip, n.sursa_id, n.id).catch(() => []) : [];
    // Conturile poartă descrierea la trecerea cu mouse-ul, ca în listă (Vali, 15.12.2026).
    const numeS = surori.length ? await require("../lib/nume-conturi").incarca().catch(() => null) : null;
    const contS = (c, x) => (numeS ? numeS.html(c, x.firma_id || n.firma_id) : `<b>${esc(c)}</b>`);
    if (surori.length)
      corp += `<h3 style="margin:14px 0 6px">Celelalte note ale documentului</h3>${table(["Operațiune", "Debit", "Credit", "Sumă", "Stare", ""], surori.map((x) => [esc(NC.OPERATIUNI[x.operatiune] || x.operatiune), contS(x.cont_debit, x), contS(x.cont_credit, x), money(x.suma), esc(x.stare), `<a href="${BAZA}/${x.id}">deschide</a>`]))}`;
    if (!corp) return "";
    return `<div class="detail-box" data-panou-document style="flex:1 1 420px;min-width:320px;max-width:760px;margin:0">${corp}</div>`;
  };

  const formular = async (ctx, n, titlu, actiune, inapoi) => {
    const firme = await FF.firme();
    const panou = await panouDocument(n).catch((e) => { console.error("[note-contabile] panoul documentului:", e.message); return ""; });
    // Factura asociată (Vali, 14.12.2026): o factură poate ține mai multe note; din valoarea ei se scade ce s-a asociat.
    const optF = (x) => `#${x.id} · ${x.document} · ${x.partener} · ${x.directie === "achizitie" ? "furnizor" : "emisă"} ${dataRo(x.data)} · fără TVA ${money(x.net)} · rămas ${money(x.rest)}`;
    const asociata = n.id && n.factura_id ? await NC.facturaCuRest(n.factura_id) : null;
    const cauta = String((ctx.query && ctx.query.cauta_factura) || "").trim();
    const candidate = n.id ? await NC.facturiDeAsociat({ partenerId: n.partener_id, cauta }) : [];
    const gasite = n.id && cauta.length >= 2 ? await NC.facturiDeAsociat({ cauta, doarCautate: true }) : null;
    const campFactura = `
        <label class="field" data-camp-factura><span>Factura asociată</span>
          <input name="factura" list="facturi-de-asociat" value="${asociata ? esc(optF(asociata)) : ""}" placeholder="scrie numărul facturii sau numele partenerului și alege din listă" autocomplete="off">
          <datalist id="facturi-de-asociat">${candidate.map((x) => `<option value="${esc(optF(x))}"></option>`).join("")}</datalist>
        </label>
        <p class="explic" style="font-size:12px;margin-top:-6px">O factură poate fi legată de mai multe note; din valoarea ei fără TVA se scade suma fiecărei note legate. Lasă gol ca să desfaci legătura.
          <br>Legarea schimbă nota: un consum intern legat de o factură emisă devine descărcare de gestiune la vânzare către clientul facturii (711 sau 607 în loc de consum); o recepție „factura nesosită” legată de factura furnizorului trece de pe 408 pe 401.
          ${asociata ? `<br><b>${esc(asociata.document)}</b> · ${esc(asociata.partener)}: fără TVA ${money(asociata.net)}, asociat ${money(asociata.asociat)}, <b${asociata.rest < -0.005 ? ' style="color:var(--danger)"' : ""}>rămas ${money(asociata.rest)}</b> · <a href="/facturi/${asociata.id}">deschide factura</a>` : ""}
          ${candidate.length ? "" : "<br>Nicio factură găsită."}
          <br>Nu găsești factura în listă? Caut-o cu căsuța de sub formular.
        </p>`;
    return layout({
      user: ctx.user,
      title: titlu,
      active: "/financiar",
      body: `
      ${subnavFinanciar(BAZA, ctx.user)}
      ${ctx.query && ctx.query.mesaj ? `<div class="flash" role="status" data-mesaj-nota>${esc(String(ctx.query.mesaj))}</div>` : ""}
      ${ctx.query && ctx.query.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.eroare))}</div>` : ""}
      ${n.id ? `<div class="detail-box" style="max-width:720px"><strong>${esc(NC.OPERATIUNI[n.operatiune] || n.operatiune)}</strong> · ${esc(n.document || "")}<div style="font-size:13px">${esc(n.explicatie || "")}</div>
        <div style="font-size:12px;color:var(--text-muted)">Stare: ${n.stare}${n.modificat_de ? ` · ${esc(n.modificat_de)}, ${esc(String(n.modificat_la || "").slice(0, 16))}` : ""}. O notă modificată sau validată nu mai e recalculată de ERP.</div></div>` : ""}
      ${await conturiCunoscute(n.firma_id || (firme.find((x) => x.implicita) || firme[0] || {}).id)}
      <div style="display:flex;gap:24px;flex-wrap:wrap;align-items:flex-start" data-nota-cu-document>
      <div style="flex:1 1 480px;min-width:300px;max-width:720px">
      <form class="form" method="post" action="${actiune}" style="max-width:720px">
        <input type="hidden" name="inapoi" value="${esc(inapoi)}">
        ${/^\d+(\.\d+)+$/.test(String((ctx.query && ctx.query.grup) || "")) ? `<input type="hidden" name="grup" value="${esc(String(ctx.query.grup))}">
          <p class="flash" data-modificare-de-grup style="margin:0 0 10px">Modifici o grupă de <strong>${String(ctx.query.grup).split(".").length} mișcări</strong> ale aceluiași produs. <strong>Conturile</strong> (și validarea) se aplică tuturor; data, suma și explicația de mai jos sunt ale primei mișcări și se schimbă doar pe ea.</p>` : ""}
        <label class="field"><span>Data</span><input type="date" name="data" value="${esc(n.data || new Date().toISOString().slice(0, 10))}" required></label>
        <label class="field"><span>Firma</span><select name="firma_id">${firme.map((x) => `<option value="${x.id}"${Number(n.firma_id) === Number(x.id) ? " selected" : ""}>${esc(x.nume)}</option>`).join("")}</select></label>
        ${n.id ? "" : `<label class="field"><span>Document</span><input name="document" maxlength="120" placeholder="ex. NC 12 / 14.12.2026"></label>`}
        <label class="field"><span>Cont debit</span><input name="cont_debit" value="${esc(n.cont_debit || "")}" list="conturi-plan" required placeholder="ex. 301 sau 401.00012"></label>
        <label class="field"><span>Cont credit</span><input name="cont_credit" value="${esc(n.cont_credit || "")}" list="conturi-plan" required></label>
        <label class="field"><span>Suma (lei)</span><input name="suma" inputmode="decimal" value="${n.suma != null ? String(n.suma).replace(".", ",") : ""}" required></label>
        <label class="field"><span>Explicație</span><textarea name="explicatie" rows="3" maxlength="500">${esc(n.explicatie || "")}</textarea></label>
        ${n.id ? campFactura : ""}
        <div class="form-actions">
          <button class="btn" type="submit" data-salveaza-nota>Salvează modificarea</button>
          <button class="btn secondary" type="submit" name="valideaza" value="1" data-valideaza-nota>Salvează și validează</button>
          <a class="btn secondary" href="${BAZA}?${esc(inapoi)}">Renunță</a>
        </div>
      </form>
      ${n.id ? `<form method="get" action="${BAZA}/${n.id}" class="filtre" style="margin-top:10px;max-width:720px" data-cauta-factura>
        ${["firma", "de", "la", "operatiune", "stare"].filter((k) => ctx.query && ctx.query[k]).map((k) => `<input type="hidden" name="${k}" value="${esc(ctx.query[k])}">`).join("")}
        <input name="cauta_factura" value="${esc(cauta)}" placeholder="caută o factură: număr sau partener" style="min-width:280px">
        <button class="btn secondary small" type="submit">Caută facturi</button>
      </form>
      ${gasite ? `<div id="facturi-gasite" data-facturi-gasite style="margin-top:8px;max-width:980px;font-size:13px">
        ${gasite.length
          ? `<strong>${gasite.length === 1 ? "O factură găsită" : gasite.length + " facturi găsite"} pentru „${esc(cauta)}”</strong> — apasă „Alege” ca să o pui la „Factura asociată”, apoi salvează nota.
             ${gasite.slice(0, 30).map((x) => `<div style="display:flex;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid var(--border,#e5e7eb)">
               <button type="button" class="btn small secondary" data-alege-factura="${esc(optF(x))}">Alege</button>
               <span style="flex:1">${esc(optF(x))}</span>
               <a href="/facturi/${Number(x.id)}" target="_blank" rel="noopener">deschide factura</a></div>`).join("")}
             <script>document.querySelectorAll("[data-alege-factura]").forEach(function (b) { b.addEventListener("click", function () {
               var c = document.querySelector('input[name="factura"]'); if (!c) return; c.value = b.getAttribute("data-alege-factura"); c.scrollIntoView({ block: "center" }); c.focus(); c.style.outline = "2px solid var(--success,#15803d)"; }); });
               var g = document.getElementById("facturi-gasite"); if (g) g.scrollIntoView({ block: "center" });</script>`
          : `<strong>Nicio factură găsită pentru „${esc(cauta)}”.</strong> Încearcă doar numărul (ex. 3478) sau o parte din numele partenerului.`}
      </div>` : ""}` : ""}
      </div>
      ${panou}
      </div>
      ${require("../lib/nume-conturi").scriptAjutor()}
      ${n.id && n.sursa_tip !== "manual" && n.stare !== "propusa" ? `<form method="post" action="${BAZA}/${n.id}/propunere" class="inline-form" style="margin-top:10px"><input type="hidden" name="inapoi" value="${esc(inapoi)}"><button class="link-btn" type="submit">Întoarce nota la propunerea ERP-ului</button></form>` : ""}`,
    });
  };
  const coadaDin = (q) => ["firma", "de", "la", "operatiune", "stare"].filter((k) => q && q[k]).map((k) => `${k}=${encodeURIComponent(q[k])}`).join("&");
  const inapoiBun = (s) => (/^[a-z_]+=[^<>"']*$/i.test(String(s || "")) ? String(s) : "");

  router.get(BAZA + "/noua", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    send(ctx.res, 200, await formular(ctx, { firma_id: await NC.firmaImplicita() }, "Notă contabilă nouă", BAZA + "/noua", coadaDin(ctx.query)));
  });

  router.post(BAZA + "/noua", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const inapoi = inapoiBun(b.inapoi);
    { const blocaj = await CT.blocajNota(0, b.firma_id, b.data); if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    const suma = NC.suma(b.suma);
    if (!NC.eCont(b.cont_debit) || !NC.eCont(b.cont_credit) || !(suma > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.data || "")))
      return redirect(ctx.res, `${BAZA}/noua?${inapoi}&eroare=${encodeURIComponent("Completează data, cele două conturi (cifre, cu analitic după punct) și o sumă mai mare ca zero.")}`);
    await db
      .prepare("INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, stare, generat_la, modificat_de, modificat_la) VALUES (?, ?, 'manual', 'manual', 0, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(Number(b.firma_id) || null, b.data, String(b.document || "").trim().slice(0, 120) || null, String(b.cont_debit).trim(), String(b.cont_credit).trim(), Math.round(suma * 100) / 100, String(b.explicatie || "").trim().slice(0, 500) || null, b.valideaza === "1" ? "validata" : "modificata", new Date().toISOString().slice(0, 19).replace("T", " "), ctx.user.nume, new Date().toISOString().slice(0, 19).replace("T", " "));
    redirect(ctx.res, `${BAZA}?${inapoi}&ok=${encodeURIComponent("Nota a fost adăugată.")}`);
  });

  // „Actualizează tot" (Vali, 14.12.2026): planul din Conta adus acum, învățarea reluată în fundal, notele refăcute.
  router.post(BAZA + "/actualizeaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const SC = require("../lib/smartbill-conta");
    const inapoi = /^[a-z_]+=[^<>"']*$/i.test(String((ctx.body || {}).inapoi || "")) ? String(ctx.body.inapoi) : "";
    const bucati = [];
    const planuri = await SC.aducePlanurile(0).catch((e) => [{ firma: "SmartBill Conta", adus: false, motiv: e.message }]);
    const aduse = planuri.filter((x) => x.adus);
    bucati.push(aduse.length ? `plan de conturi adus pentru ${aduse.length} ${aduse.length === 1 ? "firmă" : "firme"} (${aduse.reduce((t, x) => t + (x.conturi || 0), 0)} conturi)` : "planul de conturi nu s-a putut aduce" + (planuri[0] && planuri[0].motiv ? ": " + planuri[0].motiv : ""));
    const inv = SC.invataInFundal(3);
    bucati.push(inv.pornit ? "învățarea conturilor din ultimele 3 luni a pornit în fundal (câteva minute)" : "învățarea conturilor rula deja");
    // Prețurile care lipsesc de pe paleți se completează din ce știe ERP-ul (lib/pret-completare.js): fără ele, notele ies fără valoare.
    const pc = await require("../lib/pret-completare").completeaza({}).catch(() => null);
    if (pc && pc.scrise) bucati.push(`${pc.scrise} rânduri de palet au primit preț de intrare (${pc.ramase} rămân de pus de mână)`);
    try {
      const g = await NC.genereaza();
      bucati.push(`note: ${g.noi} noi, ${g.actualizate} recalculate, ${g.sterse || 0} scoase, ${g.neatinse} ținute de om`);
    } catch (e) {
      return redirect(ctx.res, `${BAZA}?${inapoi}&eroare=${encodeURIComponent("Notele n-au putut fi refăcute: " + e.message)}`);
    }
    redirect(ctx.res, `${BAZA}?${inapoi}&ok=${encodeURIComponent("Actualizat: " + bucati.join("; ") + ".")}`);
  });

  router.post(BAZA + "/invata", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const r = require("../lib/smartbill-conta").invataInFundal(3);
    redirect(ctx.res, `${BAZA}?ok=${encodeURIComponent(r.pornit ? "Am pornit citirea notelor din SmartBill Conta (ultimele 3 luni). Durează câteva minute; reîncarcă pagina după aceea." : "Citirea rulează deja.")}`);
  });

  router.post(BAZA + "/reguli", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const r = await NC.schimbaRegula(String(b.cheie || ""), b.cont_debit, b.cont_credit, ctx.user);
    redirect(ctx.res, `${BAZA}?reguli=1&${r.ok ? "ok=" + encodeURIComponent("Regula a fost salvată; notele propuse o urmează de acum.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  });

  // Conturile facturilor (Vali, 17.12.2026; lib/note-contabile.js, CONTURI_FACTURI).
  router.post(BAZA + "/conturi-facturi", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const r = await NC.schimbaContFactura(String(b.cheie || ""), b.cont, ctx.user);
    if (r.ok) await NC.genereaza().catch((e) => console.error("[note-contabile] generarea după contul facturilor:", e.message));
    redirect(ctx.res, `${BAZA}?reguli=1&${r.ok ? "ok=" + encodeURIComponent("Contul a fost salvat; notele propuse ale facturilor îl urmează de acum.") : "eroare=" + encodeURIComponent(r.eroare)}#conturi-facturi`);
  });

  // Reguli adăugate, șterse și puse înapoi (Vali, 14.12.2026). După fiecare, notele propuse se refac pe loc.
  const dupaRegula = async (ctx, r, mesaj) => {
    if (r.ok) await NC.genereaza().catch((e) => console.error("[note-contabile] generarea după regulă:", e.message));
    redirect(ctx.res, `${BAZA}?reguli=1&${r.ok ? "ok=" + encodeURIComponent(mesaj) : "eroare=" + encodeURIComponent(r.eroare)}`);
  };
  router.post(BAZA + "/reguli/adauga", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    await dupaRegula(ctx, await NC.adaugaRegula(b.operatiune, b.fel, b.cont_debit, b.cont_credit, ctx.user), "Regula a fost adăugată; notele propuse o urmează de acum.");
  });
  // Ruta NU se cheamă „…/sterge": server.js oprește orice POST pe „/sterge" pentru cine nu e administrator,
  // iar regulile le șterge și Ștefania (financiar). Vali, 14.12.2026: „Ștefania să poată șterge reguli până la capăt".
  router.post(BAZA + "/reguli/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    await dupaRegula(ctx, await NC.stergeRegula(String((ctx.body || {}).cheie || ""), ctx.user), "Regula a fost ștearsă: operațiunea nu mai face note pe felul ăsta de marfă. O găsești jos, la „Reguli șterse”, dacă vrei s-o pui înapoi.");
  });
  router.post(BAZA + "/reguli/repune", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    await dupaRegula(ctx, await NC.repuneRegula(String((ctx.body || {}).cheie || "")), "Regula e din nou în tabel, cu conturile din oficiu.");
  });

  router.get(BAZA + "/:id", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const n = await db.prepare("SELECT * FROM note_contabile WHERE id = ?").get(parseInt(ctx.params.id, 10) || 0);
    if (!n) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsită", active: "/financiar", body: "<p>Nota nu există.</p>" }));
    send(ctx.res, 200, await formular(ctx, n, "Modifică nota contabilă", `${BAZA}/${n.id}`, coadaDin(ctx.query)));
  });

  // Validarea și trimiterea unui singur rând din listă.
  router.post(BAZA + "/:id/valideaza", async (ctx) => {
    { const blocaj = ctx.user ? await CT.blocajNota(ctx.params.id) : ""; if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const ids = [...new Set(String(b.ids || ctx.params.id).split(/[^0-9]+/).filter(Boolean).map(Number))].slice(0, 2000);
    if (!ids.length) return redirect(ctx.res, `${BAZA}?${inapoiBun(b.inapoi)}`);
    const r = await db
      .prepare(`UPDATE note_contabile SET stare = 'validata', modificat_de = ?, modificat_la = ? WHERE id IN (${ids.join(",")}) AND stare <> 'validata' AND ABS(suma) >= 0.005 AND cont_debit NOT LIKE '473%' AND cont_credit NOT LIKE '473%' AND TRIM(cont_debit) <> '' AND TRIM(cont_credit) <> ''`)
      .run(ctx.user.nume || null, new Date().toISOString().slice(0, 19).replace("T", " "));
    let cate = r.changes || 0;
    // „Am verificat, validează" pe o sumă mare: ține minte cine a verificat fiecare notă (și pe cele deja validate la grămadă).
    if (String(b.mare || "") === "1") {
      const m = await db
        .prepare(`UPDATE note_contabile SET mare_verificata_de = ? WHERE id IN (${ids.join(",")}) AND stare = 'validata' AND mare_verificata_de IS NULL`)
        .run(ctx.user.nume || "om");
      cate = Math.max(cate, m.changes || 0);
    }
    redirect(ctx.res, `${BAZA}?${inapoiBun(b.inapoi)}&${cate ? "ok" : "eroare"}=${encodeURIComponent(cate ? `${cate === 1 ? "Nota a fost validată" : cate + " note au fost validate"}. De aici se poate trimite în Conta.` : "Nota nu se poate valida așa: n-are valoare sau are un cont de lămurit. Deschide „Modifică”, pune conturile și apasă „Salvează și validează”.")}`);
  });
  router.post(BAZA + "/:id/trimite", async (ctx) => {
    { const blocaj = ctx.user ? await CT.blocajNota(ctx.params.id) : ""; if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const r = await CT.trimiteUna(ctx.params.id, ctx.user);
    redirect(ctx.res, `${BAZA}?${inapoiBun(b.inapoi)}&${r.ok ? "ok" : "eroare"}=${encodeURIComponent(r.ok ? (r.deja ? "Nota e deja la rând pentru Conta." : `${r.note > 1 ? "Cele " + r.note + " note ale produsului sunt" : "Nota e"} la rând pentru SmartBill Conta. Starea devine „scrisă în Conta” doar după ce chiar e scrisă acolo; dacă nu se poate scrie, motivul apare sub stare.`) : "Nu s-a trimis: " + r.eroare)}`);
  });
  router.post(BAZA + "/:id/nu-e-in-conta", async (ctx) => {
    { const blocaj = ctx.user ? await CT.blocajNota(ctx.params.id) : ""; if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    if (!ctx.user || ctx.user.rol !== "admin") return json(ctx, 403, { eroare: "Doar administratorul." });
    json(ctx, 200, await CT.nuMaiEInConta(ctx.params.id, ctx.user));
  });

  router.post(BAZA + "/:id", async (ctx) => {
    { const blocaj = ctx.user ? await CT.blocajNota(ctx.params.id) : ""; if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const inapoi = inapoiBun(b.inapoi);
    const r = await NC.modifica(ctx.params.id, b, ctx.user);
    if (!r.ok) return redirect(ctx.res, `${BAZA}/${parseInt(ctx.params.id, 10) || 0}?${inapoi}&eroare=${encodeURIComponent(r.eroare)}`);
    // Modificare de grupă (rândul strâns pe produs): conturile primei mișcări trec pe toate celelalte ale grupei.
    let peGrup = 0;
    if (/^\d+(\.\d+)+$/.test(String(b.grup || ""))) {
      const prima = parseInt(ctx.params.id, 10) || 0;
      const ids = [...new Set(String(b.grup).split(".").map(Number))].filter((x) => x && x !== prima).slice(0, 400);
      const eu = await db.prepare("SELECT cont_debit, cont_credit, operatiune, COALESCE(produs, '') AS produs FROM note_contabile WHERE id = ?").get(prima);
      if (eu && ids.length) {
        // Doar mișcările aceleiași operațiuni și ale aceluiași produs: lista vine din adresă, nu se ia pe încredere.
        const u = await db
          .prepare(`UPDATE note_contabile SET cont_debit = ?, cont_credit = ?, stare = ?, modificat_de = ?, modificat_la = ?${b.valideaza === "1" ? ", mare_verificata_de = ?" : ""} WHERE id IN (${ids.join(",")}) AND operatiune = ? AND COALESCE(produs, '') = ?`)
          .run(...[eu.cont_debit, eu.cont_credit, b.valideaza === "1" ? "validata" : "modificata", ctx.user.nume || null, new Date().toISOString().slice(0, 19).replace("T", " ")].concat(b.valideaza === "1" ? [ctx.user.nume || "om"] : []), eu.operatiune, eu.produs);
        peGrup = u.changes || 0;
      }
    }
    // „Salvează și validează" din pagina notei e verificarea omului și pentru o sumă mare.
    if (b.valideaza === "1") await db.prepare("UPDATE note_contabile SET mare_verificata_de = ? WHERE id = ? AND stare = 'validata'").run(ctx.user.nume || "om", parseInt(ctx.params.id, 10) || 0).catch(() => null);
    const despreSchimbare = r.schimbata ? ` Nota s-a schimbat: ${r.schimbata}.` : "";
    const despreFactura = despreSchimbare + (r.factura ? ` Legată de factura ${r.factura.document}: rămas de asociat ${money(r.factura.rest)}${r.depasit ? " — ATENȚIE, notele legate depășesc valoarea facturii cu " + money(r.depasit) : ""}.` : "");
    redirect(ctx.res, `${BAZA}?${inapoi}&ok=${encodeURIComponent((b.valideaza === "1" ? "Nota a fost validată." : "Nota a fost modificată.") + (peGrup ? ` Conturile au trecut și pe celelalte ${peGrup} mișcări ale produsului.` : "") + despreFactura)}`);
  });

  router.post(BAZA + "/:id/propunere", async (ctx) => {
    { const blocaj = ctx.user ? await CT.blocajNota(ctx.params.id) : ""; if (blocaj) return redirect(ctx.res, `${BAZA}?conta=1&eroare=${encodeURIComponent(blocaj)}`); }
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const inapoi = inapoiBun((ctx.body || {}).inapoi);
    const r = await NC.laPropunere(ctx.params.id);
    redirect(ctx.res, `${BAZA}?${inapoi}&${r.ok ? "ok=" + encodeURIComponent("Nota s-a întors la propunerea ERP-ului.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  });
}

module.exports = { register };
