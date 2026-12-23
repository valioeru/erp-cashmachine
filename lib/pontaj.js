"use strict";
// Pontajul oamenilor și cererile de concediu (Vali, 23.12.2026: „vreau o pagină
// nouă de time sheet pentru toți angajații, ca să avem pontajul oamenilor. Tot
// acolo se fac și cereri de concediu și se aprobă de către șeful direct.
// Trebuie completată zilnic pentru ziua următoare, de către toți mai puțin de
// către mine. Ia model Team Today").
//
// REGULILE:
//   • Fiecare om cu cont își scrie, AZI, ziua lucrătoare care urmează: unde e
//     (la lucru, de acasă, pe teren, liber) și între ce ore. Poate scrie și mai
//     departe în față. Ziua de azi se mai poate îndrepta; zilele trecute le
//     schimbă doar șeful direct sau administratorul.
//   • Concediul NU se scrie direct în pontaj: se cere, iar șeful direct îl
//     aprobă sau îl respinge. Zilele aprobate intră singure în pontaj.
//   • Șeful direct = cel ales pe om (Pontaj → Echipa); altfel cel de deasupra
//     lui în organigramă, dacă are cont; altfel administratorii.
//   • Cine e „fără pontaj" (conturile comune) nu apare în tabel. Cine e
//     „opțional" (Vali) apare și poate scrie, dar nu e obligat.
//
// Vali, 23.12.2026, a doua cerere: „să poți adăuga mai multe activități în
// aceeași zi sau mai multe zile; fă și pentru mine, dar al meu să nu fie
// obligatoriu; ceilalți între 17:00–18:00 să fie obligatoriu să completeze,
// altfel să nu mai poată face nimic în ERP, inclusiv ziua următoare, până nu
// completează. Să poți edita sau șterge o activitate și adăuga alta."
//   • O zi are oricâte ACTIVITĂȚI (rânduri în `pontaj`), fiecare cu locul,
//     orele și ce se face. Se adaugă, se schimbă, se scot.
//   • De la 17:00 cine n-are ziua următoare primește avertizare; de la 18:00
//     ERP-ul îi rămâne închis (doar pontajul se deschide), și a doua zi, până
//     scrie măcar o activitate pe ziua cerută.
//   • Oamenii fără cont (din „angajati") apar și ei; îi pontează cel ales la
//     „pontat de" sau administratorul. Pe ei nu-i blochează nimic.
const db = () => require("./db");

const text = (v) => String(v == null ? "" : v).trim();
const nr = (v) => Number(v) || 0;

const STARI = {
  birou: { eticheta: "La lucru", scurt: "La lucru", culoare: "#067647", fond: "#ecfdf3" },
  acasa: { eticheta: "De acasă", scurt: "Acasă", culoare: "#175cd3", fond: "#eff8ff" },
  teren: { eticheta: "Pe teren / delegație", scurt: "Teren", culoare: "#6941c6", fond: "#f4f3ff" },
  liber: { eticheta: "Liber (recuperare, zi liberă)", scurt: "Liber", culoare: "#475467", fond: "#f2f4f7" },
  concediu: { eticheta: "Concediu", scurt: "Concediu", culoare: "#b54708", fond: "#fffaeb" },
  medical: { eticheta: "Concediu medical", scurt: "Medical", culoare: "#b42318", fond: "#fef3f2" },
};
// Ce își poate scrie omul singur. Concediul trece prin cerere.
const STARI_PROPRII = ["birou", "acasa", "teren", "liber"];
const CU_ORE = ["birou", "acasa", "teren"];

const TIPURI_CONCEDIU = {
  odihna: "Concediu de odihnă",
  medical: "Concediu medical",
  fara_plata: "Concediu fără plată",
  eveniment: "Eveniment familial",
};

// ── Zile ────────────────────────────────────────────────────────────────────
const eZi = (z) => /^\d{4}-\d{2}-\d{2}$/.test(text(z)) && !isNaN(Date.parse(z + "T12:00:00Z"));
const dinZi = (z) => new Date(z + "T12:00:00Z");
const inZi = (d) => d.toISOString().slice(0, 10);
const plus = (z, n) => inZi(new Date(dinZi(z).getTime() + n * 86400000));
const ziuaSapt = (z) => (dinZi(z).getUTCDay() + 6) % 7; // 0 = luni
const luni = (z) => plus(z, -ziuaSapt(z));
const NUME_ZI = ["luni", "marți", "miercuri", "joi", "vineri", "sâmbătă", "duminică"];
const ziRo = (z) => `${z.slice(8, 10)}.${z.slice(5, 7)}.${z.slice(0, 4)}`;
const ziLunga = (z) => `${NUME_ZI[ziuaSapt(z)]}, ${ziRo(z)}`;

// Ora României, indiferent pe ce fus merge serverul.
function acumRo(d) {
  const p = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Bucharest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(d || new Date())
    .forEach((x) => (p[x.type] = x.value));
  return { zi: `${p.year}-${p.month}-${p.day}`, ora: Number(p.hour) % 24, minut: Number(p.minute) };
}
const aziRo = () => acumRo().zi;

// Paștele ortodox (algoritmul lui Meeus pe calendarul iulian, + 13 zile).
function pasteOrtodox(an) {
  const a = an % 4, b = an % 7, c = an % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const luna = Math.floor((d + e + 114) / 31);
  const zi = ((d + e + 114) % 31) + 1;
  return plus(`${an}-${String(luna).padStart(2, "0")}-${String(zi).padStart(2, "0")}`, 13);
}
const _sarbatori = {};
function sarbatori(an) {
  if (_sarbatori[an]) return _sarbatori[an];
  const p = pasteOrtodox(an);
  const s = {};
  [["01-01", "Anul Nou"], ["01-02", "Anul Nou"], ["01-06", "Boboteaza"], ["01-07", "Sf. Ioan"], ["01-24", "Unirea Principatelor"], ["05-01", "Ziua Muncii"],
    ["06-01", "Ziua Copilului"], ["08-15", "Adormirea Maicii Domnului"], ["11-30", "Sf. Andrei"], ["12-01", "Ziua Națională"], ["12-25", "Crăciunul"], ["12-26", "Crăciunul"]]
    .forEach(([z, n]) => (s[`${an}-${z}`] = n));
  s[plus(p, -2)] = "Vinerea Mare"; s[p] = "Paștele"; s[plus(p, 1)] = "Paștele";
  s[plus(p, 49)] = "Rusaliile"; s[plus(p, 50)] = "Rusaliile";
  return (_sarbatori[an] = s);
}
const sarbatoare = (z) => sarbatori(Number(z.slice(0, 4)))[z] || "";
const eLucratoare = (z) => ziuaSapt(z) < 5 && !sarbatoare(z);
function urmatoareaLucratoare(z) {
  let x = plus(z, 1);
  for (let i = 0; i < 20 && !eLucratoare(x); i++) x = plus(x, 1);
  return x;
}
function zileLucratoare(deLa, panaLa) {
  const r = [];
  for (let x = deLa, i = 0; x <= panaLa && i < 400; x = plus(x, 1), i++) if (eLucratoare(x)) r.push(x);
  return r;
}

const eOra = (o) => /^([01]\d|2[0-3]):[0-5]\d$/.test(text(o));
function ore(deLa, panaLa) {
  if (!eOra(deLa) || !eOra(panaLa)) return 0;
  const m = (o) => Number(o.slice(0, 2)) * 60 + Number(o.slice(3, 5));
  let d = m(panaLa) - m(deLa);
  if (d <= 0) d += 24 * 60; // schimbul de noapte
  return Math.round((d / 60) * 100) / 100;
}

// ── Oameni și șefi ──────────────────────────────────────────────────────────
const norm = (s) => text(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MODURI = { 0: "obligatoriu", 1: "fara", 2: "optional" };
const ORA_AVERTIZARE = 17; // de la ora asta, avertizare
const ORA_BLOCARE = 18; // de la ora asta, ERP-ul rămâne închis până se completează
// Prima zi care se cere: regula a pornit pe 23.12.2026 seara, deci ziua de 23.12 nu o mai datorează nimeni.
const PRIMA_ZI_CERUTA = "2026-12-24";

async function utilizatori() {
  return db().prepare("SELECT id, nume, rol, activ, poza, sef_id, COALESCE(fara_pontaj, 0) AS fara_pontaj FROM utilizatori WHERE activ = 1 ORDER BY nume").all().catch(() => []);
}

// Cine e șeful direct al fiecărui om cu cont: { idOm: idȘef | null }. null =
// nu are șef cu cont, deci cererile lui ajung la administratori.
async function sefi(lista) {
  const U = lista || (await utilizatori());
  const dupaId = new Map(U.map((u) => [Number(u.id), u]));
  const dupaNume = new Map(U.map((u) => [norm(u.nume), Number(u.id)]));
  const poz = await db().prepare(
    `SELECT o.id, o.parinte_id, COALESCE(NULLIF(o.nume, ''), a.nume) AS nume
       FROM organigrama_pozitii o LEFT JOIN angajati a ON a.id = o.angajat_id`
  ).all().catch(() => []);
  const pozDupaId = new Map(poz.map((p) => [Number(p.id), p]));
  const pozDupaNume = new Map(poz.map((p) => [norm(p.nume), p]));
  const r = {};
  for (const u of U) {
    const id = Number(u.id);
    let sef = nr(u.sef_id) && nr(u.sef_id) !== id && dupaId.has(nr(u.sef_id)) ? nr(u.sef_id) : null;
    if (!sef) {
      let p = pozDupaNume.get(norm(u.nume));
      for (let i = 0; p && i < 12 && !sef; i++) {
        p = pozDupaId.get(nr(p.parinte_id));
        const cine = p ? dupaNume.get(norm(p.nume)) : null;
        if (cine && cine !== id) sef = cine;
      }
    }
    r[id] = sef;
  }
  return r;
}

// Același om scris în două feluri („Radu Isabela" / „Isabela Radu"): aceleași
// cuvinte, sau unul le are pe toate ale celuilalt (minimum două).
function acelasiNume(a, b) {
  const A = norm(a).split(" ").filter(Boolean), B = norm(b).split(" ").filter(Boolean);
  if (!A.length || !B.length) return false;
  const [mic, mare] = A.length <= B.length ? [A, B] : [B, A];
  if (mic.length < 2 && mare.length !== mic.length) return false;
  return mic.every((x) => mare.includes(x));
}

// Toți oamenii pontajului: cei cu cont și angajații fără cont. `cheie` îi
// deosebește: „u12" = utilizatorul 12, „a7" = angajatul 7.
async function oameni() {
  const U = await utilizatori();
  const harta = await sefi(U);
  const lista = U.map((u) => ({
    cheie: "u" + u.id, tip: "u", id: Number(u.id), nume: u.nume, poza: u.poza, rol: u.rol,
    mod: MODURI[nr(u.fara_pontaj)] || "obligatoriu", sefId: harta[Number(u.id)] || null, sefAles: nr(u.sef_id) || null,
  }));
  const A = await db().prepare(
    `SELECT a.id, a.nume, a.functie, COALESCE(a.fara_pontaj, 0) AS fara_pontaj, a.pontat_de, f.nume AS firma
       FROM angajati a LEFT JOIN firme f ON f.id = a.firma_id WHERE COALESCE(a.activ, 1) = 1 ORDER BY a.nume`
  ).all().catch(() => []);
  for (const a of A) {
    if (U.some((u) => acelasiNume(u.nume, a.nume))) continue; // are cont: e deja mai sus
    lista.push({
      cheie: "a" + a.id, tip: "a", id: Number(a.id), nume: a.nume, functie: a.functie, firma: a.firma, faraCont: true,
      mod: nr(a.fara_pontaj) ? "fara" : "optional", sefId: nr(a.pontat_de) && U.some((u) => Number(u.id) === nr(a.pontat_de)) ? nr(a.pontat_de) : null,
    });
  }
  return lista;
}
const eAdmin = (u) => Boolean(u && u.rol === "admin");
const eEl = (user, om) => Boolean(user && om && om.tip === "u" && om.id === Number(user.id));
// Cine răspunde de omul ăsta: administratorul și șeful lui direct (la cei fără cont: cel care îi pontează).
const raspundeDe = (user, om) => Boolean(user && om && (eAdmin(user) || (om.sefId && om.sefId === Number(user.id) && !eEl(user, om))));
const coloana = (om) => (om.tip === "a" ? "angajat_id" : "utilizator_id");
const cheiaRandului = (r) => (r.utilizator_id ? "u" + r.utilizator_id : "a" + r.angajat_id);
const acumText = () => new Date().toISOString().slice(0, 19).replace("T", " ");

// ── Pontajul ────────────────────────────────────────────────────────────────
async function peInterval(deLa, panaLa) {
  return db().prepare("SELECT * FROM pontaj WHERE zi >= ? AND zi <= ? ORDER BY zi, COALESCE(de_la, '99'), id").all(deLa, panaLa).catch(() => []);
}
async function aleZilei(om, zi) {
  return db().prepare(`SELECT * FROM pontaj WHERE ${coloana(om)} = ? AND zi = ? ORDER BY COALESCE(de_la, '99'), id`).all(om.id, zi).catch(() => []);
}

const minute = (o) => Number(o.slice(0, 2)) * 60 + Number(o.slice(3, 5));
const interval = (a, b) => { const x = minute(a); let y = minute(b); if (y <= x) y += 1440; return [x, y]; };
// Cu ce activitate a zilei se calcă pe ore una nouă (sau nimic).
function suprapusa(randuri, deLa, panaLa, faraId) {
  if (!eOra(deLa) || !eOra(panaLa)) return null;
  const [a, b] = interval(deLa, panaLa);
  return randuri.find((r) => {
    if (Number(r.id) === Number(faraId) || !eOra(r.de_la) || !eOra(r.pana_la)) return false;
    const [c, d] = interval(r.de_la, r.pana_la);
    return a < d && c < b;
  }) || null;
}

// Adaugă o activitate (pe o zi sau pe mai multe) ori schimbă una (`id`).
// Întoarce { ok, zile, sarite, eroare }.
async function scrie({ user, om, id, zi, pana, stare, deLa, panaLa, nota, azi }) {
  const astazi = azi || aziRo();
  if (!user) return { ok: false, eroare: "Nu ești autentificat." };
  if (!om) return { ok: false, eroare: "Omul nu e pe pontaj." };
  if (!eZi(zi)) return { ok: false, eroare: "Alege ziua." };
  const sef = raspundeDe(user, om);
  if (!eEl(user, om) && !sef) return { ok: false, eroare: "Pontajul altui coleg îl scrie doar șeful lui direct sau administratorul." };
  // Omului fără cont concediul i-l trece direct cel care îl pontează; cel cu cont îl cere.
  const voie = sef ? Object.keys(STARI) : STARI_PROPRII;
  if (!voie.includes(stare))
    return { ok: false, eroare: stare === "concediu" || stare === "medical" ? "Concediul nu se scrie direct în pontaj: se cere din „Cerere de concediu” și îl aprobă șeful direct." : "Alege unde ești în ziua aceea." };
  if (zi < astazi && !sef) return { ok: false, eroare: "Zilele trecute le mai schimbă doar șeful direct sau administratorul." };
  let d1 = null, d2 = null;
  if (CU_ORE.includes(stare)) {
    d1 = text(deLa); d2 = text(panaLa);
    if (!eOra(d1) || !eOra(d2)) return { ok: false, eroare: "Scrie orele de început și de sfârșit (de exemplu 08:00 și 16:30)." };
    if (d1 === d2) return { ok: false, eroare: "Ora de început și cea de sfârșit sunt aceleași." };
  }
  const descriere = text(nota).slice(0, 200) || null;
  const col = coloana(om);

  // Schimbarea unei activități: aceeași linie, pe ziua ei (sau mutată pe alta).
  if (Number(id)) {
    const vechi = await db().prepare(`SELECT * FROM pontaj WHERE id = ? AND ${col} = ?`).get(Number(id), om.id).catch(() => null);
    if (!vechi) return { ok: false, eroare: "Activitatea nu mai există." };
    if (vechi.concediu_id) return { ok: false, eroare: "Ziua e concediu aprobat; se schimbă doar retrăgând cererea." };
    if (vechi.zi < astazi && !sef) return { ok: false, eroare: "Zilele trecute le mai schimbă doar șeful direct sau administratorul." };
    const aleZ = await aleZilei(om, zi);
    if (aleZ.some((r) => r.concediu_id)) return { ok: false, eroare: "Ziua aleasă e concediu aprobat." };
    const calca = suprapusa(aleZ, d1, d2, id);
    if (calca) return { ok: false, eroare: `Se suprapune cu activitatea de la ${calca.de_la}–${calca.pana_la}. Schimbă orele.` };
    await db().prepare("UPDATE pontaj SET zi = ?, stare = ?, de_la = ?, pana_la = ?, nota = ?, scris_de = ?, scris_la = ? WHERE id = ?").run(zi, stare, d1, d2, descriere, text(user.nume), acumText(), Number(id));
    return { ok: true, zile: [zi], sarite: [], schimbata: true };
  }

  const sfarsit = eZi(pana) && pana > zi ? pana : zi;
  if (dinZi(sfarsit) - dinZi(zi) > 45 * 86400000) return { ok: false, eroare: "Cel mult 45 de zile dintr-o dată." };
  // O singură zi se scrie oricum (și sâmbăta, dacă se lucrează); un interval
  // sare peste weekend și peste sărbătorile legale.
  const zile = sfarsit === zi ? [zi] : zileLucratoare(zi, sfarsit);
  if (!zile.length) return { ok: false, eroare: "În intervalul ales nu e nicio zi lucrătoare." };
  const scrise = [], sarite = [];
  let motiv = "";
  for (const z of zile) {
    const aleZ = await aleZilei(om, z);
    // Peste o zi de concediu aprobat nu se scrie; nici peste ore deja ocupate.
    if (aleZ.some((r) => r.concediu_id)) { sarite.push(z); motiv = motiv || "Ziua e concediu aprobat; se schimbă doar retrăgând cererea."; continue; }
    const calca = suprapusa(aleZ, d1, d2);
    if (calca) { sarite.push(z); motiv = motiv || `Se suprapune cu activitatea de la ${calca.de_la}–${calca.pana_la}. Schimbă orele sau activitatea aceea.`; continue; }
    if (!d1 && aleZ.some((r) => r.stare === stare && !r.de_la)) { sarite.push(z); motiv = motiv || "Ziua are deja trecut același lucru."; continue; }
    await db().prepare(
      `INSERT INTO pontaj (${col}, zi, stare, de_la, pana_la, nota, concediu_id, scris_de, scris_la) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(om.id, z, stare, d1, d2, descriere, text(user.nume), acumText());
    scrise.push(z);
  }
  if (!scrise.length) return { ok: false, eroare: motiv || "Nimic de scris." };
  return { ok: true, zile: scrise, sarite };
}

// Scoate o activitate. Omul pe ale lui, de azi încolo; șeful și adminul pe oricare.
async function scoate({ user, id, lista, azi }) {
  const r = await db().prepare("SELECT * FROM pontaj WHERE id = ?").get(Number(id)).catch(() => null);
  if (!r) return { ok: false, eroare: "Activitatea nu mai există." };
  const om = (lista || (await oameni())).find((o) => o.cheie === cheiaRandului(r));
  const sef = raspundeDe(user, om);
  if (!eEl(user, om) && !sef) return { ok: false, eroare: "Activitatea altui coleg o scoate doar șeful lui direct sau administratorul." };
  if (r.concediu_id) return { ok: false, eroare: "Ziua e concediu aprobat; se scoate retrăgând cererea de concediu." };
  if (r.zi < (azi || aziRo()) && !sef) return { ok: false, eroare: "Zilele trecute le mai schimbă doar șeful direct sau administratorul." };
  await db().prepare("DELETE FROM pontaj WHERE id = ?").run(r.id);
  return { ok: true, rand: r, om };
}

// Ce are omul de completat ACUM și dacă ERP-ul îi e închis.
//   ziUrmatoare = ziua lucrătoare care urmează (cea care se scrie azi);
//   ziCeruta    = ziua al cărei termen a trecut: azi, până la 18:00 într-o zi
//                 lucrătoare; altfel următoarea zi lucrătoare.
function zileCerute(moment) {
  const a = acumRo(moment);
  const lucr = eLucratoare(a.zi);
  const ziUrmatoare = urmatoareaLucratoare(a.zi);
  return { azi: a.zi, ora: a.ora, lucr, ziUrmatoare, ziCeruta: lucr && a.ora < ORA_BLOCARE ? a.zi : ziUrmatoare };
}
async function obligatia(user, moment, deCand) {
  const z = zileCerute(moment);
  const gol = Object.assign({ lipsa: false, blocat: false, avertizare: false, mod: "fara" }, z);
  if (!user) return gol;
  const u = await db().prepare("SELECT COALESCE(fara_pontaj, 0) AS fara_pontaj, activ FROM utilizatori WHERE id = ?").get(user.id).catch(() => null);
  const mod = u && nr(u.activ) ? MODURI[nr(u.fara_pontaj)] || "obligatoriu" : "fara";
  if (mod !== "obligatoriu") return Object.assign(gol, { mod });
  const are = async (zi) => Boolean(await db().prepare("SELECT 1 AS da FROM pontaj WHERE utilizator_id = ? AND zi = ? LIMIT 1").get(user.id, zi).catch(() => null));
  const areUrm = await are(z.ziUrmatoare);
  const areCeruta = z.ziCeruta === z.ziUrmatoare ? areUrm : await are(z.ziCeruta);
  return Object.assign(gol, { mod, lipsa: !areUrm, blocat: !areCeruta && z.ziCeruta >= (deCand || PRIMA_ZI_CERUTA), avertizare: !areUrm && z.lucr && z.ora >= ORA_AVERTIZARE && z.ora < ORA_BLOCARE });
}

// Poarta din server: e ERP-ul închis pentru omul ăsta? Răspunsul „nu" se ține
// minte cât e adevărat (până se schimbă ziua cerută), ca să nu coste nimic.
const _liber = new Map();
async function eBlocat(user, moment, deCand) {
  if (!user) return false;
  const z = zileCerute(moment);
  const m = _liber.get(Number(user.id));
  if (m && m.zi === z.ziCeruta && (m.mereu || Date.now() - m.la < 60000)) return false;
  const o = await obligatia(user, moment, deCand);
  if (o.blocat) return o;
  if (_liber.size > 2000) _liber.clear();
  _liber.set(Number(user.id), { zi: z.ziCeruta, la: Date.now(), mereu: o.mod === "obligatoriu" });
  return false;
}

// Reamintirea: semnul roșu toată ziua; notificare de la 13:00 și încă una la
// 17:00, cu termenul. Una singură din fiecare pe zi.
const _vazut = new Map();
async function aminteste(user, moment) {
  if (!user) return { lipsa: false };
  const acum = acumRo(moment);
  const cheieMem = user.id + "|" + acum.zi + "|" + acum.ora;
  const m = _vazut.get(cheieMem);
  if (m && Date.now() - m.la < 2 * 60 * 1000 && !moment) return m.r;
  const s = await obligatia(user, moment);
  const r = { lipsa: s.lipsa, zi: s.ziUrmatoare, blocat: s.blocat, avertizare: s.avertizare };
  if (s.lipsa && s.lucr && s.ora >= 13) {
    const tarziu = s.ora >= ORA_AVERTIZARE;
    await require("./anunturi").pune({
      utilizatorId: user.id,
      titlu: (tarziu ? `Până la ${ORA_BLOCARE}:00: completează pontajul pentru ` : "Completează pontajul pentru ") + ziLunga(s.ziUrmatoare),
      mesaj: tarziu
        ? `De la ora ${ORA_BLOCARE}:00, fără pontajul zilei următoare, ERP-ul rămâne închis până îl completezi.`
        : "Pontajul se scrie zilnic, pentru ziua următoare: unde ești, între ce ore și ce faci.",
      legatura: "/pontaj", etichetaLegatura: "Deschide pontajul", cheie: (tarziu ? "pontaj17-" : "pontaj-") + s.ziUrmatoare,
    }).catch(() => 0);
  }
  if (_vazut.size > 500) _vazut.clear();
  _vazut.set(cheieMem, { la: Date.now(), r });
  return r;
}
const uita = (userId) => {
  for (const k of _vazut.keys()) if (k.startsWith(userId + "|")) _vazut.delete(k);
  if (userId == null) _liber.clear(); else _liber.delete(Number(userId));
};

// ── Concediile (doar oamenii cu cont; celor fără cont le trece direct cine îi pontează) ──
async function cere({ user, om, tip, deLa, panaLa, motiv, inlocuitor, azi }) {
  if (!user) return { ok: false, eroare: "Nu ești autentificat." };
  if (!om || om.tip !== "u") return { ok: false, eroare: "Cererea de concediu e pentru oamenii cu cont. Celor fără cont concediul li se trece direct în pontaj." };
  const sef = raspundeDe(user, om);
  if (!eEl(user, om) && !sef) return { ok: false, eroare: "Cererea altui coleg o scrie doar șeful lui direct sau administratorul." };
  if (!TIPURI_CONCEDIU[tip]) return { ok: false, eroare: "Alege felul concediului." };
  if (!eZi(deLa) || !eZi(panaLa)) return { ok: false, eroare: "Scrie prima și ultima zi de concediu." };
  if (panaLa < deLa) return { ok: false, eroare: "Ultima zi e înaintea primei zile." };
  const astazi = azi || aziRo();
  // Medicalul se anunță și după ce a început; restul se cer dinainte.
  if (deLa < astazi && tip !== "medical" && !sef) return { ok: false, eroare: "Concediul se cere pentru zile care urmează. Pentru zile trecute scrie-i șefului direct." };
  const zile = zileLucratoare(deLa, panaLa);
  if (!zile.length) return { ok: false, eroare: "În intervalul ales nu e nicio zi lucrătoare." };
  if (zile.length > 60) return { ok: false, eroare: "Cel mult 60 de zile lucrătoare într-o cerere." };
  const suprapus = await db().prepare(
    "SELECT id, de_la, pana_la FROM concedii WHERE utilizator_id = ? AND stare IN ('ceruta', 'aprobata') AND de_la <= ? AND pana_la >= ? LIMIT 1"
  ).get(om.id, panaLa, deLa).catch(() => null);
  if (suprapus) return { ok: false, eroare: `Există deja o cerere pe ${ziRo(suprapus.de_la)} – ${ziRo(suprapus.pana_la)}. Retrage-o pe aceea sau alege alte zile.` };
  const r = await db().prepare(
    `INSERT INTO concedii (utilizator_id, tip, de_la, pana_la, zile, motiv, inlocuitor, stare, sef_id, creat_de, creat_la)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ceruta', ?, ?, ?) RETURNING id`
  ).get(om.id, tip, deLa, panaLa, zile.length, text(motiv).slice(0, 500) || null, text(inlocuitor).slice(0, 120) || null, om.sefId || null, text(user.nume), acumText());
  return { ok: true, id: Number(r.id), zile: zile.length, sefId: om.sefId || null };
}

// Șeful (sau administratorul) aprobă ori respinge. La aprobare zilele
// lucrătoare din interval devin concediu în pontaj (ce era scris pe ele iese).
async function raspunde({ user, id, aproba, raspuns, lista }) {
  const c = await db().prepare("SELECT * FROM concedii WHERE id = ?").get(Number(id)).catch(() => null);
  if (!c) return { ok: false, eroare: "Cererea nu mai există." };
  const om = (lista || (await oameni())).find((o) => o.cheie === "u" + c.utilizator_id);
  if (!raspundeDe(user, om)) return { ok: false, eroare: eEl(user, om) ? "Nu îți poți aproba singur cererea." : "Cererea o aprobă șeful direct al omului sau administratorul." };
  if (eEl(user, om) && !eAdmin(user)) return { ok: false, eroare: "Nu îți poți aproba singur cererea." };
  if (c.stare !== "ceruta") return { ok: false, eroare: "Cererea are deja un răspuns." };
  if (!aproba && !text(raspuns)) return { ok: false, eroare: "Scrie de ce o respingi, ca omul să știe." };
  const acum = acumText();
  const r = await db().prepare(
    "UPDATE concedii SET stare = ?, raspuns = ?, raspuns_de = ?, raspuns_la = ? WHERE id = ? AND stare = 'ceruta' RETURNING id"
  ).get(aproba ? "aprobata" : "respinsa", text(raspuns).slice(0, 300) || null, text(user.nume), acum, c.id);
  if (!r) return { ok: false, eroare: "Cererea are deja un răspuns." };
  if (aproba) {
    const stare = c.tip === "medical" ? "medical" : "concediu";
    for (const z of zileLucratoare(c.de_la, c.pana_la)) {
      await db().prepare("DELETE FROM pontaj WHERE utilizator_id = ? AND zi = ?").run(c.utilizator_id, z);
      await db().prepare(
        "INSERT INTO pontaj (utilizator_id, zi, stare, de_la, pana_la, nota, concediu_id, scris_de, scris_la) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?)"
      ).run(c.utilizator_id, z, stare, TIPURI_CONCEDIU[c.tip], c.id, text(user.nume), acum);
    }
  }
  return { ok: true, cerere: c, om, aprobata: Boolean(aproba) };
}

// Omul își retrage cererea: cât e fără răspuns, oricând; cea aprobată, doar
// dacă n-a început. Zilele ei ies din pontaj.
async function retrage({ user, id, lista, azi }) {
  const c = await db().prepare("SELECT * FROM concedii WHERE id = ?").get(Number(id)).catch(() => null);
  if (!c) return { ok: false, eroare: "Cererea nu mai există." };
  const om = (lista || (await oameni())).find((o) => o.cheie === "u" + c.utilizator_id);
  const sef = raspundeDe(user, om);
  if (!eEl(user, om) && !sef) return { ok: false, eroare: "Cererea o retrage cel care a făcut-o." };
  if (!["ceruta", "aprobata"].includes(c.stare)) return { ok: false, eroare: "Cererea nu mai e în lucru." };
  if (c.stare === "aprobata" && c.de_la <= (azi || aziRo()) && !sef) return { ok: false, eroare: "Concediul a început deja; vorbește cu șeful direct." };
  await db().prepare("UPDATE concedii SET stare = 'retrasa', raspuns_la = ?, raspuns_de = COALESCE(raspuns_de, ?) WHERE id = ?").run(acumText(), text(user.nume), c.id);
  await db().prepare("DELETE FROM pontaj WHERE concediu_id = ?").run(c.id);
  return { ok: true, cerere: c, om };
}

async function concedii({ deLa } = {}) {
  return db().prepare(
    `SELECT c.*, u.nume AS om FROM concedii c JOIN utilizatori u ON u.id = c.utilizator_id
      WHERE c.stare = 'ceruta' OR c.pana_la >= ? ORDER BY c.de_la, c.id`
  ).all(deLa || aziRo()).catch(() => []);
}

// Zilele de concediu de odihnă aprobate într-un an, pe om cu cont.
async function zileOdihna(an) {
  const r = await db().prepare(
    `SELECT p.utilizator_id, COUNT(DISTINCT p.zi) AS n FROM pontaj p JOIN concedii c ON c.id = p.concediu_id
      WHERE c.tip = 'odihna' AND p.zi >= ? AND p.zi <= ? GROUP BY p.utilizator_id`
  ).all(`${an}-01-01`, `${an}-12-31`).catch(() => []);
  const m = {};
  r.forEach((x) => (m[Number(x.utilizator_id)] = Number(x.n)));
  return m;
}

module.exports = {
  STARI, STARI_PROPRII, CU_ORE, TIPURI_CONCEDIU, NUME_ZI, MODURI, ORA_AVERTIZARE, ORA_BLOCARE,
  eZi, plus, luni, ziuaSapt, ziRo, ziLunga, acumRo, aziRo, pasteOrtodox, sarbatoare, eLucratoare, urmatoareaLucratoare, zileLucratoare, eOra, ore,
  utilizatori, sefi, oameni, acelasiNume, eAdmin, eEl, raspundeDe, cheiaRandului, peInterval, aleZilei, suprapusa,
  scrie, scoate, zileCerute, obligatia, eBlocat, aminteste, uita,
  cere, raspunde, retrage, concedii, zileOdihna,
};
