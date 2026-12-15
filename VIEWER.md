# Beveiligde 3D-viewer op surocad3d.com

## Hoe het werkt
- `/3d-viewer` is de publieke infopagina. Daar staat uitleg over de viewer, maar geen toegang.
- `/viewer/` is de viewer zelf. De edge function `netlify/edge-functions/viewer-toegang.mjs` laat alleen binnen:
  - de beheerder (Robin), na aanmelden op `/viewer/beheer/`;
  - klanten met een geldige persoonlijke link `/viewer/?l=…`.
  Iedereen anders wordt doorgestuurd naar `/3d-viewer`.
- Modellen staan in Netlify Blobs (opslag `surocad-viewer`), dus niet in de website-bestanden.
  Ze worden in delen van 4 MB opgeladen en gedownload via `netlify/functions/viewer-api.mjs`.
  Bij elke download wordt de link opnieuw gecontroleerd.

## Eenmalig instellen in Netlify
1. Project configuration → Environment variables → **Add a variable**
   - Key: `VIEWER_WACHTWOORD`
   - Value: een sterk wachtwoord van minstens 12 tekens (bij voorkeur 20 of meer)
   - Scope: minstens **Functions**
2. Start een nieuwe deploy (Deploys → Trigger deploy), want een variabele werkt pas na een deploy.
Zolang het wachtwoord niet ingesteld is, blijft de viewer dicht (melding 503).
Als je het wachtwoord wijzigt, word je overal afgemeld. Klantlinks blijven gewoon werken.

## Dagelijks gebruik
1. Ga naar `https://surocad3d.com/viewer/beheer/` en meld je aan.
2. **Model opladen**: geef een naam die de klant te zien krijgt en kies het bestand (glb, ifc, gltf, fbx of obj).
3. **+ Klantlink**: geef de naam van de klant en een geldigheidsduur. De link wordt meteen gekopieerd. Stuur hem naar de klant.
4. **Intrekken**: de link werkt meteen niet meer, ook niet als de viewer nog openstaat.
5. **Bekijken** of **Viewer openen**: zelf gebruiken. Als beheerder heb je altijd toegang en kan je ook lokale bestanden openen.

## Opbouw
| Pad | Wat |
|---|---|
| `public/` | de website (publicatiemap) |
| `public/3d-viewer.html` | publieke infopagina |
| `public/viewer/` | de viewer (three.js 0.170, web-ifc 0.0.57, draco), afgeschermd |
| `public/viewer/beheer/` | beheerpagina |
| `netlify/edge-functions/viewer-toegang.mjs` | toegangscontrole voor `/viewer/*` |
| `netlify/functions/viewer-api.mjs` | API voor aanmelden, opladen, links en downloads |
| `netlify/shared/viewer.mjs` | ondertekende sessies en gedeelde logica |

## Kosten (Netlify Free-plan)
- Het Free-plan geeft 300 credits per maand. Je kan niet extra betalen en krijgt dus nooit een rekening.
  Zijn de credits op, dan wordt de **hele site** gepauzeerd tot de volgende maand.
- Wat credits kost:
  - een productiedeploy: 15 credits;
  - bandbreedte: 20 credits per GB;
  - aanvragen: 2 credits per 10.000.
- De viewer zelf is ongeveer 9 MB en wordt een week in de browser van de bezoeker bewaard.
  Modeldelen worden 30 dagen bewaard, zodat een klant die het model opnieuw opent niet opnieuw downloadt.
- Ruwe schatting: een klant die voor het eerst een model van 50 MB opent, gebruikt ongeveer 60 MB, dus ruim 1 credit.
- Hou je verbruik in het oog via Netlify → Team → Usage. Comprimeer grote modellen (draco via de Revit-knop).
- Laat de GitHub-repo **publiek**. Het Free-plan kan deployen vanaf een publieke repo; bij een private repo
  kan Netlify om een betaald plan vragen.

## Projecten, versies en veiligheid
- Een **project** bevat versies (v1, v2, ...). Een klantlink hoort bij een project en toont altijd de nieuwste zichtbare versie.
- Nieuwe versie: kies het bestand. Een gelijkaardige naam (alleen de revisiecode verschilt, bv. `_C05` → `_C06`)
  wordt automatisch herkend. Anders kies je het project zelf bij "Hoort bij".
- **Naam wijzigen** past de naam aan die de klant ziet. Versies en links blijven.
- **Wissen** verplaatst een versie naar de **prullenbak**. Daar kan je ze 30 dagen terugzetten. Daarna wordt ze automatisch definitief gewist.
- **Download** geeft je het opgeladen bestand terug.
- Bewaar de originelen (Revit en glb) ook op OneDrive: de viewer is een publicatiekopie, geen backup.
