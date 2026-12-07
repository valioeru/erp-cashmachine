"use strict";
// Fluxul de producție al comenzii și utilajul fiecărei etape.
//
// CEREREA LUI VALI, 07.12.2026: „Înainte de alocare pe utilaj se alege fluxul
// de producție și pentru fiecare etapă din flux se alege utilaj."
//
// CUM. Pe comanda de producție, la „Pe ce se lucrează":
//   1. se alege fluxul (comenzi_productie.flux_id). ERP-ul îl propune pe cel al
//      produsului sau pe cel ghicit după denumire, dar nu-l pune singur: până
//      nu-l alege un om, comanda nu se poate aloca pe niciun utilaj;
//   2. fluxul ales își arată etapele, iar la fiecare se alege utilajul. Întâi
//      apar utilajele scrise la etapa aceea în flux, apoi toate celelalte —
//      nimic nu e refuzat (Vali, 09.11.2026: „lasă-le pe toate, să aleagă
//      operatorul");
//   3. de pe fiecare etapă se alocă: pagina de alocare vine cu utilajul etapei
//      ales, iar alocarea ține minte etapa (alocari_productie.pas_nr).
// Schimbarea fluxului șterge utilajele alese pe etapele celui vechi.
const db = require("./db");
const { esc } = require("./render");
const FX = require("./flux-comanda");

const nr = (v) => Number(v) || 0;
const POATE = (u) => Boolean(u && ["admin", "productie"].includes(u.rol));

// Tot ce trebuie paginii: fluxul ales (sau cel propus), etapele cu utilajul
// ales, candidații fiecărei etape și alocările făcute pe ea.
async function stare(cp, linii) {
  const ales = nr(cp.flux_id) ? await db.prepare("SELECT * FROM fluxuri WHERE id = ?").get(nr(cp.flux_id)).catch(() => null) : null;
  if (!ales) {
    const p = await FX.fluxulComenzii(Object.assign({}, cp, { flux_id: null }), linii || []).catch(() => ({ flux: null }));
    return { flux: null, propus: p.flux || null, cum: p.cum || null, etape: [] };
  }
  const pasi = await db.prepare("SELECT * FROM fluxuri_pasi WHERE flux_id = ? ORDER BY pas_nr").all(ales.id);
  const alese = await db.prepare("SELECT pas_nr, utilaj_id, ales_de, ales_la FROM comenzi_productie_pasi WHERE comanda_productie_id = ?").all(nr(cp.id)).catch(() => []);
  const peAles = new Map(alese.map((a) => [nr(a.pas_nr), a]));
  const alocari = await db
    .prepare("SELECT pas_nr, utilaj_id, data, ore FROM alocari_productie WHERE comanda_productie_id = ? AND status <> 'anulata' AND pas_nr IS NOT NULL ORDER BY data, ora_start")
    .all(nr(cp.id))
    .catch((e) => { console.error("[flux-etape] alocările etapelor:", e.message); return []; });
  const etape = [];
  for (const p of pasi) {
    const candidati = (await FX.utilajeleFluxului([p])).map((u) => nr(u.id));
    const a = peAles.get(nr(p.pas_nr));
    etape.push({
      pas_nr: nr(p.pas_nr), operatie: p.operatie || "", tip_pas: p.tip_pas || "", conditie: p.conditie || "",
      candidati, utilaj_id: a ? nr(a.utilaj_id) || null : null, ales_de: a ? a.ales_de || "" : "", ales_la: a ? a.ales_la || "" : "",
      alocari: alocari.filter((x) => nr(x.pas_nr) === nr(p.pas_nr)),
    });
  }
  return { flux: ales, propus: null, cum: null, etape };
}

// Alege (sau schimbă) fluxul comenzii. Întoarce { ok, eroare, schimbat }.
async function seteazaFlux(cpId, fluxId, user) {
  if (!POATE(user)) return { ok: false, eroare: "Fluxul îl alege producția sau un administrator." };
  const cp = await db.prepare("SELECT id, flux_id FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { ok: false, lipsa: true };
  const f = await db.prepare("SELECT id FROM fluxuri WHERE id = ? AND activ = 1").get(nr(fluxId)).catch(() => null);
  if (!f) return { ok: false, eroare: "Alege un flux din listă." };
  if (nr(cp.flux_id) === nr(f.id)) return { ok: true, schimbat: false };
  // Odată ce hala a preluat o etapă, fluxul rămâne cel pe care s-a lucrat.
  const lucrat = await db.prepare("SELECT COUNT(*) AS n FROM productie_etape_lucru WHERE comanda_productie_id = ?").get(cp.id).catch(() => null);
  if (lucrat && nr(lucrat.n)) return { ok: false, eroare: "Pe comanda asta s-a lucrat deja pe etape; fluxul nu se mai schimbă." };
  await db.prepare("UPDATE comenzi_productie SET flux_id = ? WHERE id = ?").run(f.id, cp.id);
  // Etapele fluxului vechi nu mai există pe cel nou: utilajele alese pe ele cad.
  await db.prepare("DELETE FROM comenzi_productie_pasi WHERE comanda_productie_id = ?").run(cp.id);
  return { ok: true, schimbat: true };
}

// Scrie utilajul fiecărei etape. `corp` = { utilaj_<pas_nr>: id | "" }.
async function seteazaUtilaje(cpId, corp, user) {
  if (!POATE(user)) return { ok: false, eroare: "Utilajele etapelor le alege producția sau un administrator." };
  const cp = await db.prepare("SELECT id, flux_id FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { ok: false, lipsa: true };
  if (!nr(cp.flux_id)) return { ok: false, eroare: "Alege întâi fluxul de producție." };
  const pasi = await db.prepare("SELECT pas_nr FROM fluxuri_pasi WHERE flux_id = ? ORDER BY pas_nr").all(nr(cp.flux_id));
  const active = new Set((await db.prepare("SELECT id FROM utilaje WHERE activ = 1").all()).map((u) => nr(u.id)));
  const cine = (user && (user.nume || user.email)) || null;
  const cand = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);
  let scrise = 0;
  for (const p of pasi) {
    const cheie = "utilaj_" + nr(p.pas_nr);
    if (!corp || corp[cheie] === undefined) continue;
    const u = nr(corp[cheie]);
    if (u && !active.has(u)) return { ok: false, eroare: `Utilajul ales la etapa ${nr(p.pas_nr)} nu mai e activ. Alege altul.` };
    const era = await db.prepare("SELECT utilaj_id FROM comenzi_productie_pasi WHERE comanda_productie_id = ? AND pas_nr = ?").get(cp.id, nr(p.pas_nr)).catch(() => null);
    if (era && nr(era.utilaj_id) === u) continue;
    await db.prepare("DELETE FROM comenzi_productie_pasi WHERE comanda_productie_id = ? AND pas_nr = ?").run(cp.id, nr(p.pas_nr));
    if (u) {
      await db.prepare("INSERT INTO comenzi_productie_pasi (comanda_productie_id, pas_nr, utilaj_id, ales_de, ales_la) VALUES (?, ?, ?, ?, ?)").run(cp.id, nr(p.pas_nr), u, cine, cand);
    }
    scrise++;
  }
  return { ok: true, scrise };
}

// Utilajul ales pe o etapă (sau null) — pentru pagina de alocare.
async function utilajulEtapei(cpId, pasNr) {
  const r = await db.prepare("SELECT utilaj_id FROM comenzi_productie_pasi WHERE comanda_productie_id = ? AND pas_nr = ?").get(nr(cpId), nr(pasNr)).catch(() => null);
  return r ? nr(r.utilaj_id) || null : null;
}

// Blocul de pe pagina comenzii de producție.
//   opt: { poateScrie, fluxuri: [{id, cod, denumire}], utilaje: [{id, cod, denumire}], mesaj, eroare }
function bloc(cp, st, opt) {
  const o = opt || {};
  const fluxuri = o.fluxuri || [];
  const utilaje = o.utilaje || [];
  const numeUtilaj = (id) => { const u = utilaje.find((x) => nr(x.id) === nr(id)); return u ? u.denumire + (u.cod ? ` (${u.cod})` : "") : "utilaj #" + id; };
  const alegeFlux = o.poateScrie
    ? `<form method="post" action="/productie/${cp.id}/flux" class="inline-form" style="gap:6px;flex-wrap:wrap" data-alege-flux>
         <select name="flux_id" required aria-label="Fluxul de producție" style="min-width:280px">
           <option value="">— alege fluxul —</option>
           ${fluxuri.map((f) => `<option value="${f.id}"${nr(f.id) === nr(st.flux ? st.flux.id : st.propus && st.propus.id) ? " selected" : ""}>${esc(f.cod)} · ${esc(f.denumire || "")}</option>`).join("")}
         </select>
         <button class="btn small" type="submit">${st.flux ? "Schimbă fluxul" : "Alege fluxul"}</button>
       </form>`
    : "";
  const cap = `<h2 id="flux" style="margin-bottom:4px">Fluxul de producție și utilajele</h2>
    ${o.eroare ? `<p class="badge rosu" data-eroare-flux style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 6px">${esc(String(o.eroare))}</p>` : ""}
    ${o.mesaj ? `<div class="flash" role="status">${esc(String(o.mesaj))}</div>` : ""}`;
  if (!st.flux) {
    return `<div data-flux-etape="nealese">${cap}
      <p style="margin:0 0 8px;max-width:820px"><span class="badge galben">fluxul nu e ales</span>
        Întâi se alege fluxul de producție; apoi, pe fiecare etapă a lui, utilajul. Până atunci comanda nu se poate aloca pe niciun utilaj.
        ${st.propus ? `ERP-ul propune <strong>${esc(st.propus.cod)} · ${esc(st.propus.denumire || "")}</strong> (${st.cum === "from product" ? "fluxul produsului" : "ghicit după denumire"}) — e doar o propunere, îl confirmi tu.` : ""}</p>
      ${alegeFlux}</div>`;
  }
  const optiuni = (e) => {
    const intai = utilaje.filter((u) => e.candidati.includes(nr(u.id)));
    const rest = utilaje.filter((u) => !e.candidati.includes(nr(u.id)));
    const op = (u) => `<option value="${u.id}"${nr(u.id) === nr(e.utilaj_id) ? " selected" : ""}>${esc(u.denumire)}${u.cod ? ` (${esc(u.cod)})` : ""}</option>`;
    return `<option value="">— alege utilajul —</option>
      ${intai.length ? `<optgroup label="scrise la etapa asta în flux">${intai.map(op).join("")}</optgroup>` : ""}
      <optgroup label="${intai.length ? "celelalte utilaje" : "toate utilajele"}">${rest.map(op).join("")}</optgroup>`;
  };
  const randuri = st.etape
    .map((e) => {
      const aloc = e.alocari.length
        ? `<span class="badge verde">${e.alocari.length === 1 ? "alocată" : e.alocari.length + " alocări"}</span> <span class="mic">${esc(e.alocari.map((a) => String(a.data).slice(0, 10)).join(", "))}</span>`
        : '<span class="badge gri">nealocată</span>';
      return `<tr data-etapa="${e.pas_nr}">
        <td style="padding:6px 10px 6px 0;white-space:nowrap">${e.pas_nr}</td>
        <td style="padding:6px 10px"><strong>${esc(e.operatie || "—")}</strong>${String(e.tip_pas).toUpperCase() === "OPTIONAL" ? ' <span class="badge gri">opțională</span>' : ""}${e.conditie ? `<div class="mic">${esc(e.conditie)}</div>` : ""}</td>
        <td style="padding:6px 10px">${
          o.poateScrie
            ? `<select name="utilaj_${e.pas_nr}" form="flux-utilaje-${cp.id}" aria-label="Utilajul etapei ${e.pas_nr}" style="min-width:240px">${optiuni(e)}</select>`
            : e.utilaj_id ? esc(numeUtilaj(e.utilaj_id)) : '<span class="mic">nealese</span>'
        }${e.utilaj_id && e.ales_de ? `<div class="mic">ales de ${esc(e.ales_de)}${e.ales_la ? " la " + esc(e.ales_la) : ""}</div>` : ""}</td>
        <td style="padding:6px 10px">${aloc}</td>
        <td style="padding:6px 0;text-align:right">${
          e.utilaj_id
            ? `<a class="btn small" data-aloca-etapa="${e.pas_nr}" href="/productie/aloca/${cp.id}?pas=${e.pas_nr}">Alocă etapa</a>`
            : '<span class="mic">alege întâi utilajul</span>'
        }</td></tr>`;
    })
    .join("");
  return `<div data-flux-etape="${st.flux.id}">${cap}
    <p style="margin:0 0 8px"><strong>${esc(st.flux.cod)} · ${esc(st.flux.denumire || "")}</strong> <span class="mic">— ${st.etape.length} ${st.etape.length === 1 ? "etapă" : "etape"}</span></p>
    ${alegeFlux}
    ${
      st.etape.length
        ? `<form method="post" action="/productie/${cp.id}/flux/utilaje" id="flux-utilaje-${cp.id}"></form>
           <div style="overflow-x:auto;margin-top:8px"><table style="border-collapse:collapse;width:100%;max-width:980px">
             <tr style="color:var(--text-muted);font-size:13px;text-align:left"><th style="padding:4px 10px 4px 0">Nr.</th><th style="padding:4px 10px">Etapa</th><th style="padding:4px 10px">Utilaj</th><th style="padding:4px 10px">Alocare</th><th></th></tr>
             ${randuri}
           </table></div>
           ${o.poateScrie ? `<div class="form-actions" style="margin-top:8px"><button class="btn small" type="submit" form="flux-utilaje-${cp.id}">Salvează utilajele etapelor</button></div>` : ""}`
        : '<p class="mic">Fluxul ăsta n-are nicio etapă scrisă. Etapele se scriu în Producție → Fluxuri.</p>'
    }</div>`;
}

module.exports = { stare, seteazaFlux, seteazaUtilaje, utilajulEtapei, bloc, POATE };
