"use strict";
// Achizițiile administrative, cu preaprobare față de buget.
//
// CEREREA LUI VALI, 08.12.2026: „Orice achiziție administrativă, de orice fel,
// trebuie preaprobată. Gabi o bagă în sistem la achiziții, cereri, cu produs /
// serviciu, cu detalii, furnizor propus, sumă fixă sau lunară, și Mirela o
// aprobă; nu poate depăși însă bugetul pentru acea categorie de cheltuială.
// Pentru orice aprobare peste buget e nevoie și de aprobarea mea sau a lui
// Florentin."
//
// REGULA BUGETULUI. Cererea se pune pe o categorie de cheltuieli din buget și
// pe lunile ei: suma fixă pe luna în care se face achiziția, suma lunară pe
// fiecare lună de la prima până la ultima (cel mult până în decembrie). Pentru
// fiecare lună se compară bugetul categoriei cu ce s-a aprobat deja pe luna
// aceea plus cererea de față. Dacă într-o lună se trece peste, cererea e
// „peste buget”, cu suma cu care depășește.
//   De știut: se numără doar cererile aprobate aici. Cheltuielile categoriei
//   care nu trec prin cereri (contracte vechi, facturi venite direct) nu sunt
//   scăzute — pagina arată alături realizatul din balanță, ca aprobatorul să-l
//   vadă.
//
// CINE APROBĂ. Două trepte, alese de administrator pe pagină:
//   treapta 1 (Mirela)            — aprobă ce încape în buget;
//   treapta 2 (Vali, Florentin)   — aprobă și ce e peste buget.
// O cerere peste buget aprobată de treapta 1 rămâne „așteaptă a doua aprobare”
// până o aprobă cineva din treapta 2. Nimeni nu-și aprobă propria cerere, în
// afară de treapta 2.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const rot = (v) => Math.round(nr(v) * 100) / 100;
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 16);
const STARI = { ceruta: "așteaptă aprobarea", peste_buget: "peste buget — așteaptă a doua aprobare", aprobata: "aprobată", respinsa: "respinsă", anulata: "anulată" };
const numar = (v) => { const t = text(v).replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."); const n = Number(t); return t !== "" && Number.isFinite(n) ? n : NaN; };

// Lunile pe care cade o cerere: [1..12], în anul ei.
function luniCerere(c) {
  const start = Math.max(1, Math.min(12, nr(c.luna_start) || 1));
  if (c.periodicitate !== "lunara") return [start];
  const cate = Math.max(1, Math.min(12 - start + 1, nr(c.luni) || 12 - start + 1));
  return Array.from({ length: cate }, (_, k) => start + k);
}
const valoareAn = (c) => rot(nr(c.suma) * luniCerere(c).length);

// Aprobatorii: { 1: [utilizatori], 2: [utilizatori] }. La prima folosire se
// pun după nume: Mirela pe treapta 1, Vali și Florentin pe treapta 2.
async function aprobatori() {
  let r = await db.prepare("SELECT a.utilizator_id, a.nivel, u.nume FROM achizitii_admin_aprobatori a JOIN utilizatori u ON u.id = a.utilizator_id WHERE u.activ = 1 ORDER BY u.nume").all().catch(() => []);
  if (!r.length) {
    const setat = await db.prepare("SELECT COUNT(*) AS n FROM achizitii_admin_aprobatori").get().catch(() => null);
    if (setat && !nr(setat.n)) {
      const u = await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1").all().catch(() => []);
      for (const x of u) {
        const n = text(x.nume).toLowerCase();
        const nivel = /^mirel/.test(n) ? 1 : /^(valentin|vali\b|florentin)/.test(n) ? 2 : 0;
        if (nivel) await db.prepare("INSERT INTO achizitii_admin_aprobatori (utilizator_id, nivel) VALUES (?, ?)").run(x.id, nivel);
      }
      r = await db.prepare("SELECT a.utilizator_id, a.nivel, u.nume FROM achizitii_admin_aprobatori a JOIN utilizatori u ON u.id = a.utilizator_id WHERE u.activ = 1 ORDER BY u.nume").all().catch(() => []);
    }
  }
  return { 1: r.filter((x) => nr(x.nivel) === 1), 2: r.filter((x) => nr(x.nivel) === 2) };
}
const nivelulLui = (ap, user) => (!user ? 0 : ap[2].some((x) => nr(x.utilizator_id) === nr(user.id)) ? 2 : ap[1].some((x) => nr(x.utilizator_id) === nr(user.id)) ? 1 : 0);

async function categorii(an) {
  return db.prepare("SELECT id, nume FROM buget_categorii WHERE an = ? AND fel = 'cheltuiala' ORDER BY ordine, nume").all(nr(an)).catch(() => []);
}

// Bugetul categoriei pe luni, ce e deja aprobat pe luni și, pentru vedere,
// realizatul din balanță. `faraId`: cererea care se judecă nu se numără pe sine.
async function situatiaBuget(an, categorieId, faraId) {
  const BL = require("./buget-luni");
  const sit = await BL.situatia(nr(an));
  const linie = sit.linii.find((x) => x.id === nr(categorieId));
  if (!linie) return null;
  const cereri = await db.prepare("SELECT * FROM achizitii_admin_cereri WHERE an = ? AND categorie_id = ? AND stare = 'aprobata' AND id <> ?").all(nr(an), nr(categorieId), nr(faraId)).catch(() => []);
  const aprobat = new Array(12).fill(0);
  for (const c of cereri) for (const l of luniCerere(c)) aprobat[l - 1] = rot(aprobat[l - 1] + nr(c.suma));
  return { nume: linie.nume, buget: linie.bug, aprobat, realizat: linie.real, anual: linie.anual };
}

// Cu cât trece cererea peste buget (0 = încape). Întoarce și lunile în cauză.
async function fataDeBuget(c) {
  const s = await situatiaBuget(c.an, c.categorie_id, c.id);
  if (!s) return { lipsa: true, peste: 0, luni: [] };
  const luni = luniCerere(c).map((l) => {
    const disponibil = rot(s.buget[l - 1] - s.aprobat[l - 1]);
    return { luna: l, buget: s.buget[l - 1], aprobat: s.aprobat[l - 1], disponibil, peste: Math.max(0, rot(nr(c.suma) - disponibil)) };
  });
  return { s, luni, peste: rot(luni.reduce((a, b) => a + b.peste, 0)) };
}

async function anunta(ids, an) {
  const AN = require("./anunturi");
  for (const id of [...new Set(ids.map(nr).filter(Boolean))]) await AN.pune(Object.assign({ utilizatorId: id }, an)).catch(() => {});
}

async function creeaza(b, user) {
  if (!user) return { ok: false, eroare: "Trebuie să fii autentificat." };
  const ce = text(b.ce).slice(0, 200);
  if (!ce) return { ok: false, eroare: "Scrie ce se cumpără: produsul sau serviciul." };
  const suma = numar(b.suma);
  if (!(suma > 0)) return { ok: false, eroare: "Scrie suma, fără TVA (un număr mai mare ca zero)." };
  const m = text(b.luna).match(/^(\d{4})-(\d{2})$/);
  if (!m) return { ok: false, eroare: "Alege luna în care se face achiziția (sau prima lună, la o sumă lunară)." };
  const an = nr(m[1]), luna = nr(m[2]);
  const cat = await db.prepare("SELECT id FROM buget_categorii WHERE id = ? AND an = ? AND fel = 'cheltuiala'").get(nr(b.categorie_id), an).catch(() => null);
  if (!cat) return { ok: false, eroare: `Alege categoria de cheltuială din bugetul ${an}.` };
  const periodicitate = b.periodicitate === "lunara" ? "lunara" : "fixa";
  const luni = periodicitate === "lunara" ? Math.max(1, Math.min(12 - luna + 1, Math.round(numar(b.luni)) || 12 - luna + 1)) : 1;
  const r = await db
    .prepare(
      `INSERT INTO achizitii_admin_cereri (ce, fel, detalii, furnizor, suma, periodicitate, an, luna_start, luni, categorie_id, stare, cerut_de_id, cerut_de, cerut_la)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ceruta', ?, ?, ?) RETURNING id`
    )
    .get(ce, b.fel === "serviciu" ? "serviciu" : "produs", text(b.detalii).slice(0, 2000) || null, text(b.furnizor).slice(0, 200) || null, rot(suma), periodicitate, an, luna, luni, cat.id, user.id || null, user.nume || "", acum());
  const ap = await aprobatori();
  await anunta(ap[1].concat(ap[2]).map((x) => x.utilizator_id).filter((x) => nr(x) !== nr(user.id)), {
    titlu: "Cerere de achiziție administrativă de aprobat",
    mesaj: `${user.nume || "Cineva"} cere: ${ce} — ${rot(suma).toLocaleString("ro-RO", { minimumFractionDigits: 2 })} lei${periodicitate === "lunara" ? " pe lună" : ""}, fără TVA.`,
    legatura: `/achizitii-admin/${r.id}`, etichetaLegatura: "Vezi cererea", cheie: `achizitie-admin-${r.id}-noua`, deLa: user.id,
  });
  return { ok: true, id: nr(r.id) };
}

async function aproba(id, user) {
  const c = await db.prepare("SELECT * FROM achizitii_admin_cereri WHERE id = ?").get(nr(id));
  if (!c) return { ok: false, lipsa: true };
  const ap = await aprobatori();
  const nivel = nivelulLui(ap, user);
  if (!nivel) return { ok: false, eroare: "Cererile le aprobă doar aprobatorii desemnați." };
  if (!["ceruta", "peste_buget"].includes(c.stare)) return { ok: false, eroare: `Cererea e deja ${STARI[c.stare] || c.stare}.` };
  if (nivel === 1 && nr(c.cerut_de_id) === nr(user.id)) return { ok: false, eroare: "Nu-ți poți aproba propria cerere; o aprobă altcineva." };
  const f = await fataDeBuget(c);
  if (f.lipsa) return { ok: false, eroare: "Categoria de buget a cererii nu mai există. Respinge cererea și refă-o pe altă categorie." };
  const cine = user.nume || "", cand = acum();
  if (nivel === 1) {
    if (c.stare === "peste_buget") return { ok: false, eroare: "Cererea e peste buget: mai are nevoie de aprobarea lui Vali sau a lui Florentin." };
    if (f.peste > 0.005) {
      await db.prepare("UPDATE achizitii_admin_cereri SET stare = 'peste_buget', aprobat1_de = ?, aprobat1_de_id = ?, aprobat1_la = ?, peste_buget_cu = ? WHERE id = ? AND stare = 'ceruta'").run(cine, user.id, cand, f.peste, c.id);
      await anunta(ap[2].map((x) => x.utilizator_id), {
        titlu: "Achiziție peste buget: e nevoie de aprobarea ta",
        mesaj: `${c.ce} — peste bugetul categoriei „${f.s.nume}” cu ${f.peste.toLocaleString("ro-RO", { minimumFractionDigits: 2 })} lei. Aprobată de ${cine}; fără a doua aprobare nu merge mai departe.`,
        legatura: `/achizitii-admin/${c.id}`, etichetaLegatura: "Vezi cererea", cheie: `achizitie-admin-${c.id}-peste`, deLa: user.id,
      });
      return { ok: true, stare: "peste_buget", peste: f.peste };
    }
    await db.prepare("UPDATE achizitii_admin_cereri SET stare = 'aprobata', aprobat1_de = ?, aprobat1_de_id = ?, aprobat1_la = ?, peste_buget_cu = 0 WHERE id = ? AND stare = 'ceruta'").run(cine, user.id, cand, c.id);
  } else {
    // Treapta 2 aprobă orice; dacă treapta 1 n-a apucat, semnătura ei ține loc de amândouă.
    await db
      .prepare("UPDATE achizitii_admin_cereri SET stare = 'aprobata', aprobat1_de = COALESCE(aprobat1_de, ?), aprobat1_de_id = COALESCE(aprobat1_de_id, ?), aprobat1_la = COALESCE(aprobat1_la, ?), aprobat2_de = ?, aprobat2_de_id = ?, aprobat2_la = ?, peste_buget_cu = ? WHERE id = ? AND stare IN ('ceruta', 'peste_buget')")
      .run(cine, user.id, cand, cine, user.id, cand, f.peste, c.id);
  }
  await anunta([c.cerut_de_id].filter((x) => nr(x) !== nr(user.id)), {
    titlu: "Cererea ta de achiziție a fost aprobată", mesaj: `${c.ce} — aprobată de ${cine}${f.peste > 0.005 ? ", peste buget" : ""}.`,
    legatura: `/achizitii-admin/${c.id}`, etichetaLegatura: "Vezi cererea", cheie: `achizitie-admin-${c.id}-aprobata`, deLa: user.id,
  });
  return { ok: true, stare: "aprobata", peste: f.peste };
}

async function respinge(id, motiv, user) {
  const c = await db.prepare("SELECT * FROM achizitii_admin_cereri WHERE id = ?").get(nr(id));
  if (!c) return { ok: false, lipsa: true };
  const nivel = nivelulLui(await aprobatori(), user);
  if (!nivel) return { ok: false, eroare: "Cererile le respinge doar un aprobator." };
  if (!["ceruta", "peste_buget"].includes(c.stare)) return { ok: false, eroare: `Cererea e deja ${STARI[c.stare] || c.stare}.` };
  const m = text(motiv).slice(0, 500);
  if (!m) return { ok: false, eroare: "Scrie de ce o respingi: cel care a cerut-o trebuie să știe." };
  await db.prepare("UPDATE achizitii_admin_cereri SET stare = 'respinsa', respins_de = ?, respins_la = ?, motiv_respingere = ? WHERE id = ?").run(user.nume || "", acum(), m, c.id);
  await anunta([c.cerut_de_id].filter((x) => nr(x) !== nr(user.id)), {
    titlu: "Cererea ta de achiziție a fost respinsă", mesaj: `${c.ce} — respinsă de ${user.nume || ""}: ${m}`,
    legatura: `/achizitii-admin/${c.id}`, etichetaLegatura: "Vezi cererea", cheie: `achizitie-admin-${c.id}-respinsa`, deLa: user.id,
  });
  return { ok: true };
}

// Cel care a cerut-o (sau un aprobator) o poate retrage cât nu e hotărâtă; o cerere aprobată o anulează doar treapta 2.
async function anuleaza(id, user) {
  const c = await db.prepare("SELECT * FROM achizitii_admin_cereri WHERE id = ?").get(nr(id));
  if (!c) return { ok: false, lipsa: true };
  const nivel = nivelulLui(await aprobatori(), user);
  const alLui = user && nr(c.cerut_de_id) === nr(user.id);
  if (c.stare === "aprobata" ? nivel < 2 : !(alLui || nivel)) return { ok: false, eroare: c.stare === "aprobata" ? "O cerere aprobată o poate anula doar Vali sau Florentin." : "Cererea o retrage cel care a făcut-o sau un aprobator." };
  if (["respinsa", "anulata"].includes(c.stare)) return { ok: false, eroare: `Cererea e deja ${STARI[c.stare]}.` };
  await db.prepare("UPDATE achizitii_admin_cereri SET stare = 'anulata', respins_de = ?, respins_la = ? WHERE id = ?").run((user && user.nume) || "", acum(), c.id);
  return { ok: true };
}

async function scrieAprobatori(b) {
  const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(nr).filter(Boolean);
  const n1 = lista(b.nivel1), n2 = lista(b.nivel2);
  if (!n2.length) return { ok: false, eroare: "Trebuie măcar un om pe treapta a doua (cine aprobă peste buget)." };
  await db.prepare("DELETE FROM achizitii_admin_aprobatori").run();
  for (const id of n2) await db.prepare("INSERT INTO achizitii_admin_aprobatori (utilizator_id, nivel) VALUES (?, 2)").run(id);
  for (const id of n1) if (!n2.includes(id)) await db.prepare("INSERT INTO achizitii_admin_aprobatori (utilizator_id, nivel) VALUES (?, 1)").run(id);
  return { ok: true };
}

module.exports = { STARI, luniCerere, valoareAn, aprobatori, nivelulLui, categorii, situatiaBuget, fataDeBuget, creeaza, aproba, respinge, anuleaza, scrieAprobatori, numar };
