"use strict";
// Configurări → SmartBill Conta: legătura directă, prin API, cu SmartBill Conta
// (lib/smartbill-conta.js). Doar administratorul. Aici se scrie o singură dată
// contul, se alege firma și se citește balanța fără browser și fără fișier.
// Parola nu se afișează niciodată înapoi și nu ajunge în adresa paginii.
const { esc, money, layout, table } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const SC = require("../lib/smartbill-conta");

const eAdmin = (u) => !!(u && u.rol === "admin");
const zi = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? String(s) : "");
const dataRo = (s) => (zi(String(s || "").slice(0, 10)) ? String(s).slice(0, 10).split("-").reverse().join(".") : String(s || ""));

// Luna trecută, întreagă: perioada din oficiu a balanței.
function lunaTrecuta() {
  const a = new Date();
  const sf = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), 0));
  const inc = new Date(Date.UTC(sf.getUTCFullYear(), sf.getUTCMonth(), 1));
  return { de: inc.toISOString().slice(0, 10), la: sf.toISOString().slice(0, 10) };
}

function subnav() {
  return `<div class="subnav">
    <a href="/configurari/date" class="subnav-link">Date importate</a>
    <a href="/configurari/smartbill-conta" class="subnav-link activ">SmartBill Conta (API)</a>
    <a href="/rapoarte/balanta/istoric" class="subnav-link">Balanțe istorice</a>
    <a href="/rapoarte/indicatori" class="subnav-link">Indicatori financiari</a>
  </div>`;
}

function register(router) {
  router.get("/configurari/smartbill-conta", async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, layout({ user: ctx.user, title: "Fără acces", active: "/configurari", body: "<p>Legătura cu SmartBill Conta o vede doar administratorul.</p>" }));
    const s = await SC.stare();
    const q = ctx.query || {};
    const per = { de: zi(q.de) || lunaTrecuta().de, la: zi(q.la) || lunaTrecuta().la };
    const mesaj = q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : "";
    const eroare = q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : "";

    // Balanța se citește doar la cerere (butonul „Citește balanța"), nu la fiecare deschidere a paginii.
    let previzualizare = "";
    if (q.citeste === "1" && s.conectat) {
      try {
        const b = await SC.balanta({ de: per.de, la: per.la, analitica: q.analitica === "1" });
        const dif = Math.abs(b.totalSfD - b.totalSfC);
        previzualizare = `
          <div class="detail-box" data-balanta-api style="border-left:4px solid ${dif < 0.05 ? "var(--success,#1a7f37)" : "var(--danger)"}">
            <strong>Balanța ${dataRo(b.deLa)} – ${dataRo(b.panaLa)}</strong>: ${b.conturi.length} conturi, citite în ${b.pagini} ${b.pagini === 1 ? "pagină" : "pagini"}.
            Solduri finale: debit <b>${money(b.totalSfD)}</b>, credit <b>${money(b.totalSfC)}</b>
            ${dif < 0.05 ? '<span class="badge verde">se închide</span>' : `<span class="badge rosu">diferență ${money(dif)}</span>`}
            <form method="post" action="/configurari/smartbill-conta/balanta" class="inline-form" style="margin-top:8px">
              <input type="hidden" name="de" value="${per.de}"><input type="hidden" name="la" value="${per.la}">
              <input type="hidden" name="analitica" value="${q.analitica === "1" ? "1" : ""}">
              <button class="btn small" type="submit" data-salveaza-balanta>Salvează în Balanțe istorice (${esc(SC.eticheta(b.deLa, b.panaLa))})</button>
              <span style="font-size:12px;color:var(--text-muted)">Înlocuiește balanța cu aceeași etichetă, dacă există.</span>
            </form>
          </div>
          ${table(
            ["Cont", "Denumire", "SI debit", "SI credit", "Rulaj D", "Rulaj C", "Total sume D", "Total sume C", "SF debit", "SF credit"],
            b.conturi.slice(0, 400).map((c) => [esc(c.cont), esc(c.denumire), money(c.siD), money(c.siC), money(c.rD), money(c.rC), money(c.tsD), money(c.tsC), money(c.sfD), money(c.sfC)])
          )}`;
      } catch (e) {
        previzualizare = `<div class="flash" role="alert" data-balanta-eroare style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">Balanța nu s-a putut citi: ${esc(e.message)}</div>`;
      }
    }

    const body = `
      ${subnav()}
      ${mesaj}${eroare}
      <div class="detail-box" style="max-width:860px">
        <h2 style="margin-top:0">SmartBill Conta, direct prin API</h2>
        <p style="font-size:13px">ERP-ul citește din SmartBill Conta balanța de verificare, fișa contului, notele contabile și planul de conturi,
        fără browser și fără fișiere. API-ul e <b>doar de citire</b>: de aici nu se poate crea, modifica sau șterge nimic în contabilitate.</p>
        <p style="font-size:13px" data-stare-conta>${
          s.conectat
            ? `<span class="badge verde">conectat</span> ca <b>${esc(s.user)}</b>${s.expira ? ` · tokenul e valabil până la ${esc(dataRo(s.expira))} și se reînnoiește singur` : ""}`
            : '<span class="badge rosu">neconectat</span> Scrie mai jos utilizatorul și parola de SmartBill Conta.'
        }${s.ultima ? `<br><span style="color:var(--text-muted)">Ultima operație (${esc(s.ultima.la)}): ${esc(s.ultima.mesaj)}</span>` : ""}</p>
      </div>

      <h2>${s.conectat ? "Schimbă contul" : "Conectează"}</h2>
      <form class="form" method="post" action="/configurari/smartbill-conta/cont" style="max-width:520px" autocomplete="off">
        <label class="field"><span>Utilizator SmartBill Conta (email)</span><input type="text" name="utilizator" value="${esc(s.user)}" required autocomplete="off"></label>
        <label class="field"><span>Parola</span><input type="password" name="parola" required autocomplete="new-password"></label>
        <p class="explic" style="font-size:12px">Parola se ține cifrată în baza de date a ERP-ului și nu se mai afișează nicăieri. Dacă se poate, folosește un utilizator de Conta făcut anume pentru ERP.</p>
        <div class="form-actions"><button class="btn" type="submit" data-conecteaza>Conectează și verifică</button></div>
      </form>
      ${
        s.conectat
          ? `<form method="post" action="/configurari/smartbill-conta/deconecteaza" class="inline-form" style="margin-top:6px" onsubmit="return confirm('Ștergi din ERP utilizatorul, parola și tokenul de SmartBill Conta?')"><button class="link-btn" type="submit">Deconectează și șterge contul din ERP</button></form>`
          : ""
      }

      ${
        s.conectat
          ? `<h2>Firma</h2>
             <form method="post" action="/configurari/smartbill-conta/firma" class="filtre">
               <select name="custCompanyId" required>
                 ${s.firme.map((f) => `<option value="${esc(f.custCompanyId)}"${s.firma && s.firma.custCompanyId === f.custCompanyId ? " selected" : ""}>${esc(f.nume)}${f.cif ? " · " + esc(f.cif) : ""}</option>`).join("")}
               </select>
               <button class="btn secondary" type="submit">Folosește firma asta</button>
               ${s.firma ? `<span style="font-size:13px">Din oficiu: <b>${esc(s.firma.nume)}</b></span>` : '<span style="font-size:13px">Din oficiu: firma implicită din ERP, găsită după CUI</span>'}
               <div style="font-size:12px;color:var(--text-muted);flex-basis:100%">Nu trebuie aleasă de fiecare dată: citirile își iau singure firma (după CUI-ul firmei din ERP). Aici e doar firma folosită când o citire nu spune pe care e.</div>
             </form>`
          : ""
      }

      ${
        s.conectat
          ? `<h2>Balanța de verificare</h2>
             <form method="get" action="/configurari/smartbill-conta" class="filtre">
               <input type="hidden" name="citeste" value="1">
               <label>de la <input type="date" name="de" value="${per.de}" required></label>
               <label>până la <input type="date" name="la" value="${per.la}" required></label>
               <label style="font-weight:400"><input type="checkbox" name="analitica" value="1"${q.analitica === "1" ? " checked" : ""} style="width:auto"> analitică</label>
               <button class="btn" type="submit" data-citeste-balanta>Citește balanța</button>
             </form>
             <p class="explic" style="font-size:12px">Pentru indicatori se folosește balanța de la 1 ianuarie până la sfârșitul lunii (ex. 01.01 – 30.11). Citirea durează câteva secunde.</p>
             ${previzualizare}`
          : ""
      }
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "SmartBill Conta (API)", active: "/configurari", body }));
  });

  const doarAdmin = (ctx) => {
    if (!ctx.user) { redirect(ctx.res, "/login"); return false; }
    if (!eAdmin(ctx.user)) { redirect(ctx.res, "/configurari/smartbill-conta"); return false; }
    return true;
  };
  const inapoi = (ctx, k, text, rest) => redirect(ctx.res, `/configurari/smartbill-conta?${k}=${encodeURIComponent(text)}${rest || ""}`);

  // CITIRI BRUTE, ca JSON, pentru administrator: planul de conturi, notele contabile, fișa unui cont
  // și balanța oricărei firme la care are acces utilizatorul. Doar citire; nimic nu se ține minte.
  const json = (ctx, cod, date) => { ctx.res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); ctx.res.end(JSON.stringify(date)); };
  const citire = (cale, f) =>
    router.get(cale, async (ctx) => {
      if (!eAdmin(ctx.user)) return json(ctx, 403, { eroare: "Doar administratorul." });
      try { json(ctx, 200, await f(ctx.query || {})); } catch (e) { json(ctx, e.cod === 400 || e.cod === 401 ? e.cod : 502, { eroare: e.message }); }
    });
  citire("/configurari/smartbill-conta/firme.json", async () => ({ firme: await SC.firmeLegate() }));
  citire("/configurari/smartbill-conta/conturi.json", async (q) => ({ conturi: await SC.conturi(String(q.q || ""), q.firma) }));
  citire("/configurari/smartbill-conta/balanta.json", async (q) => SC.balanta({ de: zi(q.de), la: zi(q.la), analitica: q.analitica === "1", firma: q.firma }));
  citire("/configurari/smartbill-conta/fisa.json", async (q) => SC.fisaCont({ simbol: String(q.cont || ""), de: zi(q.de), la: zi(q.la), firma: q.firma }));
  citire("/configurari/smartbill-conta/tranzactii.json", async (q) => {
    let filtre = [];
    try { filtre = q.filtre ? JSON.parse(String(q.filtre)) : []; } catch (e) { filtre = []; }
    return SC.tranzactii({ de: zi(q.de), la: zi(q.la), firma: q.firma, maxim: Math.min(20000, parseInt(q.maxim, 10) || 2000), filtre, coloane: q.coloane ? String(q.coloane).split(",").map((x) => x.trim()).filter(Boolean) : null, tintaData: q.tinta, cuCiorne: q.ciorne === "1" });
  });

  router.post("/configurari/smartbill-conta/cont", async (ctx) => {
    if (!doarAdmin(ctx)) return;
    const b = ctx.body || {};
    const r = await SC.conecteaza(b.utilizator, b.parola, ctx.user.nume);
    if (!r.ok) return inapoi(ctx, "eroare", r.eroare);
    inapoi(ctx, "ok", `Conectat la SmartBill Conta. ${r.firme.length === 1 ? "Firma: " + r.firme[0].nume + "." : r.firme.length + " firme disponibile — alege una mai jos."}`);
  });

  router.post("/configurari/smartbill-conta/deconecteaza", async (ctx) => {
    if (!doarAdmin(ctx)) return;
    await SC.deconecteaza();
    inapoi(ctx, "ok", "Contul de SmartBill Conta a fost șters din ERP.");
  });

  router.post("/configurari/smartbill-conta/firma", async (ctx) => {
    if (!doarAdmin(ctx)) return;
    const r = await SC.alegeFirma((ctx.body || {}).custCompanyId);
    inapoi(ctx, r.ok ? "ok" : "eroare", r.ok ? `Se citește firma ${r.firma.nume}.` : r.eroare);
  });

  router.post("/configurari/smartbill-conta/balanta", async (ctx) => {
    if (!doarAdmin(ctx)) return;
    const b = ctx.body || {};
    const de = zi(b.de), la = zi(b.la);
    if (!de || !la) return inapoi(ctx, "eroare", "Perioada nu e bună.");
    try {
      const bal = await SC.balanta({ de, la, analitica: b.analitica === "1" });
      const r = await SC.salveazaInIstoric(bal);
      if (!r.ok) return inapoi(ctx, "eroare", r.eroare);
      inapoi(ctx, "ok", `Balanța „${r.eticheta}” a fost salvată în Balanțe istorice: ${r.conturi} conturi, citite din SmartBill Conta prin API.`, `&de=${de}&la=${la}`);
    } catch (e) {
      inapoi(ctx, "eroare", "Balanța nu s-a putut citi: " + e.message);
    }
  });
}

module.exports = { register, lunaTrecuta };
