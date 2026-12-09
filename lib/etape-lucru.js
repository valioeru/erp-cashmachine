"use strict";
// Lucrul pe etape, în hală: comanda trimisă în producție, etapele preluate și
// închise de lucrători pe monitorul cu touch.
//
// CEREREA LUI VALI, 07.12.2026:
//   „După ce alegi toate astea, buton de trimite în producție. Apoi într-un
//    nou submeniu în producție un operator sau mai mulți aleg o etapă de
//    producție în care vor raporta cantitate intrată, cantitate produs
//    rezultat și cantitate deșeu rezultat și notă la deșeu, motiv realizare
//    deșeu, sau varianta normal și cantitatea, dacă nu a avut evenimente
//    speciale. Abia după o poate prelua altcineva în altă etapă de producție,
//    unde face aceleași operațiuni. Reprezint-o frumos grafic. Etapa poate fi
//    închisă parțial cu motiv schimbare tură și preluată de schimbul doi, sau
//    cu lipsă materie primă și ales ce materie e lipsă."
//   „Albastru: așteaptă preluare sau etapă la care încă nu s-a ajuns; verde:
//    finalizată total; galben: parțial sau în lucru. Asta va fi afișată pe
//    monitor cu touch, iar lucrătorii din producție, fără cont, își vor alege
//    numele singuri. Va fi pe contul productie1, logat permanent. La produs
//    final vor putea printa etichete automat pentru toate cutiile rezultate."
//   „Pot și reveni să printeze etichete."
//   „Reține și ora preluărilor și ora de finalizare comandă etc."
//
// CUM E ȚINUT. O „tură" (productie_etape_lucru) = o preluare a unei etape, de
// la „Preiau" până la închidere. O etapă poate avea mai multe ture: închisă
// parțial la schimbul de tură, o preia schimbul doi cu o tură nouă. Starea
// etapei se citește din turele ei:
//   – nicio tură                      → așteaptă preluarea (sau încă nu s-a
//                                        ajuns la ea, dacă cea dinainte nu e gata)
//   – o tură deschisă                 → în lucru
//   – doar ture închise parțial       → parțială, așteaptă să fie preluată iar
//   – o tură închisă total            → finalizată
// Etapa următoare se poate prelua doar după ce cea dinainte e finalizată
// (sau sărită, dacă e opțională în flux).
const db = require("./db");
const { esc } = require("./render");
const FE = require("./flux-etape");

const nr = (v) => Number(v) || 0;
const acum = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const POATE = FE.POATE;
const MOTIVE = { schimb_tura: "schimb de tură", lipsa_materie: "lipsă materie primă" };
const NUME_STARE = { neajunsa: "încă nu s-a ajuns la ea", asteapta: "așteaptă preluarea", in_lucru: "în lucru", partiala: "închisă parțial", finalizata: "finalizată", sarita: "sărită" };
const CULOARE = { neajunsa: "albastru", asteapta: "albastru", in_lucru: "galben", partiala: "galben", finalizata: "verde", sarita: "gri" };

// „12,5" / "12.5" / " 1 200 " → număr; gol → null; altceva → NaN.
function numar(v) {
  const t = String(v === undefined || v === null ? "" : v).trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}
const cant = (v) => (v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 }));
// „2026-12-07 14:32:10" → „07.12 14:32". Scris așa, ca layout-ul să nu-l mai întoarcă.
const ora = (t) => { const s = String(t || ""); return s.length >= 16 ? `${s.slice(8, 10)}.${s.slice(5, 7)} ${s.slice(11, 16)}` : ""; };
function durata(deLa, panaLa) {
  const a = Date.parse(String(deLa || "").replace(" ", "T")), b = Date.parse(String(panaLa || "").replace(" ", "T"));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return "";
  const m = Math.round((b - a) / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// Tot ce se știe despre lucrul pe etape al unei comenzi.
async function citeste(cpSauId) {
  const cp = typeof cpSauId === "object" && cpSauId ? cpSauId : await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpSauId));
  if (!cp) return null;
  const flux = nr(cp.flux_id) ? await db.prepare("SELECT id, cod, denumire FROM fluxuri WHERE id = ?").get(nr(cp.flux_id)).catch(() => null) : null;
  const pasi = flux ? await db.prepare("SELECT pas_nr, operatie, tip_pas, conditie FROM fluxuri_pasi WHERE flux_id = ? ORDER BY pas_nr").all(flux.id) : [];
  const alese = await db
    .prepare("SELECT s.pas_nr, s.utilaj_id, u.denumire AS utilaj FROM comenzi_productie_pasi s LEFT JOIN utilaje u ON u.id = s.utilaj_id WHERE s.comanda_productie_id = ?")
    .all(nr(cp.id))
    .catch(() => []);
  const ture = await db.prepare("SELECT * FROM productie_etape_lucru WHERE comanda_productie_id = ? ORDER BY id").all(nr(cp.id)).catch(() => []);
  const trimisa = Boolean(cp.trimisa_productie_la);
  const oprita = ["anulata"].includes(String(cp.status || ""));
  const etape = [];
  let inainteGata = true;
  for (const p of pasi) {
    const a = alese.find((x) => nr(x.pas_nr) === nr(p.pas_nr));
    const t = ture.filter((x) => nr(x.pas_nr) === nr(p.pas_nr));
    const deschisa = t.find((x) => !x.inchis_la) || null;
    const optionala = String(p.tip_pas || "").toUpperCase() === "OPTIONAL";
    let stare;
    if (t.some((x) => x.fel === "sarita")) stare = "sarita";
    else if (t.some((x) => x.inchis_la && x.inchidere === "totala")) stare = "finalizata";
    else if (deschisa) stare = "in_lucru";
    else if (t.length) stare = "partiala";
    else stare = trimisa && inainteGata ? "asteapta" : "neajunsa";
    const gata = stare === "finalizata" || stare === "sarita";
    const inchise = t.filter((x) => x.inchis_la && x.fel !== "sarita");
    const suma = (c) => inchise.reduce((s, x) => s + nr(x[c]), 0);
    etape.push({
      pas_nr: nr(p.pas_nr), operatie: p.operatie || "etapa " + nr(p.pas_nr), optionala, conditie: p.conditie || "",
      utilaj_id: a ? nr(a.utilaj_id) || null : null, utilaj: a ? a.utilaj || "" : "",
      ture: t, deschisa, stare, gata, culoare: CULOARE[stare],
      poatePrelua: trimisa && !oprita && inainteGata && !gata && !deschisa,
      rezultat: suma("cantitate_rezultata"), deseu: suma("cantitate_deseu"),
      preluat_la: t.length ? t[0].preluat_la : null,
      inchis_la: gata ? t[t.length - 1].inchis_la : null,
    });
    inainteGata = inainteGata && gata;
  }
  return {
    cp, flux, etape, trimisa, oprita,
    toateGata: etape.length > 0 && etape.every((e) => e.gata),
    ultima: etape.length ? etape[etape.length - 1].pas_nr : null,
    finalizata_la: cp.finalizata_etape_la || null,
    cutii: cp.cutii_rezultate === null || cp.cutii_rezultate === undefined || cp.cutii_rezultate === "" ? null : nr(cp.cutii_rezultate),
  };
}

// Ce mai trebuie ales până să poată pleca în producție.
async function ceLipseste(s) {
  const lipsa = [];
  if (!s.flux) { lipsa.push("fluxul de producție"); return lipsa; }
  if (!s.etape.length) lipsa.push("etapele fluxului (fluxul ales n-are niciuna scrisă)");
  const faraUtilaj = s.etape.filter((e) => !e.utilaj_id && !e.optionala);
  if (faraUtilaj.length) lipsa.push("utilajul la " + faraUtilaj.map((e) => `etapa ${e.pas_nr} (${e.operatie})`).join(", "));
  const materii = await require("./furnizor-comanda").materiileComenzii(s.cp).catch(() => []);
  if (!materii.length) lipsa.push("materia primă");
  return lipsa;
}

async function trimite(cpId, user) {
  if (!POATE(user)) return { ok: false, eroare: "În producție trimite producția sau un administrator." };
  const s = await citeste(cpId);
  if (!s) return { ok: false, lipsa: true };
  if (s.trimisa) return { ok: true, era: true };
  if (["anulata", "finalizata", "facturata"].includes(String(s.cp.status || ""))) return { ok: false, eroare: "Comanda e deja închisă; nu mai are ce să plece în producție." };
  const lipsa = await ceLipseste(s);
  if (lipsa.length) return { ok: false, eroare: "Înainte de a o trimite în producție, mai trebuie ales: " + lipsa.join("; ") + "." };
  const cine = (user && (user.nume || user.email)) || "";
  await db.prepare("UPDATE comenzi_productie SET trimisa_productie_la = ?, trimisa_productie_de = ? WHERE id = ? AND trimisa_productie_la IS NULL").run(acum(), cine, s.cp.id);
  if (String(s.cp.status || "noua") === "noua") {
    await db.prepare("UPDATE comenzi_productie SET status = 'in_productie', start_productie = COALESCE(NULLIF(start_productie, ''), ?) WHERE id = ?").run(acum().slice(0, 10), s.cp.id);
    try {
      await require("./stadiu-comanda").laSchimbareaProductiei(s.cp.id, "noua", "in_productie", { user });
    } catch (e) {
      console.error("[etape-lucru] trimisă în producție, starea comenzii:", e.message);
    }
  }
  return { ok: true };
}

const lista = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);

// Preluarea unei etape de către unul sau mai mulți lucrători (din Resurse).
async function preia(cpId, pasNr, operatori, user) {
  if (!POATE(user)) return { ok: false, eroare: "Etapele le preia producția." };
  const s = await citeste(cpId);
  if (!s) return { ok: false, lipsa: true };
  const e = s.etape.find((x) => x.pas_nr === nr(pasNr));
  if (!e) return { ok: false, lipsa: true };
  if (!s.trimisa) return { ok: false, eroare: "Comanda nu e încă trimisă în producție." };
  if (e.gata) return { ok: false, eroare: "Etapa e deja finalizată." };
  if (e.deschisa) return { ok: false, eroare: `Etapa e deja în lucru la ${e.deschisa.operatori || "altcineva"}.` };
  if (!e.poatePrelua) return { ok: false, eroare: "Etapa asta se poate prelua abia după ce se finalizează cea dinainte." };
  const ids = [...new Set(lista(operatori).map((x) => parseInt(x, 10)).filter((x) => x > 0))];
  if (!ids.length) return { ok: false, eroare: "Alege-ți numele (unul sau mai multe) înainte de a prelua etapa." };
  const oameni = (await db.prepare("SELECT id, nume FROM resurse WHERE activ = 1 ORDER BY nume").all()).filter((r) => ids.includes(nr(r.id)));
  if (!oameni.length) return { ok: false, eroare: "Numele ales nu mai e în lista de resurse active." };
  try {
    await db
      .prepare(
        `INSERT INTO productie_etape_lucru (comanda_productie_id, pas_nr, operatie, utilaj_id, operatori, operatori_ids, preluat_la, preluat_cont)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(s.cp.id, e.pas_nr, e.operatie, e.utilaj_id, oameni.map((o) => o.nume).join(", "), oameni.map((o) => o.id).join(","), acum(), (user && user.nume) || "");
  } catch (err) {
    // Doi oameni au apăsat deodată: indexul unic lasă o singură tură deschisă pe etapă.
    return { ok: false, eroare: "Etapa tocmai a fost preluată de altcineva." };
  }
  return { ok: true };
}

// Etapă opțională care nu se face la comanda asta.
async function sare(cpId, pasNr, user) {
  if (!POATE(user)) return { ok: false, eroare: "Etapele le închide producția." };
  const s = await citeste(cpId);
  const e = s && s.etape.find((x) => x.pas_nr === nr(pasNr));
  if (!e) return { ok: false, lipsa: true };
  if (!e.optionala) return { ok: false, eroare: "Doar o etapă opțională se poate sări." };
  if (!e.poatePrelua || e.ture.length) return { ok: false, eroare: "Etapa nu mai poate fi sărită." };
  const t = acum();
  await db
    .prepare("INSERT INTO productie_etape_lucru (comanda_productie_id, pas_nr, operatie, utilaj_id, operatori, preluat_la, preluat_cont, inchis_la, inchis_cont, fel, inchidere) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, 'sarita', 'totala')")
    .run(s.cp.id, e.pas_nr, e.operatie, e.utilaj_id, t, (user && user.nume) || "", t, (user && user.nume) || "");
  await laFinal(s.cp.id);
  return { ok: true };
}

// Dacă toate etapele sunt gata, ține minte ora la care s-a terminat comanda.
async function laFinal(cpId) {
  const s = await citeste(cpId);
  if (!s || !s.toateGata || s.finalizata_la) return false;
  await db.prepare("UPDATE comenzi_productie SET finalizata_etape_la = ? WHERE id = ? AND finalizata_etape_la IS NULL").run(acum(), s.cp.id);
  return true;
}

// Închiderea turei deschise a unei etape.
//   corp: fel = normal | evenimente; cantitate (normal) sau cantitate_intrata,
//   cantitate_rezultata, cantitate_deseu, motiv_deseu; inchidere = totala |
//   partiala; motiv_partial = schimb_tura | lipsa_materie; materie_lipsa
//   (cheia materiei comenzii) sau materie_lipsa_text; cutii (ultima etapă).
async function inchide(cpId, pasNr, corp, user) {
  if (!POATE(user)) return { ok: false, eroare: "Etapele le închide producția." };
  const s = await citeste(cpId);
  const e = s && s.etape.find((x) => x.pas_nr === nr(pasNr));
  if (!e) return { ok: false, lipsa: true };
  if (!e.deschisa) return { ok: false, eroare: "Etapa nu e în lucru: întâi se preia." };
  const b = corp || {};
  const fel = String(b.fel || "") === "evenimente" ? "evenimente" : "normal";
  const inchidere = String(b.inchidere || "") === "partiala" ? "partiala" : "totala";
  let intrata = null, rezultata, deseu = 0, motivDeseu = null;
  if (fel === "normal") {
    rezultata = numar(b.cantitate);
    if (rezultata === null || Number.isNaN(rezultata) || rezultata < 0) return { ok: false, eroare: "Scrie cantitatea făcută (un număr)." };
    if (inchidere === "totala" && !(rezultata > 0)) return { ok: false, eroare: "La finalizare, cantitatea făcută trebuie să fie mai mare ca zero." };
  } else {
    intrata = numar(b.cantitate_intrata);
    rezultata = numar(b.cantitate_rezultata);
    const d = numar(b.cantitate_deseu);
    if (intrata === null || Number.isNaN(intrata) || intrata < 0) return { ok: false, eroare: "Scrie cantitatea intrată (un număr)." };
    if (rezultata === null || Number.isNaN(rezultata) || rezultata < 0) return { ok: false, eroare: "Scrie cantitatea de produs rezultat (un număr)." };
    if (Number.isNaN(d) || (d !== null && d < 0)) return { ok: false, eroare: "Cantitatea de deșeu trebuie să fie un număr." };
    deseu = d || 0;
    motivDeseu = String(b.motiv_deseu || "").trim().slice(0, 500) || null;
    if (deseu > 0 && !motivDeseu) return { ok: false, eroare: "Scrie de ce a rezultat deșeul." };
  }
  let motiv = null, materie = null;
  if (inchidere === "partiala") {
    motiv = String(b.motiv_partial || "");
    if (!MOTIVE[motiv]) return { ok: false, eroare: "La închiderea parțială alege motivul: schimb de tură sau lipsă materie primă." };
    if (motiv === "lipsa_materie") {
      const materii = await require("./furnizor-comanda").materiileComenzii(s.cp).catch(() => []);
      const aleasa = materii.find((m) => String(m.cheie) === String(b.materie_lipsa || ""));
      materie = aleasa ? aleasa.nume : String(b.materie_lipsa_text || "").trim().slice(0, 200);
      if (!materie) return { ok: false, eroare: "Alege ce materie primă lipsește." };
    }
  }
  let cutii = null;
  if (e.pas_nr === s.ultima && String(b.cutii === undefined ? "" : b.cutii).trim() !== "") {
    cutii = numar(b.cutii);
    if (Number.isNaN(cutii) || cutii < 0 || !Number.isInteger(cutii)) return { ok: false, eroare: "Numărul de cutii trebuie să fie un număr întreg." };
  }
  const r = await db
    .prepare(
      `UPDATE productie_etape_lucru SET inchis_la = ?, inchis_cont = ?, fel = ?, cantitate_intrata = ?, cantitate_rezultata = ?, cantitate_deseu = ?,
              motiv_deseu = ?, inchidere = ?, motiv_partial = ?, materie_lipsa = ?, cutii = ?, observatii = ?
        WHERE id = ? AND inchis_la IS NULL RETURNING id`
    )
    .get(acum(), (user && user.nume) || "", fel, intrata, rezultata, deseu, motivDeseu, inchidere, motiv, materie, cutii, String(b.observatii || "").trim().slice(0, 500) || null, e.deschisa.id);
  if (!r) return { ok: false, eroare: "Tura a fost închisă între timp de altcineva." };
  if (cutii !== null && cutii > 0) await db.prepare("UPDATE comenzi_productie SET cutii_rezultate = COALESCE(cutii_rezultate, 0) + ? WHERE id = ?").run(cutii, s.cp.id);
  const gataComanda = inchidere === "totala" ? await laFinal(s.cp.id) : false;
  return { ok: true, inchidere, gataComanda, ultima: e.pas_nr === s.ultima };
}

// Câte cutii au rezultat, corectat după închidere (pentru etichete).
async function seteazaCutii(cpId, cate, user) {
  if (!POATE(user)) return { ok: false, eroare: "Numărul de cutii îl scrie producția." };
  const n = numar(cate);
  if (n === null || Number.isNaN(n) || n < 0 || !Number.isInteger(n) || n > 5000) return { ok: false, eroare: "Scrie câte cutii au rezultat (un număr întreg)." };
  await db.prepare("UPDATE comenzi_productie SET cutii_rezultate = ? WHERE id = ?").run(n, nr(cpId));
  return { ok: true };
}

// Loturile de etichete ale comenzii (modules/etichete-produs.js).
async function loturiEtichete(cpId) {
  return db
    .prepare("SELECT l.id, l.lot, l.produs_id, l.tiparite, p.denumire AS produs FROM etichete_loturi l LEFT JOIN produse p ON p.id = l.produs_id WHERE l.comanda_productie_id = ? ORDER BY l.id")
    .all(nr(cpId))
    .catch(() => []);
}

// ---- Scoaterea spre depozit, cutie cu cutie -------------------------------------
// Vali, 07.12.2026: „Iar când le scot înspre depozit să le poată scana direct
// etichetă cu etichetă." Fiecare scanare a etichetei unei cutii numără o
// cutie. Eticheta poartă codul produsului și codul lotului — aceleași pe toate
// cutiile lotului —, deci ERP-ul nu poate ști dacă aceeași cutie a fost scanată
// de două ori: numărul mare de pe ecran și „Șterge ultima scanare" sunt
// controlul. La „Trimite în depozit" cutiile scanate pleacă pe o recepție din
// producție (aceeași ca la finalizarea parțială), cu cantitatea = cutii × cât
// e într-o cutie.
async function liniiDepozit(cp) {
  const S = require("./stadiu-comanda");
  const SCAN = require("./scan");
  const sit = await S.situatiePartiala(cp);
  const loturi = await db.prepare("SELECT lot, produs_id, continut FROM etichete_loturi WHERE comanda_productie_id = ? ORDER BY id").all(nr(cp.id)).catch(() => []);
  const scanari = await db.prepare("SELECT * FROM productie_cutii_scanate WHERE comanda_productie_id = ? ORDER BY id").all(nr(cp.id)).catch(() => []);
  const linii = [];
  for (const l of sit.linii) {
    const p = nr(l.produs_id) ? await db.prepare("SELECT id, cod, cod_generat FROM produse WHERE id = ?").get(nr(l.produs_id)).catch(() => null) : null;
    const coduri = new Set();
    if (p) coduri.add(String(SCAN.codProdus(String(p.cod || "").trim() || p.cod_generat, p.id)).toUpperCase());
    let peCutie = null;
    for (const lot of loturi) {
      if (nr(lot.produs_id) !== nr(l.produs_id) && sit.linii.length > 1) continue;
      coduri.add(String(lot.lot || "").toUpperCase());
      let c = {};
      try { c = JSON.parse(lot.continut || "{}") || {}; } catch (_) { c = {}; }
      if (c.cod_scan) coduri.add(String(c.cod_scan).toUpperCase());
      const m = String(c.cantitate || "").replace(/\s/g, "").match(/^(\d+(?:[.,]\d+)?)/);
      if (m && peCutie === null) peCutie = Number(m[1].replace(",", "."));
    }
    // Codul fișei de lot al comenzii: doar când comanda are un singur produs.
    if (sit.linii.length === 1) coduri.add(String(require("./fisa-lot").codLot(cp)).toUpperCase());
    coduri.delete("");
    const ale = scanari.filter((x) => String(x.linie_cheie) === String(l.cheie));
    linii.push({
      cheie: l.cheie, denumire: l.denumire, um: l.um, comandat: l.comandat, trimis: l.trimis, rest: l.rest, coduri: [...coduri], peCutie,
      deTrimis: ale.filter((x) => !x.receptie_id).length, trimise: ale.filter((x) => x.receptie_id).length,
    });
  }
  return { linii, scanari };
}

async function scaneaza(cpId, brut, user) {
  if (!POATE(user) && !(user && user.rol === "depozit")) return { ok: false, eroare: "Cutiile le scanează producția sau depozitul." };
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { ok: false, lipsa: true };
  const t = require("./scan").curataScanat(brut).toUpperCase();
  if (!t) return { ok: false, eroare: "Scanează eticheta unei cutii." };
  const d = await liniiDepozit(cp);
  const l = d.linii.find((x) => x.coduri.includes(t));
  if (!l) return { ok: false, eroare: `„${t}” nu e pe etichetele comenzii ${cp.numar || "#" + cp.id}. Cutia e de la altă comandă?` };
  await db.prepare("INSERT INTO productie_cutii_scanate (comanda_productie_id, cod, linie_cheie, scanat_la, scanat_cont) VALUES (?, ?, ?, ?, ?)").run(cp.id, t, String(l.cheie), acum(), (user && user.nume) || "");
  return { ok: true, cutii: l.deTrimis + 1 };
}

async function stergeUltimaScanare(cpId) {
  const u = await db.prepare("SELECT id FROM productie_cutii_scanate WHERE comanda_productie_id = ? AND receptie_id IS NULL ORDER BY id DESC LIMIT 1").get(nr(cpId)).catch(() => null);
  if (!u) return { ok: false, eroare: "Nu e nicio scanare de șters." };
  await db.prepare("DELETE FROM productie_cutii_scanate WHERE id = ? AND receptie_id IS NULL").run(u.id);
  return { ok: true };
}

// Cutiile scanate și netrimise pleacă în depozit. corp: pe_cutie_<cheie> = cât e într-o cutie.
async function trimiteScanate(cpId, corp, user) {
  if (!POATE(user) && !(user && user.rol === "depozit")) return { ok: false, eroare: "În depozit trimite producția sau depozitul." };
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { ok: false, lipsa: true };
  const d = await liniiDepozit(cp);
  const cantitati = {};
  let cutii = 0;
  for (const l of d.linii) {
    if (!l.deTrimis) continue;
    const pe = numar((corp || {})["pe_cutie_" + l.cheie]);
    if (pe === null || Number.isNaN(pe) || !(pe > 0)) return { ok: false, eroare: `Scrie câte ${l.um || "bucăți"} sunt într-o cutie${d.linii.length > 1 ? " de " + l.denumire : ""}.` };
    cantitati[l.cheie] = Math.round(l.deTrimis * pe * 1000) / 1000;
    cutii += l.deTrimis;
  }
  if (!cutii) return { ok: false, eroare: "Nu e nicio cutie scanată de trimis." };
  const r = await require("./stadiu-comanda").finalizeazaPartial(cp.id, cantitati, { user });
  if (r.eroare) return { ok: false, eroare: r.eroare };
  await db.prepare("UPDATE productie_cutii_scanate SET receptie_id = ?, trimis_la = ? WHERE comanda_productie_id = ? AND receptie_id IS NULL").run(nr(r.receptieId) || -1, acum(), cp.id);
  return { ok: true, cutii, mesaj: `${cutii} ${cutii === 1 ? "cutie a plecat" : "cutii au plecat"} în depozit. ${r.mesaj || ""}`.trim() };
}

// ---- Desenul -------------------------------------------------------------------
const STIL = `<style>
  .et-banda { display:flex; flex-wrap:wrap; gap:6px; align-items:stretch; }
  .et-pas { flex:1 1 150px; min-width:150px; max-width:280px; border-radius:12px; padding:10px 12px; color:#10233f; text-decoration:none;
            border:2px solid transparent; display:flex; flex-direction:column; gap:3px; position:relative; min-height:92px; }
  a.et-pas:hover, a.et-pas:focus { border-color:#10233f; }
  .et-pas .et-nr { font-size:12px; opacity:.75; }
  .et-pas .et-op { font-weight:700; font-size:16px; line-height:1.2; }
  .et-pas .et-st { font-size:13px; font-weight:600; }
  .et-pas .et-mic { font-size:12px; opacity:.85; line-height:1.35; }
  .et-albastru { background:#cfe3ff; }
  .et-albastru.et-acum { background:#3b82f6; color:#fff; }
  .et-galben { background:#ffe08a; }
  .et-verde { background:#9fe0b0; }
  .et-gri { background:#e3e6ea; color:#55606e; }
  .et-sageata { align-self:center; font-size:20px; color:var(--text-muted); }
  .et-legenda { display:flex; flex-wrap:wrap; gap:14px; font-size:13px; color:var(--text-muted); margin:0 0 12px; }
  .et-legenda i { display:inline-block; width:14px; height:14px; border-radius:4px; vertical-align:-2px; margin-right:5px; }
  .et-card { border:1px solid var(--border); border-radius:14px; padding:14px; margin:0 0 14px; background:var(--bg-card, #fff); }
  .et-card h3 { margin:0 0 2px; font-size:18px; }
  .et-nume { display:flex; flex-wrap:wrap; gap:10px; margin:10px 0 14px; }
  .et-nume label { cursor:pointer; }
  .et-nume input { position:absolute; opacity:0; pointer-events:none; }
  .et-nume span { display:inline-block; padding:14px 20px; border-radius:12px; border:2px solid var(--border); font-size:18px; font-weight:600; min-width:120px; text-align:center; user-select:none; }
  .et-nume input:checked + span { background:#3b82f6; border-color:#1d4ed8; color:#fff; }
  .et-mare { font-size:20px; padding:16px 28px; border-radius:12px; min-height:60px; }
  .et-alege { display:flex; flex-wrap:wrap; gap:10px; margin:6px 0 12px; }
  .et-alege label { cursor:pointer; }
  .et-alege input { position:absolute; opacity:0; pointer-events:none; }
  .et-alege span { display:inline-block; padding:12px 18px; border-radius:12px; border:2px solid var(--border); font-size:17px; font-weight:600; user-select:none; }
  .et-alege input:checked + span { background:#10233f; border-color:#10233f; color:#fff; }
  .et-camp { display:flex; flex-direction:column; gap:4px; font-size:15px; font-weight:600; margin:0 14px 12px 0; }
  .et-camp input, .et-camp select, .et-camp textarea { font-size:20px; padding:12px; min-height:52px; border-radius:10px; }
  .et-rand { display:flex; flex-wrap:wrap; align-items:flex-end; }
  [data-grup][hidden] { display:none !important; }
</style>`;

// `t` e traducătorul monitorului din hală (lib/etape-limba.js); fără el, româna.
const ROMANA = (text) => text;
const legenda = (t) => {
  const T = t || ROMANA;
  return `<div class="et-legenda" data-et-legenda>
  <span><i style="background:#3b82f6"></i>${T("albastru: așteaptă preluarea")}</span>
  <span><i style="background:#cfe3ff"></i>${T("albastru deschis: încă nu s-a ajuns la ea")}</span>
  <span><i style="background:#ffe08a"></i>${T("galben: în lucru sau închisă parțial")}</span>
  <span><i style="background:#9fe0b0"></i>${T("verde: finalizată")}</span>
</div>`;
};
const LEGENDA = legenda();

// Banda de etape a unei comenzi. `legatura(e)` dă adresa plăcuței (sau nimic).
function banda(s, legatura, t) {
  const T = t || ROMANA;
  if (!s.etape.length) return `<p class="mic">${T("Fluxul comenzii n-are etape.")}</p>`;
  return `<div class="et-banda" data-et-banda="${s.cp.id}">${s.etape
    .map((e, i) => {
      const ultimaTura = e.ture[e.ture.length - 1];
      let mic = "";
      if (e.stare === "in_lucru") mic = `${esc(e.deschisa.operatori || "")}<br>${T("preluată")} ${ora(e.deschisa.preluat_la)}`;
      else if (e.stare === "partiala") mic = `${esc(T(MOTIVE[ultimaTura.motiv_partial] || "parțial"))}${ultimaTura.materie_lipsa ? ": " + esc(ultimaTura.materie_lipsa) : ""}<br>${T("făcut")} ${cant(e.rezultat)} · ${T("închisă")} ${ora(ultimaTura.inchis_la)}`;
      else if (e.stare === "finalizata") mic = `${T("făcut")} ${cant(e.rezultat)}${e.deseu ? ` · ${T("deșeu")} ` + cant(e.deseu) : ""}<br>${ora(e.preluat_la)} → ${ora(e.inchis_la)}`;
      else if (e.stare === "sarita") mic = T("nu se face la comanda asta");
      const href = legatura ? legatura(e) : "";
      const cls = `et-pas et-${e.culoare}${e.stare === "asteapta" ? " et-acum" : ""}`;
      const inauntru = `<span class="et-nr">${T("etapa")} ${e.pas_nr}${e.optionala ? ` · ${T("opțională")}` : ""}${e.utilaj ? " · " + esc(e.utilaj) : ""}</span>
        <span class="et-op">${esc(e.operatie)}</span>
        <span class="et-st">${esc(T(NUME_STARE[e.stare]))}</span>
        ${mic ? `<span class="et-mic">${mic}</span>` : ""}`;
      return `${i ? '<span class="et-sageata" aria-hidden="true">›</span>' : ""}${
        href ? `<a class="${cls}" href="${esc(href)}" data-et-pas="${e.pas_nr}" data-et-stare="${e.stare}">${inauntru}</a>` : `<div class="${cls}" data-et-pas="${e.pas_nr}" data-et-stare="${e.stare}">${inauntru}</div>`
      }`;
    })
    .join("")}</div>`;
}

// Istoricul turelor unei etape (sau al tuturor): cine, când a preluat, când a închis, cât.
function istoric(etape, t) {
  const T = t || ROMANA;
  const randuri = [];
  for (const e of etape) {
    for (const t of e.ture) {
      if (t.fel === "sarita") {
        randuri.push(`<tr><td>${e.pas_nr}. ${esc(e.operatie)}</td><td colspan="6" class="mic">${T("sărită")} ${ora(t.inchis_la)} (${esc(t.inchis_cont || "")})</td></tr>`);
        continue;
      }
      const cum = !t.inchis_la
        ? `<span class="badge galben">${T("în lucru")}</span>`
        : t.inchidere === "totala"
          ? `<span class="badge verde">${T("finalizată")}</span>`
          : `<span class="badge galben">${T("parțial")}</span> <span class="mic">${esc(T(MOTIVE[t.motiv_partial] || ""))}${t.materie_lipsa ? ": " + esc(t.materie_lipsa) : ""}</span>`;
      randuri.push(`<tr>
        <td>${e.pas_nr}. ${esc(e.operatie)}</td>
        <td><strong>${esc(t.operatori || "—")}</strong></td>
        <td>${ora(t.preluat_la)}</td>
        <td>${t.inchis_la ? ora(t.inchis_la) + `<div class="mic">${durata(t.preluat_la, t.inchis_la)}</div>` : "—"}</td>
        <td>${t.inchis_la ? `${t.cantitate_intrata !== null && t.cantitate_intrata !== undefined && t.cantitate_intrata !== "" ? T("intrat") + " " + cant(t.cantitate_intrata) + " · " : ""}${T("făcut")} <strong>${cant(t.cantitate_rezultata)}</strong>${t.cutii ? ` · ${nr(t.cutii)} ${T("cutii")}` : ""}` : "—"}</td>
        <td>${nr(t.cantitate_deseu) ? `${cant(t.cantitate_deseu)}<div class="mic">${esc(t.motiv_deseu || "")}</div>` : "—"}</td>
        <td>${cum}${t.observatii ? `<div class="mic">${esc(t.observatii)}</div>` : ""}</td></tr>`);
    }
  }
  if (!randuri.length) return "";
  return `<div style="overflow-x:auto"><table class="tabel-simplu" data-et-istoric style="border-collapse:collapse;width:100%;max-width:1100px">
    <tr style="color:var(--text-muted);font-size:13px;text-align:left"><th>${T("Etapa")}</th><th>${T("Cine")}</th><th>${T("Preluată")}</th><th>${T("Închisă")}</th><th>${T("Cantități")}</th><th>${T("Deșeu")}</th><th>${T("Cum")}</th></tr>
    ${randuri.join("").replace(/<td>/g, '<td style="padding:6px 10px 6px 0;vertical-align:top">').replace(/<th>/g, '<th style="padding:4px 10px 4px 0">')}
  </table></div>`;
}

// Etapele preluate și încă neînchise, din toate comenzile: cele la care se
// lucrează chiar acum. Din ele se face bara de jos a monitorului.
async function inLucruAcum() {
  const randuri = await db
    .prepare(
      `SELECT l.comanda_productie_id AS cp, l.pas_nr, l.operatie, l.operatori, l.preluat_la, cp.numar
         FROM productie_etape_lucru l JOIN comenzi_productie cp ON cp.id = l.comanda_productie_id
        WHERE l.inchis_la IS NULL AND cp.trimisa_productie_la IS NOT NULL AND cp.status <> 'anulata'
        ORDER BY l.preluat_la, l.id LIMIT 12`
    )
    .all()
    .catch(() => []);
  return randuri.map((r) => ({
    href: `/productie/etape/${nr(r.cp)}/${nr(r.pas_nr)}`,
    comanda: String(r.numar || "#" + r.cp),
    pas: nr(r.pas_nr),
    operatie: String(r.operatie || ""),
    operatori: String(r.operatori || ""),
    preluat: ora(r.preluat_la),
  }));
}

// Bara „în lucru acum" (Vali, 09.12.2026): oriunde ar fi ajuns omul — lista de
// comenzi, etichete, depozit — are jos câte un buton mare spre fiecare etapă în
// lucru, ca să se întoarcă la ea și s-o închidă. Se umple singură, din
// /productie/etape/in-lucru.json, și se reîmprospătează la un minut.
function baraInLucru() {
  return `<style>
    .et-bara { position:fixed; left:0; right:0; bottom:0; z-index:900; background:#10233f; color:#fff; padding:10px 14px;
               display:flex; gap:10px; align-items:center; overflow-x:auto; box-shadow:0 -4px 16px rgba(0,0,0,.25); }
    .et-bara[hidden] { display:none; }
    .et-bara strong { font-size:16px; white-space:nowrap; flex:none; }
    .et-bara a { flex:none; background:#ffe08a; color:#10233f; text-decoration:none; border-radius:12px; padding:10px 18px; min-height:56px;
                 display:flex; flex-direction:column; justify-content:center; font-size:17px; font-weight:700; line-height:1.25; border:3px solid transparent; }
    .et-bara a small { font-size:13px; font-weight:600; opacity:.85; }
    .et-bara a.et-aici { background:#fff; border-color:#ffe08a; }
    body.et-cu-bara { padding-bottom:96px; }
    @media print { .et-bara { display:none !important; } body.et-cu-bara { padding-bottom:0; } }
  </style>
  <div class="et-bara" data-et-bara-lucru hidden></div>
  <script>
    (function () {
      var bare = document.querySelectorAll("[data-et-bara-lucru]");
      for (var i = 1; i < bare.length; i++) bare[i].remove();
      var bara = bare[0];
      if (!bara || bara.dataset.pornita) return;
      bara.dataset.pornita = "1";
      var en = /(?:^|;\s*)et_limba=en(?:;|$)/.test(document.cookie);
      function deseneaza(etape) {
        bara.textContent = "";
        bara.hidden = !etape.length;
        document.body.classList.toggle("et-cu-bara", etape.length > 0);
        if (!etape.length) return;
        var titlu = document.createElement("strong");
        titlu.textContent = en ? "In progress now:" : "În lucru acum:";
        bara.appendChild(titlu);
        etape.forEach(function (e) {
          var a = document.createElement("a");
          a.href = e.href;
          if (location.pathname === e.href) a.className = "et-aici";
          a.appendChild(document.createTextNode(e.comanda + " · " + e.pas + ". " + e.operatie));
          var mic = document.createElement("small");
          mic.textContent = (e.operatori || "") + (e.preluat ? " · " + e.preluat : "");
          a.appendChild(mic);
          bara.appendChild(a);
        });
      }
      function adu() {
        fetch("/productie/etape/in-lucru.json", { credentials: "same-origin", headers: { Accept: "application/json" } })
          .then(function (r) { return r.ok ? r.json() : { etape: [] }; })
          .then(function (d) { deseneaza((d && d.etape) || []); })
          .catch(function () {});
      }
      adu();
      setInterval(adu, 60000);
    })();
  </script>`;
}

// Blocul de pe pagina comenzii de producție: butonul „Trimite în producție"
// și, după, mersul etapelor.
async function blocComanda(cp, opt) {
  const o = opt || {};
  const s = await citeste(cp);
  if (!s) return "";
  const cap = `${STIL}<h2 id="etape" style="margin-bottom:4px">În producție, pe etape</h2>
    ${o.eroare ? `<p class="badge rosu" data-eroare-etape style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 6px">${esc(String(o.eroare))}</p>` : ""}
    ${o.mesaj ? `<div class="flash" role="status">${esc(String(o.mesaj))}</div>` : ""}`;
  if (!s.trimisa) {
    const lipsa = await ceLipseste(s);
    return `<div data-etape-lucru="netrimisa">${cap}
      ${
        lipsa.length
          ? `<p style="margin:0 0 8px;max-width:820px"><span class="badge galben">încă nu poate pleca</span> Mai trebuie ales: ${esc(lipsa.join("; "))}.</p>
             <span class="btn" aria-disabled="true" data-trimite-oprit style="opacity:.55;cursor:not-allowed">Trimite în producție</span>`
          : o.poateScrie
            ? `<p style="margin:0 0 8px;max-width:820px">Fluxul, utilajele etapelor și materia primă sunt alese. După ce o trimiți, apare pe monitorul din hală, la <a href="/productie/etape">Producție → Etape</a>, unde lucrătorii preiau etapele.</p>
               <form method="post" action="/productie/${cp.id}/trimite-in-productie"><button class="btn" type="submit" data-trimite>Trimite în producție</button></form>`
            : '<p class="mic">Comanda nu e încă trimisă în producție.</p>'
      }</div>`;
  }
  return `<div data-etape-lucru="trimisa">${cap}
    <p style="margin:0 0 8px">Trimisă în producție <strong>${ora(cp.trimisa_productie_la)}</strong>${cp.trimisa_productie_de ? " de " + esc(cp.trimisa_productie_de) : ""}.
      ${s.finalizata_la ? `<span class="badge verde">toate etapele finalizate ${ora(s.finalizata_la)}</span>` : ""}
      <a href="/productie/etape#c${cp.id}">Vezi pe monitorul halei →</a></p>
    ${banda(s, (e) => `/productie/etape/${cp.id}/${e.pas_nr}`)}
    <div style="margin-top:10px">${istoric(s.etape)}</div></div>`;
}

module.exports = { liniiDepozit, scaneaza, stergeUltimaScanare, trimiteScanate, citeste, ceLipseste, trimite, preia, sare, inchide, laFinal, seteazaCutii, loturiEtichete, banda, istoric, blocComanda, STIL, LEGENDA, legenda, inLucruAcum, baraInLucru, MOTIVE, NUME_STARE, POATE, ora, cant, durata, numar };
