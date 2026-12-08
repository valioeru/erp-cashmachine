"use strict";
// Achiziții → Cereri administrative: preaprobarea față de buget (lib/achizitii-admin.js).
const db = require("../lib/db");
const { esc, money, layout, table, subnavProcurement } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const A = require("../lib/achizitii-admin");

const nr = (v) => Number(v) || 0;
const CALE = "/achizitii-admin";
const LUNI = ["ian", "feb", "mar", "apr", "mai", "iun", "iul", "aug", "sep", "oct", "nov", "dec"];
const eAdmin = (u) => Boolean(u && u.rol === "admin");
const ziua = (t) => { const s = String(t || ""); return s.length >= 16 ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}` : ""; };
const CULOARE = { ceruta: "galben", peste_buget: "rosu", aprobata: "verde", respinsa: "gri", anulata: "gri" };
const badge = (c) => `<span class="badge ${CULOARE[c.stare] || "gri"}">${esc(A.STARI[c.stare] || c.stare)}</span>`;
const perioada = (c) => { const l = A.luniCerere(c); return l.length === 1 ? `${LUNI[l[0] - 1]} ${c.an}` : `${LUNI[l[0] - 1]}–${LUNI[l[l.length - 1] - 1]} ${c.an}`; };
const sumaText = (c) => (c.periodicitate === "lunara" ? `${money(c.suma)} / lună × ${A.luniCerere(c).length} = ${money(A.valoareAn(c))}` : money(c.suma));

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const ap = await A.aprobatori();
    const nivel = A.nivelulLui(ap, ctx.user);
    const veziTot = nivel > 0 || eAdmin(ctx.user);
    const q = ctx.query || {};
    const toate = await db
      .prepare(`SELECT c.*, b.nume AS categorie FROM achizitii_admin_cereri c LEFT JOIN buget_categorii b ON b.id = c.categorie_id ${veziTot ? "" : "WHERE c.cerut_de_id = ?"} ORDER BY c.id DESC LIMIT 400`)
      .all(...(veziTot ? [] : [ctx.user.id]));
    const deAprobat = toate.filter((c) => c.stare === "ceruta" || c.stare === "peste_buget");
    const acumAn = Number(new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 4));
    const acumLuna = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 7);
    const catAcum = await A.categorii(acumAn), catViitor = await A.categorii(acumAn + 1);
    const lunaImplicita = catAcum.length ? acumLuna : `${acumAn + 1}-01`;
    const opt = (l) => l.map((c) => `<option value="${c.id}"${String(q.categorie_id || "") === String(c.id) ? " selected" : ""}>${esc(c.nume)}</option>`).join("");
    const utilizatori = eAdmin(ctx.user) ? await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1 ORDER BY nume").all().catch(() => []) : [];
    const rand = (c) => [
      `<a href="${CALE}/${c.id}"><strong>${esc(c.ce)}</strong></a><div class="mic" style="color:var(--text-muted)">${c.fel === "serviciu" ? "serviciu" : "produs"}${c.furnizor ? " · " + esc(c.furnizor) : ""}</div>`,
      esc(c.categorie || "—"),
      sumaText(c),
      perioada(c),
      `${esc(c.cerut_de || "")}<div class="mic" style="color:var(--text-muted)">${ziua(c.cerut_la)}</div>`,
      `${badge(c)}${nr(c.peste_buget_cu) > 0.005 ? `<div class="mic" style="color:var(--danger)">peste buget cu ${money(c.peste_buget_cu)}</div>` : ""}`,
      `<a class="btn small secondary" href="${CALE}/${c.id}">Deschide</a>`,
    ];
    const cap = ["Ce se cumpără", "Categoria de buget", "Suma (fără TVA)", "Când", "Cerută de", "Stare", ""];
    const body = `
      ${subnavProcurement(CALE, ctx.user)}
      <p style="margin:0 0 10px;color:var(--text-muted);max-width:920px">
        Achizițiile administrative mărunte se cer aici înainte să fie făcute. ${esc(ap[1].map((x) => x.nume).join(", ") || "Treapta întâi")} aprobă ce încape în ce a rămas din bugetul categoriei
        (bugetul minus realizatul din contabilitate); ce trece peste are nevoie și de aprobarea ${esc(ap[2].map((x) => x.nume).join(" sau ") || "administratorului")}.
        Cererile nu se scad din buget și nu blochează nicio achiziție.
      </p>
      ${q.eroare ? `<p class="badge rosu" data-aa-eroare style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 8px">${esc(String(q.eroare))}</p>` : ""}
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      <details class="detail-box" ${q.eroare || !toate.length ? "open" : ""} data-aa-noua>
        <summary style="cursor:pointer;font-weight:700;font-size:16px">+ Cerere nouă</summary>
        ${
          catAcum.length || catViitor.length
            ? `<form method="post" action="${CALE}" class="form-grid" style="margin-top:10px">
          <label>Ce se cumpără<input name="ce" required maxlength="200" value="${esc(q.ce || "")}" placeholder="de ex. abonament telefonie, scaune birou"></label>
          <label>Fel<select name="fel"><option value="produs">produs</option><option value="serviciu"${q.fel === "serviciu" ? " selected" : ""}>serviciu</option></select></label>
          <label>Furnizor propus<input name="furnizor" maxlength="200" value="${esc(q.furnizor || "")}"></label>
          <label>Categoria de cheltuială din buget<select name="categorie_id" required><option value="">— alege —</option>
            ${catAcum.length ? `<optgroup label="Buget ${acumAn}">${opt(catAcum)}</optgroup>` : ""}${catViitor.length ? `<optgroup label="Buget ${acumAn + 1}">${opt(catViitor)}</optgroup>` : ""}</select></label>
          <label>Suma, fără TVA (lei)<input name="suma" required inputmode="decimal" value="${esc(q.suma || "")}"></label>
          <label>Suma e<select name="periodicitate"><option value="fixa">fixă, o singură dată</option><option value="lunara"${q.periodicitate === "lunara" ? " selected" : ""}>lunară</option></select></label>
          <label>Luna achiziției (prima lună, la suma lunară)<input type="month" name="luna" required value="${esc(q.luna || lunaImplicita)}"></label>
          <label>Câte luni (doar la suma lunară; gol = până în decembrie)<input name="luni" inputmode="numeric" value="${esc(q.luni || "")}"></label>
          <label style="grid-column:1/-1">Detalii: de ce e nevoie, ce ofertă e, ce alte variante au fost<textarea name="detalii" rows="3" maxlength="2000">${esc(q.detalii || "")}</textarea></label>
          <div class="form-actions" style="grid-column:1/-1"><button class="btn" type="submit">Trimite la aprobare</button></div>
        </form>
        <p class="mic" style="color:var(--text-muted)">Categoria trebuie să fie din bugetul anului în care cade luna aleasă.${catAcum.length ? "" : ` Pe ${acumAn} nu e buget pe categorii, deci cererile se pot pune doar pe ${acumAn + 1}.`}</p>`
            : `<p>Nu există încă un buget pe categorii pentru ${acumAn} sau ${acumAn + 1}. Fără buget nu e cu ce compara cererile — <a href="/buget">vezi bugetul</a>.</p>`
        }
      </details>
      ${veziTot ? `<h2>De aprobat (${deAprobat.length})</h2>${deAprobat.length ? `<div class="tabel-scroll" data-aa-de-aprobat>${table(cap, deAprobat.map(rand))}</div>` : '<p class="mic">Nimic de aprobat.</p>'}` : ""}
      <h2>${veziTot ? "Toate cererile" : "Cererile mele"}</h2>
      ${toate.length ? `<div class="tabel-scroll" data-aa-toate>${table(cap, toate.map(rand))}</div>` : '<p class="mic">Nicio cerere încă.</p>'}
      ${
        eAdmin(ctx.user)
          ? `<h2 style="margin-top:22px">Cine aprobă</h2>
             <form method="post" action="${CALE}/aprobatori" data-aa-aprobatori>
               <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;max-width:900px">
                 ${[[1, "Treapta 1 — aprobă în limita bugetului"], [2, "Treapta 2 — aprobă și peste buget"]].map(([n, t]) => `<fieldset style="border:1px solid var(--border);border-radius:10px;padding:8px 12px"><legend style="font-weight:600;padding:0 6px">${t}</legend>
                   ${utilizatori.map((u) => `<label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" name="nivel${n}" value="${u.id}"${ap[n].some((x) => nr(x.utilizator_id) === nr(u.id)) ? " checked" : ""}>${esc(u.nume)}</label>`).join("")}</fieldset>`).join("")}
               </div>
               <div class="form-actions"><button class="btn secondary" type="submit">Salvează aprobatorii</button></div>
             </form>`
          : ""
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Cereri de achiziții administrative", active: "/procurement", body }));
  });

  router.post(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const r = await A.creeaza(b, ctx.user);
    if (!r.ok) {
      const qs = new URLSearchParams({ eroare: r.eroare });
      for (const k of ["ce", "fel", "furnizor", "categorie_id", "suma", "periodicitate", "luna", "luni", "detalii"]) if (b[k]) qs.set(k, String(b[k]).slice(0, 500));
      return redirect(ctx.res, `${CALE}?${qs.toString()}`);
    }
    redirect(ctx.res, `${CALE}/${r.id}?ok=${encodeURIComponent("Cererea a plecat la aprobare.")}`);
  });

  router.post(`${CALE}/aprobatori`, async (ctx) => {
    if (!eAdmin(ctx.user)) return send(ctx.res, 403, "Doar administratorul.");
    const r = await A.scrieAprobatori(ctx.body || {});
    redirect(ctx.res, `${CALE}?${r.ok ? "ok=" + encodeURIComponent("Aprobatorii sunt salvați.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  });

  router.get(`${CALE}/:id`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db.prepare("SELECT c.*, b.nume AS categorie FROM achizitii_admin_cereri c LEFT JOIN buget_categorii b ON b.id = c.categorie_id WHERE c.id = ?").get(nr(ctx.params.id));
    if (!c) return redirect(ctx.res, CALE);
    const ap = await A.aprobatori();
    const nivel = A.nivelulLui(ap, ctx.user);
    const alLui = nr(c.cerut_de_id) === nr(ctx.user.id);
    if (!nivel && !eAdmin(ctx.user) && !alLui) return redirect(ctx.res, CALE);
    const f = await A.fataDeBuget(c);
    const q = ctx.query || {};
    const deschisa = c.stare === "ceruta" || c.stare === "peste_buget";
    const poateAproba = deschisa && (nivel === 2 || (nivel === 1 && c.stare === "ceruta" && !alLui));
    const LUNG = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"];
    const bugetHtml = f.lipsa
      ? '<p class="badge rosu" style="white-space:normal">Categoria de buget a cererii nu mai există.</p>'
      : f.s.faraBuget
        ? `<p data-aa-buget="fara" style="max-width:900px"><span class="badge galben">fără buget</span> Categoria „${esc(f.s.nume)}” nu are buget pe ${c.an}, deci nu e cu ce compara. Cererea se aprobă pe treapta 1.</p>`
        : `<div class="tabel-scroll" data-aa-buget="${f.peste > 0.005 ? "peste" : "incape"}">${table(
            [`„${esc(f.s.nume)}”, ianuarie–${LUNG[f.s.panaLa - 1]} ${c.an}`, "Lei"],
            [
              ["Bugetul categoriei până în luna cererii", money(f.s.buget)],
              [`Realizat din contabilitate${f.s.luniCuBalanta ? ` (balanțe până în ${LUNG[f.s.ultimaLuna - 1]})` : " — încă nicio balanță pe anul ăsta"}`, money(f.s.realizat)],
              ["<strong>Rămâne din buget</strong>", `<strong>${money(f.s.disponibil)}</strong>`],
              ["Cererea asta", money(f.valoare)],
              [f.peste > 0.005 ? "<strong>Peste buget cu</strong>" : "<strong>Rămâne după ea</strong>", f.peste > 0.005 ? `<strong style="color:var(--danger)">${money(f.peste)}</strong>` : `<strong style="color:var(--success)">${money(f.s.disponibil - f.valoare)}</strong>`],
            ]
          )}</div>
          <p style="margin:6px 0 0;font-size:13px">${
            f.peste > 0.005
              ? `<strong style="color:var(--danger)">Peste ce a rămas din bugetul categoriei cu ${money(f.peste)}.</strong> E nevoie de aprobarea ${esc(ap[2].map((x) => x.nume).join(" sau "))}.`
              : `<strong style="color:var(--success)">Încape în ce a rămas din bugetul categoriei.</strong>`
          }</p>
          <p class="mic" style="color:var(--text-muted);max-width:900px">Realizatul vine din balanțele din Conta, deci arată cheltuiala până la ultima lună cu balanță. Cererile aprobate nu se scad din buget și nu blochează nicio achiziție: aprobarea ține cont doar de cum stă categoria față de buget.</p>`;
    const rand = (et, v) => `<tr><td style="padding:5px 14px 5px 0;color:var(--text-muted);white-space:nowrap;vertical-align:top">${et}</td><td style="padding:5px 0">${v}</td></tr>`;
    const body = `
      ${subnavProcurement(CALE, ctx.user)}
      <div class="toolbar"><a class="btn secondary" href="${CALE}">← Toate cererile</a></div>
      ${q.eroare ? `<p class="badge rosu" data-aa-eroare style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 8px">${esc(String(q.eroare))}</p>` : ""}
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      <h1 style="margin:6px 0 6px">${esc(c.ce)} ${badge(c)}</h1>
      <table style="border-collapse:collapse;margin:0 0 14px" data-aa-cerere="${c.stare}">
        ${rand("Fel", c.fel === "serviciu" ? "serviciu" : "produs")}
        ${rand("Furnizor propus", esc(c.furnizor || "—"))}
        ${rand("Suma, fără TVA", `<strong>${sumaText(c)}</strong>`)}
        ${rand("Când", perioada(c))}
        ${rand("Categoria de buget", esc(c.categorie || "—"))}
        ${rand("Detalii", `<div style="white-space:pre-wrap;max-width:760px">${esc(c.detalii || "—")}</div>`)}
        ${rand("Cerută de", `${esc(c.cerut_de || "")}, ${ziua(c.cerut_la)}`)}
        ${c.aprobat1_la ? rand("Aprobată (treapta 1)", `${esc(c.aprobat1_de || "")}, ${ziua(c.aprobat1_la)}`) : ""}
        ${c.aprobat2_la ? rand("Aprobată peste buget (treapta 2)", `${esc(c.aprobat2_de || "")}, ${ziua(c.aprobat2_la)}`) : ""}
        ${c.stare === "respinsa" ? rand("Respinsă", `${esc(c.respins_de || "")}, ${ziua(c.respins_la)} — ${esc(c.motiv_respingere || "")}`) : ""}
        ${c.stare === "anulata" ? rand("Anulată", `${esc(c.respins_de || "")}, ${ziua(c.respins_la)}`) : ""}
      </table>
      <h2>Față de buget</h2>
      ${bugetHtml}
      ${
        deschisa
          ? `<h2 style="margin-top:18px">Hotărârea</h2>
             ${
               poateAproba
                 ? `<form method="post" action="${CALE}/${c.id}/aproba" style="display:inline-block;margin:0 10px 10px 0" data-aa-aproba><button class="btn" type="submit">${
                     nivel === 2 ? (f.peste > 0.005 ? "Aprob, deși e peste buget" : "Aprob") : f.peste > 0.005 ? "Aprob și trimit la a doua aprobare" : "Aprob"
                   }</button></form>`
                 : `<p class="mic">${
                     c.stare === "peste_buget" ? `Așteaptă aprobarea ${esc(ap[2].map((x) => x.nume).join(" sau "))}.` : alLui && nivel === 1 ? "E cererea ta: o aprobă altcineva." : `O aprobă ${esc(ap[1].concat(ap[2]).map((x) => x.nume).join(", "))}.`
                   }</p>`
             }
             ${nivel ? `<form method="post" action="${CALE}/${c.id}/respinge" class="inline-form" style="gap:8px;flex-wrap:wrap;margin:0 0 10px" data-aa-respinge><input name="motiv" required maxlength="500" placeholder="De ce o respingi" style="min-width:320px"><button class="btn secondary" type="submit">Resping</button></form>` : ""}
             ${alLui || nivel ? `<form method="post" action="${CALE}/${c.id}/anuleaza" data-aa-anuleaza><button class="btn secondary small" type="submit">Retrage cererea</button></form>` : ""}`
          : c.stare === "aprobata" && nivel === 2
            ? `<form method="post" action="${CALE}/${c.id}/anuleaza" style="margin-top:14px" onsubmit="return confirm('Anulez aprobarea?')"><button class="btn secondary small" type="submit">Anulează cererea aprobată</button></form>`
            : ""
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Cerere · ${c.ce}`, active: "/procurement", body }));
  });

  const dupa = (ctx, r, okText) => {
    const id = nr(ctx.params.id);
    if (r.lipsa) return redirect(ctx.res, CALE);
    redirect(ctx.res, `${CALE}/${id}?${r.ok ? "ok=" + encodeURIComponent(okText) : "eroare=" + encodeURIComponent(r.eroare)}`);
  };
  router.post(`${CALE}/:id/aproba`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const r = await A.aproba(ctx.params.id, ctx.user);
    dupa(ctx, r, r.ok ? (r.stare === "peste_buget" ? "Aprobată de tine. Fiind peste buget, a plecat la a doua aprobare." : "Cererea e aprobată.") : "");
  });
  router.post(`${CALE}/:id/respinge`, async (ctx) => { if (!ctx.user) return redirect(ctx.res, "/login"); dupa(ctx, await A.respinge(ctx.params.id, (ctx.body || {}).motiv, ctx.user), "Cererea e respinsă."); });
  router.post(`${CALE}/:id/anuleaza`, async (ctx) => { if (!ctx.user) return redirect(ctx.res, "/login"); dupa(ctx, await A.anuleaza(ctx.params.id, ctx.user), "Cererea e anulată."); });
}

module.exports = { register };
