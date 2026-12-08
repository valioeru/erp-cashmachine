"use strict";
// Financiar → Organigramă: arborele firmei și fișele de post (lib/organigrama.js).
// Vede oricine are voie la Angajați; construiește doar administratorul.
const db = require("../lib/db");
const { esc, layout, subnavFinanciar } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const O = require("../lib/organigrama");

const nr = (v) => Number(v) || 0;
const CALE = "/angajati/organigrama";
const eAdmin = (u) => Boolean(u && u.rol === "admin");

const STIL = `<style>
  .org-zona { overflow:auto; padding:10px 4px 24px; border:1px solid var(--border); border-radius:12px; background:var(--bg-subtle,#f6f7f9); }
  .org, .org ul { margin:0; padding:0; list-style:none; }
  .org { display:inline-flex; min-width:100%; justify-content:center; }
  .org ul { display:flex; justify-content:center; padding-top:22px; position:relative; }
  .org li { position:relative; padding:22px 8px 0; text-align:center; }
  .org > li { padding-top:0; }
  .org ul > li::before, .org ul > li::after { content:""; position:absolute; top:0; right:50%; width:50%; height:22px; border-top:2px solid #9aa7b5; }
  .org ul > li::after { right:auto; left:50%; border-left:2px solid #9aa7b5; }
  .org ul > li:only-child::before { display:none; }
  .org ul > li:only-child::after { border-top:0; }
  .org ul > li:first-child::before, .org ul > li:last-child::after { border-top:0; }
  .org ul > li:last-child::before { border-right:2px solid #9aa7b5; border-radius:0 8px 0 0; }
  .org ul > li:last-child::after { border-left:0; }
  .org ul > li:first-child::after { border-radius:8px 0 0 0; }
  .org ul::before { content:""; position:absolute; top:0; left:50%; height:22px; border-left:2px solid #9aa7b5; }
  /* Mulți oameni fără subordonați sub același șef: unul sub altul, nu pe un rând de trei metri. */
  .org ul.stiva { flex-direction:column; align-items:center; padding-top:16px; }
  .org ul.stiva::before { height:16px; }
  .org ul.stiva > li { padding:6px 8px 0; }
  .org ul.stiva > li::before, .org ul.stiva > li::after { display:none; }
  .org-om { display:inline-block; min-width:170px; max-width:230px; background:#fff; border:1px solid var(--border); border-top:4px solid var(--culoare,#1f3a5f); border-radius:10px; padding:8px 10px; text-align:left; box-shadow:0 1px 2px rgba(0,0,0,.05); }
  .org-om[draggable=true] { cursor:grab; }
  .org-om.peste { outline:3px solid #3b82f6; }
  .org-om .n { font-weight:700; font-size:14px; line-height:1.25; }
  .org-om .f { font-size:12px; color:var(--text-muted); line-height:1.3; margin-top:1px; }
  .org-om .jos { display:flex; flex-wrap:wrap; gap:4px; align-items:center; margin-top:6px; font-size:11px; }
  .org-om details { margin-top:6px; font-size:12px; }
  .org-om details form { display:flex; flex-direction:column; gap:4px; margin-top:6px; }
  .org-om details input, .org-om details select { font-size:12px; padding:4px 6px; width:100%; }
  @media print { .org-om details, .subnav, .toolbar, nav, header, [data-org-unelte] { display:none !important; } .org-zona { border:0; overflow:visible; } }
</style>`;

function cutie(n, toti, poate) {
  const fisa = O.areFisa(n);
  const deMutat = poate ? toti.filter((x) => !O.subarbore(n).includes(nr(x.id))) : [];
  return `<div class="org-om" data-org-om="${n.id}"${poate ? ' draggable="true"' : ""} style="--culoare:${esc(n.firma_culoare || "#1f3a5f")}">
    <div class="n">${esc(O.numeleLui(n))}</div>
    ${O.functiaLui(n) ? `<div class="f">${esc(O.functiaLui(n))}</div>` : ""}
    <div class="jos">
      ${n.firma ? `<span class="badge gri">${esc(n.firma)}</span>` : ""}
      ${nr(n.extern) ? '<span class="badge galben" title="Nu e între salariați">nu e pe stat</span>' : ""}
      ${n.angajat_id && nr(n.angajat_activ) === 0 ? '<span class="badge rosu">ieșit de pe stat</span>' : ""}
      <a href="${CALE}/${n.id}/fisa" data-org-fisa="${fisa ? "are" : "lipsa"}">${fisa ? "Fișa postului" : "Fișa postului: de completat"}</a>
    </div>
    ${
      poate
        ? `<details><summary>mută, schimbă, scoate</summary>
            <form method="post" action="${CALE}/${n.id}/muta"><label>Pune-l sub
              <select name="parinte_id"><option value="">— nimeni (vârful) —</option>${deMutat.map((x) => `<option value="${x.id}"${nr(x.id) === nr(n.parinte_id) ? " selected" : ""}>${esc(O.numeleLui(x))}</option>`).join("")}</select></label>
              <button class="btn small" type="submit">Mută</button></form>
            <form method="post" action="${CALE}/${n.id}/editeaza"><input name="nume" value="${esc(O.numeleLui(n))}" aria-label="Nume">
              <input name="functie" value="${esc(n.functie || "")}" placeholder="${esc(n.angajat_functie || "funcția")}" aria-label="Funcția">
              <label>Ordinea între colegi <input name="ordine" value="${nr(n.ordine)}" inputmode="numeric"></label>
              <button class="btn small secondary" type="submit">Salvează</button></form>
            <form method="post" action="${CALE}/${n.id}/scoate" onsubmit="return confirm('Scot poziția din organigramă? Cei de sub ea urcă la șeful ei, iar fișa postului se șterge.')">
              <button class="btn small secondary" type="submit">Scoate din organigramă</button></form>
          </details>`
        : ""
    }
  </div>`;
}
function ramura(n, toti, poate) {
  const copii = n.copii.slice().sort((a, b) => nr(a.ordine) - nr(b.ordine) || nr(a.id) - nr(b.id));
  const stiva = copii.length > 4 && copii.every((c) => !c.copii.length);
  return `<li>${cutie(n, toti, poate)}${copii.length ? `<ul class="${stiva ? "stiva" : ""}">${copii.map((c) => ramura(c, toti, poate)).join("")}</ul>` : ""}</li>`;
}

function register(router) {
  router.get(CALE, async (ctx) => {
    const poate = eAdmin(ctx.user);
    if (poate) await O.seamana();
    const randuri = await O.toate();
    const { radacini } = O.arbore(randuri);
    const liberi = await O.deAdaugat();
    const firme = await db.prepare("SELECT id, nume FROM firme ORDER BY nume").all().catch(() => []);
    const q = ctx.query || {};
    const optSefi = randuri.map((x) => `<option value="${x.id}">${esc(O.numeleLui(x))}</option>`).join("");
    const peFirma = new Map();
    for (const a of liberi) { const k = a.firma || "fără firmă"; if (!peFirma.has(k)) peFirma.set(k, []); peFirma.get(k).push(a); }
    const cuFisa = randuri.filter(O.areFisa).length;
    const body = `
      ${subnavFinanciar(CALE, ctx.user)}
      ${STIL}
      <p style="margin:0 0 10px;color:var(--text-muted);max-width:900px">
        ${randuri.length} ${randuri.length === 1 ? "poziție" : "poziții"} în organigramă · ${cuFisa} cu fișa postului completată · ${liberi.length} angajați activi încă nepuși.
        ${poate ? "Tragi o cutie peste alta ca să pui omul sub ea, sau folosești „mută” din cutie." : ""}
      </p>
      ${q.eroare ? `<p class="badge rosu" data-org-eroare style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 8px">${esc(String(q.eroare))}</p>` : ""}
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      <div class="toolbar" data-org-unelte><button class="btn secondary" type="button" onclick="window.print()">Tipărește organigrama</button></div>
      <div class="org-zona"><ul class="org" data-org-arbore>${radacini.sort((a, b) => nr(a.ordine) - nr(b.ordine) || nr(a.id) - nr(b.id)).map((n) => ramura(n, randuri, poate)).join("") || "<li>Organigrama e goală.</li>"}</ul></div>
      ${
        poate
          ? `<div data-org-unelte>
          <h2 style="margin-top:22px">Angajați încă nepuși în organigramă</h2>
          ${
            liberi.length
              ? `<form method="post" action="${CALE}/adauga" data-org-adauga>
                  ${[...peFirma].map(([f, oameni]) => `<fieldset style="border:1px solid var(--border);border-radius:10px;margin:0 0 10px;padding:8px 12px"><legend style="font-weight:600;padding:0 6px">${esc(f)} (${oameni.length})</legend>
                    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:4px 14px">${oameni.map((a) => `<label style="display:flex;gap:6px;align-items:flex-start;font-size:13px"><input type="checkbox" name="angajat_id" value="${a.id}"><span><strong>${esc(a.nume)}</strong>${a.functie ? `<br><span style="color:var(--text-muted);font-size:12px">${esc(a.functie)}</span>` : ""}</span></label>`).join("")}</div></fieldset>`).join("")}
                  <div class="inline-form" style="gap:8px;flex-wrap:wrap"><label>Pune-i pe cei bifați sub <select name="parinte_id" required><option value="">— alege șeful —</option>${optSefi}</select></label>
                    <button class="btn" type="submit">Adaugă în organigramă</button></div>
                </form>`
              : '<p class="mic">Toți angajații activi sunt deja în organigramă.</p>'
          }
          <h2 style="margin-top:22px">Persoană care nu e pe stat</h2>
          <form method="post" action="${CALE}/adauga" class="inline-form" style="gap:8px;flex-wrap:wrap" data-org-extern>
            <input name="nume" placeholder="Nume și prenume" required style="min-width:220px">
            <input name="functie" placeholder="Funcția" style="min-width:200px">
            <select name="firma_id" aria-label="Firma"><option value="">— firma —</option>${firme.map((f) => `<option value="${f.id}">${esc(f.nume)}</option>`).join("")}</select>
            <select name="parinte_id" aria-label="Sub cine"><option value="">— sub nimeni (vârful) —</option>${optSefi}</select>
            <button class="btn secondary" type="submit">Adaugă</button>
          </form></div>
          <script>
            (function () {
              var tras = null;
              document.querySelectorAll("[data-org-om][draggable]").forEach(function (c) {
                c.addEventListener("dragstart", function (e) { tras = c.dataset.orgOm; e.dataTransfer.effectAllowed = "move"; });
                c.addEventListener("dragover", function (e) { if (tras && tras !== c.dataset.orgOm) { e.preventDefault(); c.classList.add("peste"); } });
                c.addEventListener("dragleave", function () { c.classList.remove("peste"); });
                c.addEventListener("drop", function (e) {
                  e.preventDefault(); e.stopPropagation(); c.classList.remove("peste");
                  if (!tras || tras === c.dataset.orgOm) return;
                  var f = document.createElement("form"); f.method = "post"; f.action = "${CALE}/" + tras + "/muta";
                  var i = document.createElement("input"); i.type = "hidden"; i.name = "parinte_id"; i.value = c.dataset.orgOm; f.appendChild(i);
                  document.body.appendChild(f); f.submit();
                });
              });
            })();
          </script>`
          : ""
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Organigramă", active: "/angajati", body }));
  });

  const inapoi = (ctx, r, okText) => {
    if (r.lipsa) return redirect(ctx.res, CALE);
    redirect(ctx.res, `${CALE}?${r.ok ? "ok=" + encodeURIComponent(okText) : "eroare=" + encodeURIComponent(r.eroare)}`);
  };
  const doarAdmin = (ctx) => { if (eAdmin(ctx.user)) return false; send(ctx.res, 403, "Organigrama o construiește administratorul."); return true; };
  router.post(`${CALE}/adauga`, async (ctx) => {
    if (doarAdmin(ctx)) return;
    const r = await O.adauga(ctx.body || {});
    inapoi(ctx, r, r.ok ? (r.puse === 1 ? "Adăugat în organigramă." : `${r.puse} oameni adăugați în organigramă.`) : "");
  });
  router.post(`${CALE}/:id/muta`, async (ctx) => { if (doarAdmin(ctx)) return; inapoi(ctx, await O.muta(ctx.params.id, (ctx.body || {}).parinte_id), "Mutat."); });
  router.post(`${CALE}/:id/editeaza`, async (ctx) => { if (doarAdmin(ctx)) return; inapoi(ctx, await O.editeaza(ctx.params.id, ctx.body || {}), "Salvat."); });
  router.post(`${CALE}/:id/scoate`, async (ctx) => { if (doarAdmin(ctx)) return; inapoi(ctx, await O.scoate(ctx.params.id), "Scos din organigramă."); });

  // ---- Fișa postului --------------------------------------------------------------
  router.get(`${CALE}/:id/fisa`, async (ctx) => {
    const randuri = await O.toate();
    const { dupaId } = O.arbore(randuri);
    const n = dupaId.get(nr(ctx.params.id));
    if (!n) return redirect(ctx.res, CALE);
    const poate = eAdmin(ctx.user);
    const sef = nr(n.parinte_id) ? dupaId.get(nr(n.parinte_id)) : null;
    const q = ctx.query || {};
    const rand = (et, v) => `<tr><td style="padding:5px 14px 5px 0;color:var(--text-muted);white-space:nowrap;vertical-align:top">${et}</td><td style="padding:5px 0"><strong>${v}</strong></td></tr>`;
    const body = `
      ${subnavFinanciar(CALE, ctx.user)}
      <style>@media print { .subnav, .toolbar, nav, header, .form-actions, [data-ajutor] { display:none !important; } textarea { border:0 !important; resize:none; } }</style>
      <div class="toolbar"><a class="btn secondary" href="${CALE}">← Organigrama</a> <button class="btn secondary" type="button" onclick="window.print()">Tipărește fișa</button></div>
      ${q.ok ? '<div class="flash" role="status">Fișa postului e salvată.</div>' : ""}
      <h1 style="margin:6px 0 8px">Fișa postului — ${esc(O.functiaLui(n) || O.numeleLui(n))}</h1>
      <table style="border-collapse:collapse;margin:0 0 14px" data-fisa-cap>
        ${rand("Titular", esc(O.numeleLui(n)) + (nr(n.extern) ? ' <span class="badge galben">nu e pe stat</span>' : ""))}
        ${rand("Funcția", esc(O.functiaLui(n) || "—"))}
        ${rand("Firma", esc(n.firma || "—"))}
        ${rand("Se subordonează", sef ? `${esc(O.numeleLui(sef))}${O.functiaLui(sef) ? " — " + esc(O.functiaLui(sef)) : ""}` : "nimănui (vârful organigramei)")}
        ${rand("Are în subordine", n.copii.length ? n.copii.map((c) => esc(O.numeleLui(c)) + (O.functiaLui(c) ? " (" + esc(O.functiaLui(c)) + ")" : "")).join(", ") : "pe nimeni")}
      </table>
      <form method="post" action="${CALE}/${n.id}/fisa" data-fisa>
        ${O.SECTIUNI.map(([c, titlu, ajutor]) => `<div style="margin:0 0 14px;max-width:980px">
            <label style="font-weight:700;font-size:15px;display:block">${titlu}</label>
            <div data-ajutor style="font-size:12px;color:var(--text-muted);margin:1px 0 4px">${ajutor}</div>
            ${poate ? `<textarea name="${c}" rows="${c === "fp_scop" ? 2 : 5}" style="width:100%;font-size:14px;line-height:1.5">${esc(n[c] || "")}</textarea>` : `<div style="white-space:pre-wrap;line-height:1.5">${esc(n[c] || "—")}</div>`}
          </div>`).join("")}
        ${poate ? '<div class="form-actions"><button class="btn" type="submit">Salvează fișa postului</button></div>' : ""}
      </form>
      ${n.fisa_actualizata_la ? `<p class="mic" style="color:var(--text-muted)">Ultima modificare: ${esc(String(n.fisa_actualizata_la).slice(8, 10) + "." + String(n.fisa_actualizata_la).slice(5, 7) + "." + String(n.fisa_actualizata_la).slice(0, 4))}, ${esc(n.fisa_actualizata_de || "")}.</p>` : ""}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Fișa postului · ${O.numeleLui(n)}`, active: "/angajati", body }));
  });
  router.post(`${CALE}/:id/fisa`, async (ctx) => {
    if (doarAdmin(ctx)) return;
    const r = await O.scrieFisa(ctx.params.id, ctx.body || {}, ctx.user);
    if (r.lipsa) return redirect(ctx.res, CALE);
    redirect(ctx.res, `${CALE}/${nr(ctx.params.id)}/fisa?ok=1`);
  });
}

module.exports = { register };
