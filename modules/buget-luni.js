"use strict";
// Buget → Pe luni (bugetat și realizat), Cash flow, Ipoteze. Logica e în
// lib/buget-luni.js; aici sunt doar paginile.
const db = require("../lib/db");
const { esc, money, layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const BL = require("../lib/buget-luni");

const nr = (v) => Number(v) || 0;
const eAdmin = (u) => Boolean(u && u.rol === "admin");
const anDin = (ctx) => { const a = parseInt(ctx.params.an, 10); return a >= 2020 && a <= 2100 ? a : 0; };
const gol = '<span style="color:var(--text-muted)">—</span>';
const cel = (v) => (v === null || v === undefined ? gol : money(v));
const STIL = `<style>
  .bl { border-collapse:collapse; width:100%; font-size:13px; }
  .bl th, .bl td { padding:6px 10px; border-bottom:1px solid var(--border); text-align:right; white-space:nowrap; }
  .bl thead tr:first-child th:first-child, .bl td:first-child { text-align:left; white-space:normal; min-width:230px; position:sticky; left:0; background:var(--bg-card,#fff); }
  .bl thead th { font-size:12px; color:var(--text-muted); border-bottom:2px solid var(--border); }
  .bl tr.tot td { font-weight:700; background:var(--bg-subtle,#f6f7f9); }
  .bl tr.rez td { font-weight:700; background:#fff7db; }
  .bl tr.sec td { font-weight:700; color:var(--text-muted); font-size:12px; text-transform:uppercase; letter-spacing:.04em; border-bottom:none; padding-top:14px; }
  .bl .bun { color:var(--success); } .bl .rau { color:var(--danger); }
  .bl .grup { border-left:2px solid var(--border); }
  .bl-luni { display:flex; flex-wrap:wrap; gap:6px; margin:10px 0 14px; }
  .bl-luni a { padding:7px 12px; border:1px solid var(--border); border-radius:8px; text-decoration:none; font-size:13px; }
  .bl-luni a.activ { background:var(--primary,#1f3a5f); color:#fff; border-color:transparent; }
  .bl-luni a.fara { color:var(--text-muted); }
</style>`;
const dif = (v) => {
  if (v.abs === null) return [gol, gol];
  const c = v.bun === null ? "" : v.bun ? "bun" : "rau";
  return [`<span class="${c}">${(v.abs > 0 ? "+" : "") + money(v.abs)}</span>`, `<span class="${c}">${BL.pctText(v.pct)}</span>`];
};
const cap = (an, titlu, activ) => `
  <div class="subnav">${[an - 1, an, an + 1].map((x) => `<a href="/buget/${x}${activ.replace(`/buget/${an}`, "")}" class="subnav-link${x === an ? " activ" : ""}">Buget ${x}</a>`).join("")}
    <a href="/rapoarte/balanta/istoric" class="subnav-link">Balanțele din Conta</a></div>
  ${BL.subnav(an, activ)}
  ${STIL}
  <h1 style="margin:6px 0 2px">${titlu}</h1>`;

function register(router) {
  // ---- Pe luni: bugetat și realizat ---------------------------------------------
  router.get("/buget/:an/luni", async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, "Doar administratorul.");
    const an = anDin(ctx);
    if (!an) return redirect(ctx.res, "/buget");
    const sit = await BL.situatia(an);
    const cf = await BL.cashflow(an, sit);
    const cerut = parseInt((ctx.query || {}).luna, 10);
    const luna = cerut >= 1 && cerut <= 12 ? cerut : sit.ultimaLuna || 1;
    const i = luna - 1;
    const areReal = sit.acoperite[i];

    // Tabelul lunii alese: luna și cumulatul de la 1 ianuarie.
    const rand = (eticheta, fel, x, clasa, sub) => {
      const v = BL.variatie(fel, x.bug[i], x.real[i]);
      const c = BL.cumulat(x, luna, sit.acoperite);
      const vc = BL.variatie(fel, c.bug, c.real);
      const [a, p] = dif(v), [ac, pc] = dif(vc);
      return `<tr class="${clasa || ""}"><td>${eticheta}${sub ? `<div style="font-size:11px;color:var(--text-muted);font-weight:400">${sub}</div>` : ""}</td>
        <td>${money(x.bug[i])}</td><td>${cel(x.real[i])}</td><td>${a}</td><td>${p}</td>
        <td class="grup">${c.real === null ? gol : money(c.bug)}</td><td>${cel(c.real)}</td><td>${ac}</td><td>${pc}</td></tr>`;
    };
    const liniiFel = (fel) => sit.linii.filter((x) => x.fel === fel).map((x) => rand(`<a href="/buget/${an}/categorie/${x.id}" style="text-decoration:none">${esc(x.nume)}</a>`, fel, x, "", x.fel === "cheltuiala" ? (x.tip === "variabil" ? "variabilă" : "fixă") : "")).join("");
    const tabelLuna = `<div class="tabel-scroll"><table class="bl" data-tabel-luna="${luna}">
      <thead><tr><th rowspan="2">Categorie</th><th colspan="4" style="text-align:center">${BL.LUNI_LUNG[i]} ${an}</th><th colspan="4" class="grup" style="text-align:center">cumulat ianuarie–${BL.LUNI_LUNG[i]}</th></tr>
        <tr><th>Bugetat</th><th>Realizat</th><th>± lei</th><th>± %</th><th class="grup">Bugetat</th><th>Realizat</th><th>± lei</th><th>± %</th></tr></thead>
      <tbody>
        <tr class="sec"><td colspan="9">Venituri</td></tr>${liniiFel("venit")}
        ${rand("TOTAL VENITURI", "venit", sit.tot.venit, "tot")}
        <tr class="sec"><td colspan="9">Cheltuieli</td></tr>${liniiFel("cheltuiala")}
        ${rand("TOTAL CHELTUIELI", "cheltuiala", sit.tot.cheltuiala, "tot")}
        ${rand("REZULTAT", "venit", sit.tot.rezultat, "rez")}
      </tbody></table></div>`;

    // Anul dintr-o privire: fiecare lună, bugetat / realizat / ± lei / ± %.
    const grup = (eticheta, fel, x) => {
      const v = x.bug.map((_, k) => BL.variatie(fel, x.bug[k], x.real[k]));
      const totB = x.bug.reduce((a, b) => a + b, 0);
      const cu = BL.cumulat(x, 12, sit.acoperite), vt = BL.variatie(fel, cu.bug, cu.real);
      const linie = (nume, celule, total, clasa) => `<tr class="${clasa || ""}"><td>${nume}</td>${celule.map((c) => `<td>${c}</td>`).join("")}<td class="grup">${total}</td></tr>`;
      return `<tr class="sec"><td colspan="14">${eticheta}</td></tr>
        ${linie("Bugetat", x.bug.map((b) => money(b)), `<strong>${money(totB)}</strong>`)}
        ${linie("Realizat", x.real.map(cel), cu.real === null ? gol : `<strong>${money(cu.real)}</strong>`)}
        ${linie("± lei", v.map((y) => dif(y)[0]), dif(vt)[0])}
        ${linie("± %", v.map((y) => dif(y)[1]), dif(vt)[1])}`;
    };
    const tabelAn = `<div class="tabel-scroll"><table class="bl" data-tabel-an>
      <thead><tr><th>${an}</th>${BL.LUNI.map((l, k) => `<th>${l}${sit.acoperite[k] ? "" : " *"}</th>`).join("")}<th class="grup">Total<br><span style="font-weight:400">realizat: doar lunile cu balanță</span></th></tr></thead>
      <tbody>${grup("Venituri", "venit", sit.tot.venit)}${grup("Cheltuieli", "cheltuiala", sit.tot.cheltuiala)}${grup("Rezultat", "venit", sit.tot.rezultat)}</tbody></table></div>`;

    const s = BL.sugestii(sit, areReal ? luna : 0, cf);
    const body = `${cap(an, `Buget ${an} — pe luni: bugetat și realizat`, `/buget/${an}/luni`)}
      <p style="margin:0 0 6px;color:var(--text-muted);font-size:13px;max-width:960px">
        Bugetatul e cel scris pe luni în buget. Realizatul vine din balanțele încărcate din SmartBill Conta și se completează singur când se încarcă balanța lunii.
        „±” = realizat minus bugetat; verde e în favoarea firmei (venit peste buget, cheltuială sub buget), roșu e împotrivă.
        ${sit.ultimaLuna ? `Ultima lună cu balanță: <strong>${BL.LUNI_LUNG[sit.ultimaLuna - 1]}</strong>.` : `<strong>Nicio lună din ${an} n-are încă balanță</strong>, deci realizatul e gol.`}
      </p>
      <div class="bl-luni" data-luni>${BL.LUNI.map((l, k) => `<a href="/buget/${an}/luni?luna=${k + 1}" class="${k === i ? "activ" : sit.acoperite[k] ? "" : "fara"}">${l}${sit.acoperite[k] ? "" : " *"}</a>`).join("")}</div>
      ${tabelLuna}
      ${areReal ? "" : `<p style="font-size:12px;color:var(--text-muted);margin:6px 0 0">* ${BL.LUNI_LUNG[i]} n-are balanță încărcată: realizatul ei e necunoscut, nu zero.</p>`}
      ${BL.sugestiiHtml(s)}
      <h2 style="margin-top:24px">Tot anul, lună cu lună</h2>
      ${tabelAn}
      <p style="font-size:12px;color:var(--text-muted);margin:6px 0 0">Lunile cu * n-au balanță. În coloana „Total”, bugetatul e pe tot anul, iar diferențele sunt calculate doar pe lunile cu balanță.</p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Buget ${an} pe luni`, active: "/buget", body }));
  });

  // ---- Cash flow -----------------------------------------------------------------
  router.get("/buget/:an/cashflow", async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, "Doar administratorul.");
    const an = anDin(ctx);
    if (!an) return redirect(ctx.res, "/buget");
    const sit = await BL.situatia(an);
    const cf = await BL.cashflow(an, sit);
    const r = cf.randuri;
    const linie = (nume, v, clasa, total) => `<tr class="${clasa || ""}"><td>${nume}</td>${v.map((x) => `<td>${x === null || x === undefined ? gol : `<span class="${x < 0 && clasa ? "rau" : ""}">${money(x)}</span>`}</td>`).join("")}<td class="grup">${total === undefined ? money(v.reduce((a, b) => a + nr(b), 0)) : total}</td></tr>`;
    const realN = cf.realizat.numerar, realR = cf.realizat.rate;
    const difN = realN.map((x, k) => (x === null ? null : Math.round((x - r.sfarsit[k]) * 100) / 100));
    const rateB = r.rateCredite.map((x, k) => -(x + r.rateLeasing[k]));
    const body = `${cap(an, `Buget ${an} — cash flow pe luni`, `/buget/${an}/cashflow`)}
      <p style="margin:0 0 12px;color:var(--text-muted);font-size:13px;max-width:960px">
        Pornește de la bugetul pe luni. <strong>Fără TVA.</strong> Vânzările se încasează după ${cf.tc} ${cf.tc === 1 ? "lună" : "luni"}, cheltuielile variabile se plătesc după ${cf.tf} ${cf.tf === 1 ? "lună" : "luni"};
        primele luni pornesc de la realizatul din ${an - 1}. Variația stocurilor și amortizarea nu sunt bani, deci nu intră. Nu sunt cuprinse: tragerile și rambursările pe liniile de credit, factoringul, dividendele.
        Un sold negativ la sfârșit de lună e ce trebuie acoperit din linia de credit sau din factoring.
      </p>
      ${ctx.query && ctx.query.salvat ? '<div class="flash" role="status">Ipotezele sunt salvate.</div>' : ""}
      <div class="tabel-scroll"><table class="bl" data-cashflow>
        <thead><tr><th>Lei</th>${BL.LUNI.map((l) => `<th>${l}</th>`).join("")}<th class="grup">Total ${an}</th></tr></thead>
        <tbody>
          <tr class="sec"><td colspan="14">Bugetat</td></tr>
          ${linie("Încasări de la clienți", r.incasari)}
          ${linie("Alte venituri încasate (financiare)", r.financiare)}
          ${linie("Plăți către furnizori — cheltuieli variabile", r.furnizori)}
          ${linie("Salarii și contribuții", r.personal)}
          ${linie("Chirii", r.chirii)}
          ${linie("Alte cheltuieli fixe", r.alteFixe)}
          ${linie("Dobânzi", r.dobanzi)}
          ${linie("Impozit pe profit", r.impozit)}
          ${linie("NUMERAR DIN EXPLOATARE", r.exploatare, "tot")}
          ${linie("Investiții", r.investitii)}
          ${linie("Rate credite bancare", r.rateCredite)}
          ${linie("Rate leasing", r.rateLeasing)}
          ${linie("FLUX NET AL LUNII", r.net, "tot")}
          ${linie("Numerar la începutul lunii", r.inceput, "", money(r.inceput[0]))}
          ${linie("NUMERAR LA SFÂRȘITUL LUNII", r.sfarsit, "rez", money(r.sfarsit[11]))}
          <tr class="sec"><td colspan="14">Realizat (din balanțe)</td></tr>
          ${linie("Numerar la sfârșitul lunii — realizat (bancă și casă)", realN, "", gol)}
          ${linie("± față de bugetat", difN, "tot", gol)}
          ${linie("Rate plătite — realizat (credite 162 + leasing 167)", realR, "", money(realR.reduce((a, b) => a + nr(b), 0)))}
          ${linie("Rate bugetate", rateB)}
          <tr class="sec"><td colspan="14">Pentru comparație</td></tr>
          ${linie("Rezultat bugetat", sit.tot.rezultat.bug)}
          ${linie("Amortizare (nu se plătește)", r.amortizare)}
          ${linie("Variația stocurilor (venit fără încasare)", r.stocuri)}
        </tbody></table></div>
      ${BL.sugestiiHtml(BL.sugestii(sit, sit.ultimaLuna, cf))}

      <h2 style="margin-top:24px">Ipotezele cash flow-ului</h2>
      <form method="post" action="/buget/${an}/ipoteze" class="form-grid" data-ipoteze-cf>
        <input type="hidden" name="inapoi" value="cashflow">
        <label>Clienții plătesc după (luni, 0–3)<input name="termen_clienti" value="${esc(cf.ip.termen_clienti)}" inputmode="numeric"></label>
        <label>Furnizorii — cheltuielile variabile — se plătesc după (luni, 0–3)<input name="termen_furnizori" value="${esc(cf.ip.termen_furnizori)}" inputmode="numeric"></label>
        <label>Numerar la 1 ianuarie ${an}<input name="numerar_initial" value="${esc(cf.ip.numerar_initial)}" inputmode="decimal"></label>
        <label>Rate credite bancare pe lună<input name="rata_credite" value="${esc(cf.ip.rata_credite)}" inputmode="decimal"></label>
        <label>Rate leasing pe lună<input name="rata_leasing" value="${esc(cf.ip.rata_leasing)}" inputmode="decimal"></label>
        <div style="grid-column:1/-1"><strong style="font-size:13px">Investiții pe lună (lei)</strong>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:6px">${BL.LUNI.map((l, k) => `<label style="font-size:12px">${l}<input name="investitii_${k + 1}" value="${esc(cf.ip["investitii_" + (k + 1)] || "")}" inputmode="decimal" style="width:96px"></label>`).join("")}</div></div>
        <div class="form-actions" style="grid-column:1/-1"><button class="btn" type="submit">Salvează ipotezele</button></div>
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Cash flow ${an}`, active: "/buget", body }));
  });

  // ---- Ipoteze: sezonalitatea, tipul fiecărei linii, notele -----------------------
  router.get("/buget/:an/ipoteze", async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, "Doar administratorul.");
    const an = anDin(ctx);
    if (!an) return redirect(ctx.res, "/buget");
    const sit = await BL.situatia(an);
    const ip = await BL.ipoteze(an);
    const sez = await BL.sezonalitate(an, sit);
    const venAn = sit.tot.venit.bug.reduce((a, b) => a + b, 0);
    const tabelSez = sez
      ? `<div class="tabel-scroll"><table class="bl" data-sezonalitate>
          <thead><tr><th></th>${BL.LUNI.map((l, k) => `<th>${l}${sez.estimate[k] ? " *" : ""}</th>`).join("")}</tr></thead><tbody>
          <tr><td>Venituri ${sez.an}, fără vânzările de active</td>${sez.pline.map((v) => `<td>${money(v)}</td>`).join("")}</tr>
          <tr class="tot"><td>Ponderea lunii în ${sez.an}</td>${sez.indice.map((v) => `<td>${(v * 100).toFixed(2).replace(".", ",")}%</td>`).join("")}</tr>
          <tr><td>Ponderea lunii în bugetul ${an} (venituri)</td>${sit.tot.venit.bug.map((v) => `<td>${venAn ? ((v / venAn) * 100).toFixed(2).replace(".", ",") + "%" : "—"}</td>`).join("")}</tr>
        </tbody></table></div>
        <p style="font-size:12px;color:var(--text-muted);margin:6px 0 0">Lunile cu * n-au balanță pe ${sez.an}: sunt puse la media lunilor cunoscute.</p>`
      : `<p>Nu există balanțe pe ${an - 1}, deci nu se poate calcula sezonalitatea.</p>`;
    const body = `${cap(an, `Buget ${an} — ipoteze`, `/buget/${an}/ipoteze`)}
      ${ctx.query && ctx.query.salvat ? '<div class="flash" role="status">Salvat.</div>' : ""}
      <h2>Cum a fost construit bugetul</h2>
      <form method="post" action="/buget/${an}/ipoteze" data-ipoteze-note>
        <textarea name="note" rows="10" style="width:100%;max-width:980px;font-size:14px;line-height:1.5">${esc(ip.note)}</textarea>
        <div class="form-actions"><button class="btn" type="submit">Salvează nota</button></div>
      </form>

      <h2 style="margin-top:22px">Sezonalitatea</h2>
      ${tabelSez}

      <h2 style="margin-top:22px">Liniile de cheltuieli: variabile sau fixe</h2>
      <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px;max-width:900px">O cheltuială variabilă merge cu vânzările (în cash flow se plătește cu decalajul furnizorilor, iar în sugestii e judecată ca procent din venituri). Una fixă e aceeași indiferent de vânzări.</p>
      <form method="post" action="/buget/${an}/ipoteze" data-ipoteze-tip>
        <input type="hidden" name="tipuri" value="1">
        <div class="tabel-scroll"><table class="bl"><thead><tr><th>Categorie</th><th>Buget ${an}</th><th>Tip</th><th style="text-align:left">Notă</th></tr></thead><tbody>
          ${sit.linii.filter((x) => x.fel === "cheltuiala").map((x) => `<tr><td>${esc(x.nume)}<div style="font-size:11px;color:var(--text-muted)">${esc(x.conturi.join(", "))}</div></td><td>${money(x.anual)}</td>
            <td><select name="tip_${x.id}"><option value="variabil"${x.tip === "variabil" ? " selected" : ""}>variabilă</option><option value="fix"${x.tip === "fix" ? " selected" : ""}>fixă</option></select></td>
            <td style="text-align:left;white-space:normal"><input name="nota_${x.id}" value="${esc(x.nota)}" style="width:100%;min-width:320px"></td></tr>`).join("")}
          ${sit.linii.filter((x) => x.fel === "venit").map((x) => `<tr><td>${esc(x.nume)}<div style="font-size:11px;color:var(--text-muted)">${esc(x.conturi.join(", "))}</div></td><td>${money(x.anual)}</td><td>venit</td>
            <td style="text-align:left;white-space:normal"><input name="nota_${x.id}" value="${esc(x.nota)}" style="width:100%;min-width:320px"></td></tr>`).join("")}
        </tbody></table></div>
        <div class="form-actions"><button class="btn" type="submit">Salvează tipurile și notele</button></div>
      </form>
      <p style="margin-top:16px"><a href="/buget/${an}/cashflow">Ipotezele cash flow-ului (termene, rate, numerar de pornire) sunt pe pagina Cash flow →</a></p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Ipoteze buget ${an}`, active: "/buget", body }));
  });

  router.post("/buget/:an/ipoteze", async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, "Doar administratorul.");
    const an = anDin(ctx);
    if (!an) return redirect(ctx.res, "/buget");
    const b = ctx.body || {};
    const chei = ["termen_clienti", "termen_furnizori", "numerar_initial", "rata_credite", "rata_leasing", "note"].concat(Array.from({ length: 12 }, (_, k) => "investitii_" + (k + 1)));
    for (const k of chei) if (b[k] !== undefined) await BL.scrieIpoteza(an, k, String(b[k]).slice(0, k === "note" ? 8000 : 40));
    if (b.tipuri) {
      for (const [k, v] of Object.entries(b)) {
        const m = k.match(/^(tip|nota)_(\d+)$/);
        if (!m) continue;
        if (m[1] === "tip" && ["variabil", "fix"].includes(v)) await db.prepare("UPDATE buget_categorii SET tip = ? WHERE id = ? AND an = ?").run(v, Number(m[2]), an);
        if (m[1] === "nota") await db.prepare("UPDATE buget_categorii SET nota = ? WHERE id = ? AND an = ?").run(String(v || "").trim().slice(0, 500) || null, Number(m[2]), an);
      }
    }
    redirect(ctx.res, `/buget/${an}/${b.inapoi === "cashflow" ? "cashflow" : "ipoteze"}?salvat=1`);
  });
}

module.exports = { register };
