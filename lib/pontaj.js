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
//   • Cine e bifat „fără pontaj" (Vali, conturile comune) nu apare în tabel și
//     nu primește reamintiri.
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

async function utilizatori() {
  return db().prepare("SELECT id, nume, rol, activ, poza, sef_id, COALESCE(fara_pontaj, 0) AS fara_pontaj FROM utilizatori WHERE activ = 1 ORDER BY nume").all().catch(() => []);
}

// Cine e șeful direct al fiecăruia: { idOm: idȘef | null }. null = nu are șef
// cu cont, deci cererile lui ajung la administratori.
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
const eAdmin = (u) => Boolean(u && u.rol === "admin");
// Cine răspunde de omul ăsta: administratorul și șeful lui direct.
const raspundeDe = (user, omId, harta) => Boolean(user && (eAdmin(user) || (harta && Number(harta[Number(omId)]) === Number(user.id))));

// ── Pontajul ────────────────────────────────────────────────────────────────
async function peInterval(deLa, panaLa) {
  return db().prepare("SELECT * FROM pontaj WHERE zi >= ? AND zi <= ? ORDER BY zi").all(deLa, panaLa).catch(() => []);
}

// Scrie una sau mai multe zile pentru un om. Întoarce { ok, zile, eroare }.
async function scrie({ user, omId, zi, pana, stare, deLa, panaLa, nota, harta, azi }) {
  const om = Number(omId) || Number(user && user.id);
  const astazi = azi || aziRo();
  if (!user) return { ok: false, eroare: "Nu ești autentificat." };
  if (!eZi(zi)) return { ok: false, eroare: "Alege ziua." };
  const sef = raspundeDe(user, om, harta);
  if (om !== Number(user.id) && !sef) return { ok: false, eroare: "Pontajul altui coleg îl scrie doar șeful lui direct sau administratorul." };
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
  const sfarsit = eZi(pana) && pana > zi ? pana : zi;
  if (dinZi(sfarsit) - dinZi(zi) > 45 * 86400000) return { ok: false, eroare: "Cel mult 45 de zile dintr-o dată." };
  // O singură zi se scrie oricum (și sâmbăta, dacă se lucrează); un interval
  // sare peste weekend și peste sărbătorile legale.
  const zile = sfarsit === zi ? [zi] : zileLucratoare(zi, sfarsit);
  if (!zile.length) return { ok: false, eroare: "În intervalul ales nu e nicio zi lucrătoare." };
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const scrise = [], sarite = [];
  for (const z of zile) {
    // Peste o zi de concediu aprobat nu scrie omul singur.
    const vechi = await db().prepare("SELECT stare, concediu_id FROM pontaj WHERE utilizator_id = ? AND zi = ?").get(om, z).catch(() => null);
    if (vechi && vechi.concediu_id && !sef) { sarite.push(z); continue; }
    await db().prepare(
      `INSERT INTO pontaj (utilizator_id, zi, stare, de_la, pana_la, nota, concediu_id, scris_de, scris_la)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (utilizator_id, zi) DO UPDATE SET stare = EXCLUDED.stare, de_la = EXCLUDED.de_la, pana_la = EXCLUDED.pana_la,
         nota = EXCLUDED.nota, concediu_id = NULL, scris_de = EXCLUDED.scris_de, scris_la = EXCLUDED.scris_la`
    ).run(om, z, stare, d1, d2, text(nota).slice(0, 200) || null, text(user.nume), acum);
    scrise.push(z);
  }
  if (!scrise.length) return { ok: false, eroare: "Zilele alese sunt concediu aprobat; se schimbă doar retrăgând cererea." };
  return { ok: true, zile: scrise, sarite };
}

// Ziua pe care omul trebuie s-o aibă scrisă azi și dacă o are.
async function stareaLui(user, azi) {
  const astazi = azi || aziRo();
  const zi = urmatoareaLucratoare(astazi);
  if (!user) return { zi, lipsa: false, scutit: true };
  const u = await db().prepare("SELECT COALESCE(fara_pontaj, 0) AS fara_pontaj, activ FROM utilizatori WHERE id = ?").get(user.id).catch(() => null);
  if (!u || nr(u.fara_pontaj) || !nr(u.activ)) return { zi, lipsa: false, scutit: true };
  const are = await db().prepare("SELECT 1 AS da FROM pontaj WHERE utilizator_id = ? AND zi = ?").get(user.id, zi).catch(() => null);
  return { zi, lipsa: !are, scutit: false };
}

// Reamintirea: de la 13:00 (ora României), într-o zi lucrătoare, cui n-are
// scrisă ziua următoare i se pune o notificare — una singură pe zi.
const _vazut = new Map();
async function aminteste(user, moment) {
  if (!user) return { lipsa: false };
  const acum = acumRo(moment);
  const cheieMem = user.id + "|" + acum.zi;
  const m = _vazut.get(cheieMem);
  if (m && Date.now() - m.la < 4 * 60 * 1000 && !moment) return m.r;
  const s = await stareaLui(user, acum.zi);
  const r = { lipsa: s.lipsa, zi: s.zi };
  if (s.lipsa && eLucratoare(acum.zi) && acum.ora >= 13) {
    await require("./anunturi").pune({
      utilizatorId: user.id,
      titlu: "Completează pontajul pentru " + ziLunga(s.zi),
      mesaj: "Pontajul se scrie zilnic, pentru ziua următoare: unde ești și între ce ore. Durează câteva secunde.",
      legatura: "/pontaj", etichetaLegatura: "Deschide pontajul", cheie: "pontaj-" + s.zi,
    }).catch(() => 0);
  }
  if (_vazut.size > 500) _vazut.clear();
  _vazut.set(cheieMem, { la: Date.now(), r });
  return r;
}
const uitaReamintirea = (userId) => { for (const k of _vazut.keys()) if (k.startsWith(userId + "|")) _vazut.delete(k); };

// ── Concediile ──────────────────────────────────────────────────────────────
async function cere({ user, omId, tip, deLa, panaLa, motiv, inlocuitor, harta, azi }) {
  if (!user) return { ok: false, eroare: "Nu ești autentificat." };
  const om = Number(omId) || Number(user.id);
  const sef = raspundeDe(user, om, harta);
  if (om !== Number(user.id) && !sef) return { ok: false, eroare: "Cererea altui coleg o scrie doar șeful lui direct sau administratorul." };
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
  ).get(om, panaLa, deLa).catch(() => null);
  if (suprapus) return { ok: false, eroare: `Există deja o cerere pe ${ziRo(suprapus.de_la)} – ${ziRo(suprapus.pana_la)}. Retrage-o pe aceea sau alege alte zile.` };
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const r = await db().prepare(
    `INSERT INTO concedii (utilizator_id, tip, de_la, pana_la, zile, motiv, inlocuitor, stare, sef_id, creat_de, creat_la)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ceruta', ?, ?, ?) RETURNING id`
  ).get(om, tip, deLa, panaLa, zile.length, text(motiv).slice(0, 500) || null, text(inlocuitor).slice(0, 120) || null, (harta && harta[om]) || null, text(user.nume), acum);
  return { ok: true, id: Number(r.id), zile: zile.length, sefId: (harta && harta[om]) || null };
}

// Șeful (sau administratorul) aprobă ori respinge. La aprobare zilele
// lucrătoare din interval intră în pontaj.
async function raspunde({ user, id, aproba, raspuns, harta }) {
  const c = await db().prepare("SELECT * FROM concedii WHERE id = ?").get(Number(id)).catch(() => null);
  if (!c) return { ok: false, eroare: "Cererea nu mai există." };
  if (!raspundeDe(user, c.utilizator_id, harta)) return { ok: false, eroare: "Cererea o aprobă șeful direct al omului sau administratorul." };
  if (Number(c.utilizator_id) === Number(user.id) && !eAdmin(user)) return { ok: false, eroare: "Nu îți poți aproba singur cererea." };
  if (c.stare !== "ceruta") return { ok: false, eroare: "Cererea are deja un răspuns." };
  if (!aproba && !text(raspuns)) return { ok: false, eroare: "Scrie de ce o respingi, ca omul să știe." };
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const r = await db().prepare(
    "UPDATE concedii SET stare = ?, raspuns = ?, raspuns_de = ?, raspuns_la = ? WHERE id = ? AND stare = 'ceruta' RETURNING id"
  ).get(aproba ? "aprobata" : "respinsa", text(raspuns).slice(0, 300) || null, text(user.nume), acum, c.id);
  if (!r) return { ok: false, eroare: "Cererea are deja un răspuns." };
  if (aproba) {
    const stare = c.tip === "medical" ? "medical" : "concediu";
    for (const z of zileLucratoare(c.de_la, c.pana_la)) {
      await db().prepare(
        `INSERT INTO pontaj (utilizator_id, zi, stare, de_la, pana_la, nota, concediu_id, scris_de, scris_la)
         VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?)
         ON CONFLICT (utilizator_id, zi) DO UPDATE SET stare = EXCLUDED.stare, de_la = NULL, pana_la = NULL, nota = EXCLUDED.nota,
           concediu_id = EXCLUDED.concediu_id, scris_de = EXCLUDED.scris_de, scris_la = EXCLUDED.scris_la`
      ).run(c.utilizator_id, z, stare, TIPURI_CONCEDIU[c.tip], c.id, text(user.nume), acum);
    }
  }
  return { ok: true, cerere: c, aprobata: Boolean(aproba) };
}

// Omul își retrage cererea: cât e fără răspuns, oricând; cea aprobată, doar
// dacă n-a început. Zilele ei ies din pontaj.
async function retrage({ user, id, harta, azi }) {
  const c = await db().prepare("SELECT * FROM concedii WHERE id = ?").get(Number(id)).catch(() => null);
  if (!c) return { ok: false, eroare: "Cererea nu mai există." };
  const sef = raspundeDe(user, c.utilizator_id, harta);
  if (Number(c.utilizator_id) !== Number(user.id) && !sef) return { ok: false, eroare: "Cererea o retrage cel care a făcut-o." };
  if (!["ceruta", "aprobata"].includes(c.stare)) return { ok: false, eroare: "Cererea nu mai e în lucru." };
  if (c.stare === "aprobata" && c.de_la <= (azi || aziRo()) && !sef) return { ok: false, eroare: "Concediul a început deja; vorbește cu șeful direct." };
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  await db().prepare("UPDATE concedii SET stare = 'retrasa', raspuns_la = ?, raspuns_de = COALESCE(raspuns_de, ?) WHERE id = ?").run(acum, text(user.nume), c.id);
  await db().prepare("DELETE FROM pontaj WHERE concediu_id = ?").run(c.id);
  return { ok: true, cerere: c };
}

async function concedii({ deLa } = {}) {
  return db().prepare(
    `SELECT c.*, u.nume AS om FROM concedii c JOIN utilizatori u ON u.id = c.utilizator_id
      WHERE c.stare = 'ceruta' OR c.pana_la >= ? ORDER BY c.de_la, c.id`
  ).all(deLa || aziRo()).catch(() => []);
}

// Zilele de concediu de odihnă aprobate într-un an, pe om.
async function zileOdihna(an) {
  const r = await db().prepare(
    `SELECT p.utilizator_id, COUNT(*) AS n FROM pontaj p JOIN concedii c ON c.id = p.concediu_id
      WHERE c.tip = 'odihna' AND p.zi >= ? AND p.zi <= ? GROUP BY p.utilizator_id`
  ).all(`${an}-01-01`, `${an}-12-31`).catch(() => []);
  const m = {};
  r.forEach((x) => (m[Number(x.utilizator_id)] = Number(x.n)));
  return m;
}

module.exports = {
  STARI, STARI_PROPRII, CU_ORE, TIPURI_CONCEDIU, NUME_ZI,
  eZi, plus, luni, ziuaSapt, ziRo, ziLunga, acumRo, aziRo, pasteOrtodox, sarbatoare, eLucratoare, urmatoareaLucratoare, zileLucratoare, eOra, ore,
  utilizatori, sefi, eAdmin, raspundeDe, peInterval, scrie, stareaLui, aminteste, uitaReamintirea,
  cere, raspunde, retrage, concedii, zileOdihna,
};
