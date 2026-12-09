"use strict";
// Depozit → Schimbă codul mărfii (lib/schimba-cod.js).
const SC = require("../lib/schimba-cod");
const { esc, layout, table, subnavDepozit } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const CALE = "/depozit/schimba-cod";
const cant = (n) => String(Math.round((Number(n) || 0) * 1000) / 1000).replace(".", ",");
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/); return m ? `${m[3]}.${m[2]}.${m[1]}${m[4] ? " " + m[4] : ""}` : ""; };
const nume = (p) => `${p.cod ? `<span class="badge gri">${esc(p.cod)}</span> ` : ""}${esc(p.denumire || "")}`;

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const cauta = String(q.q || "").trim();
    const vechi = q.vechi ? await SC.produs(q.vechi) : null;
    const cautaNou = String(q.qn || "").trim();
    let pas = "";
    if (!vechi) {
      const gasite = cauta ? await SC.cuStoc(cauta) : [];
      pas = `<form method="get" action="${CALE}" class="toolbar" data-cauta-vechi>
          <input name="q" value="${esc(cauta)}" placeholder="codul vechi sau denumirea produsului" style="min-width:320px" autofocus>
          <button class="btn" type="submit">Caută marfa</button>
        </form>
        ${cauta ? (gasite.length ? table(["Produs cu marfă în depozit", "Paleți", ""], gasite.map((p) => [nume(p), String(p.paleti), `<a class="btn small" data-alege-vechi="${p.id}" href="${CALE}?vechi=${p.id}">Mută de pe codul ăsta →</a>`])) : '<p data-nimic>Niciun produs cu marfă în depozit nu se potrivește.</p>') : ""}`;
    } else {
      const paleti = await SC.paleti(vechi.id);
      const tinte = cautaNou ? await SC.tinte(cautaNou, vechi.id) : [];
      pas = `<div class="detail-box" style="margin-bottom:12px"><strong>De pe:</strong> ${nume(vechi)} · <a href="${CALE}">alt produs</a></div>
        ${
          paleti.length
            ? `<form method="get" action="${CALE}" class="toolbar" data-cauta-nou>
                 <input type="hidden" name="vechi" value="${vechi.id}">
                 <input name="qn" value="${esc(cautaNou)}" placeholder="codul nou sau denumirea produsului nou" style="min-width:320px" autofocus>
                 <button class="btn secondary" type="submit">Caută produsul nou</button>
               </form>
               <form method="post" action="${CALE}" data-muta>
                 <input type="hidden" name="vechi" value="${vechi.id}">
                 ${cautaNou ? (tinte.length ? `<h3 style="font-size:15px;margin:10px 0 4px">Pe ce produs trece marfa</h3>${table(["", "Produs nou"], tinte.map((p, i) => [`<input type="radio" name="nou" value="${p.id}" required${tinte.length === 1 && i === 0 ? " checked" : ""} style="width:auto">`, nume(p)]))}` : '<p data-nimic>Niciun produs activ nu se potrivește.</p>') : '<p class="mic" style="color:var(--text-muted)">Caută mai sus produsul nou, apoi bifează paleții.</p>'}
                 <h3 style="font-size:15px;margin:14px 0 4px">Paleții cu marfa asta <span class="badge gri">${paleti.length}</span></h3>
                 ${table(["", "Palet", "Cantitate", "Loc", "Lot", "Intrat"], paleti.map((p) => [
                   `<input type="checkbox" name="palet" value="${p.id}" checked style="width:auto">`,
                   `<a href="/stocuri/ct-park/palet/${p.id}">${esc(p.cod || "#" + p.id)}</a>`,
                   `<b>${cant(p.cantitate)}</b> ${esc(p.um || "")}`,
                   p.loc ? esc(p.loc) : '<span class="badge gri">fără loc</span>',
                   esc(p.lot || "—"),
                   dataRo(p.data_intrare).slice(0, 10),
                 ]))}
                 ${cautaNou && tinte.length ? '<div class="form-actions" style="margin-top:10px"><button class="btn" type="submit" data-buton-muta>Mută marfa bifată pe produsul nou</button></div>' : ""}
               </form>`
            : "<p data-fara-marfa>Produsul ăsta nu mai are marfă în depozit.</p>"
        }`;
    }
    const ist = await SC.istoric(30);
    const body = `
      ${subnavDepozit(CALE, ctx.user)}
      <h1 style="margin:6px 0 4px">Schimbă codul mărfii</h1>
      <p style="max-width:860px;color:var(--text-muted)">Treci marfa din depozit de pe un cod vechi pe codul nou. Se mută doar marfa de pe paleții bifați: cantitatea, lotul, locul pe raft și prețul de intrare rămân. Produsul vechi rămâne în nomenclator, cu comenzile și facturile lui.</p>
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      ${q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}
      ${pas}
      ${ist.length ? `<h3 style="font-size:15px;margin:22px 0 4px">Ultimele mutări</h3>${table(["Când", "Palet", "Cantitate", "De pe", "Pe", "Cine"], ist.map((s) => [dataRo(s.cand), s.palet_id ? `<a href="/stocuri/ct-park/palet/${s.palet_id}">${esc(s.palet || "#" + s.palet_id)}</a>` : "—", `${cant(s.cantitate)} ${esc(s.um || "")}`, nume({ cod: s.din_cod, denumire: s.din_denumire }), nume({ cod: s.in_cod, denumire: s.in_denumire }), esc(s.cine || "")]))}` : ""}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Schimbă codul mărfii", active: "/depozit", body }));
  });

  router.post(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const r = await SC.muta({ vechi: b.vechi, nou: b.nou, paletiAlesi: b.palet, user: ctx.user });
    if (!r.ok) return redirect(ctx.res, `${CALE}?${b.vechi ? "vechi=" + (parseInt(b.vechi, 10) || 0) + "&" : ""}eroare=${encodeURIComponent(r.eroare)}`);
    redirect(ctx.res, `${CALE}?ok=${encodeURIComponent(`Mutat: ${r.paleti} ${r.paleti === 1 ? "palet" : "paleți"}, ${cant(r.cantitate)} ${r.um}, de pe ${r.vechi.cod || r.vechi.denumire} pe ${r.nou.cod || r.nou.denumire}.`)}`);
  });
}

module.exports = { register };
