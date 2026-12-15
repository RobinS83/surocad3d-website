// API van de beveiligde 3D-viewer.
//
// Een PROJECT is een reeks VERSIES van hetzelfde model (v1, v2, ...). Een klantlink hoort bij een project:
// de klant ziet altijd de nieuwste zichtbare versie en kan oudere versies kiezen en vergelijken.
// Opslag: modellen/<id>.json = één versie {id, project, versie, naam, bestand, grootte, delen, klaar, zichtbaar, gemaakt}
//         (oude modellen zonder 'project' zijn v1 van een project met hun eigen id)
//         links/<token> = {project (of oud: model), klant, gemaakt, vervalt}
//
// Publiek (met een geldige persoonlijke link ?l=...):
//   GET  /api/viewer/link/:token              project met de zichtbare versies (nieuwste eerst)
//   GET  /api/viewer/model/:id/deel/:n?l=...   één deel van een versie van dat project
// Beheerder (cookie na aanmelden):
//   POST /api/viewer/afmelden  ·  GET /api/viewer/ik
//   GET  /api/viewer/modellen                  projecten met hun versies en links
//   POST /api/viewer/modellen {naam, bestand, grootte, project?}   nieuwe versie (project = id van bestaand project) of nieuw project
//   PUT  /api/viewer/modellen/:id/deel/:n      één deel opladen (ruwe bytes)
//   POST /api/viewer/modellen/:id/klaar        versie vrijgeven
//   PATCH /api/viewer/modellen/:id {zichtbaar} versie tonen aan of verbergen voor de klant
//   DELETE /api/viewer/modellen/:id            versie naar de prullenbak (30 dagen terug te zetten)
//   DELETE /api/viewer/modellen/:id?definitief=1   versie meteen definitief wissen (enkel vanuit de prullenbak)
//   POST /api/viewer/modellen/:id/terugzetten  versie uit de prullenbak halen
//   PATCH /api/viewer/projecten/:id {naam?, map?}  project hernoemen en/of in een map steken (alle versies)
//   POST /api/viewer/mappen {naam, ouder}  ·  PATCH /api/viewer/mappen/:id {naam?, ouder?}  ·  DELETE /api/viewer/mappen/:id
//   POST /api/viewer/links {map, klant, dagen, rol}  link voor een hele map (klant ziet alle modellen erin, ook in submappen)
//   PATCH /api/viewer/links/:token {rol}       andere rol voor een link
//   POST /api/viewer/rollen {naam, rechten}  ·  PATCH /api/viewer/rollen/:id  ·  DELETE /api/viewer/rollen/:id
// Rechten per rol: versies (oudere versies zien + vergelijken), download (bestand downloaden), eigen (eigen bestanden openen).
//   GET  /api/viewer/model/:id                 versie + alle versies van het project (om zelf te bekijken)
//   POST /api/viewer/links {model, klant, dagen}   nieuwe link voor het project van dat model
//   DELETE /api/viewer/links/:token            link intrekken
import {
  COOKIE_BEHEER, COOKIE_KLANT, DEEL_GROOTTE, isBeheerder, leesLink, opslag, wachtwoord, willekeurig, zetCookie,
} from "../shared/viewer.mjs";

const MAX_GROOTTE = 2 * 1024 ** 3; // 2 GB per versie
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
const fout = (status, melding) => json({ fout: melding }, status);
const geldigId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(id);
const projectVan = (m) => m.project || m.id;
const versieInfo = (m) => ({ id: m.id, versie: m.versie || 1, naam: m.naam, bestand: m.bestand, grootte: m.grootte, delen: m.delen, gemaakt: m.gemaakt });
const zichtbaar = (m) => m.klaar && m.zichtbaar !== false && !m.verwijderd;
const PRULLENBAK_DAGEN = 30;

async function leesModel(id) {
  if (!geldigId(id)) return null;
  return opslag().get(`modellen/${id}.json`, { type: "json" });
}
async function alleModellen() {
  const s = opslag();
  const { blobs } = await s.list({ prefix: "modellen/" });
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
}
// Versies van een project; standaard zonder die in de prullenbak.
async function versiesVan(project, ookWeg = false) {
  return (await alleModellen()).filter((m) => projectVan(m) === project && (ookWeg || !m.verwijderd)).sort((a, b) => (b.versie || 1) - (a.versie || 1));
}
async function definitiefWissen(model) {
  const s = opslag();
  await Promise.all((await delenVan(model.id)).map((k) => s.delete(k)));
  await s.delete(`modellen/${model.id}.json`);
  // Was dit de laatste versie van het project (ook in de prullenbak), dan vervallen ook de links.
  if (!(await versiesVan(projectVan(model), true)).length) {
    const links = (await alleLinks()).filter((l) => l.project === projectVan(model));
    await Promise.all(links.map((l) => s.delete("links/" + l.token)));
  }
}
// ---------- rollen ----------
const STANDAARD_ROLLEN = [
  { id: "kijker", naam: "Kijker", rechten: { versies: false, download: false, eigen: false } },
  { id: "klant", naam: "Klant", rechten: { versies: true, download: false, eigen: false } },
  { id: "partner", naam: "Partner", rechten: { versies: true, download: true, eigen: true } },
];
const RECHTEN = ["versies", "download", "eigen"];
async function alleRollen() {
  const s = opslag();
  const { blobs } = await s.list({ prefix: "rollen/" });
  if (!blobs.length) { await Promise.all(STANDAARD_ROLLEN.map((r) => s.setJSON(`rollen/${r.id}.json`, r))); return STANDAARD_ROLLEN.map((r) => ({ ...r })); }
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
}
// Rechten van een link: zijn rol, of 'Klant' als de rol niet (meer) bestaat.
async function rechtenVan(link) {
  const rollen = await alleRollen();
  const rol = rollen.find((r) => r.id === link.rol) || rollen.find((r) => r.id === "klant") || rollen[0] || STANDAARD_ROLLEN[1];
  return { rol: rol.naam, ...STANDAARD_ROLLEN[0].rechten, ...rol.rechten };
}
const schoneRechten = (r = {}) => Object.fromEntries(RECHTEN.map((k) => [k, !!r[k]]));
async function alleMappen() {
  const s = opslag();
  const { blobs } = await s.list({ prefix: "mappen/" });
  return (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
}
// Ligt map 'id' in (of is het) map 'doel'?
function binnen(id, doel, mappen) {
  const per = new Map(mappen.map((x) => [x.id, x]));
  for (let k = 0, m = id; m && k < 50; k++) { if (m === doel) return true; m = per.get(m)?.ouder || null; }
  return false;
}
async function delenVan(id) {
  const { blobs } = await opslag().list({ prefix: `delen/${id}/` });
  return blobs.map((b) => b.key);
}
async function alleLinks() {
  const s = opslag();
  const { blobs } = await s.list({ prefix: "links/" });
  const links = await Promise.all(blobs.map(async (b) => ({ token: b.key.slice(6), ...(await s.get(b.key, { type: "json" })) })));
  return links.filter((l) => l.project || l.model || l.map).map((l) => (l.map ? l : { ...l, project: l.project || l.model }));
}

export default async (req) => {
  if (!wachtwoord()) return fout(503, "De viewer is nog niet ingesteld (VIEWER_WACHTWOORD ontbreekt of is korter dan 12 tekens).");

  const url = new URL(req.url);
  const pad = url.pathname.replace(/^\/api\/viewer\/?/, "").split("/").filter(Boolean);
  const m = req.method;
  const s = opslag();

  if (pad[0] === "afmelden" && m === "POST") {
    const h = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
    h.append("set-cookie", zetCookie(COOKIE_BEHEER, "", 0));
    h.append("set-cookie", zetCookie(COOKIE_KLANT, "", 0));
    return new Response('{"ok":true}', { headers: h });
  }

  const beheer = await isBeheerder(req);
  if (pad[0] === "ik" && m === "GET") return json({ beheer });

  // ---------- klant: project achter een link ----------
  if (pad[0] === "link" && pad[1] && m === "GET") {
    const link = await leesLink(pad[1]);
    if (!link) return fout(404, "Deze link is niet (meer) geldig.");
    const rechten = await rechtenVan(link), beperk = (vs) => (rechten.versies ? vs : vs.slice(0, 1));
    if (link.map) {
      const mappen = await alleMappen(), wortel = mappen.find((x) => x.id === link.map);
      if (!wortel) return fout(404, "Deze link is niet (meer) geldig.");
      const per = new Map();
      for (const v of (await alleModellen()).filter(zichtbaar)) { const p = projectVan(v); if (!per.has(p)) per.set(p, []); per.get(p).push(v); }
      const projecten = [...per].map(([id, vs]) => { vs.sort((a, b) => (b.versie || 1) - (a.versie || 1)); return { id, naam: vs[0].naam, map: vs[0].map || null, versies: beperk(vs).map(versieInfo) }; });
      const opNaam = (a, b) => a.naam.localeCompare(b.naam, "nl");
      const boom = (mapId, diepte = 0) => ({
        mappen: diepte > 20 ? [] : mappen.filter((x) => x.ouder === mapId).sort(opNaam).map((x) => ({ id: x.id, naam: x.naam, ...boom(x.id, diepte + 1) })),
        projecten: projecten.filter((x) => x.map === mapId).sort(opNaam),
      });
      return json({ type: "map", naam: wortel.naam, rechten, ...boom(wortel.id) });
    }
    const versies = (await versiesVan(link.project || link.model)).filter(zichtbaar);
    if (!versies.length) return fout(404, "Deze link is niet (meer) geldig.");
    return json({ ...versieInfo(versies[0]), rechten, versies: beperk(versies).map(versieInfo) });
  }

  // ---------- versie downloaden (klant met link of beheerder) ----------
  if (pad[0] === "model" && pad[1] && m === "GET") {
    const model = await leesModel(pad[1]);
    if (!model || !model.klaar || (model.verwijderd && !beheer)) return fout(404, "Model niet gevonden.");
    if (!beheer) {
      const link = await leesLink(url.searchParams.get("l"));
      let ok = link && zichtbaar(model) && (link.map ? !!model.map && binnen(model.map, link.map, await alleMappen()) : (link.project || link.model) === projectVan(model));
      if (ok && !(await rechtenVan(link)).versies) ok = (await versiesVan(projectVan(model))).filter(zichtbaar)[0]?.id === model.id; // enkel de nieuwste
      if (!ok) return fout(403, "Geen toegang.");
    }
    if (pad.length === 2) {
      const versies = (await versiesVan(projectVan(model))).filter((v) => v.klaar && (beheer || zichtbaar(v)));
      return json({ ...versieInfo(model), versies: versies.map(versieInfo) });
    }
    if (pad[2] === "deel" && /^\d+$/.test(pad[3] || "")) {
      const n = Number(pad[3]);
      if (n >= model.delen) return fout(404, "Deel bestaat niet.");
      const data = await s.get(`delen/${model.id}/${n}`, { type: "arrayBuffer" });
      if (!data) return fout(404, "Deel ontbreekt.");
      // Een deel verandert nooit (nieuwe versie = nieuw id): de browser mag het bewaren. Spaart bandbreedte.
      return new Response(data, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=2592000, immutable" } });
    }
    return fout(404, "Onbekende vraag.");
  }

  // ---------- alles hieronder enkel voor de beheerder ----------
  if (!beheer) return fout(401, "Meld je eerst aan.");

  if (pad[0] === "modellen") {
    if (pad.length === 1 && m === "GET") {
      let modellen = await alleModellen();
      // Prullenbak opruimen: ouder dan 30 dagen = definitief weg.
      const grens = Date.now() - PRULLENBAK_DAGEN * 86_400_000;
      for (const x of modellen.filter((x) => x.verwijderd && x.verwijderd < grens)) await definitiefWissen(x);
      modellen = await alleModellen();
      const prullenbak = modellen.filter((x) => x.verwijderd).map((x) => ({ ...x, versie: x.versie || 1, wegOp: x.verwijderd + PRULLENBAK_DAGEN * 86_400_000 }))
        .sort((a, b) => b.verwijderd - a.verwijderd);
      modellen = modellen.filter((x) => !x.verwijderd);
      const links = await alleLinks(), per = new Map();
      for (const x of modellen) { const p = projectVan(x); if (!per.has(p)) per.set(p, []); per.get(p).push({ ...x, versie: x.versie || 1, zichtbaar: x.zichtbaar !== false }); }
      const projecten = [...per].map(([id, versies]) => {
        versies.sort((a, b) => b.versie - a.versie);
        return { id, naam: versies[0].naam, map: versies[0].map || null, laatst: Math.max(...versies.map((v) => v.gemaakt)), versies,
          links: links.filter((l) => l.project === id).sort((a, b) => b.gemaakt - a.gemaakt) };
      }).sort((a, b) => b.laatst - a.laatst);
      const mappen = (await alleMappen()).map((x) => ({ ...x, links: links.filter((l) => l.map === x.id).sort((a, b) => b.gemaakt - a.gemaakt) }));
      return json({ deelGrootte: DEEL_GROOTTE, projecten, prullenbak, mappen, rollen: await alleRollen() });
    }
    if (pad.length === 1 && m === "POST") {
      let b = {};
      try { b = await req.json(); } catch {}
      const bestand = String(b.bestand || "").trim().slice(0, 200);
      const grootte = Number(b.grootte);
      const ext = bestand.split(".").pop().toLowerCase();
      let project = null, versie = 1, naam = String(b.naam || "").trim().slice(0, 120);
      if (b.project) {
        const versies = await versiesVan(String(b.project), true); // ook prullenbak: versienummers nooit hergebruiken
        if (!versies.length) return fout(400, "Dat project bestaat niet meer.");
        project = String(b.project); versie = Math.max(...versies.map((v) => v.versie || 1)) + 1; naam = naam || versies[0].naam; b.map = versies[0].map || null;
      }
      if (!naam) return fout(400, "Geef het model een naam.");
      if (!["glb", "gltf", "ifc", "fbx", "obj"].includes(ext)) return fout(400, "Enkel glb, gltf, ifc, fbx of obj.");
      if (!(grootte > 0 && grootte <= MAX_GROOTTE)) return fout(400, "Het bestand is leeg of groter dan 2 GB.");
      const id = willekeurig(12);
      const map = b.map && (await alleMappen()).some((x) => x.id === b.map) ? b.map : null;
      const model = { id, project: project || id, versie, naam, map, bestand, grootte, delen: Math.ceil(grootte / DEEL_GROOTTE), klaar: false, zichtbaar: true, gemaakt: Date.now() };
      await s.setJSON(`modellen/${id}.json`, model);
      return json({ ...model, deelGrootte: DEEL_GROOTTE }, 201);
    }
    const model = await leesModel(pad[1]);
    if (!model) return fout(404, "Model niet gevonden.");
    if (pad[2] === "deel" && /^\d+$/.test(pad[3] || "") && m === "PUT") {
      const n = Number(pad[3]);
      if (n >= model.delen) return fout(400, "Deelnummer te hoog.");
      const data = await req.arrayBuffer();
      const verwacht = n === model.delen - 1 ? model.grootte - n * DEEL_GROOTTE : DEEL_GROOTTE;
      if (data.byteLength !== verwacht) return fout(400, `Deel ${n} heeft ${data.byteLength} bytes, verwacht ${verwacht}.`);
      await s.set(`delen/${model.id}/${n}`, data);
      return json({ ok: true });
    }
    if (pad[2] === "klaar" && m === "POST") {
      const aanwezig = await delenVan(model.id);
      if (aanwezig.length !== model.delen) return fout(400, `Er zijn ${aanwezig.length} van ${model.delen} delen opgeladen.`);
      await s.setJSON(`modellen/${model.id}.json`, { ...model, klaar: true });
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "PATCH") {
      let b = {};
      try { b = await req.json(); } catch {}
      await s.setJSON(`modellen/${model.id}.json`, { ...model, zichtbaar: b.zichtbaar !== false });
      return json({ ok: true });
    }
    if (pad[2] === "terugzetten" && m === "POST") {
      const { verwijderd, ...rest } = model;
      await s.setJSON(`modellen/${model.id}.json`, rest);
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "DELETE") {
      if (url.searchParams.get("definitief") === "1" && model.verwijderd) { await definitiefWissen(model); return json({ ok: true, definitief: true }); }
      await s.setJSON(`modellen/${model.id}.json`, { ...model, verwijderd: Date.now() });
      return json({ ok: true });
    }
  }

  // Project hernoemen: de naam die de klant ziet, op alle versies (versies en links blijven).
  if (pad[0] === "projecten" && pad[1] && pad.length === 2 && m === "PATCH") {
    let b = {};
    try { b = await req.json(); } catch {}
    const wijzig = {};
    if (b.naam !== undefined) { const naam = String(b.naam || "").trim().slice(0, 120); if (!naam) return fout(400, "Geef een naam."); wijzig.naam = naam; }
    if (b.map !== undefined) { if (b.map && !(await alleMappen()).some((x) => x.id === b.map)) return fout(400, "Die map bestaat niet."); wijzig.map = b.map || null; }
    const versies = await versiesVan(pad[1], true);
    if (!versies.length) return fout(404, "Project niet gevonden.");
    await Promise.all(versies.map((v) => s.setJSON(`modellen/${v.id}.json`, { ...v, ...wijzig })));
    return json({ ok: true });
  }

  // ---------- mappen ----------
  if (pad[0] === "mappen") {
    let b = {};
    if (m !== "DELETE") { try { b = await req.json(); } catch {} }
    const mappen = await alleMappen();
    const bestaat = (id) => !id || mappen.some((x) => x.id === id);
    if (pad.length === 1 && m === "POST") {
      const naam = String(b.naam || "").trim().slice(0, 120);
      if (!naam) return fout(400, "Geef de map een naam.");
      if (!bestaat(b.ouder)) return fout(400, "Bovenliggende map bestaat niet.");
      const map = { id: willekeurig(9), naam, ouder: b.ouder || null, gemaakt: Date.now() };
      await s.setJSON(`mappen/${map.id}.json`, map);
      return json(map, 201);
    }
    const map = mappen.find((x) => x.id === pad[1]);
    if (!map) return fout(404, "Map niet gevonden.");
    if (pad.length === 2 && m === "PATCH") {
      const nieuw = { ...map };
      if (b.naam !== undefined) { const naam = String(b.naam || "").trim().slice(0, 120); if (!naam) return fout(400, "Geef een naam."); nieuw.naam = naam; }
      if (b.ouder !== undefined) {
        if (!bestaat(b.ouder)) return fout(400, "Bovenliggende map bestaat niet.");
        if (b.ouder && binnen(b.ouder, map.id, mappen)) return fout(400, "Een map kan niet in zichzelf of in een eigen submap.");
        nieuw.ouder = b.ouder || null;
      }
      await s.setJSON(`mappen/${map.id}.json`, nieuw);
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "DELETE") {
      // Inhoud schuift één niveau omhoog; links naar deze map vervallen.
      await Promise.all(mappen.filter((x) => x.ouder === map.id).map((x) => s.setJSON(`mappen/${x.id}.json`, { ...x, ouder: map.ouder || null })));
      await Promise.all((await alleModellen()).filter((v) => v.map === map.id).map((v) => s.setJSON(`modellen/${v.id}.json`, { ...v, map: map.ouder || null })));
      await Promise.all((await alleLinks()).filter((l) => l.map === map.id).map((l) => s.delete("links/" + l.token)));
      await s.delete(`mappen/${map.id}.json`);
      return json({ ok: true });
    }
  }

  if (pad[0] === "rollen") {
    let b = {};
    if (m !== "DELETE") { try { b = await req.json(); } catch {} }
    const rollen = await alleRollen();
    if (pad.length === 1 && m === "POST") {
      const naam = String(b.naam || "").trim().slice(0, 60);
      if (!naam) return fout(400, "Geef de rol een naam.");
      const rol = { id: willekeurig(6), naam, rechten: schoneRechten(b.rechten) };
      await s.setJSON(`rollen/${rol.id}.json`, rol);
      return json(rol, 201);
    }
    const rol = rollen.find((r) => r.id === pad[1]);
    if (!rol) return fout(404, "Rol niet gevonden.");
    if (pad.length === 2 && m === "PATCH") {
      const naam = b.naam !== undefined ? String(b.naam || "").trim().slice(0, 60) : rol.naam;
      if (!naam) return fout(400, "Geef een naam.");
      await s.setJSON(`rollen/${rol.id}.json`, { ...rol, naam, rechten: b.rechten ? schoneRechten(b.rechten) : rol.rechten });
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "DELETE") {
      if (rollen.length <= 1) return fout(400, "Er moet minstens één rol overblijven.");
      await s.delete(`rollen/${rol.id}.json`); // links met deze rol vallen terug op 'Klant'
      return json({ ok: true });
    }
  }

  if (pad[0] === "links") {
    if (pad.length === 1 && m === "POST") {
      let b = {};
      try { b = await req.json(); } catch {}
      const dagen = Number(b.dagen) || 0;
      let doel;
      if (b.map) {
        if (!(await alleMappen()).some((x) => x.id === b.map)) return fout(400, "Die map bestaat niet.");
        doel = { map: b.map };
      } else {
        const model = await leesModel(b.model);
        if (!model || !model.klaar) return fout(400, "Kies een opgeladen model.");
        doel = { project: projectVan(model) };
      }
      const rollen = await alleRollen();
      const link = {
        ...doel,
        rol: rollen.some((r) => r.id === b.rol) ? b.rol : "klant",
        klant: String(b.klant || "").trim().slice(0, 120) || "Zonder naam",
        gemaakt: Date.now(),
        vervalt: dagen > 0 ? Date.now() + dagen * 86_400_000 : null,
      };
      const token = willekeurig(8).slice(0, 10); // korte link: 10 tekens, 60 bits willekeur
      await s.setJSON("links/" + token, link);
      return json({ token, ...link, url: new URL("/v/" + token, req.url).href }, 201);
    }
    if (pad.length === 2 && m === "PATCH") {
      if (!/^[A-Za-z0-9_-]{10,64}$/.test(pad[1])) return fout(400, "Ongeldige link.");
      let b = {};
      try { b = await req.json(); } catch {}
      const link = await s.get("links/" + pad[1], { type: "json" });
      if (!link) return fout(404, "Link niet gevonden.");
      if (!(await alleRollen()).some((r) => r.id === b.rol)) return fout(400, "Die rol bestaat niet.");
      await s.setJSON("links/" + pad[1], { ...link, rol: b.rol });
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "DELETE") {
      if (!/^[A-Za-z0-9_-]{10,64}$/.test(pad[1])) return fout(400, "Ongeldige link.");
      await s.delete("links/" + pad[1]);
      return json({ ok: true });
    }
  }

  return fout(404, "Onbekende vraag.");
};

export const config = {
  path: ["/api/viewer/*"],
  excludedPath: ["/api/viewer/aanmelden"], // eigen functie met strengere limiet
  // Tegen massaal opvragen (bots): max. 300 vragen per minuut per IP. Een model van 400 MB = 100 delen.
  rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
