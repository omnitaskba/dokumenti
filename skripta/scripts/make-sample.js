'use strict';
// Writes sample.fountain: a short original screenplay in Bosnian ("Zadnji tramvaj", about five pages)
// that uses every element Skripta knows: title page, notes, scene headings (one with a
// forced scene number), action (also centred), characters with extensions, parentheticals, dialogue, dual
// dialogue, lyrics, scene summaries (synopses right after the heading; one scene has two paragraphs,
// .UNUTRA, KASNIJE has none), transitions, a forced page break and bold / italic / underlined text. (A shot has no
// Fountain syntax, see src/shared/README.md, so a Fountain sample cannot contain one.)
// Usage: node scripts/make-sample.js [out.fountain]   (npm run sample)
const fs = require('fs');
const path = require('path');

const SAMPLE = `Title: Zadnji tramvaj
Credit: Scenarij napisala
Author: Lejla Hodžić
Source: Prema istinitoj priči jedne zimske noći
Version: 2
Draft date: 1. 12. 2026.
Contact:
    OMNITASK d.o.o.
    Sarajevo

!FADE IN:

EXT. BAŠČARŠIJA - NOĆ

= Amra trči za zadnjim tramvajem kroz snijeg i ostaje bez njega.

Snijeg pada na prazne ulice. Golubovi spavaju na Sebilju. Iz jedne kafane još dopire svjetlo i tiha sevdalinka.

AMRA (28), u kaputu prevelikom za nju, trči niz ulicu s torbom punom papira. Jedan list joj ispadne i odleti prema Miljacki.

AMRA
(zadihano)
Ne, ne, ne! Čekaj!

Tramvaj broj tri polako kreće sa stanice. Zvono zvoni dvaput.

AMRA (CONT'D)
Molim vas! *Stanite!*

Tramvaj odlazi. Crvena svjetla nestaju iza ugla.

INT. KAFANA "KOD MUJE" - NOĆ

= U Mujinoj kafani Amra upoznaje Dinu, vozača tramvaja na kraju zadnje smjene.

= Saznaje da je njen scenarij odbijen sedam puta, a on da je njegov posao gotov.

Mala, topla prostorija. Na zidu stara slika Vijećnice. Za šankom stoji MUJO (60), brkat, briše čašu koja je već suha.

U uglu sjedi DINO (35), vozač tramvaja u uniformi, ispred njega kahva koja se odavno ohladila.

Amra ulazi, otresa snijeg s ramena.

MUJO
Zatvaramo, sestro.

AMRA
Samo da se ugrijem. Pobjegao mi je zadnji tramvaj.

DINO
(ne dižući pogled)
Nije pobjegao. Otišao je po redu vožnje. U nula sati i četrnaest.

AMRA
Vi ste vozač?

DINO
Bio sam. Do večeras.

Amra sjeda za susjedni sto. Mujo bez riječi stavlja džezvu na ringlu.

[[Ovdje možda dodati kratki flešbek na Dinin zadnji radni dan.]]

MUJO
Kahva je na kuću. Ali onda idete. Oboje.

AMRA
Hvala vam.

DINO
Hvala, Mujo.

Mujo odmahne rukom i nestane u kuhinji. Tišina. Samo radio tiho pjeva.

~Kad ja pođem na Bembašu,
~na Bembašu, na izvor vode,
~ja povedem bijelo janje,
~bijelo janje i đogata.

AMRA
Ko vas je otpustio?

DINO
Niko. Zadnja smjena. Trideset godina tramvaj, pa penzija. Rekli su mi: hvala, Dino, sretno.

AMRA
I sad sjedite ovdje.

DINO
Ne znam gdje drugo da sjedim.

Amra vadi papire iz torbe i slaže ih na stolu. Na svakom listu crveni pečat: ODBIJENO.

DINO (CONT'D)
Šta je to?

AMRA
Moj scenarij. Odbijen sedam puta.

DINO
A osmi put?

AMRA
Osmi put sam ga ostavila na stanici. Vjetar ga je odnio.

Dino se prvi put nasmije.

DINO
Onda ga je neko pročitao.

CUT TO:

EXT. LATINSKA ĆUPRIJA - NOĆ #7A#

= Na mostu spašavaju prvu stranicu scenarija i otkrivaju da ih veže Amrin otac Hasan.

Rijeka teče crna i brza ispod mosta. Na ogradi, zaglavljen, leprša Amrin list papira.

Amra i Dino stoje jedno pored drugog.

AMRA
Eno ga!

DINO
Ne idite tamo, ograda je zaleđena.

AMRA
Moram. To je prva stranica.

Amra se nagne preko ograde. Dino je uhvati za rukav.

AMRA
Pustite me!

DINO ^
Ne puštam!

Oboje se zateknu kako se smiju, mokri od snijega.

Izbliza: list papira. Na njemu, rukom napisano: _ZADNJI TRAMVAJ_. Ispod, sitnim slovima: **"Za tatu, koji je vozio trojku."**

Dino uzme list, pažljivo ga ispravi i pruži Amri.

DINO
Vaš otac je vozio trojku?

AMRA
(tiho)
Dvadeset godina. Umro je prošle zime.

DINO
Kako se zvao?

AMRA
Hasan. Hasan Begić.

Dino zastane. Dugo gleda u rijeku.

DINO
Hasan je mene naučio voziti.

> TO JE BILO DAVNO <

===

INT. TRAMVAJSKO SPREMIŠTE - NOĆ

= Dino uvodi Amru u spremište i pokazuje joj Hasanov tramvaj.

Ogromna hala puna uspavanih tramvaja. Kroz razbijeno staklo na krovu pada snijeg i svjetlo ulične lampe.

Dino otključava mala bočna vrata. Amra ulazi za njim, oprezno.

AMRA
Smijemo li mi ovdje biti?

DINO
Ja imam ključ još do jutra. Do jutra smijemo sve.

Dino prilazi starom tramvaju sa brojem 3 na čelu. Na boku, izblijedio natpis: GRAS.

DINO (CONT'D)
Ovo je bio njegov. Hasanov.

Amra dodirne hladan lim, kao da dodiruje nečiju ruku.

AMRA
Mogu li ući?

DINO
(otvara vrata)
Izvolite. Karta je besplatna.

INT. TRAMVAJ BROJ 3 - KONTINUIRANO

= U tramvaju se pale svjetla; razgovaraju o Hasanu i Amra počinje pisati novi kraj.

Drvene klupe, mjedene ručke, mirisi stare kože i ulja. Amra sjedne na prvo sjedište, odmah iza vozača.

Dino sjeda za upravljač. Ruke mu same nađu poluge.

AMRA
Tata je govorio da tramvaj ima dušu.

DINO
Govorio je i da ima tvrdoglavost. Zimi neće da krene dok mu ne kažeš lijepu riječ.

AMRA
Kakvu riječ?

DINO
To je on uvijek prešućivao.

Amra se nasmiješi. Vadi olovku i nešto zapiše na poleđini odbijenog lista.

DINO (CONT'D)
Šta pišete?

AMRA
Novi kraj.

Dino pritisne dugme. Svjetla u tramvaju zatrepere i upale se, jedno po jedno.

AMRA (CONT'D)
Radi!

DINO
Radi. Ali ne ide nigdje. Struja je samo za svjetla.

AMRA
Nije ni važno da ide.

Sjede u osvijetljenom tramvaju usred mračne hale.

AMRA
Hoćete li mi pričati o njemu?

DINO ^
Hoćete li mi pročitati scenarij?

Pauza. Oboje klimnu u isto vrijeme.

DISSOLVE TO:

INT. TRAMVAJ BROJ 3 - KASNIJE

= Dino čita scenarij i priznaje da je i on bio u tramvaju one noći vatrometa.

Papiri su rašireni po svim klupama. Dino čita, Amra gleda kroz prozor.

DINO
(čitajući naglas)
"Vozač zaustavi tramvaj nasred mosta i kaže putnicima: pogledajte gore. Niko ne pogleda."

AMRA
To se stvarno desilo. Tata je to uradio jednom, na Dan grada. Bio je vatromet.

DINO
Znam. Ja sam sjedio u zadnjem redu.

Amra se okrene prema njemu, iznenađena.

AMRA
Vi ste bili tamo?

DINO
Jedini sam pogledao gore.

.UNUTRA, KASNIJE

Dino skida kapu i stavlja je na glavu Amri. Prevelika je, pada joj preko očiju.

DINO
Trojka vam pristaje.

INT. KAFANA "KOD MUJE" - JUTRO

= Ujutro Mujo nalazi kovertu sa prvom stranicom i novim krajem.

Mujo otvara kapke. Sunce. Snijeg je prestao.

Na šanku ga čeka koverta. Na njoj piše: ZA MUJU, ZA KAHVU.

Unutra je prva stranica scenarija, i ispod, novim rukopisom: *Kraj.*

AIDA (19), Mujina unuka, ulazi sa školskom torbom.

AIDA
Dedo, ko je ostavio ovo?

MUJO
Neko ko je stigao kući.

Mujo se nasmiješi i stavi list ispod stakla, pored slike Vijećnice.

> FADE OUT.
`;

// Strings the tests and the smoke test look for.
const MARKERS = {
  title: 'Zadnji tramvaj',
  characters: ['AMRA', 'DINO', 'MUJO', 'AIDA'],
  locations: ['BAŠČARŠIJA', 'KAFANA "KOD MUJE"', 'LATINSKA ĆUPRIJA', 'TRAMVAJSKO SPREMIŠTE', 'TRAMVAJ BROJ 3'],
  lastLine: 'Mujo se nasmiješi i stavi list ispod stakla',
};

function makeSample(out) {
  fs.writeFileSync(out, SAMPLE);
  return out;
}

module.exports = { SAMPLE, MARKERS, makeSample };
if (require.main === module) {
  const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'sample.fountain'));
  makeSample(out);
  console.log('wrote', out);
}
