# Nyilvános képek egyszeri újrakérése 502 után

## Milyen hibát tudunk enyhíteni?

Az átadott Railway-adatokban 2026. december 3. 00:00 és 2027. január 1. 20:53 UTC között
egyetlen 502-es válasz szerepelt a Kineticare szolgáltatásnál. Egy `GET /_next/image`
kérésnél a régi példányhoz háromszor nem sikerült időben kapcsolódni. A naplóban
15 001 ms időtartam látszik. A sor időbélyegéből önmagában nem bizonyítható, hogy a
kérés az új példány egészségellenőrzése előtt vagy után indult.

Január 1-jén UTC szerint a régi példányon 20:11:45,129-kor már nem futott
háttérfeladat. Az új `server_start` 20:11:48,325-kor, a sikeres `/admin`
20:11:50,687-kor, az aktív állapot 20:11:53,366-kor jelent meg. A régi
példányhoz rendelt hiba ideje 20:12:03,631. Ha ez záróidő, a kérés indítása
20:11:48,630-ra esik. A naplóból nem következik 15 másodperces teljes leállás.

A kapcsolat a kiszolgáló előtt akadt el. Ilyenkor a Next kódja az eredeti kérést nem
tudja újraindítani. Az egyetlen csatolt kötet melletti példányváltás, az üzemszünet
és a Railway útválasztása ettől a javítástól nem változik. **Az első 502 a Railway
peremhálózati naplójában és az 5xx arányban sikeres újrakérés esetén is megmarad.**
Az eredeti kliens típusa és az, hogy ez a konkrét kérés helyreállt volna-e, ismeretlen.

## Mi történik a látogató böngészőjében?

A `MediaImage`, a `PhotoFrieze` és a Lexical tartalomképek a közös `StorefrontImage`
komponenst használják. Ez ugyanazt a Next 16.4.6-os `next/image` elemet adja vissza.
A [Next képdokumentációja](https://nextjs.org/docs/app/api-reference/components/image)
szerint az eseménykezeléshez klienskomponens kell. A telepített verzió
`dist/client/image-component.js` fájlja `onError` prop esetén már hidratáláskor újra
beállítja a kép címét. A saját `ref` ezt csak az alábbi szűk esetben teszi meg.

1. A kép betöltése hibával fejeződött be. A már hidratálás előtt elromlott képet
   is ellenőrizzük. Sikeres betöltéskor nincs új kérés vagy időzítő.
2. A kiválasztott cím saját eredetű `/_next/image`. A beágyazott forrás csak
   `/media/`, `/assets/`, `/_next/static/media/` alatti útvonal vagy egyetlen
   fájlnév az `/api/media/file/` alatt lehet. A belső URL saját keresőparaméterrel,
   töredékkel, további kódolással vagy könyvtárváltással kimarad.
3. A böngésző [Resource Timing](https://developer.mozilla.org/docs/Web/API/PerformanceResourceTiming/responseStatus)
   bejegyzésében a legutóbbi válasz 502 volt. Hiányzó állapot, 404, 429 és öt
   másodpercnél régebbi minta esetén sincs próbálkozás. A böngésző puffere
   betelhet. Egy közel egyidejű, azonos című másik kérés nem mindig különböztethető meg.
4. Egy másodperc múlva ugyanazt az 502-es mintát ellenőrizzük. Az elemnek még a
   lapon kell lennie, változatlan `currentSrc`, `src`, `srcset` és `sizes` értékekkel,
   továbbra is hibásan. Az eredeti `src` újbóli beállításával a böngésző ismét
   a reszponzív változatot választja. Nincs új URL, gyorsítótárat megkerülő
   paraméter vagy közvetlen letöltés az eredeti, nagyobb képből.
5. Egy DOM-képelem legfeljebb egyszer próbálkozik újra. A leválasztás törli
   az időzítőt és az eseményfigyelőt. Az újracsatoláskor is érvényes korlát
   gyenge referenciával működik, így nem tartja meg az eldobott képeket.

A helyreállítás sem a képméretet, sem a feliratot nem cseréli le. A képkiválasztás
alapja a [web.dev Responsive images](https://web.dev/learn/design/responsive-images/),
a szöveges alternatíváé a [WCAG 2.2, 1.1.1 Non-text Content](https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html).
Gomb, fókusz, tipográfia, mozgás és pénztárfolyamat nem változik.

A közvetlen `img`, védett kurzusfájl, videó, HTML, fizetési kérés vagy általános
API-hívás nem kap ilyen újrapróbálkozást. JavaScript nélkül, az oldalkód letöltésének
hibájánál és a legtöbb robotnál ez nem segít. Hosszan tartó kiesésben a második
kérés is hibázhat. Egyszerre több hibás kép egyenként további kérést okozhat.

## Elkülönített ellenőrzés

A rögzített Node 24.20.0 és npm 11.19.0 mellett, kizárólag a már előkészített
helyi függőségekkel, hálózattól leválasztott környezetben futtatandó.

```sh
npm run test -- src/__tests__/image-gateway-error.test.ts src/__tests__/security/private-media-rendering.test.ts src/__tests__/security/private-media-boundaries.test.ts src/__tests__/photo-frieze.test.tsx src/__tests__/kep-helyek.test.tsx src/__tests__/cta-sav-feltoltott-kep.test.tsx
NODE_ENV=production node src/__tests__/public-image-retry.browser.mjs "$PW_INDEX"
```

A `PW_INDEX` itt a laborban telepített Playwright `index.mjs` fájlja. Ha szükséges,
a meglévő `KC_BROWSER_EXECUTABLE` a helyi Chromium végrehajtható fájljára mutathat.
A teszt minden kérést maga válaszol meg. A produkciós környezetben egyik sem szükséges.

- A hat tesztfájlban 98 próba ment át, köztük a 20 új viselkedési eset.
- Chromium 156.0.8078.159 alatt a valódi Next SSR-képen 502-es hibát idéztünk elő
  hidratálás előtt. A korábbi kódon a próba „Az 502 után a kép nem állt helyre”
  hibával bukott. A javítással a két kérés címe azonos volt, a második válasz
  után a kép betöltődött. Az `alt`, a reszponzív leírók és a 320 × 80 képpontos
  hely változatlan maradt, 320 képpont széles ablakban nem volt vízszintes túlcsordulás.
- A külön böngészős ellenpróbákban 200 és 404 esetén egyetlen kérés volt.
  Két egymás utáni 502 esetén a második kérés után leállt az ismétlés.
- Ugyanennek az egykomponenses próbának az esbuild klienscsomagja tömörítés nélkül
  243 604 → 244 686 bájt, gzip után 76 319 → 76 745 bájt. Ez a helyi próbában
  426 bájt többlet. Az éles útvonal csomagméretét és válaszidejét ebből nem lehet megadni.

## Kiadás és visszaállítás

A [Railway üzemeltetési útmutató](deploy-railway.md) szerint ellenőrizendő az új
commit, a build és az indulás. A böngészőben figyeljük az elsőre sikeres képek
kérésszámát, a megjelenést és a reszponzív változatok méretét. Az 502-es sorokat
az esetleges sikeres újrakérésektől függetlenül kell számolni. Ugyanazon útvonal
két naplósora önmagában nem bizonyítja, hogy ugyanaz a látogató helyreállt.
Képbetöltési, jogosultsági, forgalmi vagy válaszidő-romlásnál a tulajdonos
jóváhagyásával ezt a kliensoldali változást kell visszavonni és újra ellenőrizni.
Nem kell adatbázis-művelet, kötetáthelyezés, új változó vagy erőforrásmódosítás.

## Mi kell a példányváltás alatti kiesés megszüntetéséhez?

A [kötetes kiadás korlátja](https://docs.railway.com/volumes/reference) miatt a
webpéldányt előbb függetleníteni kellene a kizárólagosan csatolt tárolótól.
A `Media` képein és változatain kívül a `CourseFiles` védett állományait is
leltározni kell. A két hozzáférési kört elkülönítve, ellenőrzött mentés és
próba-visszaállítás után lehet külön dönteni a tárolási módról. Szükséges
a teljes bájtazonosság ellenőrzése, az új feltöltések visszaállítási terve és
a helyi fájlokkal dolgozó média-helyreállítás felülvizsgálata. Védett fájlhoz
továbbra is a meglévő jogosultságvizsgálaton keresztül szabad hozzáférni.
Átfedő futást csak akkor szabad tervezni, ha a migrációk és a kapcsolatkészlet
mindkét verziót elbírják, és a háttérfeladatok egyszeri feldolgozása is igazolt.
Ez a PR nem végez ilyen átállást.
