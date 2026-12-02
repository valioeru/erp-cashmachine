"use strict";
// Pagina „Ieșiri de recuperat din facturi" — doar pentru administrator.
//
// CEREREA LUI VALI, 02.12.2026: „ok, scoate tu marfa din depozit pentru toate
// facturile făcute din ERP și de pe rafturi etc." Socoteala e în
// lib/recuperare-iesiri.js. Pagina arată întâi planul, rând cu rând; marfa se
// scoate abia la apăsarea butonului, pentru rândurile bifate.

const RI = require("../lib/recuperare-iesiri");
const { esc, layout, table } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const cant = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const STARI = {
  de_scos: ['<span class="badge verde">se poate scoate</span>', 1],
  partial: ['<span class="badge galben">doar o parte e pe stoc</span>', 2],
  fara_stoc: ['<span class="badge rosu">nu mai e pe stoc</span>', 3],
  alta_unitate: ['<span class="badge rosu">altă unitate</span>', 4],
  gata: ['<span class="badge gri">ieșit deja</span>', 5],
  nu_e_in_depozit: ['<span class="badge gri">nu stă în CT-Park</span>', 6],
};
const eAdmin = (u) => Boolean(u && u.rol === "admin");

function register(router) {
  router.get("/admin/date/iesiri-din-facturi", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, layout({ user: ctx.user, title: "Fără drepturi", active: "/", body: "<p>Pagina asta e doar pentru administrator.</p>" }));
    const randuri = await RI.citeste();
    const z = RI.rezumat(randuri);
    const q = ctx.query || {};
    const arataTot = String(q.tot || "") === "1";
    const deArătat = randuri.filter((r) => arataTot || !["gata", "nu_e_in_depozit"].includes(r.stare)).sort((a, b) => STARI[a.stare][1] - STARI[b.stare][1] || a.comanda_id - b.comanda_id);
    const mesaj = q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : "";
    const eroare = q.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : "";
    const tabel = deArătat.length
      ? table(
          ['<input type="checkbox" title="bifează tot" onclick="document.querySelectorAll(\'[data-rand-recuperare]\').forEach(function(c){c.checked=this.checked}.bind(this))" checked>', "Comanda", "Client", "Produs", "Facturat", "Ieșit pe comandă", "De scos acum", "De pe paleții", "Stare"],
          deArătat.map((r) => [
            RI.SE_SCOATE.includes(r.stare) ? `<input type="checkbox" name="cheie" value="${esc(r.cheie)}" data-rand-recuperare checked>` : "",
            `<a href="/comenzi/${r.comanda_id}">${esc(r.numar)}</a><div style="font-size:12px;color:var(--text-muted)">${esc(r.facturi)}</div>`,
            esc(r.client),
            esc(r.denumire),
            `${cant(r.facturat)} ${esc(r.um)}`,
            cant(r.iesit),
            r.deScos > 0 ? `<b>${cant(r.deScos)}</b> ${esc(r.um)}` : "—",
            r.dePe.length ? r.dePe.map((d) => `${esc(d.cod)}: ${cant(d.cantitate)}`).join("<br>") : "—",
            STARI[r.stare][0] + (r.nota ? `<div style="font-size:12px;color:var(--text-muted)">${esc(r.nota)}</div>` : ""),
          ])
        )
      : '<p style="color:var(--text-muted)" data-nimic>Nimic de recuperat: tot ce e facturat din ERP a ieșit din depozit pe comanda lui.</p>';
    const body = `
      <p style="max-width:900px;color:var(--text-muted)">Marfa facturată din ERP (factură validată, sau ciornă plecată deja în SmartBill) care nu are ieșire din CT-Park scrisă pe comanda ei. Până pe 02.12.2026 factura nu scădea stocul din depozit, deci marfa asta apare și acum pe paleți. De aici se scoate, de pe paleții cei mai vechi, cu ieșiri scrise pe comandă și marcate „${esc(RI.PREFIX)}…”. Fără aviz, fără anunțuri.</p>
      ${mesaj}${eroare}
      <div class="cards" data-rezumat-recuperare>
        <div class="card"><div class="label">Se pot scoate</div><div class="value">${z.deScos + z.partial}</div><div style="font-size:12px">rânduri, pe ${z.comenzi} comenzi${z.partial ? ` · ${z.partial} doar în parte` : ""}</div></div>
        <div class="card"><div class="label">Nu mai sunt pe stoc</div><div class="value">${z.faraStoc}</div><div style="font-size:12px">marfa a plecat și paletul nu mai există</div></div>
        <div class="card"><div class="label">Altă unitate</div><div class="value">${z.altaUnitate}</div><div style="font-size:12px">de scos de mână</div></div>
        <div class="card"><div class="label">Ieșite deja / fără stoc de ținut</div><div class="value">${z.gata + z.nuInDepozit}</div><div style="font-size:12px"><a href="?tot=${arataTot ? "" : "1"}">${arataTot ? "ascunde-le" : "arată-le"}</a></div></div>
      </div>
      <form method="post" action="/admin/date/iesiri-din-facturi/aplica" onsubmit="return confirm('Scoți din CT-Park marfa bifată? Cantitățile scad de pe paleți acum. Fiecare ieșire rămâne scrisă pe palet și pe comandă.')">
        <div style="overflow-x:auto">${tabel}</div>
        ${z.deScos + z.partial ? '<div class="form-actions" style="margin-top:12px"><button type="submit" class="btn" data-aplica-recuperare>Scoate din depozit marfa bifată</button></div>' : ""}
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Ieșiri de recuperat din facturi", active: "/depozit", body }));
  });

  router.post("/admin/date/iesiri-din-facturi/aplica", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (!eAdmin(ctx.user)) return redirect(ctx.res, "/");
    const b = ctx.body || {};
    const brut = b.cheie !== undefined ? b.cheie : b["cheie[]"];
    const chei = (Array.isArray(brut) ? brut : brut === undefined ? [] : [brut]).map(String).filter((x) => /^\d+:\d+$/.test(x));
    if (!chei.length) return redirect(ctx.res, "/admin/date/iesiri-din-facturi?eroare=" + encodeURIComponent("N-ai bifat niciun rând."));
    const r = await RI.aplica(ctx.user, chei);
    console.log(`[recuperare-iesiri] ${ctx.user.nume}: ${r.scoase.length} ieșiri scrise, ${r.erori.length} erori`);
    const text = `${r.scoase.length} ${r.scoase.length === 1 ? "ieșire scrisă" : "ieșiri scrise"} în CT-Park.` + (r.erori.length ? ` ${r.erori.length} n-au mers: ${r.erori.slice(0, 5).join(" | ")}` : "");
    redirect(ctx.res, "/admin/date/iesiri-din-facturi?" + (r.erori.length && !r.scoase.length ? "eroare=" : "ok=") + encodeURIComponent(text.slice(0, 900)));
  });
}

module.exports = { register };
