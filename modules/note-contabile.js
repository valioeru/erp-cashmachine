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
const STARI = { propusa: '<span class="badge gri">propusă</span>', modificata: '<span class="badge galben">modificată</span>', validata: '<span class="badge verde">validată</span>' };
const BAZA = "/financiar/note-contabile";

async function conturiCunoscute() {
  // Întâi conturile din SmartBill Conta (fără analiticele pe parteneri, care sunt mii), apoi planul general.
  const conta = await db.prepare("SELECT DISTINCT simbol, denumire FROM conta_conturi WHERE partener_cif IS NULL ORDER BY simbol LIMIT 1500").all().catch(() => []);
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
    const gen = await NC.genereaza().catch((e) => { console.error("[note-contabile] generarea:", e.message); return { eroare: e.message }; });
    const f = await FF.citeste(q);
    const operatiune = NC.OPERATIUNI[q.operatiune] ? String(q.operatiune) : "";
    const stare = STARI[q.stare] ? String(q.stare) : "";
    const AFISATE = 3000;
    const note = await NC.lista({ firma: f.firma, de: f.de, la: f.la, operatiune, stare, limita: AFISATE });
    const rez = await NC.rezumat({ firma: f.firma, de: f.de, la: f.la, operatiune, stare });
    const total = rez.suma;
    const centr = rez.centralizator;
    const faraValoare = rez.fara;
    const reguli = await NC.reguli();
    const coada = `${FF.coada(f)}${operatiune ? "&operatiune=" + operatiune : ""}${stare ? "&stare=" + stare : ""}`;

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
      <div class="cards">
        <div class="card"><div class="label">Note în perioadă · ${esc(f.firmaNume)}</div><div class="value" data-cate-note>${rez.note}</div><div style="font-size:12px">${dataRo(f.de)} – ${dataRo(f.la)}</div></div>
        <div class="card"><div class="label">Valoare totală</div><div class="value">${money(total)}</div></div>
        <div class="card"><div class="label">Fără valoare</div><div class="value"${faraValoare ? ' style="color:#b3261e"' : ""}>${faraValoare}</div><div style="font-size:12px">paleți fără preț de intrare sau cost necalculat</div></div>
        <div class="card"><div class="label">Aduse la zi acum</div><div class="value">${gen.eroare ? "—" : (gen.noi || 0) + (gen.actualizate || 0)}</div><div style="font-size:12px">${gen.eroare ? "" : `${gen.noi || 0} noi, ${gen.actualizate || 0} recalculate, ${gen.neatinse || 0} ținute de om`}</div></div>
      </div>

      <h2>Centralizator pe conturi</h2>
      ${centr.length ? table(["Debit", "Credit", "Note", "Sumă"], centr.map((c) => [`<b>${esc(c.debit)}</b>`, `<b>${esc(c.credit)}</b>`, c.note, money(c.suma)])) : '<p style="color:var(--text-muted)">Nicio notă în perioada aleasă.</p>'}

      <h2 style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap">Notele <a class="btn small secondary" href="${BAZA}/export.csv?${coada}">Descarcă CSV</a> <a class="btn small secondary" href="${BAZA}/noua?${FF.coada(f)}">+ Notă scrisă de mână</a></h2>
      ${rez.note > note.length ? `<p style="font-size:13px;color:var(--text-muted)" data-doar-primele>Se văd cele mai noi ${note.length} din ${rez.note} note; totalurile și centralizatorul le cuprind pe toate. Îngustează filtrul sau descarcă CSV-ul pentru restul.</p>` : ""}
      ${
        note.length
          ? table(
              ["Data", "Document", "Operațiune", "Explicație", "Debit", "Credit", "Sumă", "Firma", "Stare", ""],
              note.map((n) => [
                dataRo(n.data),
                esc(n.document || "—") + (n.factura_id ? `<div style="font-size:11.5px" data-factura-asociata><a href="/facturi/${n.factura_id}">factura ${esc(n.factura_asociata || "#" + n.factura_id)}</a></div>` : ""),
                esc(NC.OPERATIUNI[n.operatiune] || n.operatiune),
                `<span style="font-size:12.5px">${esc(n.explicatie || "")}</span>`,
                `<b>${esc(n.cont_debit)}</b>`,
                `<b>${esc(n.cont_credit)}</b>`,
                Math.abs(Number(n.suma)) >= 0.005 ? (Number(n.suma) < 0 ? `<span style="color:#b3261e">${money(n.suma)}</span>` : money(n.suma)) : '<span class="badge rosu">fără valoare</span>',
                esc(n.firma || "—"),
                (STARI[n.stare] || esc(n.stare)) + (n.modificat_de ? `<div style="font-size:11px;color:var(--text-muted)">${esc(n.modificat_de)}, ${esc(String(n.modificat_la || "").slice(0, 16))}</div>` : ""),
                `<a class="btn small secondary" href="${BAZA}/${n.id}?${coada}" data-modifica-nota="${n.id}">Modifică</a>`,
              ]),
              { filtre: "note-contabile", cauta: true }
            )
          : ""
      }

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
            `<form id="regula-${esc(r.cheie)}" method="post" action="${BAZA}/reguli" class="inline-form"><input type="hidden" name="cheie" value="${esc(r.cheie)}"><button class="btn small secondary" type="submit">Salvează</button></form>${r.schimbat ? ` <span class="badge galben" title="din oficiu: ${esc(r.implicit.join(" = "))}">schimbată${r.de ? " de " + esc(r.de) : ""}</span>` : ""}`,
          ])
        )}
      </details>
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Note contabile", active: "/financiar", body }));
  });

  router.get(BAZA + "/export.csv", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const q = ctx.query || {};
    const f = await FF.citeste(q);
    const note = await NC.lista({ firma: f.firma, de: f.de, la: f.la, operatiune: q.operatiune, stare: q.stare });
    const c = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const linii = [["Data", "Document", "Operatiune", "Explicatie", "Cont debit", "Cont credit", "Suma", "Firma", "Stare"].join(";")].concat(
      note.map((n) => [n.data, c(n.document), c(NC.OPERATIUNI[n.operatiune] || n.operatiune), c(n.explicatie), n.cont_debit, n.cont_credit, String(Number(n.suma || 0).toFixed(2)).replace(".", ","), c(n.firma), n.stare].join(";"))
    );
    ctx.res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="note-contabile-${f.de}-${f.la}.csv"` });
    ctx.res.end("﻿" + linii.join("\r\n"));
  });

  const formular = async (ctx, n, titlu, actiune, inapoi) => {
    const firme = await FF.firme();
    // Factura asociată (Vali, 14.12.2026): o factură poate ține mai multe note; din valoarea ei se scade ce s-a asociat.
    const optF = (x) => `#${x.id} · ${x.document} · ${x.partener} · ${x.directie === "achizitie" ? "furnizor" : "emisă"} ${dataRo(x.data)} · fără TVA ${money(x.net)} · rămas ${money(x.rest)}`;
    const asociata = n.id && n.factura_id ? await NC.facturaCuRest(n.factura_id) : null;
    const cauta = String((ctx.query && ctx.query.cauta_factura) || "").trim();
    const candidate = n.id ? await NC.facturiDeAsociat({ partenerId: n.partener_id, cauta }) : [];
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
      ${ctx.query && ctx.query.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.eroare))}</div>` : ""}
      ${n.id ? `<div class="detail-box" style="max-width:720px"><strong>${esc(NC.OPERATIUNI[n.operatiune] || n.operatiune)}</strong> · ${esc(n.document || "")}<div style="font-size:13px">${esc(n.explicatie || "")}</div>
        <div style="font-size:12px;color:var(--text-muted)">Stare: ${n.stare}${n.modificat_de ? ` · ${esc(n.modificat_de)}, ${esc(String(n.modificat_la || "").slice(0, 16))}` : ""}. O notă modificată sau validată nu mai e recalculată de ERP.</div></div>` : ""}
      ${await conturiCunoscute()}
      <form class="form" method="post" action="${actiune}" style="max-width:720px">
        <input type="hidden" name="inapoi" value="${esc(inapoi)}">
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
      </form>` : ""}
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

  router.get(BAZA + "/:id", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const n = await db.prepare("SELECT * FROM note_contabile WHERE id = ?").get(parseInt(ctx.params.id, 10) || 0);
    if (!n) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsită", active: "/financiar", body: "<p>Nota nu există.</p>" }));
    send(ctx.res, 200, await formular(ctx, n, "Modifică nota contabilă", `${BAZA}/${n.id}`, coadaDin(ctx.query)));
  });

  router.post(BAZA + "/:id", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const inapoi = inapoiBun(b.inapoi);
    const r = await NC.modifica(ctx.params.id, b, ctx.user);
    if (!r.ok) return redirect(ctx.res, `${BAZA}/${parseInt(ctx.params.id, 10) || 0}?${inapoi}&eroare=${encodeURIComponent(r.eroare)}`);
    const despreSchimbare = r.schimbata ? ` Nota s-a schimbat: ${r.schimbata}.` : "";
    const despreFactura = despreSchimbare + (r.factura ? ` Legată de factura ${r.factura.document}: rămas de asociat ${money(r.factura.rest)}${r.depasit ? " — ATENȚIE, notele legate depășesc valoarea facturii cu " + money(r.depasit) : ""}.` : "");
    redirect(ctx.res, `${BAZA}?${inapoi}&ok=${encodeURIComponent((b.valideaza === "1" ? "Nota a fost validată." : "Nota a fost modificată.") + despreFactura)}`);
  });

  router.post(BAZA + "/:id/propunere", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!poate(ctx.user)) return redirect(ctx.res, "/");
    const inapoi = inapoiBun((ctx.body || {}).inapoi);
    const r = await NC.laPropunere(ctx.params.id);
    redirect(ctx.res, `${BAZA}?${inapoi}&${r.ok ? "ok=" + encodeURIComponent("Nota s-a întors la propunerea ERP-ului.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  });
}

module.exports = { register };
