"use strict";
// Raportul „Mișcări de stoc pe produs" — Rapoarte → Operațional.
//
// CEREREA LUI VALI, 02.12.2026: „Fă un raport cu mișcări stocuri per produs și
// cu breakdown pe comenzi la click pe stocuri. În rapoarte." · „Cu filtru pe
// perioadă etc. și afișat luna în curs standard."
//
// Două pagini:
//   /rapoarte/miscari-stoc            — toate produsele, pe perioada aleasă
//                                       (implicit luna în curs)
//   /rapoarte/miscari-stoc/:produs    — un produs: defalcarea pe comenzi și
//                                       toate mișcările lui, una sub alta
// Socoteala e în lib/miscari-stoc.js. Raportul doar citește.

const MS = require("../lib/miscari-stoc");
const { esc, table } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const { perioadaDin, chipuriPerioada } = require("../lib/perioada");

const RUTA = "/rapoarte/miscari-stoc";
const text = (v) => String(v === null || v === undefined ? "" : v).trim();
const cant = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const ro = (zi) => text(zi).slice(0, 10).split("-").reverse().join(".");
const cuUm = (v, um) => (Math.abs(Number(v)) > MS.EPS ? `${cant(v)}${um ? " " + esc(um) : ""}` : '<span style="color:var(--text-muted)">—</span>');
const fara = (s) => text(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// Bara de filtre: perioada (butoane + de la / până la), căutarea și ce se arată.
function filtre(ctx, per, actiune, extra) {
  const q = ctx.query || {};
  return `<form method="get" action="${actiune}" class="toolbar" data-filtre-miscari style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:10px 0">
      <div style="display:flex;flex-wrap:wrap;gap:6px">${chipuriPerioada(per.cheie)}</div>
      <label class="field" style="margin:0"><span>De la</span><input type="date" name="de_la" value="${esc(per.de)}"></label>
      <label class="field" style="margin:0"><span>Până la</span><input type="date" name="pana_la" value="${esc(per.la > per.azi && per.cheie !== "custom" ? per.la : per.la)}"></label>
      <button type="submit" name="perioada" value="custom" class="btn secondary small">Aplică perioada</button>
      ${extra || ""}
    </form>
    <p style="color:var(--text-muted);font-size:13px;margin:0 0 10px" data-perioada>Perioada: <b>${esc(ro(per.de))} – ${esc(ro(per.la))}</b> (${esc(per.eticheta)})</p>`;
}
const qsPer = (per) => (per.cheie === "custom" ? `perioada=custom&de_la=${per.de}&pana_la=${per.la}` : `perioada=${encodeURIComponent(per.cheie)}`);

function register(router) {
  const { pagina } = require("./rapoarte");

  router.get("/rapoarte/miscari-stoc", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const per = perioadaDin(q, "luna_curenta");
    const cauta = text(q.q).slice(0, 80);
    const arata = ["miscate", "toate", "comenzi"].includes(text(q.arata)) ? text(q.arata) : "miscate";
    const d = await MS.citeste();
    let randuri = MS.rezumat(d.miscari, per.de, per.la, d.produse, d.stocReal);
    const total = randuri.length;
    if (arata === "miscate") randuri = randuri.filter((r) => r.miscari > 0);
    if (arata === "comenzi") randuri = randuri.filter((r) => r.peComenzi > MS.EPS);
    if (cauta) { const c = fara(cauta); randuri = randuri.filter((r) => fara(r.denumire + " " + r.cod).includes(c)); }
    const nepotrivite = randuri.filter((r) => r.nepotrivire).length;
    const leg = (r) => `${RUTA}/${r.produs_id}?${qsPer(per)}${r.um ? "&um=" + encodeURIComponent(r.um) : ""}`;

    const extra = `<label class="field" style="margin:0"><span>Produs</span><input type="search" name="q" value="${esc(cauta)}" placeholder="denumire sau cod" style="width:200px"></label>
      <label class="field" style="margin:0"><span>Arată</span><select name="arata" onchange="this.form.querySelector('[data-aplica]').click()">
        <option value="miscate"${arata === "miscate" ? " selected" : ""}>doar produsele cu mișcări în perioadă</option>
        <option value="comenzi"${arata === "comenzi" ? " selected" : ""}>doar cele ieșite pe comenzi</option>
        <option value="toate"${arata === "toate" ? " selected" : ""}>toate produsele din CT-Park</option></select></label>
      <button type="submit" name="perioada" value="${esc(per.cheie)}" class="btn small" data-aplica>Caută</button>`;
    const tabel = randuri.length
      ? table(
          ["Produs", "Stoc la început", "Intrat", "Ieșit", "din care pe comenzi", "Producție", "Consum intern", "Altele", "Corecții", "Stoc la sfârșit", "Stoc acum"],
          randuri.map((r) => [
            `<a href="${esc(leg(r))}" data-produs="${r.produs_id}"><b>${esc(r.denumire)}</b></a>${r.cod ? `<div style="color:var(--text-muted);font-size:12px">${esc(r.cod)}</div>` : ""}`,
            cuUm(r.inceput, r.um),
            r.intrat > MS.EPS ? `<span style="color:var(--success,#15803d)">+${cant(r.intrat)}</span>` : cuUm(0),
            r.iesit > MS.EPS ? `<a href="${esc(leg(r))}#miscari" style="color:var(--danger,#b42318)">−${cant(r.iesit)}</a>` : cuUm(0),
            r.peComenzi > MS.EPS ? `<a href="${esc(leg(r))}#comenzi" title="Vezi comenzile">${cant(r.peComenzi)}</a><div style="color:var(--text-muted);font-size:12px">${r.nrComenzi} ${r.nrComenzi === 1 ? "comandă" : "comenzi"}</div>` : cuUm(0),
            cuUm(r.productie), cuUm(r.consum), cuUm(r.fulfillment + r.altele),
            Math.abs(r.corectii) > MS.EPS ? `${r.corectii > 0 ? "+" : "−"}${cant(Math.abs(r.corectii))}` : cuUm(0),
            cuUm(r.sfarsit, r.um),
            `<a href="${esc(leg(r))}" title="Vezi mișcările și comenzile"><b>${cant(r.acum)}</b>${r.um ? " " + esc(r.um) : ""}</a>${r.nepotrivire ? `<div style="color:#b45309;font-size:12px" data-nepotrivire title="Suma mișcărilor nu dă stocul de pe paleți: cel mai probabil un palet scos fără ieșire scrisă.">mișcările dau ${cant(r.acum + r.nepotrivire)}</div>` : ""}`,
          ])
        )
      : `<p style="color:var(--text-muted)" data-nimic>Nicio mișcare de stoc ${cauta ? "pentru „" + esc(cauta) + "” " : ""}în perioada aleasă.</p>`;
    const suma = (k) => randuri.reduce((s, r) => s + r[k], 0);
    const body = `
      <p style="max-width:880px;color:var(--text-muted)">Ce a intrat și ce a ieșit din CT-Park, pe produs: intrări de paleți și adăugări, ieșiri (pe comenzi, în producție, consum intern), corecții de cantitate. Dă click pe un produs sau pe stocul lui ca să vezi toate mișcările și <b>defalcarea pe comenzi</b>.</p>
      ${filtre(ctx, per, RUTA, extra)}
      <div class="cards">
        <div class="card"><div class="label">Produse arătate</div><div class="value">${randuri.length}</div><div style="font-size:12px">din ${total} cu istoric în CT-Park</div></div>
        <div class="card"><div class="label">Mișcări în perioadă</div><div class="value">${suma("miscari")}</div></div>
        <div class="card"><div class="label">Produse ieșite pe comenzi</div><div class="value">${randuri.filter((r) => r.peComenzi > MS.EPS).length}</div></div>
      </div>
      ${nepotrivite ? `<p class="badge galben" style="display:inline-block;white-space:normal;max-width:880px;line-height:1.5" data-nepotriviri>La ${nepotrivite} ${nepotrivite === 1 ? "produs" : "produse"} suma mișcărilor nu dă stocul de pe paleți (scris sub „Stoc acum”). De obicei e un palet scos din depozit fără ieșire scrisă. „Stoc acum” e cel numărat de pe paleți.</p>` : ""}
      <div style="overflow-x:auto">${tabel}</div>
      <p style="color:var(--text-muted);font-size:12px;margin-top:8px">Cantitățile sunt în unitatea de pe palet; un produs ținut în două unități apare pe două rânduri. „Stoc la început” și „la sfârșit” sunt socotite din mișcări, la capetele perioadei.</p>`;
    send(ctx.res, 200, pagina(ctx, "Mișcări de stoc pe produs", RUTA, body));
  });

  router.get("/rapoarte/miscari-stoc/:produs", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const pid = parseInt(ctx.params.produs, 10);
    if (!(pid > 0)) return redirect(ctx.res, RUTA);
    const q = ctx.query || {};
    const per = perioadaDin(q, "luna_curenta");
    const d = await MS.citeste(pid);
    const produs = d.produse.get(pid) || { denumire: "produs #" + pid, cod: "" };
    const rez = MS.rezumat(d.miscari, per.de, per.la, d.produse, d.stocReal);
    const umAleasa = MS.umCurat(q.um);
    const inPerioada = d.miscari.filter((m) => m.data >= per.de && m.data <= per.la);
    const comenzi = MS.peComenzi(d.miscari, per.de, per.la);
    const poateComanda = (() => { try { return require("../lib/auth").poateAccesa(ctx.user, "/comenzi"); } catch (e) { return true; } })();
    const poateAviz = (() => { try { return require("../lib/auth").poateAccesa(ctx.user, "/avize"); } catch (e) { return false; } })();

    const cartonase = rez.length
      ? `<div class="cards">${rez.map((r) => `<div class="card"${umAleasa && r.um === umAleasa ? ' style="outline:2px solid var(--primary,#2f5d9c)"' : ""} data-rezumat="${esc(r.um)}">
          <div class="label">Stoc acum${rez.length > 1 ? " · " + esc(r.um || "fără unitate") : ""}</div><div class="value">${cant(r.acum)}${r.um ? ` <span style="font-size:14px">${esc(r.um)}</span>` : ""}</div>
          <div style="font-size:12px;line-height:1.6">la început ${cant(r.inceput)} · intrat <span style="color:var(--success,#15803d)">+${cant(r.intrat)}</span> · ieșit <span style="color:var(--danger,#b42318)">−${cant(r.iesit)}</span>${Math.abs(r.corectii) > MS.EPS ? ` · corecții ${r.corectii > 0 ? "+" : "−"}${cant(Math.abs(r.corectii))}` : ""} · la sfârșit ${cant(r.sfarsit)}
            <br>ieșit pe comenzi <b>${cant(r.peComenzi)}</b>${r.productie > MS.EPS ? ` · producție ${cant(r.productie)}` : ""}${r.consum > MS.EPS ? ` · consum intern ${cant(r.consum)}` : ""}${r.fulfillment + r.altele > MS.EPS ? ` · altele ${cant(r.fulfillment + r.altele)}` : ""}
            ${r.nepotrivire ? `<br><span style="color:#b45309">mișcările dau ${cant(r.acum + r.nepotrivire)} — un palet a ieșit fără ieșire scrisă</span>` : ""}</div></div>`).join("")}</div>`
      : "";
    const tabelComenzi = comenzi.length
      ? table(
          ["Comanda", "Client", "Cantitate ieșită", "Ieșiri", "Când", "Aviz"],
          comenzi.map((c) => [
            c.comanda_id && poateComanda ? `<a href="/comenzi/${c.comanda_id}" data-comanda="${c.comanda_id}"><b>${esc(c.comanda_numar)}</b></a>` : `<b>${esc(c.comanda_numar)}</b>`,
            esc(c.client || "—"),
            `<b>${cant(c.cantitate)}</b>${c.um ? " " + esc(c.um) : ""}`,
            String(c.iesiri),
            c.prima === c.ultima ? esc(ro(c.prima)) : `${esc(ro(c.prima))} – ${esc(ro(c.ultima))}`,
            c.avize.length ? c.avize.map((a) => (poateAviz ? `<a href="/avize/${a}">aviz</a>` : "aviz")).join(", ") : "—",
          ])
        )
      : `<p style="color:var(--text-muted)" data-fara-comenzi>În perioada aleasă, produsul n-a ieșit pe nicio comandă.</p>`;
    const eticheta = (m) => (m.fel === "iesire" ? "ieșire " + (MS.DESTINATII[m.destinatie] || m.destinatie || "") + (m.totPaletul ? " (tot paletul)" : "") : MS.FELURI[m.fel] || m.fel);
    const tabelMiscari = inPerioada.length
      ? table(
          ["Data", "Mișcare", "Cantitate", "Pentru", "Palet", "Cine", "Observații"],
          inPerioada.slice().reverse().map((m) => [
            esc(ro(m.data)),
            `<span class="badge ${m.fel === "iesire" ? "rosu" : m.fel === "corectie" ? "galben" : "verde"}">${esc(eticheta(m))}</span>`,
            `<b style="color:${m.cantitate < 0 ? "var(--danger,#b42318)" : "var(--success,#15803d)"}">${m.cantitate < 0 ? "−" : "+"}${cant(Math.abs(m.cantitate))}</b>${m.um ? " " + esc(m.um) : ""}`,
            m.comanda_id || m.comanda_numar
              ? `${m.comanda_id && poateComanda ? `<a href="/comenzi/${m.comanda_id}">${esc(m.comanda_numar || "#" + m.comanda_id)}</a>` : esc(m.comanda_numar || "")}${m.client ? `<div style="font-size:12px;color:var(--text-muted)">${esc(m.client)}</div>` : ""}`
              : "—",
            esc(m.palet || "—"), esc(m.cine || "—"), esc(m.nota || ""),
          ])
        )
      : `<p style="color:var(--text-muted)" data-fara-miscari>Nicio mișcare în perioada aleasă. Alege „tot” ca să vezi tot istoricul produsului.</p>`;

    const body = `
      <p><a href="${RUTA}?${esc(qsPer(per))}">← Toate produsele</a></p>
      <h2 style="margin:6px 0 2px" data-produs-titlu>${esc(produs.denumire)}</h2>
      ${produs.cod ? `<div style="color:var(--text-muted)">${esc(produs.cod)}</div>` : ""}
      ${filtre(ctx, per, `${RUTA}/${pid}`, umAleasa ? `<input type="hidden" name="um" value="${esc(umAleasa)}">` : "")}
      ${cartonase}
      <h2 id="comenzi">Pe comenzi — ${comenzi.length} ${comenzi.length === 1 ? "comandă" : "comenzi"}</h2>
      <p style="color:var(--text-muted);font-size:13px;margin-top:-4px">Ce a ieșit din depozit cu destinația „Comandă”, în perioada aleasă, pe fiecare comandă în parte.</p>
      <div style="overflow-x:auto">${tabelComenzi}</div>
      <h2 id="miscari" style="margin-top:22px">Toate mișcările — ${inPerioada.length}</h2>
      <div style="overflow-x:auto">${tabelMiscari}</div>`;
    send(ctx.res, 200, pagina(ctx, "Mișcări de stoc — " + produs.denumire, RUTA, body));
  });
}

module.exports = { register, RUTA };
