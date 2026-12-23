"use strict";
// Rapoarte → Furnizori: volum cumpărat și termen mediu de plată (lib/raport-furnizori.js).
const { esc, layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const RF = require("../lib/raport-furnizori");

const CALE = "/rapoarte/furnizori-volume";
const lei = (v) => (Math.abs(Number(v) || 0) < 0.5 ? "" : Math.round(Number(v)).toLocaleString("ro-RO"));

function register(router) {
  router.get(CALE, async (ctx) => {
    const cache = await RF.citesteCache();
    const st = RF.stare();
    // Prima deschidere: nu e nimic calculat, deci pornește singur.
    if (!cache && !st.lucrez && !st.eroare) RF.porneste();
    const lucru = RF.stare();
    const firma = String(ctx.query.firma || "");
    const r = RF.aduna(cache, { firma, an: ctx.query.an });
    const [a1, a2] = RF.ANI;
    const leg = (an, f) => `${CALE}?an=${an}${f ? "&firma=" + encodeURIComponent(f) : ""}`;
    const progres = lucru.lucrez
      ? `<p class="badge galben" style="display:inline-block" data-lucrez>Se citește din SmartBill Conta${lucru.total ? `: ${lucru.pas} din ${lucru.total} fișe` : ""} — ${esc(lucru.ce)}. Pagina se reîncarcă singură.</p>
         <script>setTimeout(function(){ location.reload(); }, 8000);</script>`
      : lucru.eroare ? `<p class="badge rosu" style="display:inline-block" data-eroare>Ultimul calcul s-a oprit: ${esc(lucru.eroare)}</p>` : "";
    const cand = cache ? new Date(cache.la).toLocaleString("ro-RO", { timeZone: "Europe/Bucharest", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    const linii = r.lista.map((x, i) => `<tr>
        <td style="text-align:right;color:var(--text-muted)">${i + 1}</td>
        <td><strong>${esc(x.nume)}</strong>${!firma && x.firme > 1 ? ` <span style="font-size:11px;color:var(--text-muted)">${x.firme} firme</span>` : ""}</td>
        <td style="text-align:right">${lei(x.vol[a1])}</td>
        <td style="text-align:right">${x.termen[a1] == null ? '<span style="color:var(--text-muted)">—</span>' : x.termen[a1]}</td>
        <td style="text-align:right">${lei(x.vol[a2])}</td>
        <td style="text-align:right">${x.termen[a2] == null ? '<span style="color:var(--text-muted)">—</span>' : x.termen[a2]}</td>
      </tr>`).join("");
    const body = `
      <p style="max-width:860px;color:var(--text-muted)">Cât am cumpărat de la fiecare furnizor (facturile primite, cu TVA) și la câte zile, în medie, l-am plătit — din SmartBill Conta, pe firmele grupului.
        Termenul e pe anul plății: fiecare plată stinge cele mai vechi facturi neachitate. Facturile încă neplătite nu intră în medie.</p>
      ${progres}
      <form method="get" action="${CALE}" class="filtre" style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end;margin:10px 0">
        <label class="field" style="margin:0"><span>Firma</span><select name="firma" onchange="this.form.submit()">
          <option value="">Tot grupul</option>${((cache && cache.firme) || []).map((f) => `<option value="${esc(f.id)}"${f.id === firma ? " selected" : ""}>${esc(f.nume)}</option>`).join("")}</select></label>
        <label class="field" style="margin:0"><span>Ordonat descrescător după</span><select name="an" onchange="this.form.submit()">
          ${RF.ANI.slice().reverse().map((a) => `<option value="${a}"${a === r.an ? " selected" : ""}>volumul din ${a}</option>`).join("")}</select></label>
        <noscript><button class="btn" type="submit">Arată</button></noscript>
      </form>
      <div style="overflow:auto"><table class="table" data-raport-furnizori style="min-width:720px">
        <thead><tr><th style="text-align:right">#</th><th>Furnizor</th>
          <th style="text-align:right"><a href="${leg(a1, firma)}">Cumpărat ${a1} (lei)</a></th><th style="text-align:right">Plătit la (zile) ${a1}</th>
          <th style="text-align:right"><a href="${leg(a2, firma)}">Cumpărat ${a2} (lei)</a></th><th style="text-align:right">Plătit la (zile) ${a2}</th></tr></thead>
        <tbody>${linii || `<tr><td colspan="6">${lucru.lucrez ? "Se calculează…" : "Nimic de arătat."}</td></tr>`}</tbody>
        ${r.lista.length ? `<tfoot><tr><th></th><th>Total (${r.lista.length} furnizori)</th>
          <th style="text-align:right">${lei(r.total.vol[a1])}</th><th style="text-align:right">${r.total.termen[a1] == null ? "—" : r.total.termen[a1]}</th>
          <th style="text-align:right">${lei(r.total.vol[a2])}</th><th style="text-align:right">${r.total.termen[a2] == null ? "—" : r.total.termen[a2]}</th></tr></tfoot>` : ""}
      </table></div>
      <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:12px">
        <form method="post" action="${CALE}/actualizeaza" class="inline-form"><button class="btn small secondary" type="submit"${lucru.lucrez ? " disabled" : ""}>Actualizează din Conta</button></form>
        <span style="font-size:12px;color:var(--text-muted)">${cache ? `Calculat la ${esc(cand)}, cu date până la ${esc(cache.pana.split("-").reverse().join("."))}. ` : ""}„—” la zile: nicio plată în anul acela sau furnizor mic (termenul se calculează pentru primii ${RF.MAX_FISE} furnizori ai fiecărei firme, după volum). Actualizarea durează câteva minute.</span>
      </div>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Furnizori: volum cumpărat și termen mediu de plată", active: "/rapoarte", body }));
  });

  router.post(`${CALE}/actualizeaza`, async (ctx) => {
    RF.porneste();
    redirect(ctx.res, CALE);
  });
}

module.exports = { register };
