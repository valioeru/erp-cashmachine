"use strict";
// Depozit → Marfă neconformă (lib/neconform.js).
const db = require("../lib/db");
const NC = require("../lib/neconform");
const { esc, layout, table, subnavDepozit } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const CALE = "/depozit/neconforma";
const cant = (n) => String(Math.round((Number(n) || 0) * 1000) / 1000).replace(".", ",");
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/); return m ? `${m[3]}.${m[2]}.${m[1]}${m[4] ? " " + m[4] : ""}` : ""; };
const fisierul = (b, nume) => { const f = b && b.__files && b.__files[nume]; return Array.isArray(f) ? f.find((x) => x && x.data && x.data.length) || null : f || null; };
const inapoi = (ctx, r, ok, cale) => redirect(ctx.res, `${cale || CALE}?${r.ok ? "ok=" + encodeURIComponent(ok + (r.nota ? " " + r.nota : "")) : "eroare=" + encodeURIComponent(r.eroare)}`);

function register(router) {
  router.get(CALE, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const lista = await NC.lista();
    const iesiri = await NC.iesiriProductie(45);
    const furnizori = await db.prepare("SELECT id, nume FROM parteneri WHERE tip = 'furnizor' ORDER BY nume").all().catch(() => []);
    const admin = ctx.user.rol === "admin";
    const propus = lista.map((p) => Number(p.furnizor_id)).filter(Boolean)[0] || 0;
    const body = `
      ${subnavDepozit(CALE, ctx.user)}
      <h1 style="margin:6px 0 4px">Marfă neconformă</h1>
      <p style="max-width:880px;color:var(--text-muted)">Marfa marcată neconformă rămâne în depozit, dar nu intră în stocul din care se vinde sau se produce și nu poate fi scoasă pe comandă sau în producție. Iese doar ca retur, cu aviz. La fiecare neconformitate se scrie ce are marfa; poza e opțională.</p>
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      ${q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}

      <h2 style="font-size:17px;margin:14px 0 4px">În depozit acum <span class="badge ${lista.length ? "rosu" : "gri"}" data-nc-cate>${lista.length}</span></h2>
      ${
        lista.length
          ? `<form method="post" action="${CALE}/retur" data-nc-retur>
              ${table(["", "Palet", "Marfă", "Cantitate", "Ce are", "Poză", "Marcat", "Loc"], lista.map((p) => [
                `<input type="checkbox" name="palet" value="${p.id}" style="width:auto">`,
                `<a href="/stocuri/ct-park/palet/${p.id}">${esc(p.cod)}</a>`,
                `${p.produs_cod ? `<span class="badge gri">${esc(p.produs_cod)}</span> ` : ""}${esc(p.denumire)}${p.furnizor ? `<div class="mic" style="color:var(--text-muted)">de la ${esc(p.furnizor)}</div>` : ""}`,
                `<b>${cant(p.cantitate)}</b> ${esc(p.um || "")}`,
                `<span style="white-space:normal">${esc(p.neconform_motiv || "")}</span>${p.neconform_sursa === "productie" ? ' <span class="badge albastru">din producție</span>' : ""}`,
                p.neconform_poza ? `<a href="${esc(p.neconform_poza)}" target="_blank" rel="noopener">poza</a>` : "—",
                `${esc(dataRo(p.neconform_la))}<div class="mic" style="color:var(--text-muted)">${esc(p.neconform_de || "")}</div>`,
                p.loc ? esc(p.loc) : `<a class="badge galben" href="/stocuri/ct-park/scaner/intrare/palet/${p.id}">fără loc — pune pe raft</a>`,
              ]))}
              <div class="detail-box" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end">
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Se returnează la
                  <select name="partener_id" required style="min-width:260px"><option value="">— alege furnizorul —</option>${furnizori.map((f) => `<option value="${f.id}"${Number(f.id) === propus ? " selected" : ""}>${esc(f.nume)}</option>`).join("")}</select></label>
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Observații pe aviz<input name="observatii" maxlength="200" style="min-width:260px"></label>
                <button class="btn" type="submit" data-nc-buton-retur onclick="return confirm('Scoți din depozit paleții bifați și faci avizul de retur?')">Scoate paleții bifați ca retur, cu aviz</button>
              </div>
            </form>
            ${admin ? `<details style="margin-top:8px"><summary style="cursor:pointer">Marcaj pus din greșeală (administrator)</summary><div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">${lista.map((p) => `<form method="post" action="${CALE}/${p.id}/buna" class="inline-form" onsubmit="return confirm('Paletul ${esc(p.cod)} redevine marfă bună?')"><button class="btn small secondary" type="submit">${esc(p.cod)} e bun</button></form>`).join("")}</div></details>` : ""}`
          : '<p data-nc-nimic>Nicio marfă neconformă în depozit.</p>'
      }

      <div class="detail-box" style="margin-top:18px" data-nc-marcheaza>
        <h3 style="margin:0 0 6px;font-size:16px">Marchează un palet din depozit</h3>
        <form method="post" action="${CALE}/marcheaza" enctype="multipart/form-data" style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end">
          <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Codul paletului (scanat sau scris)<input name="cod" required autocomplete="off" value="${esc(String(q.cod || ""))}" style="width:200px"></label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:13px;flex:1;min-width:260px">Ce are marfa (obligatoriu)<input name="motiv" required minlength="3" maxlength="400"></label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Poză (opțional)<input type="file" name="poza" accept="image/*" capture="environment"></label>
          <button class="btn" type="submit">Marchează neconform</button>
        </form>
      </div>

      <div class="detail-box" style="margin-top:14px" data-nc-productie id="productie">
        <h3 style="margin:0 0 6px;font-size:16px">Neconformă găsită în producție</h3>
        <p class="mic" style="margin:0 0 8px;color:var(--text-muted)">Din marfa scoasă spre producție: cantitatea neconformă se întoarce în depozit pe un palet nou, marcat neconform, care apare la Intrare marfă ca să fie pus pe raft.</p>
        ${
          iesiri.length
            ? `<form method="post" action="${CALE}/din-productie" enctype="multipart/form-data" style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end">
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Marfa scoasă spre producție
                  <select name="iesire_id" required style="max-width:520px"><option value="">— alege —</option>${iesiri.map((i) => `<option value="${i.id}">${esc(dataRo(i.data).slice(0, 10))} · ${esc(i.cod)} · ${esc(i.denumire)} · ${cant(i.ramas)} ${esc(i.um || "")}</option>`).join("")}</select></label>
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Cantitate neconformă<input name="cantitate" required inputmode="decimal" autocomplete="off" style="width:130px"></label>
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px;flex:1;min-width:240px">Ce are marfa (obligatoriu)<input name="motiv" required minlength="3" maxlength="400"></label>
                <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Poză (opțional)<input type="file" name="poza" accept="image/*" capture="environment"></label>
                <button class="btn" type="submit">Întoarce în depozit ca neconformă</button>
              </form>`
            : "<p>Nu e nicio ieșire spre producție în ultimele 45 de zile.</p>"
        }
      </div>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Marfă neconformă", active: "/depozit", body }));
  });

  router.post(`${CALE}/marcheaza`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const p = b.palet_id ? await NC.palet(b.palet_id) : await NC.paletDupaCod(b.cod);
    if (!p) return inapoi(ctx, { ok: false, eroare: `Niciun palet din depozit cu codul „${String(b.cod || "").trim()}”.` });
    const r = await NC.marcheaza(p.id, { motiv: b.motiv, fisier: fisierul(b, "poza"), user: ctx.user });
    inapoi(ctx, r, `Paletul ${p.cod} e marcat neconform.`, String(b.inapoi || "") === "palet" ? `/stocuri/ct-park/palet/${p.id}` : CALE);
  });
  router.post(`${CALE}/din-productie`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const r = await NC.dinProductie({ iesireId: b.iesire_id, cantitate: b.cantitate, motiv: b.motiv, fisier: fisierul(b, "poza"), user: ctx.user });
    inapoi(ctx, r, r.ok ? `S-au întors în depozit ${cant(r.cantitate)} ${r.um}, pe paletul ${r.cod}, marcat neconform. Așteaptă raftul în Intrare marfă.` : "");
  });
  router.post(`${CALE}/retur`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const r = await NC.retur({ paletiAlesi: b.palet, partenerId: b.partener_id, observatii: b.observatii, user: ctx.user });
    if (r.ok && r.aviz && r.aviz.id) return redirect(ctx.res, `/avize/${r.aviz.id}`);
    inapoi(ctx, r, r.ok ? `${r.paleti} ${r.paleti === 1 ? "palet a ieșit" : "paleți au ieșit"} ca retur către ${r.partener.nume}. Avizul nu s-a putut emite (${r.avizEroare}); fă-l de mână din Avize.` : "");
  });
  router.post(`${CALE}/:id/buna`, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const r = await NC.scoateMarcaj(ctx.params.id, ctx.user);
    inapoi(ctx, r, r.ok ? `Paletul ${r.palet.cod} e din nou marfă bună.` : "");
  });
}

module.exports = { register };
