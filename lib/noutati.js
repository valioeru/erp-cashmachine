"use strict";
// Ce s-a adăugat în ERP, în ordine. Cel mai nou sus.
//
// CEREREA LUI VALI, 27.10.2026: „o pagină unde să scrii tot ce a mai fost
// adăugat nou în ERP, ultimele 30 de update-uri și/sau dezvoltări, mereu.”
//
// DE CE E UN FIȘIER, NU UN TABEL ÎN BAZĂ:
//
//   Rândurile de aici descriu CODUL. Dacă ar sta în bază, s-ar putea
//   dezlipi de el: o dezvoltare oprită înainte de deploy ar rămâne scrisă ca
//   făcută, iar una urcată în grabă n-ar apărea deloc. Așa, textul urcă odată
//   cu modificarea pe care o descrie — sau nu urcă niciuna.
//
//   Al doilea motiv: nimeni n-are de completat un formular. Pagina se
//   actualizează de la sine, din ce se urcă.
//
// CUM SE SCRIE UN RÂND:
//
//   [data, titlu, ce s-a schimbat de fapt, unde se vede în ERP]
//
//   Titlul spune lucrul, nu fișierul. „Codul produsului se scrie singur”, nu
//   „refactor lib/cod-produs”. Textul spune ce poate omul face acum și n-a
//   putut înainte — pagina asta o citește cineva care n-a scris codul.
//   Ultimul câmp e adresa din ERP, sau gol dacă n-are una.

const LISTA = [
  ["2026-12-15", "Note contabile: culori pe stare și trimitere doar din decembrie", "În lista de note starea are culoare: „de verificat” cu roșu deschis (nota n-are valoare sau are un cont de lămurit, 473, deci nu poate pleca), „propusă” gri ca până acum, „validată” cu albastru deschis și „scrisă în Conta” cu verde. La notele strânse pe produs apare și câte din ele sunt scrise. În SmartBill Conta se trimite numai din decembrie 2026 încolo: noiembrie nu mai apare la alegerea lunii și nu se scrie în el nici dacă se redeschide.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile: factura sosită după închiderea lunii stinge 408", "Când recepția își găsește factura furnizorului, nota ei trece direct de pe 408 pe furnizor (401) doar dacă luna recepției nu e închisă în SmartBill Conta. Dacă luna e închisă, nota recepției rămâne neatinsă, pe 408, iar factura face, la data ei, nota 408 = 401 (plus TVA-ul), fără să mai încarce o dată stocul. Lunile închise sunt cele citite din Conta.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile: recepția își găsește singură factura furnizorului", "Recepția de la furnizor își caută factura și când numărul scris pe ea e al avizului, nu al facturii: după furnizor și valoare. Se leagă dacă furnizorul are o singură factură cu aceeași valoare fără TVA (diferență de cel mult 1% sau 2 lei), cu data între 10 zile înainte și 45 de zile după recepție, nelegată de altă recepție. Nota trece atunci de pe 408 pe 401. Dacă se potrivesc mai multe facturi sau niciuna, recepția rămâne pe 408 și se leagă de mână, din notă. Recepțiile din producție nu au factură.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile: și facturile pleacă în Conta din ERP", "La „Trimite în SmartBill Conta” intră acum și notele din facturi: facturile emise și cele de la furnizori, cu TVA-ul lor. Fiecare factură pleacă cu nota ei, pe numărul facturii, nu strânsă cu altele. Până acum stăteau pe dinafară, pentru că ajungeau în Conta din SmartBill Facturare. De acum nu se mai urcă de acolo, ca să nu ajungă de două ori. Rămân pe loc tot doar notele fără valoare și cele cu cont „de lămurit” (473).",
   "/financiar/note-contabile"],
  ["2026-12-14", "Costul din rețete și marjele pleacă de la prețul de intrare din depozit", "Costul unei rețete se socotește acum doar din prețul cu care componentele au intrat de fapt în depozit: paleții cu preț scris la intrare, venit din recepție (comandă la furnizor, factură) sau costul real al lotului produs. Prețul scris de mână pe fișa produsului nu mai intră în rețete, iar prețurile estimate nu se folosesc. Dacă materia e pe stoc se ia media ponderată a paleților de pe stoc; altfel, prețul ultimei intrări. Componenta fără nicio intrare cu preț apare „fără cost”, iar rețeta e marcată incompletă. La marjă, ordinea e: costul din rețetă, apoi prețul de intrare al produsului (pentru marfa revândută), și abia apoi estimările (rata din contabilitate, prețul scris pe produs, rata firmei). Prețurile de intrare se țin la zi singure, odată cu rețetele.",
   "/productie/retete"],
  ["2026-12-14", "Raport nou: comenzi mici pe clienți, cu Excel", "La Rapoarte → Comerciale e „Comenzi mici pe clienți”: comenzile sub 500 și sub 1.000 de lei (fără TVA), lună de lună și pe fiecare client, pe tot anul ales. O comandă e o factură de vânzare, pentru că în ERP comenzile de client există abia din noiembrie 2026. Butonul „Descarcă Excel” dă fișierul cu cinci foi: pe clienți (cu numărul de comenzi mici din fiecare lună), pe luni, fiecare client pe luni, lista comenzilor sub 1.000 de lei și filtrul folosit.",
   "/rapoarte/comenzi-mici"],
  ["2026-12-14", "Raport nou: ce am produs, pe zile și pe produse", "La Rapoarte, în categoria nouă „Producție și profitabilitate”, e raportul „Ce am produs”. Arată marfa intrată în depozit din producție: pe fiecare produs (cantitate, cost pe unitate, total), pe fiecare zi și zi cu zi pe produse, cu totalul perioadei sus. Din oficiu e luna în curs; poți alege altă perioadă, o categorie (produse finite, semifabricate…) și poți căuta un produs după denumire sau cod. Cantitățile se adună doar pe aceeași unitate de măsură. Paleții fără preț apar ca „fără cost” și nu intră în valoare.",
   "/rapoarte/productie"],
  ["2026-12-14", "Note contabile: strânse pe produs", "La Financiar → Note contabile, notele se văd din oficiu strânse: o linie pe operațiune, produs și pereche de conturi, cu suma tuturor paleților din perioadă. „pe paleți (fiecare mișcare)” arată lista veche, de unde se modifică o notă anume. Așa pleacă și în SmartBill Conta: o singură notă pe produs pe lună, nu câte una pe palet sau pe zi.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile: „Trimite în SmartBill Conta” și luna în curs din oficiu", "La Financiar → Note contabile, sub filtru, e caseta „Trimite în SmartBill Conta”. Alegi luna (din noiembrie 2026 încoace) și vezi câte note pleacă și câte nu, cu motivul: nu se trimit notele fără valoare, cele nevalidate de un om și facturile, care ajung singure în Conta din SmartBill Facturare. Notele pleacă strânse: o singură notă pe zi, operațiune și pereche de conturi, cu suma tuturor paleților, nu câte una pe palet. „validează-le pe toate cele cu valoare” validează luna dintr-o apăsare. După prima trimitere butonul devine „Update în Conta” și trimite doar ce e nou sau s-a schimbat. Se scrie numai în luna aleasă și numai dacă e deschisă în Conta; bara arată cât la sută s-a scris, iar trimiterea se poate opri. Scrierea în Conta se face din browserul conectat acolo, pentru că API-ul public al Conta e doar de citire. Pagina de note pornește acum pe luna în curs.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Comanda livrată doar în parte: restul nelivrat se întoarce în stoc", "Când un palet a fost scos întreg pe o comandă, dar s-a livrat și facturat doar o parte, iar restul comenzii a fost anulat, marfa rămasă în depozit nu mai apărea nicăieri. Acum, pe pagina comenzii apare „Marfă scoasă din depozit pe comanda asta și nefacturată”, cu butonul „Întoarce în stoc ce n-a plecat”. Restul intră pe un palet nou (RT-…), cu același lot și preț, fără loc; depozitul îi dă loc din Intrare marfă → „Paleți cu etichetă, fără loc pe raft”. Ce s-a facturat rămâne plecat. La anulările de acum înainte, partea nefacturată revine singură.",
   "/comenzi"],
  ["2026-12-14", "Note contabile: reguli adăugate și șterse, export în Excel", "La Financiar → Note contabile → Regulile de conturi, fiecare regulă are acum „Șterge”: operațiunea nu mai face note pe felul acela de marfă (de exemplu „Producție în curs”, dacă nu folosiți 331), iar notele ei propuse dispar. Regulile șterse stau jos, cu „pune înapoi”. Cu „+ Regulă nouă” adaugi o pereche operațiune + fel de marfă care nu e în tabel, cu conturile ei. Notele se refac pe loc. Lângă „Descarcă CSV” e „Descarcă Excel”: notele filtrului, centralizatorul pe conturi și filtrul folosit, cu sumele ca numere.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile: produsele finite (345) și mărfurile (371) sunt separate", "Regulile de conturi au acum rânduri diferite pentru „produse finite” și „mărfuri”, la recepție, la materia dată în producție și la consumul intern. Ce vine din producția noastră e produs finit (345); ce vine de la un furnizor e marfă (371). La marfa fără recepție (inventarul de început) e produs finit dacă produsul are rețetă sau a fost pe o comandă de producție, altfel marfă. Semifabricatele (categoria „produse intermediare”) sunt pe 341. La recepția de la furnizor (cu factură sau cu factura nesosită) există doar mărfuri, materii prime și consumabile — nu produse finite. Notele propuse se refac singure după regulile noi; cele modificate de om rămân cum sunt.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Prețul de intrare se completează singur pe paleții fără preț", "Paleții rămași „fără preț” (mai ales cei din inventarul de început) primesc acum preț din ce știe ERP-ul, în ordinea asta: rândul de recepție din care vin, costul din rețetă pentru ce facem noi, ultimul preț de intrare al aceluiași produs, ultima recepție cu preț, ultima comandă la furnizor (valuta, la cursul comenzii), apoi prețul de pe fișa produsului. Se ia doar un preț pe aceeași unitate de măsură, iar un cost de peste trei ori prețul de vânzare (rețetă scrisă pe lot sau pe mie) nu se folosește. Prețurile puse așa sunt marcate „estimat”; ce a scris omul nu se atinge, iar costul real pe loturi le înlocuiește când apare. Se face singur, la câteva ore, și din butonul „Completează prețurile din ce știe ERP-ul” de la Depozit → Paleți în depozit → fără preț, unde vezi și ce a rămas de pus de mână și de ce. Prețurile ajung în valoarea stocului, în costul comenzilor și în notele contabile.",
   "/stocuri/ct-park/paleti"],
  ["2026-12-14", "Note contabile: căutare în capul de tabel", "Sub numele fiecărei coloane din tabelul notelor e o căsuță „caută…”: scrii un cont, un client, un număr de document sau o bucată din explicație și rămân doar rândurile care îl conțin. Merge pe mai multe coloane deodată și se adună cu bifele din ▾.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Depozit: paletul pregătit pentru ieșire se poate întoarce pe stoc", "În Depozit → Intrare marfă, la „Pregătite pentru ieșire”, fiecare palet are acum și „Întoarce pe stoc”: paletul rămâne cu eticheta și cantitatea lui, dar nu mai pleacă la client sau în fulfillment. Trece la „Paleți cu etichetă, fără loc pe raft”, de unde îi dai loc. „Renunță” rămâne pentru cazul în care vrei să desfaci paletul și să aloci din nou cantitatea.",
   "/stocuri/ct-park/intrare"],
  ["2026-12-14", "Producție: suplimentezi cantitatea cerută de materie primă", "Pe comanda de producție, la „Materia primă”, fiecare materie are câmpul „+ cât” și butonul „Suplimentează”. Cantitatea scrisă se adună la cea cerută (500 kg + 300 kg = 800 kg), iar depozitul vede restul de dat la „De dat în producție”. Merge și dacă adaugi din nou aceeași materie, cu o cantitate.",
   "/productie"],
  ["2026-12-14", "Note contabile: filtre pe capul de tabel", "La Financiar → Note contabile, tabelul notelor are filtre pe fiecare coloană, ca în Excel: dată, document, operațiune, explicație, debit, credit, sumă, firmă, stare. Deasupra vezi câte rânduri au rămas și totalul lor. Pagina arată acum până la 3.000 de note.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Factura legată schimbă nota contabilă", "La Financiar → Note contabile, când legi o notă de consum intern de o factură emisă, nota devine descărcare de gestiune la vânzare către clientul facturii (711 sau 607 în loc de consum). O recepție cu „factura nesosită” legată de factura furnizorului trece de pe 408 pe 401. Dacă desfaci legătura, nota se întoarce la propunerea ERP-ului.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Nota contabilă se poate lega de o factură", "Pe pagina de modificare a unei note contabile e un câmp nou, „Factura asociată”: alegi factura din listă (cele ale partenerului apar primele; restul le cauți după număr sau nume). O factură poate fi legată de mai multe note, iar din valoarea ei fără TVA se scade suma fiecărei note; se vede cât a rămas de asociat și apare un avertisment dacă notele o depășesc. În lista de note, factura legată apare sub document.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Note contabile și pe facturi, cu conturile din SmartBill Conta", "Financiar → Note contabile propune acum note și pentru facturile emise (cele făcute în ERP și cele aduse din SmartBill) și pentru facturile de la furnizori, cu TVA. Clientul și furnizorul iau analiticul din SmartBill Conta, după CUI; contul de venit vine după produs, iar cel de cheltuială după furnizor, din ce a folosit contabilitatea în ultimele luni (se citește singur, prin API). Ce nu se poate deduce stă pe 473 „în curs de clarificare”. Notele încep cu 1 noiembrie 2026. ERP-ul se leagă direct de SmartBill Conta și își alege singur firma, după CUI.",
   "/financiar/note-contabile"],
  ["2026-12-14", "Financiar: Note contabile și filtru pe firmă", "Submeniu nou, Financiar → Note contabile. ERP-ul propune note pe planul de conturi românesc pentru recepțiile de la furnizori (stoc = 401, sau 408 când factura nu e legată), materia dată în producție (consum și producție în curs), produsele finite intrate în depozit și consumul intern, la costul de pe paleți. Adminii și financiarul pot modifica și valida orice notă, pot scrie note de mână și pot schimba conturile din tabelul de reguli; nota modificată de om nu mai e recalculată. Filtru nou pe firmă (Cash Machine, Warehouse All sau cumulat) și perioadă, din oficiu anul curent — deocamdată pe Note contabile și pe Sumar.",
   "/financiar/note-contabile"],
  ["2026-12-14", "SmartBill Conta, direct prin API", "ERP-ul se leagă direct de SmartBill Conta, fără browser: Configurări → SmartBill Conta (API). Administratorul scrie o singură dată utilizatorul și parola de Conta (se țin cifrate), alege firma, apoi citește balanța de verificare pe orice perioadă și o salvează dintr-o apăsare în Balanțe istorice, de unde se hrănesc indicatorii financiari. API-ul SmartBill e doar de citire: din ERP nu se poate schimba nimic în contabilitate.",
   "/configurari/smartbill-conta"],
  ["2026-12-14", "Rețetele se țin doar în ERP, nu mai vin din SmartBill", "Legătura cu SmartBill pe rețete e ruptă: bonurile de producție aduse de sincronizare nu mai schimbă nicio rețetă și nu mai fac produse noi. Rețeta se scrie și se modifică doar aici, pe pagina ei sau din fișa produsului, cu istoric. Secțiunea „Producția din SmartBill” și legătura „lasă SmartBill s-o refacă” au dispărut de pe pagina rețetei. Ce a venit din SmartBill până acum a rămas în rețete și se vede în istoric.",
   "/productie/retete"],
  ["2026-12-14", "Pe comandă: ce lipsește e comandat la furnizor? Când vine?", "În tabelul de produse al comenzii e o coloană nouă, „Comandat la furnizor”. La produsele care lipsesc scrie dacă produsul sau materia lui primă (din rețetă ori aleasă pe comanda de producție) e deja pe o comandă deschisă la furnizor: cât a rămas de primit, de la cine, numărul comenzii și data la care e așteptat. Data trecută apare cu roșu, ciorna netrimisă e spusă ca atare, iar materia aflată deja pe raft apare „pe stoc”.",
   "/comenzi"],
  ["2026-12-14", "Depozit: materia pentru producție iese la o apăsare, pe FIFO", "La „De dat în producție”, ERP-ul scrie ce paleți recomandă (cei mai vechi, întregi, cât acoperă cantitatea cerută), iar butonul „Scoate acum” îi scoate dintr-o apăsare, legați de comanda de producție. Ce rămâne nefolosit se întoarce de la „Întoarce”, pe același lot și preț. „Alege alți paleți” duce la ieșirea de mână.",
   "/depozit/de-livrat"],
  ["2026-12-14", "Fișa de lot se completează singură", "La tipărire, fișa de lot ia din comandă ce e deja ales: lotul materiei prime și documentul cu care a intrat (ce a ieșit din depozit pe comandă sau, până atunci, cei mai vechi paleți — marcat FIFO), furnizorul materialului, destinatarul și ambalarea (bucăți pe cutie, număr de cutii). Coloana „Actual” rămâne de completat la post.",
   "/productie"],
  ["2026-12-12", "Datorie brută ÷ EBITDA în dosarul de credit", "Pe „Indicatori financiari — ochii băncii”, la „Indicatorii dosarului de credit”, e un rând nou: datorie brută ÷ EBITDA (anualizat) — toată datoria financiară (credite pe termen lung și scurt), fără să se scadă cash-ul, cu ținta ≤ 3,5. Stă lângă datoria netă ÷ EBITDA, care rămâne cum era. Rândul apare și în tabelele pe ani („la aceeași lună” și „la final de an”, cu estimarea), în comentariul scris al gradului de îndatorare și în dosarul de tipărit pentru bancă.",
   "/rapoarte/indicatori"],
  ["2026-12-10", "Facturarea ia cantitatea de pe aviz", "La „Facturează comanda”, cantitățile vin completate cu ce a plecat pe avize, și atunci când marfa a ieșit din depozit sub alt cod decât cel de pe comandă (cod vechi, produs scris de două ori, înlocuitor) — sub produs scrie „a ieșit ca: …”. Produsul care n-a plecat pe niciun aviz vine cu 0 și un avertisment; se poate scrie de mână dacă se facturează totuși.",
   "/comenzi"],
  ["2026-12-10", "Mesaje între colegi", "Sus în dreapta e butonul „Trimite mesaj”: alegi un coleg, mai mulți sau pe toți, scrii mesajul (cu emoticoane, dacă vrei) și el le apare în pop-up și rămâne în Notificările lor, cu numele tău și buton de răspuns.",
   "/notificari/mesaj"],
  ["2026-12-10", "Depozit: ce a cerut producția", "În Depozit → De livrat e o secțiune nouă, portocalie, „De dat în producție”: pe fiecare comandă de producție, materia și cantitatea cerută, cât s-a dat, cât mai e de dat și de pe ce paleți se ia. Tot acolo sunt cererile de materie primă ale producției. Ce nu se folosește dintr-un palet dat întreg se întoarce cu „Întoarce restul”. Livrările la clienți au acum dungă verde.",
   "/depozit/de-livrat"],
  ["2026-12-10", "Recepția se poate modifica, cu istoric", "Pe pagina recepției, jos, „Modifică recepția”: documentul furnizorului, data și observațiile, iar la recepția finalizată și prețul, lotul, explicația și cantitatea fiecărui rând, cu motiv scris. Prețul și lotul noi trec și pe paleții făcuți din rând. Fiecare schimbare apare în „Istoric modificări”: cine, ce, când și de ce.",
   "/depozit/receptie"],
  ["2026-12-10", "Deșeul primește preț și lot", "La închiderea unei etape „cu evenimente”, deșeul cere unitate și preț. Intră în depozit ca lot nou de materie primă, cu prețul scris, și apare la Intrare marfă ca să fie pus pe raft; de acolo se folosește ca orice materie. Valoarea lui se scade din costul lotului rezultat al comenzii de producție.",
   "/productie/etape"],
  ["2026-12-10", "Loturi și cost pe loturi (FIFO)", "Fiecare palet intrat are acum număr de lot (cel scris de om, altfel unul dat de ERP). La ieșirea cu destinația „Producție” se alege comanda de producție: rămâne scris ce lot și la ce preț a intrat în ea, iar pe pagina comenzii de producție apare costul pe unitate al lotului rezultat, care se scrie și pe paleții de produs finit. Pe comanda de client, administratorul și financiarul văd loturile livrate, costul lor real și marja reală.",
   "/productie"],
  ["2026-12-10", "Verificare cost de achiziție", "În Procurement e o pagină nouă care pune prețul din comanda către furnizor lângă prețul de la recepție, cel de pe paleți și cel de pe factura de achiziție. Diferențele de peste 1% apar cu roșu, cu suma plătită în plus sau în minus.",
   "/procurement/verificare-cost"],
  ["2026-12-10", "Bon de consum intern pe comandă", "Pe pagina comenzii, jos, e secțiunea „Bon de consum intern”: alegi produsele și cantitățile, scrii pentru ce e și cine îl cere, iar bonul iese cu număr, cod de bare al comenzii și cod de bare pe fiecare produs, de tipărit A4. Bonurile emise rămân pe comandă, de retipărit.",
   "/comenzi"],
  ["2026-12-09", "Marfă neconformă", "În meniul Depozit e pagina „Marfă neconformă”: marchezi un palet (cu explicație; poza e opțională) sau întorci din producție cantitatea găsită neconformă, pe un palet nou. Marfa neconformă nu intră în stocul din care se vinde sau se produce și nu poate ieși pe comandă ori în producție; iese doar ca retur, cu aviz către furnizor.",
   "/depozit/neconforma"],
  ["2026-12-09", "Retur: depozit sau fulfillment", "Pe recepția unui retur (de la client sau din fulfillment) alegi unde intră marfa bună: în depozit, de unde se așază pe raft din Intrare marfă, sau direct în stocul de fulfillment, fără palet.",
   "/depozit/receptie"],
  ["2026-12-09", "Schimbă codul mărfii", "În meniul Depozit e o pagină nouă: cauți produsul cu cod vechi, alegi produsul nou, bifezi paleții și marfa trece pe codul nou. Cantitatea, lotul, locul și prețul rămân; mutările se văd în lista de jos.",
   "/depozit/schimba-cod"],
  ["2026-12-09", "Ambalare și etichete de palet", "Pe pagina etapei din producție și în Depozit → De livrat („Ambalare și etichete paleți”) se scriu modul de ambalare, câte bucăți intră într-o cutie și câte cutii stau pe palet. ERP-ul calculează cutiile și paleții și tipărește câte o etichetă pentru fiecare palet, cu „Palet x din y”, pe formatul Zebra 100 × 150 mm. Orice palet se poate retipări.",
   "/depozit/de-livrat"],
  ["2026-12-09", "Comandă anulată: marfa se așază din Intrare marfă", "Când se anulează o comandă cu marfa scoasă, paleții întregi revin în stoc fără loc și apar în Depozit → Intrare marfă, la „Paleți cu etichetă, fără loc pe raft”, cu comanda din care s-au întors și locul pe care stătuseră. Omul din depozit alege raftul.",
   "/stocuri/ct-park/intrare"],
  ["2026-12-09", "Facturată parțial", "În lista de comenzi și pe pagina comenzii, o comandă cu factură validată doar pe o parte din marfă arată „facturată parțial” lângă stare (de exemplu „livrată parțial · facturată parțial”), până când se facturează și restul.",
   "/comenzi"],
  ["2026-12-09", "Comenzi de mostre", "Pe comandă e o bifă nouă, „Comandă de mostre”. O astfel de comandă nu se facturează și nu primește proformă. Marfa iese din depozit ca la orice comandă, cu aviz, iar ieșirea se scrie singură ca bon de consum („Mostre pentru clientul X”), în Depozit → Consum intern.",
   "/comenzi"],
  ["2026-12-09", "Depozit → De livrat: apar și comenzile aflate în producție",
   "În lista „De livrat” sunt acum și comenzile trimise spre producție a căror marfă nu a intrat încă în depozit. Stau în aceeași listă, pe albastru, marcate „PENTRU PRODUCȚIE”, cu produsele și data de livrare, dar fără butonul de scos marfa. Când marfa intră în depozit, comanda devine una obișnuită de scos. Sus e și numărul lor, lângă „De scos din depozit”.",
   "/depozit/de-livrat"],
  ["2026-12-09", "Comanda nouă nu se salvează fără datele complete ale clientului",
   "La salvarea unei comenzi noi, ERP-ul cere: adresa de livrare, persoana de contact și numărul de telefon (la „Livrare la”), plus CUI-ul și nr. din registrul comerțului (J) de pe fișa clientului. Dacă lipsește ceva, formularul spune ce anume și unde se completează. Adresa nu se cere când marfa o ridică clientul, J-ul nu se cere firmelor din afara României, iar comenzile pentru stoc sunt scutite.",
   "/comenzi/nou"],
  ["2026-12-09", "Comanda gata de livrare sau livrată parțial se poate anula: marfa revine în stoc",
   "Pe pagina comenzii, cine o poate anula are „Anulează comanda — marfa nelivrată revine în stoc”. Marfa scoasă din depozit pe comandă și neplecată se întoarce singură: paletul scos întreg revine pe locul lui (sau fără loc, dacă s-a ocupat), cantitatea scoasă parțial revine pe palet, iar avizele ei se anulează. La comanda livrată parțial se întoarce doar diferența: ce a plecat sau e facturat rămâne, iar comanda se închide ca livrată, cu restul anulat.",
   "/comenzi"],
  ["2026-12-09", "Comenzile pentru stoc: fără factură, marfa intră în depozit",
   "Comanda făcută ca să aducă marfă în depozit, nu pentru un client, se bifează „Comandă pentru stoc” pe formular; cea făcută pe numele firmei noastre e socotită așa și fără bifă. Pe ea alegi cum intră marfa: produs finit sau materie primă pentru rețete. Nu se facturează, nu primește proformă și nu apare la depozit la „De livrat”. Când marfa cerută pe ea a intrat toată în depozit, comanda se închide singură ca „intrată în stoc”.",
   "/comenzi"],
  ["2026-12-09", "Avizul are adresa de livrare și persoana de contact",
   "Pe aviz apar acum „Livrare la” și persoana de contact cu telefonul. La avizul făcut de mână le alegi în formular, după ce alegi clientul. La avizul scos din depozit se iau de pe comandă, fără nicio întrebare; dacă pe comandă nu sunt și clientul are mai multe adrese sau persoane, foaia avizului îți cere să alegi înainte de tipărire. Oricând le poți schimba din „Livrare la — schimbă”, în bara de sus a avizului.",
   "/avize"],
  ["2026-12-09", "Comision: scoți o factură din calcul, o pui parțial sau o treci încasată cu OP",
   "În „Comisionul meu”, lângă fiecare factură e „ajustează”. De acolo agentul facturii poate: s-o scoată din calculul comisionului; s-o lase doar parțial, bifând produsele care intră sau scriind o valoare; s-o treacă încasată la data de pe OP, urcând OP-ul clientului (poză sau PDF). OP-ul ajunge în Drive, iar factura apare încasată peste tot în ERP. Când încasarea vine și din SmartBill, nu se numără a doua oară.",
   "/crm/comision"],
  ["2026-12-08", "Factura parțială: ciorna greșită se reface, nu mai pleacă întreagă",
   "Dacă ciorna s-a făcut pe toată cantitatea și te întorci să scrii mai puțin, ERP-ul nu mai trece în tăcere peste ce ai scris: spune limpede că factura a rămas cea veche și îți dă butonul „Refă ciorna”, care o șterge și redeschide comanda. După ce faci ciorna vezi sus dacă e pe TOT sau PARȚIAL și cât rămâne. O ciornă ștearsă sau o factură anulată își redeschid comanda.",
   "/comenzi"],
  ["2026-12-08", "Biroul agentului: clienții mei pe luni, ce a cumpărat fiecare, două grafice noi",
   "În Vânzări → Biroul meu, imediat după restanțe și «Urmează la încasare», fiecare agent are două tabele noi, de la 1 ianuarie. «Clienții mei, lună cu lună»: cât a facturat fără TVA, câte facturi, câți clienți activi, câți recurenți (facturați și în luna dinainte), câți noi și câți pierduți, cu numele lor la un clic. «Ce a cumpărat fiecare client, pe luni»: clienții pe linii, lunile pe coloane, cu rulajul fiecărei luni; o căsuță goală înseamnă că luna aceea n-a cumpărat, iar cine a cumpărat luna dinainte și luna asta încă nu e însemnat cu roșu. Dedesubt sunt clienții alocați care n-au nicio factură anul ăsta. Clic pe un client arată ultimele lui 10 comenzi. Sub graficul cu încasările sunt două grafice noi pe 12 luni: cât a facturat și câți clienți activi a avut. «Clienți sugerați» a coborât mai jos în pagină. Sunt doar facturile agentului; administratorul vede biroul oricărui agent, alegându-l din lista de sus.",
   "/crm/birou#pe-luni"],
  ["2026-12-08", "Achiziții administrative: cerere și preaprobare",
   "Achizițiile administrative mărunte se cer înainte să fie făcute, la Achiziții → Cereri administrative: ce se cumpără (produs sau serviciu), furnizorul propus, suma fără TVA — fixă sau lunară —, luna și categoria de cheltuială din buget. Cererea ajunge la aprobatori prin notificare. Treapta 1 (Mirella) aprobă ce încape în ce a rămas din bugetul categoriei, adică bugetul de la 1 ianuarie până în luna cererii minus realizatul din contabilitate (balanțele din Conta). Dacă cererea trece peste, aprobarea ei o trimite la treapta 2 (Valentin Oeru sau Florentin Udrea). Cererile aprobate nu se scad din buget și nu blochează nicio achiziție: bugetul se completează singur din Conta. O categorie fără buget pe anul cererii nu are cu ce compara, deci se aprobă pe treapta 1. Cine a făcut cererea e anunțat când e aprobată sau respinsă (respingerea cere un motiv) și o poate retrage cât nu e hotărâtă. Cine aprobă se alege de administrator, în josul paginii.",
   "/achizitii-admin"],
  ["2026-12-08", "Organigramă și fișe de post",
   "La Financiar → Organigramă se construiește arborele firmei din angajații activi de la toate firmele (Cash Machine, Warehouse All) și din oameni care nu sunt pe stat. Administratorul bifează angajații și îi pune sub un șef, îi mută trăgând o cutie peste alta sau din «mută» și poate scrie funcția altfel decât pe stat. Fiecare poziție are fișa postului, pe secțiuni: scopul postului, responsabilități, sarcini, limite de decizie, cerințe, cum se măsoară, program și înlocuire; cui se subordonează și pe cine are în subordine se completează singure din arbore. Organigrama și fișele se pot tipări. Ceilalți care au acces la Angajați le văd, fără să le poată schimba.",
   "/angajati/organigrama"],
  ["2026-12-08", "Buget: pe luni (bugetat și realizat), cash flow și ipoteze",
   "Bugetul are trei pagini noi, în submeniul de sub an. «Pe luni: bugetat și realizat»: pentru luna aleasă și cumulat de la 1 ianuarie, pe fiecare categorie — bugetat, realizat, diferența în lei și în procente (verde = în favoarea firmei, roșu = împotrivă), plus tot anul lună cu lună. Realizatul se completează singur când se încarcă balanța lunii la Rapoarte → Balanțe istorice; o lună fără balanță rămâne necunoscută, nu zero. Sub tabel sunt mereu două liste scoase automat din cifre: «Ce merge bine» și «Ce trebuie făcut mai bine». «Cash flow»: încasări și plăți pe luni pornind de la buget, fără TVA, cu termenele de plată, ratele, investițiile și numerarul de pornire scrise de tine; dedesubt, numerarul și ratele realizate, citite din balanță. «Ipoteze»: nota despre cum a fost construit bugetul, sezonalitatea anului dinainte și care cheltuieli sunt variabile sau fixe.",
   "/buget"],
  ["2026-12-07", "Producție: «Trimite în producție» și etapele pe monitorul din hală",
   "Pe comanda de producție, după ce sunt alese fluxul, utilajul fiecărei etape și materia primă, apare butonul «Trimite în producție». Comanda trimisă se vede în Producție → Etape (monitor), cu etapele desenate colorat: albastru = așteaptă preluarea (albastru deschis = încă nu s-a ajuns la ea), galben = în lucru sau închisă parțial, verde = finalizată. Pagina e făcută pentru monitorul cu touch, pe contul producției: lucrătorii își ating numele (din Producție → Resurse), preiau etapa și, la sfârșit, o închid — «Normal», doar cu cantitatea, sau «Cu evenimente»: cantitate intrată, produs rezultat, deșeu și motivul deșeului. Etapa se poate închide și parțial, cu motiv: schimb de tură (o preia schimbul următor) sau lipsă materie primă, cu alegerea materiei care lipsește. Etapa următoare se poate prelua abia după ce se finalizează cea dinainte; o etapă opțională se poate sări. Se țin minte ora fiecărei preluări și închideri și ora la care s-a terminat comanda; se văd și pe pagina comenzii. La ultima etapă se scrie câte cutii au rezultat și se tipăresc etichetele lor dintr-o atingere; la retipărit se poate reveni oricând. Tot de acolo, «Scoate spre depozit»: se scanează eticheta fiecărei cutii scoase (o scanare = o cutie), iar cutiile scanate pleacă în depozit pe o recepție din producție.",
   "/productie/etape"],
  ["2026-12-07", "Clienți cheie vs. restul: pe agenți și clienți recurenți",
   "Raportul are două tabele noi: «Pe agenți» (sumele pe fiecare grup, cota din total, facturile și clienții activi ai fiecărui agent) și «Agenții, lună cu lună» (suma, cota din lună, clienții activi și facturile). Agentul e cel scris pe factură; dacă factura n-are, agentul clientului. Tabelul lunar are și coloanele Recurenți (facturați și în luna dinainte), Noi și Pierduți.",
   "/rapoarte/clienti-cheie#agenti"],
  ["2026-12-07", "Producție: întâi fluxul, apoi utilajul fiecărei etape, apoi alocarea", "Pe comanda de producție, deasupra lui „Pe ce se lucrează”, e secțiunea nouă „Fluxul de producție și utilajele”. Întâi se alege fluxul — ERP-ul îl propune pe cel al produsului sau pe cel ghicit după denumire, dar îl confirmă un om. Fluxul ales își arată etapele, iar la fiecare se alege utilajul: întâi apar utilajele scrise la etapa aceea în flux, apoi toate celelalte. De pe fiecare etapă, „Alocă etapa” deschide alocarea cu utilajul ei gata ales, iar etapa apare apoi „alocată”, cu ziua. Până nu e ales fluxul, comanda nu se poate aloca pe niciun utilaj. Schimbarea fluxului șterge utilajele alese pe etapele celui vechi. Fluxul și utilajele le aleg producția și administratorii.",
   "/productie"],
  ["2026-12-07", "Producție: mai multe materii prime pe aceeași comandă", "La „Materia primă”, pe comanda de producție, se pot pune acum mai multe materii, una câte una: fiecare cu stocul ei din CT-Park, cu cine a ales-o și, dacă vrei, cu o cantitate scrisă liber („70%”, „500 kg”). Fiecare se scoate cu „Scoate”; butonul nu mai înlocuiește materia dinainte, ci adaugă încă una. Aceeași materie nu intră de două ori. Fișa de lot le scrie pe toate, iar furnizorii propuși sunt cei de pe stocul oricăreia dintre ele.",
   "/productie"],
  ["2026-12-07", "Persoană de contact pentru livrare, pe fiecare adresă a clientului", "Pe fișa partenerului, fiecare adresă de livrare are acum persoana ei de contact și telefonul: cea obișnuită (se scriu în formularul partenerului, „Persoană de contact la livrare” și „Telefon la livrare”) și fiecare dintre celelalte (se scriu la adăugare sau direct în listă, cu „Salvează”). La comandă nouă, persoana de la adresa de livrare vine completată singură, iar când alegi altă adresă din listă își aduce omul și telefonul ei. Poți scrie peste, ca până acum. O adresă ținută minte de pe comandă își păstrează și omul scris acolo. Unde nu e trecut nimeni, rămâne persoana de contact a firmei.",
   "/parteneri"],
  ["2026-12-07", "Comenzile care așteaptă marfă arată când intră marfa", "În lista de Comenzi, la statusul „așteaptă marfă”, când ții mouse-ul pe el (sau apeși, pe telefon) apare o căsuță cu estimarea de intrare în stoc, pe fiecare produs care lipsește: data, de unde vine — producție sau furnizor — și dacă termenul e confirmat sau doar cerut. Sub status scrie pe scurt cea mai târzie dată. Datele sunt cele din cererile de aprovizionare, din comenzile de producție și din comenzile deschise la furnizori; unde nu e cerut nimic, scrie „nu e cerut încă nicăieri”, fără nicio dată inventată. Un termen trecut apare cu roșu, „depășit”.",
   "/comenzi"],
  ["2026-12-04", "Comision: plata lunii trecute pentru agentul care n-a făcut cerere", "Dacă un agent n-a cerut comisionul până la sfârșitul lunii, adminul vede pe pagina lui de comision (CRM → Comisionul meu → alegi agentul) cât are de primit pe luna trecută, socotit ca și cum l-ar fi cerut, și poate înregistra plata. Suma se scade din luna trecută și nu mai apare ca report.", "/crm/comision"],
  ["2026-12-04", "ERP-ul mai și glumește", "După ce faci ceva — validezi o factură, pui o comandă, emiți un aviz, scoți marfă din depozit, trimiți o ofertă — apare în colțul din dreapta-jos un bilețel cu o vorbă în glumă, pe numele tău — un mișto mic, la adresa ta, din peste 1000 alese la întâmplare. Dispare singur în câteva secunde sau când apeși pe el. La lucrurile mari apare mereu, la salvările mărunte doar din când în când. Dacă acțiunea a dat greș, nu glumește nimeni.", "/"],
  ["2026-12-04", "Comisionul meu: o vorbă în glumă", "Când îți deschizi „Comisionul meu” apare o vorbă în glumă, potrivită cu ce ai acolo, și alta după ce trimiți cererea de plată. O vede doar agentul, pe pagina lui. E de râs, nu de supărat.", "/crm/comision"],
  ["2026-12-04", "La facturare: total sau parțial, și alte comenzi ale clientului pe aceeași factură", "„Facturează” (din comandă sau din „Facturile mele”) nu mai face factura pe loc: întâi te întreabă. Vezi fiecare produs cu cât se poate factura acum (ce a ieșit din depozit și nu e facturat). Lași cantitățile cum sunt pentru factura totală; pentru parțial, le micșorezi sau scrii 0. Dedesubt apar celelalte comenzi ale aceluiași client care au marfă ieșită din depozit și nefacturată: le bifezi și intră pe ACEEAȘI factură. Se adună doar comenzile aceluiași agent. Iese o singură ciornă, care așteaptă validarea. Nu se poate factura mai mult decât a ieșit din depozit.", "/facturile-mele"],
  ["2026-12-04", "Livrare parțială cu aviz: se vede ce a plecat și ce a rămas de livrat", "Pe pagina comenzii care are avize apare „Livrat cu aviz”: pe fiecare produs cât s-a comandat, cât a plecat cu aviz, cât a rămas de livrat și cât e facturat. Dedesubt: totalul comenzii, cât din el s-a livrat și cât a rămas, plus avizele comenzii, fiecare cu ce a dus. Cât timp mai e ceva de livrat, comanda poartă „livrare parțială”. Ce a plecat se poate factura pe loc, cu „Facturează ce s-a livrat” — sau comanda se facturează o dată, la sfârșit. Avizul făcut de mână (fără ieșire din CT-Park) se vede ca livrat, dar nu se poate factura până nu e scoasă marfa din depozit.", "/comenzi"],
  ["2026-12-04", "Nicio factură pentru marfă nescoasă din depozit",
   "Regula din 2 decembrie avea două portițe, iar marfa facturată prin ele rămânea pe paleți în CT-Park. Le-am închis. Unu: comenzile de dinainte de 3 decembrie care erau deja gata de livrare, plecate sau livrate nu mai sunt scutite — și la ele factura se face și se validează doar după ce marfa e scoasă din CT-Park cu destinația „Comandă”, pe comanda ei. Ca să se poată scrie ieșirea, comanda livrată care încă nu e facturată toată apare acum în lista de comenzi de la Depozit CT-Park → Ieșire; după ce e facturată, dispare din listă. Doi: din Facturare → „Factură nouă” (factura fără comandă) nu se mai poate factura marfă care stă în depozit; se emit de acolo doar servicii, transport și linii libere. Dacă pui un produs din CT-Park, factura nu se emite și pagina spune care produs e; la fel, o ciornă fără comandă cu marfă de depozit nu se validează. Marfa se facturează din comanda clientului, după ieșire. Facturile aduse din SmartBill nu trec pe aici: pentru ele marfa se scoate de mână din CT-Park.",
   "/facturi"],
  ["2026-12-03", "Factura se trimite clientului pe email, direct din ERP", "Pe factura emisă e butonul „Trimite clientului pe email”. Alegi adresa — a firmei sau a oamenilor de contact, dacă are mai multe — ori scrii alta; subiectul și textul sunt deja scrise și le poți schimba. Emailul pleacă de pe adresa ta, cu PDF-ul fiscal din SmartBill atașat, și rămâne în Trimise la tine. Îl poate trimite agentul clientului sau cine facturează. Pe factură rămâne scris când, cui și de cine a fost trimisă, iar trimiterea apare în istoricul clientului.",
   "/facturile-mele"],
  ["2026-12-03", "Statusul comenzii urmează hotărârea „spre depozit / producție”", "Când administratorul hotărăște de unde se livrează o comandă, ea nu mai rămâne „nouă” în lista de Comenzi: trimisă spre producție apare „în producție”; trimisă spre depozit apare „în stoc depozit” dacă marfa e pe stoc sau „așteaptă marfă” dacă nu. Sub status scrie și hotărârea (spre depozit, spre producție, depozit + producție). Comenzile hotărâte deja au fost aduse la zi. O comandă ajunsă mai departe (gata de livrare, facturată, livrată) nu se dă înapoi.",
   "/comenzi"],
  ["2026-12-03", "Pop-up la factura nouă de validat", "Când un agent face o factură din comandă (ciornă), cei care validează facturile — rolul financiar și cine are bifa „Facturare” — primesc pe loc un pop-up „Factură nouă de validat”, cu clientul, comanda și legătura spre factură. Cel care a făcut factura nu primește nimic, iar administratorii nici ei: le văd în capul listei din Facturare.",
   "/facturi"],
  ["2026-12-03", "Ieșire pe comandă: doar paleții comenzii, cu luat parțial", "În Depozit → Ieșire marfă, când alegi comanda, lista se strânge la paleții care au produsele ei, cei mai vechi întâi. Pe fiecare e scris deja cât se ia — exact cât mai e de scos pe comandă — și se poate schimba. Ce nu se ia rămâne pe palet, în același loc; paletul iese din depozit doar dacă se golește. La final se face un singur aviz pentru tot ce a plecat. „Arată toți paleții” aduce lista întreagă, ca înainte.",
   "/stocuri/ct-park/iesire"],
  ["2026-12-03", "Depozit: lista „De livrat” și hotărârea administratorului", "Administratorul hotărăște pe fiecare comandă de unde se livrează: spre depozit, spre producție sau amândouă (ce e pe stoc din depozit, restul din producție). Hotărârea se pune de pe pagina comenzii sau din Depozit → De livrat → „De îndrumat”. La „spre producție” cererile către producție se fac singure, cu termenul comenzii. Depozitul are o listă nouă, simplă, „De livrat”: doar comenzile trimise la el, cu produsele de scos, paleții și locurile de pe care se iau, și butonul „Scoate marfa și fă avizul”. Pagina veche „Comenzi deschise” a rămas neschimbată.", "/depozit/de-livrat"],
  ["2026-12-02", "Restanțele: pe ce firmă e fiecare factură", "Scadențarul agentului adună restanțele de pe amândouă firmele, Cash Machine și Warehouse All. Acum se și vede: fiecare rând are firma care a emis factura, sus e un rând cu câte facturi au scadența trecută și cât însumează pe fiecare firmă, iar un clic pe firmă lasă în listă doar facturile ei. Emailul de reamintire pentru o factură Warehouse All e semnat Warehouse All, nu Cash Machine.", "/scadente"],
  ["2026-12-02", "Raport nou: mișcări de stoc pe produs",
   "În Rapoarte → Operațional a apărut „Mișcări de stoc pe produs”: pe fiecare produs din CT-Park, pentru perioada aleasă (implicit luna în curs), cât era la început, cât a intrat, cât a ieșit — din care pe comenzi, în producție, consum intern —, corecțiile și stocul de la sfârșit și de acum. La click pe produs sau pe stocul lui vezi toate mișcările, una sub alta, și defalcarea pe comenzi: pe fiecare comandă, clientul, cât a ieșit, când și avizul. Are filtru pe perioadă, căutare după produs și alegerea a ce se arată. Dacă la un produs suma mișcărilor nu dă stocul de pe paleți, raportul o spune.",
   "/rapoarte/miscari-stoc"],
  ["2026-12-02", "Gestiunile cu piese de barcă nu se mai văd în stocuri",
   "Din „Stocuri & inventar” și din raportul „Situația stocurilor” au ieșit gestiunile Osculati, SetSail - Musto și BrainBridge. Marfa lor nu s-a șters: se vede cu „Arată-le”, de sub filtre. Orice gestiune se ascunde sau se arată la loc din Depozite, cu alegerea „În paginile de stoc”.",
   "/stocuri"],
  ["2026-12-02", "Factura se face doar pentru marfa ieșită din depozit",
   "Regulă nouă: nu se poate factura nimic până nu iese marfa din depozit. Stocul scade când marfa e scoasă din CT-Park cu destinația „Comandă” (Depozit CT-Park → Ieșire sau cu scanerul), pe comanda ei; abia apoi se poate face factura, deci fiecare bucată facturată a ieșit o dată din stoc. Când marfa unei comenzi iese toată, comanda trece singură pe „gata de livrare” și agentul e anunțat; dacă iese doar o parte, produsele ieșite apar „gata de livrare” și se poate factura exact cât a ieșit („Facturează ce a ieșit până acum”). „Fă factura” și validarea facturii spun ce produse mai sunt de scos. Pe pagina comenzii e un tabel nou: comandat, ieșit din depozit, facturat, facturabil acum. Nu cer ieșire: produsele care nu stau în CT-Park (transport, servicii) și comenzile de dinainte de 03.12.2026 care erau deja gata de livrare, plecate sau livrate. La ieșirea pe comandă se pot alege doar comenzile care nu sunt închise (fără cele livrate, anulate sau ciorne).",
   "/comenzi"],
  ["2026-12-02", "Rezervarea stocului pe comandă: până la ce dată",
   "Butonul „Rezervă stocul” (în comanda deschisă din Depozit și în comanda din Vânzări) nu mai rezervă orb pentru 24 de ore: întrebi până la ce dată și rezervarea ține până la sfârșitul acelei zile. Pe fiecare produs scrie „rezervat … până la data…, de cine”, iar în „Stoc la zi” comanda apare rezervată până la dată. Cât ține rezervarea, marfa nu mai e liberă pentru alte comenzi. Se întoarce singură în stocul liber dacă eliberezi rezervarea, dacă trece data sau dacă se anulează comanda. Paleții din CT-Park nu se mișcă la rezervare: marfa rămâne pe raft până la livrare.",
   "/depozit"],
  ["2026-12-02", "Depozit: ce așteaptă marfa, direct pe prima pagină",
   "Când apeși „Depozit” în meniul de sus, pagina arată acum și lista „Așteaptă marfa” de la „De aprovizionat”: toate cererile care n-au intrat încă în stoc, cu căutarea și cu butoanele lor (intră în stoc, termenul furnizorului, anulează). Stă deasupra comenzilor deschise; două legături de sus sar la una sau la cealaltă. Pagina „De aprovizionat” rămâne cum era, cu comanda pentru stoc, cererile închise și materia primă.",
   "/depozit"],
  ["2026-12-02", "Comanda: livrată și facturată",
   "Livrarea și factura se văd acum separat pe comandă. Când financiarul validează factura, comanda devine singură facturată: dacă marfa era deja livrată, apare „livrată și facturată” (starea de final); dacă n-a plecat încă, „facturată” cu semnul „nelivrată”. O comandă livrată a cărei factură lipsește sau e încă ciornă nevalidată apare „livrată” cu semnul „nefacturată”. Factura nu se pierde pe drum: comanda facturată care se livrează ajunge la „livrată și facturată”. Dacă factura se anulează, comanda nu mai e facturată.",
   "/comenzi"],
  ["2026-12-02", "Notificări: pagina cu toate mesajele și bifa de pop-up-uri",
   "Sus, lângă „Scanează”, a apărut „Notificări”, cu numărul celor necitite. Pagina le arată pe toate, una sub alta, cu data și ora, cine a făcut schimbarea și legătura spre comandă sau factură; cele noi sunt însemnate, iar cele văzute rămân ca istoric. Tot acolo e bifa „Vreau și pop-up-uri”: dacă îți sar prea multe mesaje peste pagină, scoate-o — nu mai sare nimic, iar mesajele se adună în pagină. Bifa e a fiecăruia.",
   "/notificari"],
  ["2026-12-02", "Mesaje pop-up la schimbările de status și după aprobări",
   "Mesajul peste pagină, ca cel de la validarea facturii, apare acum la orice schimbare de status pe comandă — pusă de mână, pe un singur produs sau venită de la depozit, producție ori livrare — și ajunge la agentul comenzii (niciodată la cel care a apăsat butonul). Tot agentul află când producția îi aprobă sau îi respinge o modificare de comandă (cu motivul), când cererea lui de preț primește răspuns sau e refuzată și când factura sau proforma lui e anulată de altcineva. Cine a cerut marfă află când producția sau furnizorul confirmă termenul, când cererea e refuzată ori anulată, iar producția află când depozitul validează sau refuză materia primă cerută. Dacă s-au adunat mai multe, se închid toate cu „Am văzut toate”.",
   "/notificari"],
  ["2026-12-02", "Generatorul de cutii ține minte singur ce s-a generat",
   "Orice cutie generată rămâne în lista „Cutii generate” de sub generator, fără să mai apeși „Salvează”; aceeași cutie cerută din nou nu se dublează, doar urcă în capul listei. Denumirea e liberă: pornește de la descrierea scrisă sau de la cutie și o poate schimba oricine, direct în listă. Lista are căutare după denumire sau dimensiuni.",
   "/calculator/generator-cutii"],
  ["2026-12-02", "Agentul află pe loc că factura lui a fost validată",
   "Când financiarul validează o factură făcută de un agent, agentului îi apare în ERP un mesaj peste pagină: „Factura … pentru clientul … a fost validată de … și e gata”, cu buton spre factură, de unde o tipărește sau o descarcă. Mesajul apare pe orice pagină ar fi, în cel mult un minut, și revine până apasă „Am văzut” sau deschide factura. Îl primesc agentul facturii și cel care a făcut-o, dacă sunt oameni diferiți.",
   "/facturile-mele"],
  ["2026-12-02", "Generator de cutii de carton",
   "Pagină nouă, la Vânzări → „Generator cutii” (și în lista de calculatoare): alegi modelul — cutie americană cu clape, fără clape sus, cu clape suprapuse, autoformare tip e-commerce, tavă sau telescopică —, scrii dimensiunile interioare sau exterioare, tipul și grosimea cartonului, cu sau fără sigla Cash Machine, și primești dimensiunile plăcii necesare, desenul desfășuratei cu tăieturile și bigurile și prețul cartonului pe cutie. Poți și doar să scrii pe scurt ce vrea clientul („cutie autoformare 300x200x80 interior, carton E, cu brand”) și să apeși „Citește descrierea”. Desenul se descarcă în DXF și SVG, la scara 1:1, cu straturi separate pentru tăiere, big și tipar — pentru cutter plotter sau pentru matrițer — și are o fișă curată, fără prețuri, de tipărit sau salvat ca PDF pentru client. Cutiile se pot salva cu nume. Adaosurile sunt cele obișnuite în meserie: înainte de matriță, desenul se verifică pe o mostră.",
   "/calculator/generator-cutii"],
  ["2026-12-02", "Liste de prețuri la furnizori",
   "Pe fișa unui partener care e furnizor a apărut „Liste de prețuri”: urci Excelul sau CSV-ul primit de la el (trebuie să aibă cel puțin coloanele Denumire și Preț) sau adaugi rândurile de mână. Fișierul original rămâne atașat. Rândurile de carton ondulat sunt recunoscute după denumire și li se calculează prețul pe m², când prețul e pe m², pe 1000 m² sau pe placă de format cunoscut; un preț pe kilogram rămâne „necalculat”. Generatorul de cutii ia prețul cartonului din cea mai nouă listă a fiecărui furnizor — singur pe cel mai ieftin de același tip, sau pe rândul ales de tine.",
   "/parteneri"],
  ["2026-12-02", "Sigla Cash Machine, aceeași peste tot",
   "Pătratul negru cu „CM”, cel de pe etichetele de produs, e acum sigla întregului ERP: stă în capul fiecărei pagini, pe pagina de autentificare și ca pictogramă a aplicației pe telefon și în fila browserului (în locul pătratului albastru). E desenată ca un contur, fără font, deci arată la fel pe orice calculator și la orice tipărire. Pentru alte documente, sigla se poate descărca vectorial, în negru, alb și albastru, cu sau fără numele „Cash Machine”: /sigla/cash-machine-logo-negru.svg, /sigla/cash-machine-semn-alb.svg și celelalte cu aceleași nume. Pe telefon, pictograma de pe ecranul principal se schimbă după ce aplicația e redeschisă; la unele telefoane trebuie scoasă și pusă din nou pe ecran.",
   "/"],
  ["2026-12-01", "Buget: anualizarea lui 2026 era de zece ori prea mare",
   "Butonul „Pornește de la 2026 anualizat” punea în bugetul pe 2027 cifre de vreo douăsprezece ori mai mari (venituri de 315 milioane). Balanța de referință a lui 2026 e cea de octombrie, trasă din Conta pe o singură lună, dar cifrele din ea sunt cumulate de la 1 ianuarie; anualizarea citea perioada din antet (o lună) și înmulțea zece luni cu 11,78 în loc de 1,2. Acum numără lunile de la 1 ianuarie până la data balanței. Pagina spune câte luni acoperă cifrele, avertizează când sunt mai puțin de patru, iar întrebarea de confirmare a butonului arată veniturile și cheltuielile anualizate înainte să le scrie. Tot acum: „Variația stocurilor” (conturile 71x) intră net, nu la rulajul brut, iar reducerile primite (609) scad cheltuielile — așa că veniturile minus cheltuielile de pe pagină dau rezultatul din contul 121; sub tabele scrie rulajul brut, netul și rezultatul din 121.",
   "/buget"],
  ["2026-11-27", "Rețete: rețetă nouă, modificare pe loc, istoric și rețetă la produsul nou",
   "În Producție → Rețete e butonul „+ Rețetă nouă”: alegi produsul și, dacă seamănă cu altul, pornești de la rețeta aceluia. Pe pagina rețetei, cantitatea fiecărei componente se schimbă direct în tabel, iar orice rețetă se poate lua de la alt produs („Ia rețeta de la alt produs”). Jos e „Istoricul rețetei”: fiecare componentă adăugată, modificată sau scoasă, cu ce era, ce a rămas, cine, când și de unde a venit (om, SmartBill, fișier, copiere). La Produs nou poți alege „Rețeta: ia-o de la produsul…”. O rețetă schimbată de mână nu mai e rescrisă de importul din SmartBill — pagina o spune și are legătura prin care îi dai voie din nou.",
   "/productie/retete"],
  ["2026-11-27", "Statusul se poate schimba și pe un singur produs din comandă",
   "La comenzile cu mai multe produse, tabelul de produse de pe pagina comenzii are acum o coloană „Status” și câte o bifă pe fiecare produs. Bifezi unul sau mai multe, alegi starea (livrată, în livrare, gata de livrare…) și apeși „Schimbă statusul la produsele bifate”. Comanda își păstrează statusul ei până când toate produsele ajung la aceeași stare; atunci trece și ea singură. În lista de comenzi, sub status, scrie câte produse au altă stare (de pildă „1 din 3 produse: livrată”). Fiecare schimbare intră în istoricul comenzii. E doar un marcaj: nu mișcă stoc și nu emite factură — pentru asta rămân livrarea și facturarea parțială.",
   "/comenzi"],
  ["2026-11-27", "Cantitatea din producție se schimbă odată cu comanda",
   "Când cantitatea de pe o comandă se modifică — direct, sau după ce producția aprobă modificarea — se schimbă acum și cantitatea din cererea către producție și din comanda de producție făcută din ea, împreună cu valoarea estimată. Până acum producția aproba „1.000 → 1.500” și vedea în continuare 1.000. Dacă cererea fusese doar pe ce lipsea din stoc, se schimbă cu diferența. Alocarea pe utilaj ia cantitatea nouă doar când e una singură; cele împărțite pe mai multe zile rămân de împărțit de producție. Producția deja finalizată nu se atinge. Tot ce s-a schimbat (sau nu) se scrie în istoricul comenzii, la „Producție”.",
   "/productie"],
  ["2026-11-26", "Comenzi Sameday: produsele se leagă doar de coduri noi",
   "În raportul „Comenzi consumabile la zi”, la „Legăturile la nomenclator”, se propun și se pot alege doar produse cu cod nou (făcute din configurator sau trecute „E bun așa”). Un produs cu cod vechi nu mai poate fi legat. Legăturile făcute înainte spre un cod vechi rămân, ca să nu se oprească comanda zilei, dar sunt marcate cu roșu „cod vechi — de mutat pe codul nou” și anunțate deasupra formularului; le muți alegând produsul cu cod nou și apăsând „Leagă”.",
   "/rapoarte/comenzi-la-zi"],
  ["2026-11-26", "Unificare clienți: același partener scris de două ori",
   "În Configurări e pagina nouă „Unificare clienți”. Arată perechile de parteneri care par același — același CUI, același nume (fără SRL/SA), același email sau telefon, nume scrise aproape la fel — și spune de ce. Nimic nu se unifică singur: la fiecare pereche apeși „Vezi și unifică”, vezi ce se mută și pe care îl păstrăm (poți alege invers), apoi confirmi; sau „Nu e același client” și perechea nu mai apare. La unificare, comenzile, facturile, ofertele, contactele și adresele trec pe partenerul păstrat, care primește doar datele ce-i lipseau; celălalt dispare din liste. Fiecare unificare se poate desface din „Unificări făcute”.",
   "/configurari/unificare-clienti"],
  ["2026-11-26", "Un client poate avea mai multe adrese de livrare",
   "Pe fișa clientului, la „Adrese de livrare”, adaugi oricâte adrese, fiecare cu un nume scurt (de pildă „Depozit Cluj”). La comandă nouă, după ce alegi clientul, apare lista „Alege adresa de livrare” cu toate adresele lui; alegi una, sau „altă adresă” și o scrii. Dacă scrii o adresă nouă, poți bifa „ține minte adresa asta la client” și o găsești în listă la comenzile următoare. Pe comandă rămâne adresa aleasă atunci, chiar dacă fișa clientului se schimbă mai târziu.",
   "/parteneri"],
  ["2026-11-26", "La alegerea produsului apar întâi codurile noi",
   "Lista de produse de la comanda nouă se deschidea cu produse marcate „COD VECHI — nu selecta” în cap, pentru că era doar alfabetică. Acum apar întâi codurile noi (cele făcute din configurator sau trecute „E bun așa”), apoi restul produselor care se aleg normal, iar cele cu „COD VECHI — nu selecta” stau la coada listei. La fel și la ofertă, comandă la furnizor, producție, recepție, factură, mișcare de stoc și etichete. Căutarea după cod sau denumire merge ca înainte.",
   "/comenzi/nou"],
  ["2026-11-26", "Prețul pe bucată se arată întreg, nu rotunjit la doi bani",
   "Pe pagina facturii, prețul unitar era scris cu două zecimale, deși ERP-ul îl ține cu patru: 0,079 lei apărea „0,08 lei”, iar lângă 30.000 de bucăți și 2.370,00 lei socoteala nu mai ieșea. Suma, TVA-ul și ce a plecat în SmartBill erau corecte; doar afișarea prețului era rotunjită. Acum prețul și costul pe unitate se arată cu toate zecimalele lor (până la patru) pe factură, în ofertă, în cererile de preț, în fișa produsului, în mișcările de stoc, în rețete, în Comenzi Sameday, în verificările de date, în prețurile concurenței, în calculator, în emailul de comandă nouă și în istoricul comenzii. Sumele rămân la două zecimale.",
   "/facturi"],
  ["2026-11-24", "De aprovizionat: ce așteaptă marfa stă sus și nu mai iese din pagină",
   "Pagina „De aprovizionat” arăta ultimele 300 de cereri, deschise și închise amestecate, așa că o cerere mai veche care încă aștepta marfa se pierdea printre cele închise, iar după a 300-a ieșea de tot din pagină. Acum sus e lista „Așteaptă marfa”, cu toate cererile care n-au intrat în stoc, cele cu termenul cel mai apropiat întâi, și cu o căutare după produs, client, comandă sau furnizor. Cererile închise (intrate în stoc, refuzate, anulate) stau dedesubt, strânse. O cerere refuzată rămâne sus cât comanda ei încă n-are marfa. Comanda însăși se găsește, ca și până acum, în „Toate comenzile” (status „așteaptă marfă”, imediat sub cele noi) și în „De verificat pe stoc”.",
   "/depozit/aprovizionare"],
  ["2026-11-23", "Comanda: „Livrare la” — adresa de livrare, persoana de contact, telefonul și emailul",
   "La comanda nouă, după ce alegi clientul, blocul „Livrare la” se completează singur cu adresa lui de livrare (sau adresa firmei, dacă e aceeași), persoana de contact, telefonul și emailul. Dacă partenerul are și altă adresă sau mai multe persoane de contact pe fișă, apar ca butoane sub câmpuri și le alegi dintr-un click; persoana aleasă își aduce telefonul și emailul. Poți și scrie peste, pentru o livrare în alt loc. Pe comandă rămâne ce era la plasare: fișa schimbată mai târziu nu mută comenzile făcute. Se vede pe pagina comenzii, se poate schimba din „Modifică comanda”, iar schimbarea intră în istoric.",
   "/comenzi"],
  ["2026-11-23", "Partenerul are și adresă de livrare",
   "La adăugarea unui partener — din formularul de partener și din „Client nou”, scris direct din comandă — se cere și adresa de livrare. Bifa „aceeași cu adresa partenerului” e pusă din start; debifată, apare câmpul în care se scrie adresa la care se duce marfa, iar fără ea partenerul nu se salvează. Adresa de livrare se vede pe fișa partenerului și se poate schimba din „Editează datele”. La partenerii de dinainte e socotită aceeași cu adresa firmei, până o schimbă cineva.",
   "/parteneri"],
  ["2026-11-18", "Proformele și avizele continuă după numerele din SmartBill",
   "Cât timp proformele și avizele se mai emit și din SmartBill, și din ERP, pe aceeași serie, sincronizarea de 30 de minute citește din SmartBill numărul curent al seriilor, iar ERP-ul sare peste ce s-a emis acolo: contorul lui urcă singur, niciodată nu coboară. Paginile „Proforme” și „Avize” arată unde e SmartBill și când a fost citit. Invers nu se poate: SmartBill nu află ce numere a dat ERP-ul. Când ERP-ul e înaintea SmartBill-ului, pagina spune câte documente făcute în SmartBill vor primi numere deja folosite și la ce număr trebuie urcată seria în SmartBill. Facturile nu sunt atinse: numărul lor îl dă SmartBill la trimitere.",
   "/proforme"],
  ["2026-11-18", "Comanda către furnizor: codul produsului, în coloana lui",
   "Pe pagina comenzii către furnizor, tabelul de poziții și cel de recepție au coloana „Cod”, cu codul produsului (cel scris pe produs sau, la produsele din configurator, cel generat). Codul apare și pe PDF. O poziție scrisă de mână, fără produs ales din nomenclator, n-are de unde lua un cod: o spune pe rând și are legătura „alege produsul”, care duce la „Modifică comanda”.",
   "/procurement/comenzi"],
  ["2026-11-18", "Avizele de însoțire, făcute și de agenți",
   "Agentul de vânzări poate face avize de însoțire pentru clienții lui: din meniul Comenzi → Avize, sau direct din comandă, cu butonul „Fă aviz de însoțire”, care deschide avizul gata completat cu clientul, numărul comenzii și produsele. Vede avizele făcute de el și pe ale clienților lui. Numerotarea rămâne una singură pentru toată lumea; contorul și anularea rămân la administrator. Cine are bifa „Avize” lucrează ca până acum, pe toți clienții.",
   "/avize"],
  ["2026-11-18", "Facturile mele: agentul face factura, financiarul o validează",
   "Meniu nou în Comenzi: „Facturile mele”. Agentul vede comenzile lui gata de facturat și face factura dintr-un click; iese o ciornă, care așteaptă validarea. Financiarul găsește ciornele în capul listei din Facturare („așteaptă validarea”), le deschide și le validează — abia atunci factura capătă număr, scade stocul și pleacă în SmartBill. După validare, agentul vede factura emisă, cu numărul din SmartBill, și o poate tipări, salva ca PDF sau îi poate descărca PDF-ul făcut de SmartBill. Fiecare agent vede doar facturile lui și ale clienților lui.",
   "/facturile-mele"],
  ["2026-11-18", "Proforma, emisă de agent direct din comandă",
   "Meniu nou în Comenzi: „Emite proformă” și „Proforme”. Agentul emite proforma pentru comenzile lui și ale clienților lui, dintr-un click, din lista „Emite proformă” sau din pagina comenzii. Proforma ia din comandă tot: clientul cu CUI, Reg. Com., adresă și persoană de contact, produsele, cantitățile, prețurile, TVA-ul, moneda și cursul, termenul de plată, livrarea și mențiunea de unitate protejată. Numerele merg într-un singur șir, indiferent cine emite. Foaia se tipărește sau se salvează ca PDF. O proformă greșită se anulează (numărul rămâne folosit) și se emite alta; aceeași comandă, neschimbată, nu primește două numere. Administratorul, financiarul și cine are bifa „Facturare” văd și emit pentru toți.",
   "/proforme"],
  ["2026-11-18", "Partenerul nou se scrie întreg",
   "Un partener nou nu se mai poate salva fără: nume, CUI, localitate, adresă, telefon, email, persoană de contact și termen de plată (0 = plată la factură). Regula e aceeași în formularul de partener și la „Client nou” din comandă, care a primit câmpurile de localitate și termen de plată. Formularul spune tot ce lipsește, o dată. Partenerii de dinainte se pot modifica în continuare fără să li se ceară ce le lipsește.",
   "/parteneri"],
  ["2026-11-18", "Comanda: cum se face livrarea",
   "La comanda nouă se alege cum se face livrarea: o livrează agentul de vânzări, o ridică clientul, o trimitem noi cu transport intern sau o trimitem noi cu transportator terț. Fără alegere, comanda nu se plasează. Se poate schimba la modificarea comenzii (apare în istoric) și se vede pe pagina comenzii și în lista depozitului, sub client. La comenzile de dinainte scrie „nespecificat” până le modifică cineva.",
   "/comenzi"],
  ["2026-11-18", "Lista de comenzi: marja fiecărei comenzi, cu vorba ei",
   "Lista de comenzi are coloana „Marjă”: procentul și ce e de făcut. Sub 5%: „Atenție: renegociază urgent marja”. Sub 10%: „Renegociază marja — prioritar”. Sub 20%: „Marjă minimă — încearcă peste 20%”. De la 20%: „Ține sub observație”. De la 25%: „Marjă OK”. De la 30%: „Marjă bună”. De la 35%: „Marjă foarte bună”. De la 40%: „Marjă spectaculoasă — you are the best!”. Marja e (vânzare − cost) ÷ vânzare, în lei, fără TVA, cu costul de pe produs: rețeta, apoi costul de producție, apoi prețul de achiziție. Unde produsele n-au cost, sau linia e vândută în altă unitate decât produsul, marja apare „necunoscută”, cu motivul la trecerea cu mouse-ul: completați costul în fișa produsului și apare.",
   "/comenzi"],
  ["2026-11-18", "Unificare coduri: pașii în ordine și cantitatea numărată",
   "Pașii unificării merg acum pe rând, iar butoanele se aprind unul după altul: 1. „Fă codul nou…” (dacă produsul cu cod bun nu există), 2. asocierea — un om confirmă că e aceeași marfă, și la propunerile făcute de pagină („E același produs — asociază”), 3. „Unifică…”, care rămâne stins până la pasul 2. Serverul refuză și el unificarea unei perechi neasociate. Unificarea în bloc a celor scrise de două ori rămâne cu bifă. La „Unifică…”, pagina arată marfa celor două produse palet cu palet, cu cantitatea din sistem propusă într-un câmp: dacă la numărare a ieșit altceva, schimbi cantitatea pe paletul respectiv, totalul se reface, iar la unificare paletul se corectează, cu urmă în istoricul lui.",
   "/configurari/unificare-coduri"],
  ["2026-11-18", "Comenzi: ordinea pe stadii în listă și raportul „Comenzi pe status” cu sume, agenți și perioadă",
   "Lista de comenzi arată implicit întâi comenzile noi, apoi cele care așteaptă marfă, în producție, în stoc depozit, facturate, livrate și, la urmă, anulate; în fiecare stadiu, cele mai noi sus. Raportul „Comenzi pe status” (Rapoarte) are acum perioada la alegere (luna curentă dacă nu alegi nimic), iar pe fiecare stadiu numărul de comenzi, valoarea în lei fără TVA și partea din total, cu totalul dedesubt. Tabelul „Pe agent” arată de la ce agent vin comenzile: câte, ce valoare și cum se împart pe stadii. Comanda în euro sau dolari intră la cursul ei; cea fără curs se numără, dar nu se adună, iar pagina o spune.",
   "/rapoarte/comenzi"],
  ["2026-11-18", "Unificare coduri: „Fă codul nou…” propune codul din denumirea produsului vechi",
   "Pe fiecare produs vechi cu stoc din Configurări → Unificare coduri e butonul „Fă codul nou…”. Deschide configuratorul cu familia ghicită și cu caracteristicile citite din denumirea produsului vechi (măsurile, grosimea, culoarea, manual sau automat), deci cu codul propus după convenția nouă. Se completează doar ce se citește limpede: ce a rămas gol alegi tu, iar ce s-a completat merită privit. După „Adaugă produsul”, cel vechi e legat de cel nou și ajungi la „Unifică”, unde vezi ce se mută. Dacă produsul cu codul acela există deja, nu se face a doua oară: cel vechi se leagă de el. Ordinea rămâne: întâi codul nou, apoi asocierea, la urmă unificarea.",
   "/configurari/unificare-coduri"],
  ["2026-11-17", "Facturile scrise de mână și prețurile produsului: și în euro sau dolari",
   "Factura scrisă de mână (de vânzare sau de la furnizor) are alegerea „Prețurile liniilor sunt scrise în”: lei, EUR sau USD, cu cursul alături (gol = BNR-ul zilei). Factura se ține în lei, ca până acum: prețul scris în valută se trece în lei la cursul ales, cu patru zecimale, iar cursul rămâne scris în observații. Fără curs și fără BNR, factura nu se scrie și formularul spune de ce. În fișa produsului e rândul nou „Ai prețul în euro sau dolari?”: scrii suma, alegi moneda și câmpul (achiziție, cost de producție, preț minim, preț de vânzare), iar prețul în lei se pune singur, la BNR-ul zilei sau la cursul scris. „Din ce s-au făcut prețurile” ține minte suma, moneda și cursul. Prețurile produsului rămân în lei și nu se schimbă singure când se mișcă cursul.",
   "/produse"],
  ["2026-11-17", "Bifa de unitate protejată (UPA) pe comandă: seria și mențiunea facturii",
   "Comanda are o bifă nouă, „Factura va fi pe unitate protejată (UPA)”. Bifată, factura făcută din comandă pleacă în SmartBill pe seria UPA (CSHMUPA), cu numărul următor din seria aceea și cu mențiunea de pe facturile UPA de până acum: produsele sunt realizate în cadrul Unității Protejate Autorizate, conform art. 78 alin. (3) lit. b) din Legea 448/2006, cu numele clientului în text. Nebifată, factura pleacă pe seria normală, ca până acum. Bifa se vede pe pagina comenzii, se poate schimba la modificare (apare în istoric) și trece pe factură; pe pagina facturii, la „Seria”, se poate îndrepta cât factura n-a plecat în SmartBill. După trimitere acolo apare seria cu care a plecat.",
   "/comenzi"],
  ["2026-11-17", "Produsele cu cod vechi: „nu selecta” la alegere și parcarea după 30 de zile",
   "Produsele cu cod vechi care n-au marfă în CT-Park apar la alegerea produsului (comandă, ofertă, comandă la furnizor, producție, recepție, factură, mișcare de stoc, etichete) cu „COD VECHI — nu selecta”. Cele cu stoc se aleg ca până acum, fiindcă marfa lor trebuie vândută; locul lor e în lista de unificat. Cod vechi înseamnă: nefăcut din configurator, netrecut ca „E bun așa” și făcut de mai mult de 30 de zile. Din 17.12.2026, produsele cu cod vechi fără stoc, nefolosite 30 de zile pe nicio comandă, ofertă, factură, recepție sau palet, se parchează singure: nu mai apar la alegere deloc, dar rămân în nomenclator și pe documentele vechi. În Configurări → Unificare coduri sunt două liste noi, „Cod vechi, fără stoc” și „Parcate”, cu „Parchează”, „Scoate din parcare” și „E bun așa”. Un produs trecut ca „E bun așa” e de acum și țintă: în el pot intra cele vechi.",
   "/configurari/unificare-coduri"],
  ["2026-11-17", "Unificare coduri: produsele vechi cu stoc și perechea lor, de validat",
   "În Configurări e pagina nouă „Unificare coduri”. Prima listă arată produsele cu cod vechi care au marfă în CT-Park și, lângă fiecare, produsul în care ar trebui să intre: fratele lui „scris de două ori” (o dată „Denumire (COD)”, fără cod, și o dată cu codul în câmpul lui), ce a asociat cineva de mână, sau produsele cu cod nou care seamănă după numere și cuvinte. „Unifică…” arată întâi ce se mută, apoi mută: stocul, paleții, comenzile, facturile și rețetele trec pe produsul care rămâne, iar cel vechi dispare din liste (rămâne în bază, dezactivat, ca documentele vechi să arate ce au arătat). Câmpurile goale ale produsului păstrat — prețurile, la aceeași unitate, categoria, furnizorul — se completează din cel vechi. „Nu e același produs” scoate propunerea și n-o mai aduce; „E bun așa” scoate din listă produsul care n-are de ce să fie unificat. A doua listă are perechile scrise de două ori la care produsul fără cod n-are stoc: se unifică în bloc, cu bifă. Pagina nu unifică nimic singură.",
   "/configurari/unificare-coduri"],
  ["2026-11-17", "Marfa de pe comenzile la furnizori recepționate înainte de 13.11 se poate trimite în depozit",
   "Până pe 13.11, „Recepție” de pe comanda la furnizor scria doar cât s-a primit: marfa ajungea pe stoc numai băgată de mână, din Intrare marfă. O parte n-a mai fost băgată, așa că lipsea din „Stoc la zi” deși comanda era „Primită” (banda Fragil 48X60M de la Optimpack, CF-2026-0015). Pagina acestor comenzi are acum, jos, „Marfa comenzii nu e în depozit? Trimite-o de aici”. Caseta stă închisă și nu propune nimic: scrii cantitatea și prezentarea doar la rândurile care lipsesc, iar sub fiecare rând vezi ce e acum în CT-Park din marfa lui și ce paleți au intrat de la recepție încoace, ca să nu se dubleze stocul. Dedesubt e lista cu tot ce a intrat în depozit în zilele recepției, oricum s-ar numi marfa: ce a fost băgat de mână poartă adesea alt nume decât linia comenzii. Ce trimiți face recepția în depozit, apare în „Stoc la zi” și așteaptă în „De alocat pe raft”. Tot acum, căutarea din „Stoc la zi” și din lista de paleți nu se mai împiedică de paranteze și punctuație: „BANDA ADEZIVA FRAGIL 48X60M (Fragil Optim)” găsește produsul scris cu codul separat.",
   "/procurement/comenzi"],
  ["2026-11-17", "Oferta în lei, euro sau dolari, cu cursul ei",
   "La „Ofertă nouă” alegi moneda prețurilor. La euro sau dolari apare cursul: lăsat gol, se ia BNR-ul zilei; scris de voi, rămâne exact acela, cu mențiunea „pus pe ofertă”. Prețurile liniilor se scriu în moneda ofertei, cu până la patru zecimale; totalul e în ea, iar dedesubt scrie cât face în lei la cursul ofertei. Emailul către client scrie prețurile în aceeași monedă. Cursul rămâne al ofertei și nu se mișcă singur: îl poți schimba cât oferta e de lucru, iar moneda doar cât oferta n-are linii. Comanda făcută din ofertă e în moneda ei: cursul pus de voi merge pe comandă, altfel comanda ia BNR-ul zilei în care se plasează. Contractul își ține valoarea în lei, la cursul ofertei. Prețul din nomenclator și cel din calculatorul de preț sunt în lei și intră pe o ofertă în valută trecute în moneda ei. În pâlnia din CRM, ofertele și comenzile în valută se adună acum în lei, la cursul fiecăreia; până acum euro se adunau drept lei. La fel valoarea estimată a comenzii de producție cerute pentru o comandă în valută.",
   "/oferte"],
  ["2026-11-17", "Facturile stinse în SmartBill nu mai stau la restanțe în ERP",
   "ERP-ul afla că o factură s-a închis doar din raportul de încasări. O factură stornată sau compensată nu apare acolo, așa că rămânea la restanțe, iar stornarea ei, cu minus, la „emise” — deși în SmartBill amândouă erau stinse (Aquila, CSHMUPA0043 și CSHMUPA0042, 52 de zile). Acum sincronizarea citește și starea de încasare a fiecărei facturi din SmartBill, pe 400 de zile în urmă: ce e stins acolo trece pe „plătită” și aici și iese de la restanțe, fără să i se nască o plată; încasată parțial devine „plătită parțial”; anulată în SmartBill după import devine anulată. Statusul doar urcă: dacă SmartBill o ține neîncasată și ERP-ul plătită, nu se schimbă nimic, doar se semnalează. Fiecare schimbare făcută singură se vede în Facturare → „Stări aduse din SmartBill”, cu ce era înainte.",
   "/facturi/stari-din-smartbill"],
  ["2026-11-17", "Prețul de intrare în stoc se poate scrie în lei, euro sau dolari",
   "Oriunde scrii prețul mărfii care intră în depozit — Intrare marfă, scaner, paleții făcuți din recepție sau din lista „De alocat pe raft”, rândul scris de mână în recepție, marfa adăugată pe un palet, prețul pus sau corectat după intrare, mișcarea de stoc — alegi moneda lângă preț. La euro sau dolari apare cursul: lăsat gol, se ia BNR-ul zilei; scris de voi, rămâne exact acela. Prețul se trece în lei pe loc și așa rămâne, iar lângă el scrie din ce s-a făcut („2 EUR × 5,0912 (BNR din 17.11.2026)”), ca să se vadă și peste un an. Marfa venită pe o comandă către furnizor în valută intră cu prețul comenzii și cursul ei, scris la fel. Tot acum: lista de comenzi arată suma în moneda comenzii, cu echivalentul în lei la cursul ei, în loc de „lei” peste tot.",
   "/stocuri/ct-park/intrare"],
  ["2026-11-17", "Factura emisă din ERP nu mai apare a doua oară, adusă din SmartBill",
   "O factură făcută în ERP și trimisă în SmartBill apărea de două ori în listă: o dată cu numărul din ERP (FCT-4) și încă o dată, adusă de sincronizare, cu numărul din SmartBill (CSHM3409) — iar clientul părea să datoreze dublu. Sincronizarea o recunoaște acum după numărul primit din SmartBill și n-o mai aduce. Factura se arată peste tot cu numărul din SmartBill, cel de pe hârtia clientului, iar numărul din ERP rămâne scris dedesubt; încasările aduse din SmartBill se leagă de ea. Dacă suma sau starea din SmartBill nu e cea din ERP, se spune în rezultatul sincronizării — nu se schimbă nimic singur. Tot acum: mențiunile de pe factură (de pildă cursul la care o comandă în euro a fost trecută în lei) se văd pe pagina ei.",
   "/facturi"],
  ["2026-11-17", "Comanda de client: cursul vostru sau BNR, fixat la plasare; factura în lei la cursul comenzii",
   "La o comandă în euro sau dolari apare câmpul „Curs”. Lăsat gol, se ia cursul BNR al zilei; scris de voi, rămâne exact acela, cu mențiunea „pus pe comandă”. Cursul rămâne al comenzii: o corectură de cantitate sau de preț, făcută peste trei săptămâni, nu-l mai mișcă. Se schimbă doar dacă scrieți alt curs, goliți câmpul (atunci se ia BNR-ul zilei) sau schimbați moneda, iar schimbarea apare în istoricul comenzii, cu ce era și ce a rămas. Factura făcută dintr-o comandă în valută se scrie în lei, la cursul comenzii, cu mențiunea pe factură. Până acum ciorna lua prețurile în euro drept lei. O comandă în valută rămasă fără curs nu se facturează până nu i se scrie unul.",
   "/comenzi"],
  ["2026-11-17", "Etichete produs: căsuța fără valoare își arată numele, ca să se scrie de mână",
   "Un câmp bifat și lăsat gol iese acum pe etichetă cu numele lui și cu loc de scris: „Greutate netă / brută”, „Operator”, „Client” și celelalte. Până acum căsuța rămânea albă și nu se mai știa ce se scrie acolo. Greutatea netă și cea brută sunt bifate implicit pe 100 × 150: dacă nu le știi când faci eticheta, căsuța lor iese cu numele și cu bara dintre ele, și se completează la cântar. Un câmp nebifat rămâne alb, ca până acum. Pe 100 × 150 pe lat, greutățile, clientul și operatorul au câte un rând întreg, iar numele lung al clientului se scrie cu literă mai mică, să încapă.",
   "/productie/etichete"],
  ["2026-11-17", "Etichete produs: pe înalt sau pe lat, la ambele formate",
   "La „Etichetă nouă” alegi acum, pe lângă hârtie (100 × 150 sau 100 × 50), și orientarea: portret sau peisaj. Eticheta se reașază singură. 100 × 150 pe lat are produsul și caracteristicile în stânga, căsuțele în dreapta și cele două coduri de bare jos, unul lângă altul. 100 × 50 pe înalt are textul într-o coloană și codul de bare culcat pe latura lungă, ca să rămână ușor de citit cu scanerul. Previzualizarea se schimbă pe loc. Un lot deja făcut se poate întoarce din pagina lui, cu „Întoarce eticheta”: rămân aceeași hârtie și aceleași câmpuri, iar de acolo încolo se tipărește așa.",
   "/productie/etichete"],
  ["2026-11-17", "Agenții deschid facturile clienților lor",
   "Din „Biroul meu” și de pe fișa clientului, agentul deschide acum factura unui client de-al lui: o vede întreagă (linii, total, încasat, restant), doar de citit. Până acum legătura ducea la „Nu ai acces”. Încasările, anularea, validarea și trimiterea în SmartBill rămân la facturare, iar facturile clienților altor agenți și cele de achiziție rămân închise.",
   "/crm/birou"],
  ["2026-11-17", "Termen de plată pe client și furnizor, preluat de comenzi și dus pe factură",
   "Pe fișa oricărui client sau furnizor (Editează datele) e câmpul nou „Termen de plată (zile)”. Comanda de client și comanda către furnizor îl preiau singure când alegi partenerul; pe fiecare comandă se poate schimba punctual, iar schimbarea intră în istoricul comenzii. Ce s-a pus pe o comandă rămâne al ei: dacă schimbi mai târziu termenul pe fișă, comenzile deja plasate nu se mută. Factura făcută din comandă primește scadența = data facturii + termen, iar la trimiterea în SmartBill pleacă cu ea ca dată scadentă. La fel, facturile scrise de mână cu scadența lăsată goală o iau din termenul partenerului. Comanda către furnizor are termenul și în PDF și în email, în română și în engleză.",
   "/parteneri"],
  ["2026-11-16", "Indicatori financiari: vânzările de active ies din top și din indicatori",
   "Pe „Indicatori financiari — ochii băncii”, administratorul poate trece pe o listă partenerii care au cumpărat active ale firmei (vânzări spot, nu clienți care cumpără din nou), cum sunt BCR Leasing și Negru & Negru. Vânzările către ei ies din tot ce se socotește din facturi: topul clienților și concentrarea, cifra de afaceri pe 12 luni și creșterea, creanțele, restanțele, DSO-ul și plafoanele estimate. Sub tabel, și în dosarul pentru bancă, scrie cine a ieșit și cu ce sumă. Lista se ține din pagină, cu „Scoate din top” și „Pune înapoi în top”. Din balanță, câștigul din vânzarea de active (7583 minus 6583) nu mai intră în EBITDA, în acoperirea dobânzii și în cash flow-ul din exploatare: se vede pe un rând separat, „din care câștig din vânzarea de active”, iar banii din vânzare trec la investiții. Profitul din 121 rămâne cum e în contabilitate, iar la estimarea de final de an câștigul se adaugă o singură dată, nu se mai înmulțește cu factorul de sezon. Tot aici, numele venite din importuri cu „&amp;” în ele apar acum curat („Negru & Negru”).",
   "/rapoarte/indicatori"],
  ["2026-11-16", "Etichete produs: pe comanda clientului, și bifa „doar generatorul”",
   "Etichetele de produs se pot face acum și pornind de la comanda clientului. Pe pagina comenzii e butonul „Etichete produs”, care arată liniile comenzii; lângă fiecare linie apar loturile de etichete făcute deja și butonul „Etichete →”. Formularul vine completat cu produsul, clientul, numărul comenzii și caracteristicile. Linia care are comandă de producție ia lotul fișei ei de lot, iar celelalte primesc un lot nou, propus. Lotul ține minte comanda, iar butonul de pe comandă spune câte loturi are. În Utilizatori e o bifă nouă, „Etichete produs (doar generatorul)”: cine o are face etichete fără să vadă restul Producției, iar butonul Producție îl duce direct la generator.",
   "/productie/etichete"],
  ["2026-11-16", "Indicatori financiari: estimarea de final de an are toți indicatorii",
   "Pe pagina „Indicatori financiari — ochii băncii”, coloana „2026 estimat” din tabelul „La final de an” avea doar cifra de afaceri, EBITDA și profitul; restul rândurilor erau goale. Acum are toți indicatorii: bilanțul, structura (equity ratio, grad de îndatorare, leverage, gearing, datorie netă ÷ EBITDA, acoperirea dobânzii, lichiditate, zile de stoc) și cash flow-ul. Fluxurile anului (cifra, profitul, dobânzile, amortizarea, consumul) cresc cu același factor de sezon ca cifra de afaceri. Bilanțul rămâne cel de la ultima lună închisă, fiindcă activele nu mai cresc anul ăsta. Profitul rămas de făcut până la 31 decembrie intră în capitaluri, amortizarea rămasă scade imobilizările, iar banii din cele două se socotesc folosiți la plata datoriilor curente, ca bilanțul să se închidă. Nota de sub tabel arată sumele. Totul se calculează cu aceleași formule ca pe balanțele reale.",
   "/rapoarte/indicatori"],
  ["2026-11-16", "Cererile din depozit către producție păstrează unitatea din comanda clientului",
   "Când depozitul cerea de la producție cât lipsea dintr-o comandă, cererea lua unitatea produsului din nomenclator, nu pe cea din comanda clientului. Așa, la comanda #107 clientul a cerut 160 kg, iar comanda de producție a ieșit „160 rola”. Acum cererea se scrie în unitatea liniei din comanda clientului (kg, rolă, buc), iar lista „Cereri din depozit”, comanda de producție făcută la confirmare, paleții puși din cerere și pagina comenzii o arată pe aceeași. Pagina comenzii din Depozit arată și ea linia clientului în unitatea ei. Cele 7 comenzi de producție deschise care primiseră altă unitate au fost trecute pe unitatea din comanda clientului; cele două deja finalizate au rămas cum au intrat pe stoc.",
   "/productie/cereri"],
  ["2026-11-13", "Producție: etichete de produs pe loturi, cu cod de bare, 100×150 sau 100×50",
   "În Producție e pagina nouă „Etichete produs”. Alegi o comandă de producție, care completează produsul, clientul, caracteristicile și lotul, sau un produs din nomenclator. Bifezi ce apare pe etichetă: sigla și datele firmei (adresa din CTPark, Vila Ana nr. 6, telefonul și emailul de office), denumirea, codul și caracteristicile produsului, lotul, data producției, cantitatea pe ambalaj, greutatea, clientul, comanda, valabilitatea, operatorul, observațiile, numărul etichetei și data tipăririi. Jos e codul de bare al produsului, pe care scanerul din CT-Park îl recunoaște la urcarea pe raft; pe 100×150 poate fi și codul lotului. Formatul e 100×150 sau 100×50, iar eticheta se vede înainte de tipar. Grafica rămâne mereu aceeași: un câmp nebifat își lasă locul gol. Scrii câte etichete tipărești și ele se numerotează. Din pagina lotului tipărești suplimentar, cu numerotarea mai departe, sau din nou aceleași numere, cu motivul. Fiecare tipărire rămâne în istoricul lotului: când, cine, ce numere. Când comanda trimite marfa în depozit, recepția ia lotul etichetelor, iar paleții îl poartă mai departe. Administratorul schimbă din Setări datele firmei, sigla și câmpurile implicite.",
   "/productie/etichete"],
  ["2026-11-13", "Recepție: prezentarea mărfii, iar marfa de la furnizori așteaptă raftul în aceeași listă cu cea din producție",
   "La „Recepție” pe comanda la furnizor (Procurement → Comenzi la furnizor) scrii acum, pentru ce vine, și prezentarea: câți paleți au venit și cât e pe un palet plin, ultimul putând fi mai gol. Pagina arată sub denumire cum a înțeles, de exemplu „3 paleți: 2 × 400 + 200”, și nu salvează dacă paleții nu se potrivesc cu cantitatea. Până acum recepția de acolo scria doar cât s-a primit pe comandă, iar marfa nu ajungea în depozit. Acum, la salvare, se face singură recepția în depozit, legată de comandă, cu prețul în lei, iar marfa intră pe stoc. În Depozit → Intrare marfă, lista de sus se numește „De alocat pe raft” și ține la un loc marfa din producție și pe cea de la furnizori. La fiecare rând, „Fă paleții și etichetele” face toți paleții odată, după prezentare, fiecare cu eticheta lui. Paleții apar apoi dedesubt, „fără loc pe raft”, de unde se pun pe raft cu locul propus lângă marfa la fel. Prezentarea se scrie și pe recepția din Depozit, sub „Primit”, iar la marfa de la furnizor e obligatorie. Comenzile primite înainte au pe pagina lor „Trimite în depozit”, cu paleții intrați de mână care poate sunt chiar marfa lor, ca să nu se dubleze.",
   "/stocuri/ct-park/intrare#gata-productie"],
  ["2026-11-12", "Comenzi Sameday: o comandă veche nu mai ține locul comenzii zilei",
   "Până acum, dacă clientul avea o comandă cu livrarea cerută chiar în ziua raportului, ERP-ul o lua drept comanda zilei și nu mai făcea alta — așa a rămas ziua de 12.11 fără comandă. Acum o comandă scrisă de mână e luată drept a zilei doar dacă e scrisă în ziua raportului (sau a doua zi) și are valoarea zilei, cum erau cele scrise de Gabi. Dacă o zi apare legată de o comandă care nu e a ei, în raport, la „Pe zi”, lângă comandă e butonul „nu e a zilei”: dezleagă comanda de zi (comanda rămâne neatinsă) și ERP-ul face comanda zilei din raport.",
   "/rapoarte/comenzi-la-zi"],

  ["2026-11-11", "Comenzi Sameday: comanda zilei se face din raport, costul scris de mână rămâne",
   "În raportul Comenzi Sameday, tabelul „Pe zi” are o coloană nouă, „Comanda zilei”: arată comanda fiecărei zile (făcută de ERP sau scrisă de mână), iar la zilele din ultima săptămână care n-au comandă e butonul „Fă comanda”. Nu mai trebuie urcat fișierul a doua oară ca să iasă comanda. Comanda făcută de ERP cere livrarea în următoarea zi lucrătoare, cum scria Gabi. Ca un produs din raport să ajungă pe comandă trebuie legat de produsul lui din nomenclator, din „Arată legăturile la nomenclator”; produsele nelegate sunt spuse pe nume după fiecare urcare. La legare poți alege orice produs din nomenclator, nu doar cele sugerate: scrii numele sau codul în caseta de sub listă și îl alegi. Legarea nu mai schimbă costul scris de mână: costul pe care l-ai scris rămâne al tău, și la produsele legate, până golești caseta — abia atunci se ia cel din nomenclator.",
   "/rapoarte/comenzi-la-zi"],

  ["2026-11-11", "Procurement: Forecast de comandat",
   "Pagină nouă în Procurement: ce e de comandat ca să fie mereu stoc. Pentru fiecare lucru pe care îl cumpărăm (materie primă și marfă de revânzare) arată consumul pe lună, cât cer comenzile în curs, stocul din CT-Park, ce e pe drum de la furnizori, până când ajunge stocul și cât e de comandat pentru zilele de acoperire alese (15–90). Consumul vine din ce s-a facturat în ultimele 90, 180 sau 365 de zile; la produsele făcute de noi, vânzările și comenzile se desfac prin rețete în materie primă, după ce se scade produsul finit existent și producția deja începută. Bifezi ce vrei și se deschide comanda la furnizor cu produsele și cantitățile puse. O rețetă care pare scrisă pe lot, nu pe bucată (costul din rețetă e de peste trei ori prețul de vânzare) nu se desface în materie primă: pagina o spune sus, cu legătura spre rețetă, ca să fie reparată — altfel ar cere de o mie de ori mai multă marfă. „Forecast aprovizionări” din Depozit arată acum aceeași pagină (cea veche socotea cu stocul vechi, nu cu cel din CT-Park).",
   "/procurement/forecast"],

  ["2026-11-11", "Recepție: poze cu marfa, avizul, factura sau CMR-ul",
   "Pe pagina fiecărei recepții e o secțiune nouă, „Poze”: faci o poză pe loc cu telefonul sau alegi una făcută mai devreme, spui ce e în ea (marfa, avizul, factura, CMR-ul) și apeși „Urcă pozele”. Nu sunt obligatorii și se pot adăuga și după finalizare. Pozele se păstrează în Drive, în folderul recepției, iar pe pagină rămâne legătura spre fiecare, cu cine a pus-o și când. Lista de recepții arată câte poze are fiecare. O poză pusă din greșeală o scoate administratorul.",
   "/depozit/receptie"],

  ["2026-11-11", "Depozit: marfa de pe palet se poate corecta după intrare",
   "Dacă la intrare s-a scris greșit cantitatea, o corectezi din fișa paletului, la „Corectează marfa de pe palet” (în Paleți în depozit, fiecare rând are „corectează”). Cantitatea o corectează oricine face intrări. Denumirea și unitatea de măsură le completează oricine acolo unde lipsesc; odată scrise, le schimbă doar administratorul, care poate alege și alt produs din catalog. Fiecare corectare rămâne scrisă în fișa paletului: ce era, ce e, cine a schimbat și când. După corectare, tipărește din nou eticheta paletului.",
   "/stocuri/ct-park/paleti"],

  ["2026-11-11", "Depozit: niciun palet nu mai intră fără denumirea mărfii",
   "La Intrare marfă trebuie ales produsul din catalog sau scrisă denumirea; fără una din două, marfa nu mai intră (un palet fără denumire nu se găsește în stoc). Paleții intrați deja fără denumire se văd în Paleți în depozit, la „arată-i”, și se completează din fișa fiecăruia.",
   "/stocuri/ct-park/paleti"],

  ["2026-11-11", "Depozit: prețul de intrare e obligatoriu și se pune din lista de paleți",
   "Până acum un palet putea intra în depozit fără preț, iar atunci nu intra nici în valoarea stocului, nici în costul cu care pleca marfa (107 paleți erau așa). De acum, la Intrare marfă prețul e obligatoriu. Dacă ERP-ul îl știe — de pe rândul recepției sau de pe produs (rețeta, costul de producție, prețul de achiziție) — vine gata scris și îl poți schimba; dacă nu, îl scrii de pe factura furnizorului. La fel pe scaner, la paleții făcuți din recepție și la marfa adăugată pe un palet din raft; fără preț trece doar marfa care pleacă direct la client, fără raft. Sub total, formularul arată și valoarea intrării, ca un preț pe mia de bucăți scris la o marfă numărată în bucăți să sară în ochi. Pentru paleții care sunt deja în depozit: în Depozit → Paleți în depozit, cardul valorii are „arată-i și pune prețurile”. Scrii prețul pe rândul paletului și apeși „Pune”; bifa de lângă îl pune pe toți paleții cu aceeași marfă. Un preț deja pus îl schimbă doar administratorul („modifică”), din listă sau din fișa paletului, iar fiecare schimbare rămâne scrisă în fișă: cine, când, din cât în cât. „Cei mai scumpi întâi” scoate în față prețurile greșite. Valoarea unui palet cu mai multe produse se socotește acum din fiecare produs de pe el.",
   "/stocuri/ct-park/paleti"],

  ["2026-11-11", "Stoc la zi: prețul de intrare la fiecare produs",
   "În Depozit → Stoc la zi e o coloană nouă, „Preț intrare”: prețul mediu al mărfii din stoc (ținând seama de cât e pe fiecare palet), valoarea ei și, dacă o parte n-are încă preț, cât anume, cu legătura spre paleții ei. Sus e un card cu valoarea întregului stoc. Coloana și cardul le vede doar cine are Depozitul; agenții de vânzări văd stocul ca până acum, fără prețuri. Ca să încapă pe ecran, cele două coloane de categorie se rup pe două rânduri.",
   "/stocuri/ct-park/stoc"],

  ["2026-11-11", "O factură nu mai pleacă de două ori în SmartBill din greșeală",
   "O factură trimisă de două ori înseamnă două facturi emise în SmartBill. De acum: un dublu-clic pe „Trimite factura în SmartBill” trimite o singură dată; o factură deja trimisă nu mai pleacă dintr-o pagină rămasă deschisă cu butonul vechi; iar „Retrimite în SmartBill” întreabă înainte. Dacă SmartBill nu dă un răspuns limpede (rețea căzută, eroare de server), pagina spune că factura s-ar putea să fi fost emisă totuși și că e de verificat în SmartBill înainte de a trimite din nou.",
   "/facturi"],

  ["2026-11-11", "Factura pleacă în SmartBill cu codul produsului",
   "SmartBill refuza factura cu „Produsul … nu are codul specificat”: cere cod la fiecare produs, iar ERP-ul trimitea doar denumirea. Acum fiecare linie pleacă și cu codul produsului din nomenclator — același care e tipărit pe aviz și pe etichete. Dacă o factură are o linie scrisă de mână, fără produs ales din listă, și SmartBill o refuză din cauza codului, pagina spune care e linia și ce e de făcut.",
   "/facturi"],

  ["2026-11-11", "Ieșire marfă: butonul de scoatere e și sus, la vedere",
   "La Ieșire marfă, butonul „Scoate paleții și tipărește etichetele” era doar jos, sub toată lista de paleți. Acum e și deasupra listei și rămâne lipit sub meniul de sus cât derulezi: bifezi paleții și apeși, fără să mai cobori până la capătul listei. Lângă el scrie câți paleți ai bifat. Dacă sari peste un palet mai vechi din aceeași marfă, motivul se cere tot acolo, sus. Butonul de jos a rămas.",
   "/stocuri/ct-park/iesire"],

  ["2026-11-11", "Etichete AWB: teancul rămâne pe ecran până apeși tu Print",
   "„Printează” deschidea fereastra de tipărire și o închidea la loc după o secundă-două, așa că etichetele ieșeau doar dacă apucai să apeși Print la timp — iar teancul era trecut ca printat oricum. Greșeala era a paginii, nu a imprimantei: pagina se reîncărca imediat după ce cerea tipărirea, iar reîncărcarea închide fereastra de tipărire. Acum teancul se deschide pe ecran, peste pagină, împreună cu fereastra de tipărire, și nimic nu se mai închide singur: alegi imprimanta de etichete, apeși Print, iar după ce au ieșit etichetele apeși „Am printat” — abia atunci teancul e trecut ca printat. Dacă ai închis fereastra de tipărire din greșeală, „Deschide iar fereastra de tipărire” o aduce înapoi. Mai multe teancuri bifate merg pe rând, unul câte unul, iar „Oprește aici” le lasă pe celelalte neatinse. Teancurile apăsate în dimineața de 11 noiembrie au rămas trecute ca printate chiar dacă n-au ieșit: se scot cu „Printează din nou”. Lista arată acum ziua și ora României — un teanc venit la 00:15 nu mai apare cu ziua de ieri, ora 22:15. „Printează singur ce apare” merge, ca și până acum, numai cu Chrome pornit cu --kiosk-printing și cu imprimanta de etichete ca implicită; a fost reparat și el, să nu trimită un teanc peste altul și să nu reîncarce pagina cât încă se tipărește.",
   "/fulfillment/etichete"],

  ["2026-11-11", "Facturarea are bifa ei în Utilizatori",
   "Până acum facturile se deschideau doar cu bifa „Financiar”, adică împreună cu banca, salariile și costurile, iar o factură o putea valida doar administratorul sau cineva cu rolul financiar. În Utilizatori e o bifă nouă, „Facturare (emite facturi)”: cine o are deschide facturile (din Comenzi → Facturare) și le poate valida — factura capătă număr, scade stocul și pleacă în SmartBill — fără să vadă restul Financiarului. Cine avea „Financiar” vede facturile ca înainte.",
   "/admin/utilizatori"],

  ["2026-11-11", "Etichete AWB: butonul „Adu AWB-urile acum”",
   "În Fulfillment → Etichete AWB e un buton nou, „Adu AWB-urile acum”. Dacă dimineața lipsesc teancurile de peste noapte, îl apeși și ERP-ul citește pe loc căsuțele în care vin etichetele, fără să aștepte rândul de la 5 minute; îți spune câte teancuri noi au venit și ele apar în listă, de printat. Sub buton scrie când s-a citit emailul ultima dată, cu ora României. Dacă una din căsuțe nu se citește, apare acolo cu roșu, cu motivul — până acum pagina spunea doar că etichetele „ajung singure”, fără niciun semn când nu mai ajungeau.",
   "/fulfillment/etichete"],

  ["2026-11-11", "Email: un mesaj dispărut din Gmail nu mai blochează căsuța",
   "11 căsuțe din 16, printre ele sameday@, rămăseseră blocate cu „Google zice «nu găsesc»”, iar etichetele AWB din noaptea de 10 noiembrie n-au mai intrat în ERP. Cauza: Gmail spune ce mesaje au apărut de la ultima citire, dar un mesaj apărut poate fi între timp șters de tot (o ciornă rescrisă, un mesaj retras). ERP-ul îl cerea, primea „nu există”, se oprea acolo și o lua de la capăt la fiecare 5 minute, fără să treacă de el. Acum mesajul dispărut e sărit. Un mesaj care nu se poate salva din alt motiv nu le mai oprește pe cele de după el: restul intră, eroarea se vede pe căsuță, iar el se reia la următoarea citire. Căsuțele comune se citesc primele, ca o căsuță personală cu multe mesaje de recuperat să nu țină pe loc comenzile și etichetele. După reparație, căsuțele blocate și-au recuperat mesajele rămase în urmă, deci în Email au apărut multe mesaje vechi dintr-odată.",
   "/email/conturi"],

  ["2026-11-11", "Stoc la zi: denumirile lungi pe 2–3 rânduri; filtrul de la „Categorie nomenclator” arată ce scrie pe rând",
   "O denumire de 170 de litere (pungile de curier) stătea pe un singur rând și lățea coloana cât ecranul, iar celelalte coloane ieșeau din el. Acum denumirile lungi se rup pe două-trei rânduri, cele obișnuite rămân pe unul, iar capul tabelului se rupe și el unde nu e loc, ca toate cele zece coloane să încapă pe un ecran obișnuit. La fel în vederea pe paleți și în Rezervări. Separat: filtrul din capul coloanei „Categorie nomenclator” arăta, pentru administrator, aceleași valori ca cel de la „Categorie” (produse finite, materie primă…), deși pe rânduri scria altceva — citea lista derulantă din „modifică” în loc de textul celulei. Acum arată categoriile din nomenclator.",
   "/stocuri/ct-park/stoc"],

  ["2026-11-10", "Ieșire din depozit pentru consum intern, cu motivul și cu persoana care a cerut",
   "La ieșirea din CT-Park e o destinație nouă, „Consum intern”, pe lângă Producție, Fulfillment și Comandă: marfa luată pentru depozit sau pentru firmă. Când o alegi apar două câmpuri, amândouă obligatorii: pentru ce s-a scos și cine a cerut. Sunt în toate cele trei locuri din care se scoate marfă: Ieșire marfă, „Scoate marfă de pe palet” din fișa paletului și scanerul. Rămân scrise pe ieșire, apar pe eticheta de ieșire și în fișa paletului. Pagina nouă Depozit → Consum intern le arată pe toate: data, paletul, marfa, cantitatea, pentru ce, cine a cerut, cine a scos și costul mărfii, cu filtru pe lună.",
   "/stocuri/ct-park/consum"],

  ["2026-11-10", "Fulfillment: o parte dintr-un palet adusă în fulfillment se scade și din stocul CT-Park",
   "Când aduceai în fulfillment doar o parte dintr-un palet (Fulfillment → Intrare), pe palet se scria mai puțin, dar Stoc la zi număra în continuare toată cantitatea, fiindcă linia paletului nu se schimba; și nu rămânea nicio ieșire scrisă. De azi transferul unei părți e o ieșire parțială obișnuită din CT-Park, cu destinația Fulfillment: marfa se scade de pe palet, se vede în Stoc la zi și rămâne în istoricul paletului. Dintr-un palet cu mai multe produse se aduce tot paletul, sau partea se scoate din fișa lui.",
   "/fulfillment/intrare"],

  ["2026-11-10", "Cantitatea din comandă nu mai oprește nimic: se primește cât a venit, iar recepția ține cantitatea primită",
   "Până azi, ERP-ul refuza în mai multe locuri ce trecea de cantitatea din comandă. De azi nu mai refuză nicăieri. La „Finalizată parțial…” poți scrie mai mult decât a rămas de făcut, iar mesajul spune cu cât e peste comandă. La recepția numărată, mai mult decât s-a anunțat se salvează fără motiv; „+” de lângă rând arată surplusul. Pe scaner, la „Cât e pe palet”, poți scrie mai mult decât era „de pus”: prima oară scanerul întreabă („ai scris 6.000, mai erau de pus 4.000”), iar la a doua apăsare face paletul — așa un zero în plus nu trece neobservat. La „Alocă pe cantități” din Intrare marfă și la paleții făcuți din pagina recepției e o bifă nouă, „a venit mai mult”. Când pe paleți ajunge mai mult decât scria recepția că a venit, recepția ia cantitatea de pe paleți. Pe comanda de producție, „Plecat până acum” arată ce a primit depozitul, nu ce s-a anunțat; dacă diferă, cantitatea anunțată e scrisă alături. Un singur lucru a rămas cum era: rândul adăugat de mână pe o recepție, care n-a fost anunțat deloc, cere să scrii de unde vine marfa.",
   "/stocuri/ct-park/intrare"],

  ["2026-11-10", "Marfa scoasă dintr-un palet nu mai apare din nou ca „de alocat”",
   "Când dintr-un palet făcut la recepție pleca o parte din marfă — de exemplu materie primă luată în producție —, rândul recepției apărea din nou în Intrare marfă și pe scaner, cu cantitatea plecată ca „de alocat”, iar Stoc la zi o număra încă o dată. Se întâmpla fiindcă „cât s-a pus pe paleți” se socotea din ce e pe palet acum, nu din ce s-a pus. De azi paletul ține minte cu cât a intrat, deci rândul recepției nu mai reapare după o ieșire. Pe pagina recepției, la fiecare palet scrie cu cât a intrat și, dacă a plecat ceva din el, cât are acum.",
   "/stocuri/ct-park/intrare"],

  ["2026-11-10", "Intrare marfă: marfa recepționată de la furnizori apare sus, lângă cea din producție",
   "În Depozit → Intrare marfă, sub „Gata din producție — de alocat”, e o listă nouă: „Recepționat de la furnizori — de alocat”. Un rând apare acolo imediat ce recepția de la furnizor (sau un retur) e finalizată, cu furnizorul, documentul și comanda clientului, dacă recepția e pe o comandă. Are aceleași butoane ca marfa din producție: „Pune pe raft” deschide Intrarea completată, cu furnizorul recepției; „Alocă pe cantități” o împarte între client, fulfillment și raft; „Nu mai e de alocat” o scoate din listă, cu motiv. Rândul iese singur când toată cantitatea lui are palet. Recepția de la furnizor încă nenumărată nu apare: întâi se numără și se finalizează. Dedesubt e și lista „Paleți cu etichetă, fără loc pe raft”: paleții făcuți la recepție, cu eticheta lipită, care n-au încă loc. „Pune pe raft” deschide paletul cu locurile propuse lângă același produs. Sus, în casetă, scrie câte rânduri are fiecare listă.",
   "/stocuri/ct-park/intrare"],

  ["2026-11-10", "Stoc la zi: categoria din nomenclator e a doua coloană, iar categoriile se schimbă din pagină",
   "În Stoc la zi, „Categorie nomenclator” stă acum imediat după produs, iar „Categorie” (produse finite, produse intermediare, consumabile, materie primă) după ea. Categoria simplă era până acum doar pe palet, aleasă la intrare, și cele mai multe produse n-aveau niciuna. De azi stă și pe produs: paletul nou o moștenește dacă la intrare nu alegi alta, iar pagina o arată și când paleții n-au una. Administratorul le schimbă pe amândouă din pagină, cu „modifică” de sub categoria din nomenclator: aceea se alege din cele folosite deja sau se scrie una nouă; cea simplă se scrie pe produs și pe paleții lui din stoc. Produsele din stoc au primit categorii pe 10.11.2026; dacă una e greșită, se schimbă de aici.",
   "/stocuri/ct-park/stoc"],

  ["2026-11-10", "Producție: cantitățile scrise cu virgulă la mii („67,200”) se citesc întregi peste tot",
   "Cantitatea unei comenzi de producție e scrisă de mână, ca în registrul din Excel, și multe au virgulă la mii: „67,200”, „700,000”. ERP-ul le citea ca zecimale, adică 67,2 și 700. Altele au o notă după număr, „4000 (3300)”, iar acolo cifrele se lipeau. De azi cantitatea se citește la fel în toate locurile care socotesc cu ea: costul comenzii și cardul „Cost marfă, comenzi deschise” din Producție, „Necesar de materie primă”, estimarea de ore și cantitatea propusă la alocarea pe utilaj, marfa care „urmează să intre” din Stoc la zi și cantitatea trimisă în depozit la „Finalizată”. Regula: se citește primul număr din text; virgula sau punctul urmate de exact trei cifre despart miile („67,200”, „10.368”), altfel sunt zecimale („12,5”). La kilograme, metri și litri, punctul urmat de trei cifre rămâne zecimală („847.625 kg”), fiindcă așa scrie ERP-ul cantitățile cerute de depozit. Pe ecran cantitatea rămâne scrisă exact cum ai scris-o; s-au schimbat doar socotelile. Cifrele din cardul de cost și din necesar se schimbă la comenzile scrise așa: cele vechi erau greșite.",
   "/productie"],

  ["2026-11-10", "Producție: finalizare parțială — partea gata pleacă în depozit, comanda rămâne în lucru",
   "În lista de comenzi din Producție, la starea unei comenzi în lucru, e o alegere nouă: „Finalizată parțial…”. Deschide o pagină pe care scrii cât s-a terminat până acum, pe fiecare produs al comenzii; vezi acolo cât e comandat, cât a plecat deja și cât a rămas. Partea scrisă pleacă în depozit și apare în Depozit → Intrare marfă, la „Gata din producție — de alocat”, de unde se pune pe raft, în fulfillment sau direct la livrare. Comanda rămâne „în producție”, la fel și comanda clientului, până o pui pe „Finalizată”; atunci pleacă în depozit doar ce a mai rămas. Poți trimite parțial de câte ori e nevoie. În listă, sub stare, scrie cât a plecat deja, iar pe pagina comenzii e caseta „Finalizare parțială”, cu fiecare trimitere: data, cantitatea, cine a trimis-o și dacă depozitul a preluat-o. Poți trimite și mai mult decât a rămas de făcut: cantitatea din comandă nu e o limită. Dacă depozitul anulează o trimitere, cantitatea ei se întoarce la „rămas de făcut”. Agentul vede în istoricul clientului că o parte din marfă e gata.",
   "/productie"],

  ["2026-11-10", "Comanda de producție: materia primă se alege din aceeași casetă cu furnizorul",
   "Pe comanda de producție și pe „Necesar de materie primă”, caseta în care alegeai furnizorul materialului are acum, deasupra, „Materia primă”. Începi să scrii și apare materia primă de pe stocul din CT-Park (paleții de materie primă și de produse intermediare), fiecare cu cât e pe stoc și de la ce furnizor. Poți scrie și alt produs din catalog, după denumire sau după cod; ce nu e în catalog rămâne scris ca text. La produsele cu rețetă, materialele din rețetă aflate pe stoc apar ca butoane, de ales dintr-un clic. Dacă materia aleasă e pe stoc de la un singur furnizor și comanda n-avea furnizor, se completează și furnizorul; de acolo ajunge pe comanda clientului și pe paleții produși. Dacă e de la mai mulți, furnizorii ei apar ca butoane la „Furnizorul materialului”. Sub materia aleasă scrie cât e pe stoc, pe câți paleți și de la cine. Fișa de lot o arată și ea, cu furnizorul. O aleg producția, depozitul și administratorul.",
   "/productie"],

  ["2026-11-10", "Alocare în producție: orele scrise de mână se împart singure pe zilele libere ale utilajului",
   "Pe pagina „Alocă în producție” scrii totalul de ore al comenzii, iar ERP-ul îl împarte pe zile: începe cu ziua aleasă și pune în fiecare zi atâtea ore câte mai sunt libere pe utilaj, adică „ore pe zi” de pe utilaj minus ce e deja alocat pe el. Zilele pline sunt sărite. Sâmbăta și duminica sunt sărite și ele, dacă nu bifezi „se lucrează și sâmbăta și duminica”; ziua de pornire rămâne cea aleasă de tine. Sub ore vezi pe loc împărțirea: fiecare zi, ora de pornire și câte ore intră în ea. La salvare se face câte o alocare pe zi, iar cantitatea se împarte după ore. Oamenii bifați intră în zilele următoare doar dacă sunt în tură atunci; unde programul nu e încă scris, rămân puși. Planificarea se deschide pe prima zi a alocării. Dacă orele încap în ziua aleasă, rămâne o singură alocare, ca până acum. Fără bifa „Împarte orele pe zilele libere ale utilajului”, toate orele rămân pe ziua aleasă.",
   "/productie/planificare"],

  ["2026-11-10", "Depozit: intrare și ieșire cu scanerul, etichetă pe fiecare palet și pe fiecare loc",
   "În Depozit e un tab nou, „Scaner”, făcut pentru terminalul din mână; merge și pe orice telefon. Are două butoane mari, Intrare și Ieșire. La Intrare alegi de unde vine marfa (din producție, de la furnizor, retururi), scanezi eticheta paletului, scanezi eticheta locului de pe raft și apeși Efectuează: paletul e pe locul acela. Locul poate fi și ales: ERP-ul propune unul lângă același produs sau lângă produse din aceeași familie, cu alte locuri libere dedesubt. Un palet lat se pune pe două sau trei locuri lipite, iar unul care are deja loc se mută. Marfa din producție care n-are încă palet se găsește scanând fișa de lot sau codul produsului: scrii cât e pe palet, scanezi locul, Efectuează. La Ieșire scanezi paletul, locul sau codul produsului (îți arată paleții lui, cel mai vechi primul), apoi alegi unde pleacă, pe ce comandă (cele care au produsul sunt primele) și cât; restul rămâne pe palet. La ieșirea pe o comandă se fac avizul și comanda clientului, de tipărit, fără prețuri. La recepție, după numărare, scrii cât e pe fiecare palet (400 + 400 + 200 sau 3 x 400) și ies etichetele, câte una pe palet. Tabul „De tipărit” ține ce trebuie scos pe hârtie după o mișcare făcută cu scanerul; lăsat deschis pe calculatorul de lângă imprimantă, cu bifa „Printează singur ce apare”, le scoate singur. Etichetele locurilor, cu adresa și codul de bare, se tipăresc din Scaner → Etichete pentru rafturi, pe A4 sau pe Zebra, și se lipesc pe stâlp, la înălțimea ochilor.",
   "/stocuri/ct-park/scaner"],

  ["2026-11-10", "Paleți în depozit: căutare după denumire",
   "În Depozit → Paleți în depozit e acum o căsuță de căutare. Scrii o parte din denumire și rândurile se filtrează pe loc, pe măsură ce scrii; Enter caută în tot depozitul. Nu contează literele mari, diacriticele sau ordinea cuvintelor: „banda pet” găsește „Bandă PET 5mm”. Găsește și paletul cu mai multe produse, după oricare din ele, și merge și cu codul produsului, codul paletului sau lotul. Cifrele de sus, câți paleți și ce valoare, sunt atunci ale celor găsiți.",
   "/stocuri/ct-park/paleti"],

  ["2026-11-09", "Calculator cost rolă stretch, lângă celelalte calculatoare",
   "În Vânzări → Calculator preț, din lista „Calculator” alegi „Role stretch — cost din jumbo”. E foaia de calcul a rolei de stretch făcute din jumbo, cu aceleași formule: scrii greutatea cerută de client, grosimea, lățimea, tipul de core și mașina, și vezi costul pe rolă (material, core, electricitate, manoperă), prețul de vânzare cu adaosul ales, câte role ies pe oră, pierderea din jumbo și totalul comenzii. Prețul jumbo îl scrii de mână, în EUR/kg, sau îl iei din CT-Park: media paleților de jumbo stretch care au preț, ori un jumbo anume din stoc. Cursul EUR vine de la BNR. Salariul, prețul energiei, orele pe lună, core-urile și vitezele mașinilor le schimbă administratorul, jos pe pagină. Un calcul se poate trimite ca link.",
   "/calculator/stretch"],

  ["2026-11-09", "Intrare marfă: lista „Gata din producție — de alocat”, împărțită pe cantități: la client, în fulfillment, pe raft",
   "Comanda de producție pusă pe „Finalizată” trimite marfa în depozit. În Depozit → Intrare marfă apare, sus, lista „Gata din producție — de alocat”. Acum intră acolo și comenzile de producție fără comandă de client (Sameday, DELIVERY SOLUTIONS…) pornite în ultimele 90 de zile; până acum ele nu ajungeau nicăieri. „Pune pe raft” deschide Intrarea marfă completată cu tot ce a rămas. „Alocă pe cantități” împarte rândul cum vrei: cât pleacă la client pe comanda aleasă, cât în fulfillment și cât pe raft, în orice combinație. Ce nu aloci rămâne în listă până se termină toată cantitatea. Pentru client și fulfillment se face câte un palet fără loc, care stă la „Pregătite pentru ieșire”, cu butonul „Scoate”: deschide ieșirea din CT-Park cu paletul bifat, iar la client iese și avizul. „Renunță” desface paletul și îi întoarce cantitatea în listă. Partea de raft deschide Intrarea marfă doar cu cantitatea ei. Marfa se ia cu cantitatea anunțată de producție; dacă a venit altceva, deschide recepția și numără. Rândurile comenzilor deja livrate sau pe drum nu mai apar în listă și nu mai sunt numărate în stoc, pentru că marfa lor a plecat. La rândurile deja numărate și la cererile vechi marcate „intrată în stoc” fără palet există „Nu mai e de alocat”, cu motiv: de exemplu, marfa e deja pe raft sau a plecat. Rândul scos așa iese și din stocul CT-Park, ca să nu fie numărat de două ori. Butonul „Intră în stoc” din De aprovizionat deschide acum Intrarea marfă completată, în loc să scrie stocul în tabela veche, fără raft. Cererea devine „intrată în stoc” abia când marfa are palet. Comanda clientului trece singură în „în stoc depozit” când stocul o acoperă.",
   "/stocuri/ct-park/intrare"],

  ["2026-11-09", "Comenzi Sameday: prețurile, costurile și aliasurile se salvează și pentru cine are doar raportul",
   "În Comenzi → Comenzi Sameday, la „Prețuri, aliasuri și costuri manuale”, prețul de vânzare, costul, nota costului și aliasurile le poate salva acum oricine are raportul Sameday, nu doar administratorul. Până acum, la ceilalți, butonul „Salvează” se întorcea pe pagină fără să scrie nimic și fără niciun mesaj. Așa au rămas goale costurile la cutii și la plicurile antișoc. Regula rămâne cea de până acum: prețul și costul nou intră pe zilele scrise de la salvare înainte, iar zilele deja scrise își păstrează prețul și costul. Singura excepție sunt rândurile vechi care n-aveau deloc cost: ele primesc costul nou. După salvare, pagina spune ce s-a schimbat, iar un cost care nu e număr nu-l mai șterge pe cel vechi. Casetele primesc acum oricâte zecimale, de exemplu 0,05263 din calculatorul AWB. Produsele scoase din listă nu mai pierd prețul, costul și aliasurile la fiecare salvare.",
   "/rapoarte/comenzi-la-zi"],

  ["2026-11-09", "Alocare în producție: apar toate utilajele, alegi tu",
   "Pe pagina „Alocă în producție” lista de utilaje nu mai e tăiată după fluxul comenzii: apar toate utilajele active din hală, în ordine alfabetică, cu codul lor. Nimic nu mai e preselectat, iar alocarea nu mai e refuzată pe motiv că utilajul nu e în flux. Până acum, la o comandă fără flux ales, fluxul se ghicea după denumire: la „Folie manuala 12my” ghicea „Folie debitată” și lăsa doar Extruderul și Slitterul. Lângă utilajele care au capacitatea scrisă pentru produs apar în continuare orele estimate, care se completează singure când alegi utilajul. Pe un utilaj fără estimare, câmpul Ore pornește de la 8, iar ce scrii de mână rămâne. Utilajul în standby apare marcat. Fișa de lot ghicește acum „Folie manuală” ca stretch manual și „Folie automată” ca stretch automat, nu ca folie debitată.",
   "/productie"],

  ["2026-11-09", "Comanda: branding Cash Machine sau nepersonalizate, ales obligatoriu",
   "Pe comanda nouă și la modificare alegi obligatoriu dacă produsele sunt cu branding Cash Machine sau nepersonalizate. Fără alegere, comanda nu se salvează. Alegerea apare pe pagina comenzii, pe comanda din depozit și pe comanda de producție legată de ea, ca producția să știe ce imprimă. Dacă o schimbi, intră în istoricul comenzii. Comenzile vechi și cele venite din ofertă, din calculator, din comanda zilei Sameday sau din email apar „nespecificat” până le modifică cineva; la modificare se cere și la ele.",
   "/comenzi"],

  ["2026-11-09", "Comanda citește stocul din CT-Park, iar căutarea produsului îți arată stocul fiecăruia",
   "Coloana „În stoc acum” de pe comandă citește acum stocul din CT-Park: paleții de pe raft, plus marfa recepționată care încă n-are raft. La fel citesc pagina comenzii din depozit și verificarea de la facturare. Până acum citeau tabela veche și scriau „lipsă” la marfă care stătea pe raft, ca la comanda #70. Marfa rezervată de un agent pentru alt client nu mai poate fi luată de comandă; rezervarea clientului comenzii nu o oprește. Pe comandă, în lista de căutare a produsului, sub fiecare produs scrie mic stocul din CT-Park și cât e liber după comenzi și rezervări. Dacă nu e pe stoc, scrie „fără stoc” sau cât vine și când. În Stoc la zi, producția scrisă în registru doar cu numele clientului (de exemplu „TENYSTON OFFICE SRL”) se leagă acum de client după nume și după aliasurile din Alocări. Așa se scade din comanda lui și nu mai apare promisă de două ori.",
   "/comenzi"],

  ["2026-11-09", "Stoc la zi pe produse, deschis tuturor, cu rezervări de 3 zile pe numele clientului",
   "Depozit → Stoc la zi arată acum stocul din CT-Park pe produse, nu pe paleți, și îl vede oricine are cont în ERP. Agenții îl au și în Vânzări → Stoc la zi, lângă Produse. Cine n-are Depozitul vede din el doar pagina asta și Rezervările, nu harta sau intrările. La fiecare produs scrie cât e în stoc și pe câți paleți. Scrie și cât e deja promis: comenzile deschise ale clienților, după ce a ieșit pe ele, plus marfa făcută în producție pentru un anume client. Apoi cât e rezervat de agenți și cât e liber. Tot acolo scrie ce urmează să intre: comenzile trimise la furnizori, cu cât mai e de primit și data cerută, și producția în lucru sau gata de preluat, cu termenul și clientul pentru care se face. Filtrele de sus sunt pe categorie (produse finite, intermediare, consumabile, materie primă) și pe „Cu stoc liber”, „Rezervate”, „Promise pe comenzi”, „Urmează să intre”. Căutarea merge pe produs, cod, lot și client, iar fiecare coloană are filtrul ca în Excel. Agenții și administratorii au butonul „Rezervă”: alegi clientul din listă (obligatoriu) și cantitatea, cel mult cât e liber. Rezervarea ține 3 zile, iar pe produs apare „rezervat de agentul Y pentru clientul X”, cu cantitatea și termenul. Clienții cu facturi trecute de scadență nu pot primi rezervări. Când clientul pune comanda cu produsul, rezervarea se închide singură ca fructificată; fără comandă în 3 zile, se eliberează singură. Înainte de termen o poate elibera doar agentul ei sau un administrator, cu motiv scris. Toate rezervările sunt în tabul „Rezervări”: active, nefructificate (expirate și eliberate, cu motivul) și fructificate (cu comanda). Vederea veche, pe paleți, cu lotul, locul, furnizorul și prețul, e la un clic: „Pe paleți”.",
   "/stocuri/ct-park/stoc"],

  ["2026-11-09", "Comanda: furnizorul se cere doar când produsul e pe stoc; altfel îl alege producția, la alocarea materialului",
   "Pe comandă, Furnizorul ales dintr-o listă nu mai e o caracteristică a produsului: la Folie stretch panoul „configurează” nu-l mai cere, deci produsul se pune pe comandă și când n-are cine să-l aleagă. Unde furnizorul e scris ca text în produs (WBVFOL01), rămâne cum era: acolo face parte din produs. După ce alegi produsul, ERP-ul se uită în CT-Park. Dacă e pe stoc și paleții au furnizorul scris, sub produs apare lista „Furnizor”, obligatorie, cu furnizorii de pe stoc și cât are fiecare; depozitul vede apoi pe comandă de pe ce paleți scoate. Dacă nu e pe stoc, sub produs scrie că furnizorul se alege în producție, iar linia pleacă fără el. În producție, pe comanda de producție și pe „Necesar de materie primă”, e caseta „Furnizorul materialului”: întâi furnizorii de pe stocul materialelor din rețetă, apoi căutare în toți furnizorii. Ce alegi acolo ajunge pe linia clientului care n-avea furnizor (scrie „din producție” și intră în istoricul comenzii) și, la recepția din producție, pe paleții care ies. Necesarul arată acum și furnizorul fiecărui palet. Când depozitul comandă de la un furnizor anume pentru o linie fără furnizor, linia îl primește și ea. La modificarea unei comenzi, liniile vechi nu sunt oprite pentru furnizor și își păstrează ce aveau.",
   "/comenzi"],

  ["2026-11-06", "Comenzi: filtre ca în Excel în capul tabelului",
   "În lista de comenzi, fiecare coloană (Nr., Client, Data, Data solicitată, Confirmată de producție, Status, Total) are un ▾ lângă nume. Din el bifezi ce vrei să vezi, cu numărul de comenzi lângă fiecare valoare, sau cauți: scrii „11.2026” și Enter păstrează doar luna noiembrie. Filtrele de pe mai multe coloane se adună, iar lista unei coloane arată doar ce a rămas după celelalte: alegi un client și la Status vezi doar statusurile lui. La date contează ziua, nu ora. Deasupra tabelului scrie câte comenzi se văd și totalul lor în lei, lângă butonul „Șterge filtrele”. Filtrul rămâne pus când intri într-o comandă și te întorci în listă; dispare doar când închizi fereastra.",
   "/comenzi"],

  ["2026-11-05", "Coduri de bare pe aviz și pe etichete; scanezi oriunde în ERP și se deschide ce ai scanat",
   "Avizul are acum cod de bare sub serie și număr, la client codul comenzii și AWB-ul transportului (când curierul i-a dat unul), iar pe fiecare linie, lângă denumire, codul produsului. Eticheta paletului din CT-Park (100 × 150, Zebra) are codul produsului și codul paletului ca bare, nu doar ca text. Eticheta A4 de ieșire are în plus codul comenzii și al avizului. Comanda către furnizor are numărul ca cod de bare, pentru recepție. Fișa produsului îi arată codul de bare și are butonul „Etichetă cu cod de bare”, o etichetă de 100 × 150 pentru cutii și rafturi. Formele codurilor: produsul, cu codul lui (fără cod, P-12); comanda, CMD-142; avizul, CHMA-1389; paletul, CT261105-0012; comanda la furnizor, CF-2026-0001. Scanarea: cu cititorul de coduri scanezi pe orice pagină din ERP (cât timp nu ești într-o căsuță de scris) și se deschide singur produsul, comanda, avizul, paletul, producția (codul de pe fișa de lot), comanda la furnizor, transportul sau AWB-ul din fulfillment. Dacă un cod se potrivește la mai multe, apare lista lor. Butonul „Scanează” din bara de sus are căsuța pentru cod și, pe telefoanele Android, „Scanează cu camera”. Se deschide doar ce ai voie să vezi: produsul scanat de cineva de la depozit duce la stocul din CT-Park. Fișa produsului arată stocul cum e: CT-Park, cu paleții și locurile lor, și separat fulfillment, fără tabelul vechi pe depozite.",
   "/scan"],

  ["2026-11-05", "Recepția duce marfa în CT-Park: pe raft, cu locul ales, sau direct la livrare",
   "Rândul de recepție nu mai cere un loc din lista veche de rafturi: depozitul e unul singur, CT-Park. După ce finalizezi recepția apare secțiunea „Unde pui marfa — CT-Park”. Pentru fiecare rând bun scrie cât a venit, cât e deja în CT-Park (paleții, cu adresa lor) și cât mai e de pus. „Pune în CT-Park” deschide Intrarea marfă cu produsul, cantitatea, lotul, prețul și furnizorul deja scrise. Tu alegi rândul, nivelul, câmpul și poziția (sau ERP-ul propune), iar la final ies etichetele paleților. „Direct la livrare” nu mai urcă marfa pe raft: deschide ieșirea din CT-Park cu marfa bifată și destinația aleasă. Pentru comanda unui client, cu avizul de însoțire; pentru fulfillment sau producție, cu eticheta de ieșire. Paleții rămân legați de recepție, deci aceeași marfă nu se poate pune sau trimite de două ori, iar stocul nu se dublează.",
   "/depozit/receptie"],

  ["2026-11-05", "Logistică: cursa se poate închide și fără transportator — ridicată de client, agent, camion propriu, dubă sau altă modalitate",
   "Pe pagina cursei, sub transportatori, e secțiunea nouă „Altfel decât cu un transportator”. Alegi cum ajunge marfa: ridicată de client, distribuită de agentul de vânzări (alegi agentul, iar cel de pe comandă e propus), camion propriu, dubă mică sau altă modalitate, unde scrii liber care e. Opțional se scriu mașina sau șoferul și un cost estimat. Cursa trece pe „alocată”, iar în coada logisticii, la „Cu cine”, scrie cum pleacă marfa. Când o ridică clientul nu mai e „Pe drum”, ci un singur buton, „Ridicată — clientul a luat marfa”, care o închide. Comanda clientului trece pe „livrată” singură, ca la transportatori. „Schimbă modalitatea” o readuce la „de alocat”.",
   "/logistica"],

  ["2026-11-05", "Codul produsului: caracteristică cu text liber (furnizor, denumire), din care codul ia primele 2–3 litere",
   "În Configurări → Codul produsului, o caracteristică poate fi acum și „text liber”. La produs scrii ce vrei, de exemplu numele furnizorului, iar în cod intră primele 2 sau 3 litere, cât setezi tu. „S.C.” din fața numelui de firmă se sare. La categoria nouă de produs e și pornirea „furnizor + denumire (text liber)”: din WBV GmbH · Folie aluminiu iese codul WBVFOL01. Primele litere nu sunt unice, așa că la final codul primește un număr de ordine: alt produs cu aceleași litere devine WBVFOL02. Produsul existent se recunoaște după tot textul scris, nu după litere. „S.C. WBV GMBH · folie aluminiu” cade pe WBVFOL01 și nu se mai face a doua oară, iar o comandă cade pe el. La Produs nou și pe comandă, căsuța de text are sugestii: ce s-a mai scris și, la Furnizor, furnizorii din Parteneri. Un cod scris de mână care arată la fel nu e lovit. Numele produsului e denumirea, fără furnizor („Folie aluminiu”); bifa nouă „intră în denumire” se poate schimba la fiecare caracteristică. Când numele scris la Furnizor e o firmă din Parteneri, produsul se leagă de ea și o vezi pe fișa produsului.",
   "/configurari/cod-produs"],

  ["2026-11-05", "Comanda zilnică Sameday se face singură când se urcă ziua, iar Gabi are raportul Sameday",
   "Când se urcă o zi în raportul Comenzi Sameday (din „Comenzi aprobate” sau din AWB-uri), ERP-ul face singur comanda zilei pentru DELIVERY SOLUTIONS S.A., cu produsele și prețurile zilei, cum o scria Gabi de mână. Comanda are numărul „Sameday zz.ll.aaaa”, data cerută e ziua respectivă, iar agentul e cel de pe ultima comandă a clientului. O zi are o singură comandă: dacă ziua se urcă a doua oară, de Gabi sau automat, chiar și în aceeași clipă, nu apare a doua comandă. Dacă la a doua urcare cifrele s-au schimbat, comanda se pune la zi cât timp e încă „nouă”, iar schimbările intră în istoricul ei. O comandă confirmată nu mai e rescrisă de un import. Dacă Gabi a scris deja de mână comanda zilei, ERP-ul o ia pe aceea și nu face alta. Produsele din raport care nu sunt legate la nomenclator nu pot intra pe comandă, iar pagina de după urcare le spune pe nume. În Utilizatori e bifa nouă „Comenzi Sameday (doar raportul)”: cine o are vede și urcă raportul Sameday, fără celelalte rapoarte. Îl găsește în Comenzi → Comenzi Sameday.",
   "/rapoarte/comenzi-la-zi"],

  ["2026-11-05", "Depozit: linia deja comandată are butonul verde „✓ Comandat”",
   "Pe comanda unui client, în depozit, butonul „Comandă” al unei linii devine verde și scrie „✓ Comandat” după ce ai cerut marfa pentru ea, de la un terț sau din producție. Dedesubt scrie ce s-a cerut, de unde, în ce stare e cererea, când și cine a cerut-o. Dacă mai apeși o dată, ERP-ul te întreabă înainte, cu totalul deja comandat pe linie, ca marfa să nu se comande de două ori. O cerere anulată sau refuzată nu mai ține butonul verde. Când comanda zilei Sameday se pune la zi dintr-un import, liniile își păstrează locul, deci butonul verde rămâne pe ele.",
   "/depozit"],

  ["2026-11-05", "Comanda către furnizor: orarul de descărcare și totul în engleză pentru furnizorii din afară",
   "Pe PDF și în email apare singur orarul de descărcare: luni – vineri, 09:00 – 17:30 (în engleză: Monday to Friday). La furnizorii din afară, adică cei cu CIF care nu începe cu RO, cum e WBV (DE…), butonul „Export PDF” și emailul pornesc direct în engleză. Varianta în română rămâne la un click. Versiunea în engleză e tradusă toată: etichetele, unitățile (rolă → roll, buc → pcs, palet → pallet, cutie → box, bax → case) și adresa firmei, cu „Romania” la final. Numerele sunt scrise englezește (84,672 role, 0.23 EUR), ca furnizorul să nu citească 84.672 drept 84 virgulă ceva. Denumirile pozițiilor rămân cum le scrieți. Tabelul de poziții din formular are acum rândurile aliniate.",
   "/procurement/comenzi"],

  ["2026-11-05", "Comanda către furnizor: moneda cu cursul vostru, lei și euro, PDF și modificare cu istoric",
   "Pe comanda către furnizor alegeți moneda: RON, EUR, USD sau oricare altă monedă publicată de BNR. Cursul îl puneți voi, cel negociat cu banca sau cu furnizorul. Câmpul vine completat cu cursul BNR din ziua comenzii, iar dacă îl lăsați gol se ia BNR-ul. Cursul rămâne scris pe comandă și nu se mai schimbă singur când se mișcă euro. Lângă el scrie cu cât diferă de BNR. Valoarea se calculează automat în lei, iar la comenzile în lei și în euro: pe fiecare poziție, pe comandă și în listă, unde sunt și totalurile în lei și în euro. Pe pagina comenzii sunt butoanele „Export PDF” și „PDF în engleză”: se deschide comanda gata de tipărit, din care alegeți „Salvează ca PDF”. Emailul către furnizor se poate scrie și în engleză. Butonul „Modifică comanda” schimbă furnizorul, datele, moneda, cursul, observațiile și pozițiile (adăugate, schimbate sau șterse). Îl au administratorii, depozitul, financiarul și cine a scris comanda. Tot ce se schimbă intră în istoricul de la baza comenzii: cine, ce, cum era, cum a rămas și când, în ora României. La fel crearea, trimiterea pe email, recepția și anularea. O poziție pe care a intrat deja marfă nu se poate șterge, iar o comandă anulată nu se mai modifică. Dacă modificați o comandă deja trimisă, pagina vă spune că furnizorul are încă varianta veche.",
   "/procurement/comenzi"],

  ["2026-11-05", "Categorii de produs noi, definite de voi, cu codul generat din ele",
   "În Configurări → Codul produsului e acum la vedere butonul „+ Categorie nouă de produs” (până acum era un link mic, ascuns). O categorie se face goală sau copiată după una care seamănă, cu toate caracteristicile și valorile ei. Pe pagină sunt scriși pașii: caracteristicile (care intră în cod, în ce ordine, câte cifre), apoi valorile, fiecare cu bucata ei de cod. Pagina spune ce mai lipsește și când categoria e gata de folosit, cu link direct spre Produs nou, unde codul iese singur. Dacă începutul codului e același cu al altei categorii (o copie pornește așa), apare un avertisment, fiindcă două produse diferite ar putea ieși cu același cod. Valorile se pot acum și modifica (denumire, bucată de cod, UM), nu doar adăuga și șterge, iar categoriile se pot redenumi. O categorie care are deja produse nu se șterge de tot: iese din uz, iar produsele ei rămân cum sunt.",
   "/configurari/cod-produs"],

  ["2026-11-05", "Comanda își urmează singură drumul: producție → depozit → livrare",
   "Statusul comenzii clientului merge acum pe tot drumul: nouă → în producție → producție finalizată → în stoc depozit → gata de livrare → facturată → în livrare → livrată. Când producția pune „Finalizată” (din listă sau din fișă), comanda clientului trece pe „producție finalizată”, abia când sunt gata toate comenzile ei de producție. Depozitul primește marfa automat la „De preluat din producție”: pe pagina Depozit → Comenzi deschise, pe comanda din depozit și ca bandă pe harta CT-Park. Când depozitul finalizează recepția, comanda trece pe „în stoc depozit” și agentul o poate factura. Butonul nou „Gata de livrare” din depozit o trimite în Logistică, iar pe cursa de transport sunt butoanele „Pe drum” și „Livrată”, care duc comanda pe „în livrare” și „livrată”. Fiecare pas se scrie în istoricul clientului, deci agentul îl vede fără să întrebe. Dacă producția pune „Finalizată” din greșeală și revine, comanda se întoarce, iar recepția neîncepută se anulează. O comandă de producție anulată nu mai anulează comanda clientului: o pune pe „așteaptă marfă”, iar depozitul vede cererea refuzată. Comenzile puse pe „Finalizată” înainte de schimbare apar pe pagina Producție, la admin, cu butonul „Du-le mai departe”, care le aduce la zi.",
   "/depozit"],

  ["2026-11-05", "Stoc la zi (CT-Park): export în Excel, pentru administratori",
   "Pe pagina Depozit → CT-Park → Stoc la zi, administratorii au butonul „Export Excel”. Fișierul are exact paleții de pe ecran; dacă ai pus o căutare, doar pe cei găsiți. Coloanele: categorie, marfă, cod produs, cod palet, lot, cantitate, UM, furnizor (cel dedus din facturi e marcat așa), data intrării, locul (rând, câmp, nivel), prețul de intrare pe UM, valoarea și de unde e prețul. Cantitățile, prețurile și datele sunt numere și date adevărate, deci se pot sorta, filtra și aduna în Excel. A doua foaie are totalurile pe categorii, iar a treia spune cine a scos fișierul, când și cu ce căutare. Ceilalți utilizatori nu au butonul: fișierul are furnizorii și prețurile întregului depozit.",
   "/stocuri/ct-park/stoc"],

  ["2026-11-04", "Produs nou: codul se generează singur, iar formularul are tot",
   "Butonul „+ produs nou” din Produse deschide acum configuratorul. Alegi familia și caracteristicile ei din Configurări → Codul produsului, iar codul se generează după regula familiei. Căsuța în care se scria codul de mână nu mai există. În același formular completezi și fișa produsului: denumirea (pornește din caracteristici, dar o poți schimba), categoria, gestiunea, unitatea de măsură, prețul de achiziție, costul de producție, adaosul, prețul minim, prețul de vânzare, cota de TVA și stocul minim. Nu mai trebuie să intri după aceea în Editare. Prețurile se pot scrie cu virgulă. Dacă ceva nu e bun (un preț scris greșit, o caracteristică lipsă sau un produs care există deja), formularul revine cu tot ce ai scris și cu motivul deasupra. Un produs care nu se potrivește în nicio familie se adaugă întâi ca familie nouă, în Configurări. La produsele existente, Editarea a rămas cum era.",
   "/produse/nou-cu-cod"],

  ["2026-11-03", "Configurator: hârtie (cutie sau top) și banda adezivă personalizată",
   "La „Produs nou” (din Produse și de pe comandă, „Produs nou — configurează-l”) e familia nouă „Hârtie”: alegi formatul (A4 / A3), gramajul (g/m²) și ambalarea — „Cutie (5 topuri)” sau „Top”. Cutia și topul sunt produse diferite, cu coduri diferite (ex. HCA4080C și HCA4080T), iar unitatea de măsură se pune singură: cutie sau top, orice scria în căsuța de UM. La banda adezivă e câmpul nou, obligatoriu, „Personalizare”: Nepersonalizată, Personalizată FRAGIL sau Personalizată custom cu 1–4 culori. Banda nepersonalizată își păstrează codul de până acum, deci comanda cade pe produsul existent; FRAGIL și custom au coduri proprii (…F, …C1–C4). Dacă nu alegi personalizarea, produsul nu se pune pe comandă. În Configurări → Codul produsului, la fiecare valoare se poate scrie și unitatea de măsură pe care o dă produsului.",
   "/produse/nou-cu-cod"],

  ["2026-11-03", "Nr. Reg. Com. al clienților: completat din ANAF, pe aviz și pe factură",
   "Fișa fiecărui partener are acum câmpul „Nr. Reg. Com.”. Pe pagina Parteneri, administratorul are butonul „Completează Reg. Com. din ANAF”: ERP-ul ia numărul după CUI, din registrul public ANAF, pentru toți partenerii români care nu-l au încă. Ce e deja scris nu se schimbă. Numărul apare pe avizul de însoțire, la client, și pleacă la SmartBill pe factură. Din SmartBill nu se poate lua, pentru că API-ul lor nu dă lista de clienți. ANAF e oricum sursa din care își ia și SmartBill datele.",
   "/parteneri"],

  ["2026-11-03", "Avizul de însoțire a mărfii, fără prețuri: automat la livrarea din depozit și manual din Avize",
   "Când scoți marfă din depozit pe o comandă de client, în loc de etichete se emite avizul de însoțire a mărfii, în formatul celui din SmartBill. Are furnizorul, clientul (nume, CIF, adresă), seria, numărul, data și numărul comenzii, iar dedesubt toate produsele care au plecat, cu denumirea întreagă, U.M. și cantitatea. Nu are prețuri, valori, TVA sau total. La ieșirea parțială, pe aviz intră doar ce a plecat. Din pagina nouă „Avize” (în Financiar și în Depozit, pentru cine are bifa „Avize”) poți face și un aviz manual: alegi clientul și adaugi produse din catalog sau scrise liber. Numerotarea e una singură pentru toate avizele și continuă de la avizele din SmartBill: seria CHMA, începând cu nr. 1389. Un aviz greșit nu se șterge: administratorul îl anulează, iar numărul lui rămâne folosit.",
   "/avize"],

  ["2026-11-03", "Eticheta de ieșire din depozit e acum o foaie A4, cu cod de bare și denumirea întreagă a produsului",
   "Când scoți paleți din depozit (spre producție, fulfillment sau o comandă), eticheta care se tipărește e acum o foaie A4, citibilă de la distanță. Are destinația cu litere mari, clientul și comanda (la livrări), denumirea completă a fiecărui produs care a plecat, cu cantitatea, și codul de bare al produsului. Jos are codul de bare al paletului (de exemplu CT261030-0058). La un palet cu mai multe produse apar toate, iar literele se micșorează ca să încapă pe foaie, fără ca vreo denumire să se taie. Eticheta de depozit rămâne de 100 × 150 mm, pentru Zebra. Un palet din care a plecat doar o parte stă tot pe raft, deci butonul „Etichetă” îi dă de acum eticheta lui de depozit, nu una de ieșire.",
   "/stocuri/ct-park/iesire"],

  ["2026-11-03", "Lead-urile se pot exporta în Excel (doar administratorii)",
   "Pe pagina Lead-uri, administratorii au butonul „↓ Export Excel”. Fișierul are toate lead-urile din filtrul pus (căutare și stadiu), nu doar cele 300 de pe ecran: nume, companie, persoană de contact, email, telefon, sursă, stadiu, agent, scor, clientul din ERP (la cele convertite), data creării, ultima activitate și observațiile. A doua foaie spune ce filtru era pus, când și de cine a fost scos. Pentru ceilalți utilizatori butonul nu apare, iar adresa exportului e refuzată.",
   "/crm/leaduri"],

  ["2026-11-03", "Comenzile clienților cu restanțe nu mai sunt blocate — doar se spune că au întârzieri la plată",
   "Un client cu facturi trecute de scadență poate primi comandă de la oricine, ca orice alt client, inclusiv din oferta acceptată. Nu mai apare „Comandă blocată”. În schimb, când alegi clientul în comanda nouă, sub căsuță scrie cu roșu „Clientul are întârzieri la plată”, cu suma trecută de scadență și câte zile are cea mai veche factură întârziată. Același mesaj stă sus pe pagina comenzii cât timp restanța există; după ce clientul plătește, dispare singur. Din emailul automat de restanță a ieșit fraza „livrările noi sunt suspendate”, fiindcă nu mai e adevărată.",
   "/comenzi"],

  ["2026-11-01", "Rețeta pentru produsele făcute în SmartBill pe mai multe bucăți (de exemplu plicurile, la mia)",
   "Pe pagina rețetei e un câmp nou: „Un bon de producție din SmartBill înseamnă … bucăți”. La produsele scrise în SmartBill la mia, cum sunt plicurile AWB C5 CM, scrii 1000. Cantitățile de acum din rețetă se împart la 1.000, iar costul se recalculează pe loc. De acum, importul din SmartBill împarte consumul la bucățile reale, deci nu mai aduce înapoi rețeta pe 1.000 citită pe un singur plic. Produsele la care nu scrii nimic rămân ca înainte.",
   "/productie/retete"],

  ["2026-10-30", "Agenții de vânzări văd stocul la zi din Depozit",
   "Agenții de vânzări au acum butonul „Depozit” în bara de sus, care îi duce direct la „Stoc la zi”: ce marfă e în depozit, câtă, când a intrat și pe ce raft stă, cu căutare după denumire, cod, lot și adresă. Restul Depozitului (harta, intrarea, mutarea, ieșirea, configurarea) nu li se deschide, iar butonul „Intrare marfă” li se vede, dar e inactiv. Ca la Cereri de preț, agentul nu vede furnizorul și prețul de intrare. Cine are bifa „Depozit” vede tot, ca până acum.",
   "/stocuri/ct-park/stoc"],

  ["2026-10-30", "Paginile folosesc toată lățimea ecranului",
   "Paginile ERP-ului nu mai stau prinse într-o coloană de 1100px la mijloc: se lățesc singure cât e fereastra, pe laptop, pe monitor lat sau pe telefon. Harta depozitului, „Tot depozitul” și tabelele mari folosesc acum tot ecranul, fără loc gol în stânga și în dreapta. Textele lungi și formularele își păstrează lățimea lor, ca să se citească ușor.",
   ""],

  ["2026-10-30", "„Tot depozitul”: toate rândurile, desenate unul sub altul",
   "Submeniu nou în Depozit: „Tot depozitul”. Toate rândurile apar unul sub altul, desenate exact ca pe pagina fiecărui rând — aceleași culori pe marfă, aceleași intervale F și L, paleții lați ca o căsuță dublă sau triplă, aceeași fișă la mouseover —, fără „Zone pe categorii”. Click pe un palet deschide pagina lui (adaugi, scoți, extinzi); click pe un loc liber te duce la intrarea de marfă cu locul ăla deja ales; click pe numele rândului deschide rândul.",
   "/stocuri/ct-park/tot"],

  ["2026-10-30", "Culori cât mai diferite între ele pe harta depozitului",
   "Culorile paleților vin acum dintr-o paletă de 40 de culori alese anume să fie cât mai diferite între ele, iar fiecare marfă din depozit primește o culoare pe care n-o mai are nicio altă marfă (cât timp sunt sub 40 de mărfuri diferite). O marfă își păstrează culoarea de la o zi la alta și pe orice rând; una nouă ia prima culoare liberă. Pe culorile închise textul e alb, pe cele deschise negru, ca să se citească.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Un palet din raft se poate extinde pe locul de lângă (sau elibera), fără să-l scoți",
   "Pe pagina paletului (click pe el pe hartă), sub butoane: „Ocupă 1 loc / 2 locuri / 3 locuri”. Un palet pus pe un singur loc se extinde pe locul de lângă sau pe următoarele două; unul pus pe trei se strânge pe două sau pe unul și eliberează restul. Implicit ia locul liber de lângă, întâi spre dreapta; se poate cere anume partea din dreapta sau din stânga. Locurile rămân lipite, în același câmp și nivel. Dacă lângă e altă marfă, un loc scos din uz sau capătul câmpului, nu se schimbă nimic și spune de ce. Paletul rămâne același — dată, lot, preț — doar adresa lui se schimbă, deci eticheta se retipărește.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Pe harta depozitului, aceeași marfă are aceeași culoare peste tot",
   "Paleții nu mai sunt colorați după categorie, ci după marfă: același cod de produs are aceeași culoare pe orice rând și pe orice nivel, așa că se vede dintr-o privire unde stă aceeași marfă. Marfa fără cod ia culoarea după denumire; un palet cu mai multe produse e gri dungat. Legenda de culori a plecat. Culorile sunt alese automat din cod, deci un produs nou primește singur culoarea lui, iar aceeași marfă o păstrează mereu.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Harta rândului: F și L pentru intervalele în plus de la bază, număr peste număr pe toate nivelurile",
   "Un rând care are la bază un interval în plus în față și/sau în spate (cum e rândul 1: unul cu un palet în față, unul cu doi paleți în spate, doar pe nivelul de jos) le arată pe desen ca F (primul) și L (ultimul), iar celelalte intervale sunt numerotate de la 1, la fel pe toate nivelurile — deci numărul de sus stă exact peste cel de jos. La rândul 1, câmpul 11 avea un singur nivel; acum are 3 × 3 ca restul, deci sus sunt 10 intervale, 1–10. Adresele locurilor (R1-02-1-1 …) rămân cele de până acum.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Click pe un palet din raft: adaugi sau scoți marfă de pe el",
   "Pe pagina paletului (se deschide cu click pe el pe hartă) sunt acum, sus, două formulare. „Adaugă marfă pe palet”: cât pui în plus pe fiecare produs de pe palet — fără preț scris, intră cu prețul paletului; cu alt preț, paletul ia media ponderată, ca valoarea lui să rămână corectă — plus „alt produs pe palet”, căutat după codul vostru, apoi după denumirea exactă (altfel rămâne scris liber). Fiecare adăugare rămâne scrisă: cine, când, cât, cu ce preț. „Scoate marfă de pe palet”: cât pleacă și cât rămâne, numărat — cele două trebuie să dea cât e în sistem —, și unde se duce (producție, fulfillment sau comanda anume). Costul iese cu prețul paletului. Dacă nu mai rămâne nimic, paletul iese din depozit și locul se eliberează; altfel stă pe loc. Ce nu se închide nu schimbă nimic și spune de ce.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Harta rândului: câmpurile stau unul sub altul, iar paletul lat e o poziție dublă sau triplă",
   "Pe harta unui rând, câmpurile nu mai pleacă spre dreapta de la un nivel la altul: un palet cu un cuvânt lung în denumire lățea tot nivelul lui, așa că pe laptop coloanele nu mai stăteau una sub alta. Acum fiecare câmp stă fix sub cel de deasupra, pe toate nivelurile, iar textul lung se rupe în căsuță (fișa de la mouseover îl arată întreg). Tot acum: un produs care ține 2 sau 3 locuri lipite se vede ca o singură căsuță dublă sau triplă, cu eticheta „1–2” sau „1–3”, nu ca două-trei căsuțe separate; marginile ei se potrivesc cu locurile de deasupra și de dedesubt.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Codul scris de voi la produs nou rămâne codul produsului peste tot",
   "Codul pe care îl scrieți la Produs nou e cel care se vede în comenzi, stoc, CT-Park, etichete și producție. Ce s-a schimbat: (1) un cod poate fi pe un singur produs — la Produs nou și la Editare, un cod care e deja pe alt produs (și codul generat din caracteristici al altuia) e refuzat, cu numele produsului care îl are, iar formularul rămâne completat; literele mici și spațiile de la capete nu fac alt cod; cele câteva coduri care stau deja pe două produse nu vă opresc să schimbați un preț, se rezolvă la Unificarea codurilor; (2) importul de produse din SmartBill nu mai pune codul lor peste al vostru — îl completează doar unde lipsește, iar câte coduri au fost păstrate apare în rezultatul importului; (3) comanda arată codul din fișa produsului, nu pe cel generat, dacă l-ați schimbat; (4) după Unificarea codurilor, paleții din CT-Park, recepțiile, ieșirile și stocul pe locuri trec pe produsul păstrat, iar „Produs nou — configurează-l” cade pe produsul păstrat, nu pe cel dezactivat.",
   "/produse"],

  ["2026-10-30", "Pe harta rândului, la mouseover pe un palet apare fișa lui",
   "Ții mouse-ul pe un loc ocupat și vezi tot despre paletul de acolo: codul, adresele (la un palet lat, toate), produsul cu codul lui, cantitatea, lotul, categoria, furnizorul, când a intrat și de câte zile stă, prețul de intrare și de unde e luat, valoarea, cine l-a pus și observațiile; la un palet cu mai multe produse, fiecare cu cantitatea lui. Click-ul duce în continuare la fișa completă a paletului. Tot acum: bara „Pune marfă pe locurile astea”, bara „Mută aici” și banda de editare pe câmp stăteau la vedere tot timpul, deși trebuiau să apară doar când alegi locuri sau când editezi raftul — bara de marfă se putea apăsa fără niciun loc ales, iar butoanele − / + ale benzii schimbă raftul pe loc. Acum apar doar când e cazul.",
   "/stocuri/ct-park"],

  ["2026-10-30", "Intrarea de marfă în CT-Park: nu mai cade, ține locul ales, și fiecare palet cu cantitatea lui",
   "„Ocupă spațiul și fă etichetele” cădea cu „cuFurnizorLaIntrare is not defined” — o variabilă din pasul dinainte —, deci nu se salva nimic, nici marfa, nici locul ales pe hartă. Reparat. Pagina de intrare are acum câte un rând pe palet: rând, nivel, câmp, poziție, câte locuri ocupă (1–3), câți paleți și cât pe palet, cu totalul sub tabel. Venit de pe hartă, rândurile sunt deja completate cu locurile alese (cele lipite = un palet lat; se pot face și paleți separați). Fără hartă, locul se scrie de mână sau se lasă gol, și ERP-ul propune locuri libere. Cu locul știut, „Adaugă marfă” pune paletul direct acolo și scoate etichetele; pagina de confirmare apare doar când ceva nu se potrivește — un loc ocupat între timp, unul care nu există, unul scris pe jumătate — și spune pe nume ce. Prețul se poate scrie cu virgulă. Pe telefon fiecare palet e o cartelă.",
   "/stocuri/ct-park/intrare"],

  ["2026-10-30", "Lista de comenzi arată data cerută de client și data confirmată de producție",
   "Două coloane noi în Comenzi: „Data solicitată” (termenul cerut de client, de pe comandă) și „Confirmată de producție”. Data confirmată e cea de azi a producției: data de livrare din comanda de producție legată, pe care producția o mută când reprogramează — nu ziua în care a confirmat. Dacă o comandă are mai multe comenzi de producție, se vede cea mai târzie, fiindcă atunci e gata toată. O dată confirmată după cea cerută de client iese pe roșu. Unde nu e încă o dată, scrie de ce: „așteaptă producția”, „refuzată de producție” sau „în producție, fără dată”.",
   "/comenzi"],

  ["2026-10-29", "Catalog prețuri pentru agenți, în Vânzări",
   "Ofertele de la furnizori, pe aceleași categorii, cu aceeași căutare și aceleași filtre ca în Procurement — dar cu prețul de vânzare (+25% peste oferta furnizorului) și fără nimic de modificat. Pe fiecare rând, butonul „Copiază” pune în clipboard articolul, specificația, prețul, cantitatea minimă și valabilitatea, gata de lipit într-o ofertă către client. Furnizorul nu apare deloc: nici coloană, nici filtru, nici în textul copiat. Pagina e făcută din același cod cu cea de la Procurement, deci o categorie sau o ofertă nouă apare în amândouă deodată. Tot acum, în Procurement se vede și specificația articolului sub nume — codul o cerea, dar n-o citea din bază.",
   "/crm/catalog-preturi"],

  ["2026-10-29", "Costul marfă din rețete e doar marfă: fără salarii, transport, energie și fără rețetele scrise pe lot",
   "Rapoartele de producție din SmartBill pun pe fiecare lot, lângă materia primă, și salariile, transportul și energia — corect pentru contabilitate, dar puntea le aducea în rețetă ca pe niște componente, deci intrau în „costul marfă”. Acum liniile astea rămân scrise în rețetă, într-o secțiune separată („Costuri ale firmei”), dar nu se mai adună la cost, nu se numără „fără cost” și nu se mai cer din depozit la necesarul de materie primă. Recunoașterea e strictă: „Folie stretch transport palet” e folie și rămâne în cost. Al doilea lucru: cardul „Cost marfă, comenzi deschise” din Producție nu mai adună comenzile a căror rețetă pare scrisă pe lot (cost pe bucată de peste trei ori prețul de vânzare). O singură rețetă, a plicurilor AWB, era scrisă pe lot — peste 40 m² de hârtie „pe un plic” — și, înmulțită cu 700.000 de plicuri, dădea 23,6 milioane din cele 23,75 de pe card. Comenzile lăsate deoparte apar sub carduri, cu link spre rețetă; pagina comenzii și necesarul spun același lucru. După reparat rețeta, comanda intră singură în total.",
   "/productie"],

  ["2026-10-29", "Factura pleacă în SmartBill cu țara, județul și localitatea clientului",
   "FCT-1 a fost refuzată de SmartBill: „țara trebuie specificată”. Fișa clientului avea doar adresa, ca un singur text. Acum are și localitate, județ și țară. La clienții importați din SmartBill ele se citesc din adresă („…, Loc.Dobridor, Jud. Dolj, Tara Romania”) și factura pleacă direct; unde adresa nu spune limpede — client fără adresă, adresă scrisă de mână, client străin —, ERP-ul le cere o singură dată, într-un formular, și le ține în fișă. Nimic ghicit nu ajunge pe factură fără să-l vadă cineva. Tot acum: factura pleacă în moneda ei (una în euro ar fi plecat în lei, cu sumele în euro) și cu unitatea de măsură a produsului, nu „buc” pe orice linie.",
   "/parteneri"],

  ["2026-10-29", "Prețul din comandă primește orice preț — și virgula",
   "O linie cu prețul 0.16005859375 făcea ca 0,16 să fie refuzat la modificare: câmpul era de tip „număr” cu pas de 0,0001, iar browserul numără pasul de la valoarea cu care pornește câmpul, deci singurele prețuri „valide” erau cele care difereau de 0.16005859375 cu câte 0,0001. Acum câmpul primește orice preț, cu virgulă sau cu punct, și îl arată cu cel mult 4 zecimale. Dacă nu atingi prețul, rămâne exact cel din bază — sub câmp scrie „în bază: …” când are mai multe zecimale decât se văd —, ca formularul să nu schimbe singur bani; ce tastezi se scrie rotunjit la 4 zecimale. „0,16” înseamnă 0,16 lei: înainte, pe un browser în engleză, devenea 16. Un preț care nu e limpede un număr („1.234,56”) e refuzat, cu linia pe care stă. Și tabelul de produse nu mai iese din casetă: formularul e mai lat, iar sub lățimea tabelului rândurile se fac cartele, ca pe telefon.",
   "/comenzi"],

  ["2026-10-28", "Facturile puse pe altă firmă decât a seriei lor se văd și se mută cu un buton",
   "Sincronizarea din SmartBill a citit o vreme firma emitentă din tabelul de clienți, unde stă și „WAREHOUSE ALL SRL”, și a pus facturi Cash Machine pe Warehouse All. Totalurile pe grup au rămas corecte, dar rapoartele pe firmă greșeau exact cu valoarea lor. În Verificări date e acum o secțiune care le arată, cu un buton care le mută pe firma seriei. A cui e o serie nu e scris în cod: se vede din date (firma care ține cel puțin 90% din facturile ei), iar pagina scrie pe ce s-a bazat — „CSHM: 3.128 pe Cash Machine, 4 pe Warehouse All”. O serie împărțită mai egal nu se atinge. Se schimbă doar firma emitentă, nicio sumă; mutarea se poate anula, iar anularea nu calcă o mutare făcută între timp de mână.",
   "/admin/date#serie-alta-firma"],

  ["2026-10-28", "Comenzile au aceeași culoare în orice pagină",
   "Roșu = nouă, neatinsă de nimeni. Albastru = în lucru la noi (confirmată, în producție). Galben = așteaptă ceva din afară (ciornă de validat, așteaptă marfă). Verde = gata (finalizată, în stoc depozit, facturată). Negru = a plecat la client (livrată, livrată parțial). Gri = anulată — era roșie până acum, dar dacă roșu înseamnă și „cere ceva de la tine” și „rând mort”, nu mai înseamnă nimic. Culorile stăteau scrise în trei locuri care nu știau unul de altul — comenzile de vânzare, registrul de producție și selectul de stare din registru — și ajunseseră să nu mai semene, așa că aceeași comandă își schimba culoarea când treceai dintr-o pagină în alta. Acum e un singur tabel, în lib/comenzi-stari.js, pe care îl citesc toate.",
   "/comenzi"],

  ["2026-10-28", "„+ Furnizor nou” pe comanda către furnizor chiar deschide ceva",
   "Butonul dispărea și părea că nu se întâmplă nimic. De fapt formularul se deschidea — dar la 1020 de pixeli, adică sub marginea de jos a ecranului, fiindcă butonul stă sus lângă lista de furnizori iar formularul e ultimul din pagină (două formulare nu se pot imbrica în HTML). Acum pagina derulează la el și intră cu cursorul în „Denumire”. În plus, „Închide” aduce butonul înapoi: până acum, odată închis, nu se mai putea adăuga niciun furnizor fără reîncărcarea paginii. Și scrie pe formular că pozițiile scrise sus se pierd la salvarea furnizorului — se salvează separat, deci pagina se reîncarcă; adaugă întâi furnizorul, apoi scrie ce comanzi.",
   "/procurement/comenzi/noua"],

  ["2026-10-27", "Fișierul de planificare lunară stă în ERP, cu versiuni",
   "Pe pagina de planificare, sus, e zona unde se urcă foaia lunii — .xlsx, .xls, .csv, .ods sau .pdf. Fiecare urcare e o versiune nouă, nu o înlocuire: cea de sus e cea validă, iar cele de dedesubt rămân, ca să se poată vedea ce scria în plan la începutul lunii și cine a schimbat ce. Se poate scrie și o notă („ce s-a schimbat”). Fișierul pleacă în Drive, într-un folder pe lună; dacă Drive nu răspunde, rămâne în ERP și pagina spune asta pe față, ca nimeni să nu creadă că e în Drive când nu e. Lunile trecute stau strânse, ca să nu crească pagina la nesfârșit. Gridurile de utilaje și oameni nu se schimbă — ele se fac tot din alocări, nu din fișier.",
   "/productie/planificare"],

  ["2026-10-27", "Patru facturi dublate de sincronizare, scoase — și cauza reparată",
   "CSHM3322, 3323, 3324 și 3325, toate din 20.10, intraseră de două ori: 81.757,76 lei de vânzări care nu existau. Cauza: sincronizarea citea firma emitentă cu o căutare peste tot textul paginii SmartBill, iar acolo, printre clienți, stă și „WAREHOUSE ALL SRL”, firmă din grup. Când potrivirea aia venea prima, lotul pleca etichetat cu firma greșită — iar cheia care recunoaște o factură deja intrată are firma în ea, deci nu se mai recunoștea nimic. Acum firma se citește din antetul SmartBill, nu din tabel; numele se potrivește indiferent cum e scrisă forma juridică („CASH MACHINE S.R.L.” = „Cash Machine SRL”); iar în ERP o factură cu aceeași serie și același număr nu se mai scrie a doua oară, oricare ar fi firma din lot. Exemplarele în plus au ieșit din calcule, nu s-au șters — se pot readuce din Verificări date.",
   "/admin/date"],

  ["2026-10-27", "Clientul nou se scrie direct din comandă, pe numele agentului",
   "Dacă firma nu e în bază, în lista de căutare apare „+ Client nou” și se deschide un formular acolo: denumire și CUI obligatorii, plus telefon, email, persoană de contact și adresă. Clientul intră pe numele agentului care îl scrie, deci apare imediat în lista lui. CUI-ul se verifică pe cifra de control — o cifră tastată strâmb face o firmă care arată ca una adevărată, și se descoperă abia la facturare. Codurile din alte țări (HU, DE) se acceptă fără verificarea noastră. Înainte de a scrie, caută dubluri după CUI și după nume curățat de forme juridice: „S.C. Sameday S.R.L.” o găsește pe „Sameday Courier SRL” în loc să facă a doua fișă. Un furnizor care începe să cumpere devine „ambele”, nu al doilea rând.",
   "/comenzi"],

  ["2026-10-27", "Comanda salvată spune că s-a salvat",
   "Sus pe pagina comenzii apare confirmarea: numărul, clientul, câte linii și totalul. La modificare scrie câte schimbări au intrat în istoric, iar dacă n-ai schimbat nimic îți spune asta — până acum pagina se schimba și atât, iar omul rămânea cu întrebarea dacă a intrat sau nu.",
   "/comenzi"],

  ["2026-10-27", "O caracteristică de cod se poate modifica, nu doar adăuga și șterge",
   "Buton „Modifică” pe fiecare rând din configurarea codului: denumire, ordine, unitate, câte cifre intră în cod, minim, maxim, dacă intră în cod, dacă e obligatorie, dacă e activă. Până acum, ca să scoți ceva din cod trebuia șters și rescris — iar dacă apucase să nască produse, ștergerea doar îl dezactiva și nu se mai putea repara deloc. Felul (listă sau număr) și familia NU se schimbă: o listă trecută pe număr și-ar lăsa valorile orfane, iar codul ar înceta să iasă fără ca nimeni să înțeleagă de ce.",
   "/configurari/cod-produs"],

  ["2026-10-27", "Folia stretch are acum Virgin / Reciclat, în cod",
   "Litera intră imediat după tip, ca la folia debitată: FSV… pentru virgin, FSR… pentru reciclat. Erau două produse diferite, cu costuri diferite, care până acum nu se puteau deosebi — ar fi stat pe aceeași linie de stoc. Produsele deja scrise își păstrează codul; doar cele noi ies cu litera în plus.",
   "/configurari/cod-produs"],

  ["2026-10-27", "O ofertă de furnizor deja salvată se poate modifica",
   "Buton „Modifică” pe fiecare ofertă din istoricul articolului: preț, furnizor, monedă, cantitate minimă, condiții, termene. Până acum un preț tastat greșit se putea doar scoate și rescris, iar istoricul rămânea cu o gaură și cu o ofertă „scoasă” pe care nimeni nu mai știa de ce. Articolul NU se schimbă de aici — o ofertă mutată ar scoate un preț dintr-un istoric și ar pune în altul unul care n-a existat.",
   "/procurement"],

  ["2026-10-27", "Folie stretch: greutatea și lungimea se calculează una din alta",
   "La configurarea unei folii stretch apare o căsuță de greutate. Scrii kilogramele și îți iese lungimea; scrii lungimea și îți iese greutatea. Lățimea e 50 cm, densitatea 0,918 g/cm³ — adică 0,000459 kg pe fiecare metru și micron. Verificat pe role reale: 23µ × 300 m dau 3,17 kg, iar 17µ × 1500 m dau 11,7 kg. Căsuța apare DOAR la familiile cu lățime fixă; la bandă adezivă, care își alege lățimea, formula ar fi ieșit de zece ori pe lângă, deci nu apare.",
   "/comenzi"],

  ["2026-10-27", "Valorile unei liste se scriu toate deodată",
   "La configurarea produsului spui câte valori are lista și le completezi pe toate într-un singur formular. Până acum se adăuga una câte una, cu o reîncărcare de pagină între ele. Două valori cu aceeași bucată de cod sunt refuzate și scrise pe ecran: ar fi însemnat două produse diferite cu același cod.",
   "/configurari/cod-produs"],

  ["2026-10-27", "Registrul de producție arată pe ce mașină merge comanda",
   "Coloană nouă, „Utilaj”, lângă stare. Apare DOAR după ce comanda a fost pusă pe „în producție” — până atunci o alocare e o intenție, nu un fapt, și se mai schimbă de două ori până pornește lotul. O comandă în producție care n-are încă nicio alocare scrie „nealocată” pe galben, ca s-o vadă cineva dimineața.",
   "/productie"],

  ["2026-10-27", "Comenzile în euro se socotesc la cursul BNR, iar prețul ține patru zecimale",
   "ERP-ul ia singur cursul oficial de pe site-ul BNR și îl ține pe zile. O comandă în euro primește cursul zilei în care a fost scrisă, ÎNGHEȚAT pe ea — altfel suma în lei s-ar schimba singură în fiecare dimineață și n-ar mai corespunde cu contabilitatea. Sub total scrie echivalentul în lei și cursul folosit. Prețul unitar acceptă acum patru zecimale: o pungă la 0,4235 lei nu încape în două, iar la 500.000 de bucăți rotunjirea pierdea 1.750 de lei pe o linie.",
   "/comenzi"],

  ["2026-10-27", "Produsul configurat se găsește acum din prima",
   "Butonul care deschide caracteristicile stătea al 41-lea în lista de rezultate, sub patruzeci de produse — practic nu-l vedea nimeni. Acum stă la vedere pe fiecare linie, sub căsuța de căutare, și a urcat primul în listă.",
   "/comenzi"],

  ["2026-10-27", "Comanda se poate modifica, și rămâne scris cine a umblat la ea",
   "Agentul pe al cărui nume stă clientul poate schimba orice comandă a lui — nu doar pe cele plasate de el. Fiecare schimbare intră într-un istoric de pe comandă: ce era, ce a rămas, cine și când. Rândurile alea nu se șterg și nu se corectează. O comandă deja facturată sau livrată se poate și ea modifica, dar îți spune întâi ce urmări are.",
   "/comenzi"],

  ["2026-10-27", "Etichetele AWB se scot în teanc, nu una câte una",
   "Bifă pe fiecare teanc, plus „Selectează tot”, „Doar neprintate” și „Niciuna”. Un buton le trimite pe toate cele bifate la imprimantă, una după alta. Dimineața, după o noapte cu șase emailuri de la Sameday, e o apăsare în loc de șase.",
   "/fulfillment/etichete"],

  ["2026-10-27", "ERP-ul se pune cu iconiță pe telefon",
   "Pe Android apare singur „Instalează aplicația”, pe iPhone e Share → „Add to Home Screen”. Se deschide pe tot ecranul, fără bara de browser. Ținând apăsat pe iconiță ai scurtături direct la Comandă nouă, Comenzi și Scadențe. Nu e o a doua aplicație de întreținut: e tot ERP-ul ăsta, deci orice se schimbă apare și pe telefon în aceeași clipă.",
   ""],

  ["2026-10-27", "Comanda, refăcută pentru telefon",
   "Sub lățimea unui telefon, fiecare linie de comandă devine o cartelă cu numele câmpului deasupra lui; cantitatea, unitatea și prețul stau pe un rând. Butoanele sunt de mărimea unui deget, iar „Salvează comanda” rămâne lipit jos, să nu-l cauți derulând. Pe laptop nu se schimbă nimic.",
   "/comenzi"],

  ["2026-10-27", "Un număr care nu încape în codul produsului se refuză",
   "O lățime de 3500 scrisă în loc de 350, într-un loc de 3 cifre, lărgea codul în tăcere: ieșea un cod de altă lungime, pe care nu-l mai găsea nimeni după. Acum se oprește, cu mesaj. Cum majoritatea familiilor n-au încă minim și maxim scrise, asta e singura plasă care prinde un zero tastat în plus.",
   "/configurari/cod-produs"],

  ["2026-10-27", "Produsul de pe comanda agentului se configurează, nu se tastează",
   "La fiecare linie e „+ Produs nou — configurează-l”: alegi familia, completezi caracteristicile obligatorii, iar codul și denumirea se scriu singure și se văd înainte de salvare. Dacă produsul mai fusese comandat, comanda cade pe ACELAȘI produs — ăsta e tot rostul codului unic, ca stocul să nu se rupă în două. Agentul nu mai poate adăuga un produs doar scriind o denumire; calea aia a rămas doar la administrator.",
   "/comenzi"],

  ["2026-10-26", "Codul produsului are familii, nu o singură listă",
   "Opt familii: folie stretch, pungă curier, sac SGR, plic AWB, sac menajer, bandă adezivă, cutie carton, folie debitată. Fiecare cu caracteristicile ei, fiindcă altfel „Grosime” de la folie s-ar fi amestecat cu „Grosime” de la cartoane. Se adaugă, se schimbă și se șterg familii din Configurări, fără deploy.",
   "/configurari/cod-produs"],

  ["2026-10-26", "Fișa de lot a trecut în engleză",
   "Toată fișa însoțitoare de lot e în engleză, cu româna pe al doilea rând, mai mic. Reprezentantul de vânzări a ieșit de pe ea.",
   "/productie"],

  ["2026-10-26", "La alocare nu mai poți alege un utilaj care n-are ce căuta pe comanda aia",
   "Lista de utilaje se taie la cele din fluxul de producție al comenzii. Regula e și pe server, nu doar în pagină.",
   "/productie"],

  ["2026-10-26", "Planificarea oamenilor pe săptămână, propusă singură",
   "Tu spui ce utilaje merg, câte schimburi și cine poate veni; sistemul împarte oamenii. Ține cont de cine știe să lucreze pe ce utilaj, de orarul fiecăruia și de schimbul din săptămâna trecută, ca să nu sară cineva din noapte în dimineață. Intervalele orare ale schimburilor se scriu de voi.",
   "/productie/program"],

  ["2026-10-26", "La alocare apar doar oamenii care știu utilajul ales",
   "Alegi întâi utilajul, apoi se deschide lista de oameni — și în ea sunt numai cei care au competența pe el și sunt în tură atunci. Verificat și pe server.",
   "/productie"],

  ["2026-10-26", "Fișa de lot arată utilajul alocat și cine poate lucra pe el",
   "Pe fiecare operație se vede utilajul și oamenii alocați, plus câți alții mai sunt calificați pe el dacă e nevoie de schimb.",
   "/productie"],

  ["2026-10-26", "Export Excel la parteneri, doar pentru administratori",
   "Două foi: partenerii cu filtrele puse pe ecran, și o foaie care scrie cum a fost scos fișierul — ca să știi peste o lună ce conține. Agenții nu văd butonul.",
   "/parteneri"],

  ["2026-10-26", "Cod de lot scurt pe fișa de producție",
   "Codul de bare de pe fișă ieșea de 70 mm și nu se citea bine printat. Acum lotul e CM-aammzz-număr, iar foaia se vede mai mare pe ecran, fără să se schimbe nimic la tipărire.",
   "/productie"],

  ["2026-10-26", "Fișa însoțitoare de lot, cu coduri de bare pe fiecare operație",
   "Fișa de producție are etapele din fluxul comenzii, parametrii pe fiecare pas, casete de bun/rebut și câte un cod de bare Code128 pe operație, scanabil de la 203 dpi în sus.",
   "/productie"],

  ["2026-10-26", "Codul unic de produs, generat din caracteristici",
   "Nu se mai scrie de mână. Din Tip + Aplicare + Culoare + Grosime + Lungime iese FSMA10200, iar denumirea se scrie singură. Dacă un cod există deja, salvarea se oprește și îți arată produsul.",
   "/configurari/cod-produs"],

  ["2026-10-26", "Stocuri: căutare pe marfă și filtru pe depozit",
   "Și peste tot în ERP, ultimele intrate apar primele — nu mai cauți la coada listei ce ai scris acum zece minute.",
   "/stocuri"],

  ["2026-10-26", "Comenzile venite pe email nu mai intră direct în registru",
   "Fac un task, nu o comandă. Starea se schimbă din listă, fără să deschizi comanda, iar coloana de furnizor nu mai ocupă jumătate de ecran.",
   "/comenzi"],

  ["2026-10-26", "Capul de tabel rămâne sus, iar tabelele late ies din coloana de text",
   "Pe un monitor larg vezi tot tabelul, nu opt coloane din optsprezece. Bara de derulare orizontală se lipește de marginea de jos a ferestrei, deci e la îndemână fără să cobori peste 400 de rânduri. Primele două coloane rămân pe loc când te duci la dreapta.",
   "/productie"],

  ["2026-10-25", "Parserul de AWB-uri Sameday, pe o rută publică",
   "Jobul de noapte îl poate lua singur. Până acum trebuia pornit de mână.",
   ""],

  ["2026-10-24", "Comenzi producție: ultimele plasate sus, și căutare după client",
   "Căutarea merge și pe numele partenerului, nu doar pe numărul comenzii.",
   "/productie"],

  ["2026-10-23", "Etichete Zebra pentru paleți și locuri de raft",
   "Eticheta unui palet sau a unui loc de raft se scoate direct din ERP, în formatul imprimantei Zebra — fără să mai treacă prin Word și fără să se lipească una peste alta la tipărire.",
   "/stocuri"],

  ["2026-10-22", "Harta depozitului: rafturi, etaje, locuri",
   "Desenată cum arată în hală. Verde liber, galben ocupat, gri blocat — trei culori, fără legendă de învățat.",
   "/stocuri"],

  ["2026-10-21", "Scadențele clientului blochează comenzi noi",
   "Un client pe roșu nu mai primește comandă de la agent. Administratorul poate trece peste, dar conștient.",
   "/scadente"],

  ["2026-10-20", "Livrarea parțială se întreabă la plasarea comenzii",
   "Nu după ce depozitul descoperă că lipsește marfă. Fără răspunsul ăsta, comanda nu se salvează.",
   "/comenzi"],

  ["2026-10-19", "Consumabilele Sameday: zile, prețuri, costuri și marjă",
   "Teancurile de etichete, cantitățile pe zi, costul luat singur din rețetă sau din ultima intrare de marfă.",
   "/fulfillment"],

  ["2026-10-17", "Calculatoare de preț: plic AWB, pungi, cutii",
   "Din materie primă, manoperă și adaos — ca să nu se mai socotească pe hârtie.",
   "/calculator/awb"],

  ["2026-10-15", "Rețete și costuri de producție pe produs",
   "Costul unui produs se recalculează singur la fiecare pornire, din rețetă sau din ultima intrare. O scumpire la furnizor se vede fără să umble cineva.",
   "/productie/retete"],

  ["2026-10-12", "Sincronizare cu SmartBill: facturi emise, încasări, furnizori",
   "Facturile emise, încasările și facturile de la furnizori intră singure în ERP, fără să le mai bată cineva a doua oară. Ce nu se potrivește rămâne la vedere, cu motivul scris pe el, în loc să fie trecut cu vederea.",
   "/admin/sincronizare"],

  ["2026-10-10", "Fluxuri de producție pe produs, cu utilaje și timpi",
   "Fiecare produs are drumul lui prin hală, iar fișa de lot și alocarea îl citesc de acolo.",
   "/fluxuri"],
];

// Rândurile, ca obiecte. Lista de mai sus e scrisă scurt ca să fie ușor de
// adăugat un rând; restul ERP-ului vrea nume, nu poziții.
function toate() {
  return LISTA.map(([data, titlu, text, unde]) => ({ data, titlu, text, unde: unde || "" }));
}

// Ultimele `n`. Vali a cerut 30 — numărul stă aici, nu împrăștiat prin pagină.
function ultimele(n) {
  const cate = Number(n) > 0 ? Math.floor(Number(n)) : 30;
  return toate().slice(0, cate);
}

// Grupate pe zi, pentru ecran: o zi cu trei lucruri nu trebuie să-și scrie
// data de trei ori.
function peZile(lista) {
  const out = [];
  for (const r of lista) {
    const ultim = out[out.length - 1];
    if (ultim && ultim.data === r.data) ultim.randuri.push(r);
    else out.push({ data: r.data, randuri: [r] });
  }
  return out;
}

module.exports = { toate, ultimele, peZile, CATE: 30 };
