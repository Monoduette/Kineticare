# Railway – mérés, költség és visszaállítás

2027. január 1. · Kineticare · production

A diagnosztika és az önkéntes robotszabály két külön bevezetési döntés.
Az éles utómérés mindkettőnél függőben van. A forgalmi és számlázási kimutatás
a tulajdonosnak átadott külön mellékletbe tartozik. Az alábbi számítási
példák a díjmodellt mutatják. Nincs automatikus erőforráscsökkentés.

## Listaár, ciklus és megtakarítás

A [Railway konténeres díjtáblája](https://docs.railway.com/pricing/plans) alapján a RAM 10 USD/GB/hó, a CPU 20 USD/vCPU/hó, a publikus kimenet 0,05 USD/GB, a kötet 0,15 USD/GB/hó. A [számlázási útmutató](https://docs.railway.com/pricing/understanding-your-bill) szerint a fizetős csomag minimuma felhasználható fogyasztásra. A havi alapdíj előre, a többlet utólag esedékes. A [díjoldal](https://docs.railway.com/pricing) a számítási erőforrásokat percben adja meg.

A tényleges fogyasztási kimutatás és a bájtmásodpercek összevetésében a decimális GB
és a 30 napos havi vetítési alap adta az egyező memóriaösszeget. A pontosabb arányt
használjuk a kerekített percdíj visszaszorzása helyett. A képlet
`MiB × 1 048 576 / 1 000 000 000 × 10 × napok / 30`.
A korábbi oszlop 1024 MiB-onként 10 USD-t feltételezett. A 365 napos érték
változatlan díjat és folyamatos átlagot feltételez.

| Átlag, MiB | Korábbi példa USD / 30 nap | Ellenőrzött egységgel USD / 30 nap | Elméleti különbség USD / 30 nap | Elméleti különbség USD / 365 nap |
|---:|---:|---:|---:|---:|
| 1012 | 9,88 | 10,61 | – | – |
| 850 | 8,30 | 8,91 | 1,70 | 20,67 |
| 800 | 7,81 | 8,39 | 2,22 | 27,05 |
| 700 | 6,84 | 7,34 | 3,27 | 39,80 |
| 600 | 5,86 | 6,29 | 4,32 | 52,56 |

A 700 MiB már 30,83% csökkenés. A 15–30%-os és a 700–850 MiB-os célsáv közös része 708,4–850 MiB. A közös sávban az elméleti különbség 1,70–3,18 USD 30 napra, illetve 20,67–38,73 USD 365 napra. A 600 MiB csak számítási példa. Az elvárt minőség és stabilitás miatt egyik érték sem kényszeríthető ki memórialimit csökkentésével.

A Pro csomag 20 USD minimuma ugyanennyi felhasználást fedez a teljes munkatérben. A naptári december és a tényleges elszámolási időszak eltér. A többi projekt, az alkalmazáson kívüli szolgáltatások, a kreditek, az esetleges kedvezmények és adók külön számolandók. A minimumot terhelő teljes fogyasztással számolva a jóváírás előtti számlahatás egyszerűsített képlete `max(20, régi) − max(20, új)`. A ténylegesen fizetendő összeg változása nulla is lehet. A külső szolgáltatók díjai nem szerepelnek ebben a modellben. Mért utólagos megtakarítás még nincs.

## Összehasonlítás

| Mérőszám | Bázis | Diagnosztika után | Robotszabály után |
| --- | --- | --- | --- |
| Számlázott RAM, CPU és kimenet | Teljes azonos UTC-ablak, minden kiszolgáló időarányos hozzájárulásával | Nincs kiadás | Nincs kiadás |
| Uptime, heap, RSS, external, ArrayBuffer | A meglévő konténermetrikából nem elérhető | Külön engedély kell a kapcsolóhoz | Azonos beállítással mérendő |
| 5xx, p50, p95, p99, képkérések, válaszbájtok | Szolgáltatás szerinti HTTP-összesítés | Nincs kiadás | Nincs kiadás |
| Új kódolások, cache-találat | A HTTP-időből nem állapítható meg | Csak a helyi labor méri | Éles adat csak külön műszerrel lenne |

A RailQL sémáját ellenőriztük, a kért tíz lekérdezés külön lefutott. A vizsgálatkor a metrikák
90, a HTTP- és alkalmazásnaplók 30 napig voltak elérhetők. Ellenőrizd az ablak kezdő- és
záróidőpontját és a `W_RANGE_CLAMPED` jelzést. Részleges eredményt ne hasonlíts teljes hónaphoz.
Az átlaghoz az összes bájtmásodpercet az ablak másodperceivel oszd. Átfedő verzióknál
a teljes költségbe mindkettő beleszámít. Azonos életkor vizsgálatához viszont a telepítések
első és utolsó részleges percét különítsd el. A p95 a teljes ablak hisztogramjából számítandó.
A HTTP-napló `tx_bytes` mezőjét és a publikus kimenetet külön mutasd ki, eltér a
megfigyelési pontjuk. A szolgáltatás és az egész környezet sem cserélhető fel.
A memóriahibára szűrt naplóban a nulla találat nem zárja ki a konténer leállását.

## Megismételhető lekérdezések

Környezet `production`, szolgáltatás `Kineticare`. Minden sort külön kell futtatni. Teljes ablakra egyetlen pontot kérj (`stepSeconds=0`), alakuláshoz egy vagy harminc perces lépést. A visszaadott lépésközt ellenőrizd. Az eltérő futásidejű példányok napi átlagait ne add össze. A telepítésenkénti sorokból keresd meg a váltásokat. Részlegesen fedett időszakot külön jelölj.

```text
metric railway.memory.byte_seconds{service=Kineticare} | sum | rate | to MiB
metric railway.memory.usage{service=Kineticare} | sum | to MiB
metric railway.cpu.time{service=Kineticare} | sum | rate
metric railway.network.tx{service=Kineticare} | sum | to GB
http{service=Kineticare client_ua:~meta-webindexer} rollup count
http{service=Kineticare path=/_next/image client_ua:~meta-webindexer} rollup count
http{service=Kineticare} rollup sum(tx_bytes) by top 20 path | to MB
http{service=Kineticare path=/_next/image} rollup histogram(upstream_req_duration) | p95
http{service=Kineticare http_status>=500} rollup count
logs{service=Kineticare ("out of memory" OR "OOMKilled" OR "heap limit")} rollup count
metric railway.memory.byte_seconds{service=Kineticare} | sum by deployment | rate | to MiB
http{service=Kineticare} rollup count
http{service=Kineticare path=/_next/image} rollup count
http{service=Kineticare client_ua:~facebookexternalhit} rollup count
http{service=Kineticare} rollup histogram(upstream_req_duration) | p95
http{service=Kineticare path=/_next/image upstream_req_duration>100ms} rollup count
http{service=Kineticare path=/_next/image client_ua:~meta-webindexer} rollup sum(tx_bytes) | to MB
http{service=Kineticare path=/media/film/* client_ua:~meta-webindexer} rollup sum(tx_bytes) | to MB
```

A p50 és p99 ugyanazon hisztogram megfelelő percentilise. Az 5xx arány nevezője ugyanazon szolgáltatás összes HTTP-kérése ugyanarra az időre. A [RailQL adatforrások](https://docs.railway.com/observability/railql/data-sources) és a [hivatalos példák](https://docs.railway.com/observability/railql/cookbook) tartalmazzák az egységeket és a példánybontást.

## Bevezetés és visszaállítás

1. **Diagnosztika.** Csak tulajdonosi jóváhagyással kerüljön ki a kikapcsolt monitor. A bekapcsolás külön döntés. Rögzítendő a kódverzió, az előző és az új replika indulása, az átfedés, az első mérés és az uptime. Ötpercenként egy eseményt várunk futó Node-folyamatonként. Kimaradó vagy duplikált esemény, érzékeny mező, erőforrás- vagy üzleti regresszió esetén külön jóváhagyással kapcsoljuk ki, szükség esetén állítsuk vissza az előző jó verziót. A kapcsoló változtatása is új példányt indíthat. Az alapmérés legalább 72 óra, lehetőleg hét teljes UTC-nap. Rövid vagy újraindítással megszakított ablakból nem adható végleges eredmény.
2. **Célzott robotszabály.** Csak az alapmérés után, külön engedéllyel. A két ág párhuzamos. A robotág önmagában nem tartalmazza a monitort. A külön jóváhagyott robotszabályt a diagnosztikát már tartalmazó kiadásra kell alkalmazni, majd újra tesztelni. A monitor állapota és minden más beállítás maradjon azonos. Külön figyeljük a robot gyorsítótárazásának átmeneti idejét, majd legalább hét teljes napot. A legalább 70%-os csökkenés feltétele, hogy a célzott napi átlag a bázis legfeljebb 30%-a legyen. A friss kontrollhoz is viszonyítani kell. Ellenőrizni kell a Google, az AI-keresők és a megosztási előnézetek hozzáférését. Hibás tiltásnál az önálló robotszabályt kell visszavonni. Hatástalanságnál további mérés és külön döntés kell a HTTP-védelemhez.
3. **Képek és szerver.** Egy változó egyszerre, kizárólag bizonyított okkal és új jóváhagyással. Azonos futási kor, hétköznap, cache-állapot és útvonalarány mellett mérjük a számlázott memóriát, a Node alsó szintjeit, CPU-t, kimenetet, 5xx arányt és p95-öt. A képeknél minőség, mobilnézet, Core Web Vitals és CMS-csere is ellenőrizendő. A jogosultság, pénztár, fizetés, lejátszás, adatvédelem vagy SEO hibája azonnali megállási ok. 5xx-romlás vagy összevethető ablakban érdemben romló p95 mellett nincs továbblépés. Tulajdonosi jóváhagyással az utolsó érintett változást kell visszaállítani, majd a próbákat és az azonos korú mérést megismételni. Adatbázis-visszaállítás, limitcsökkentés és időzített újraindítás nem része a tervnek.

Kiadáskor ellenőrizd a build és a meglévő migrációs lépés sikerét, a `server_start` által
jelzett commitot, az info sorok elérhetőségét és az `/admin`, `/kurzusok` válaszait.
Visszalépéskor csak az aktuális adatbázissémával kompatibilis korábbi kód választható.
A visszaállított verzióra ismételd meg a működési próbákat és a hibaarány ellenőrzését.
