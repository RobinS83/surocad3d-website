// API van de beveiligde 3D-viewer.
//
// Publiek (met een geldige persoonlijke link ?l=...):
//   GET  /api/viewer/link/:token             gegevens van het model achter de link
//   GET  /api/viewer/model/:id/deel/:n?l=...  één deel van het modelbestand
// Beheerder (cookie na aanmelden):
//   POST /api/viewer/aanmelden {wachtwoord}  ·  POST /api/viewer/afmelden  ·  GET /api/viewer/ik
//   GET  /api/viewer/modellen                 modellen met hun links
//   POST /api/viewer/modellen {naam, bestand, grootte}   nieuw model, daarna de delen opladen
//   PUT  /api/viewer/modellen/:id/deel/:n     één deel opladen (ruwe bytes)
//   POST /api/viewer/modellen/:id/klaar       model vrijgeven
//   DELETE /api/viewer/modellen/:id           model, delen en links wissen
//   GET  /api/viewer/model/:id                gegevens van een model (om het zelf te bekijken)
//   POST /api/viewer/links {model, klant, dagen}   nieuwe persoonlijke link
//   DELETE /api/viewer/links/:token           link intrekken
import {
  COOKIE_BEHEER, COOKIE_KLANT, DEEL_GROOTTE, DUUR_BEHEER, isBeheerder, leesLink, onderteken, opslag,
  wachtwoord, wachtwoordKlopt, willekeurig, zetCookie,
} from "../shared/viewer.mjs";

const MAX_GROOTTE = 2 * 1024 ** 3; // 2 GB per model
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
const fout = (status, melding) => json({ fout: melding }, status);
const geldigId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(id);
const publiekModel = (m) => ({ id: m.id, naam: m.naam, bestand: m.bestand, grootte: m.grootte, delen: m.delen, gemaakt: m.gemaakt });

async function leesModel(id) {
  if (!geldigId(id)) return null;
  return opslag().get(`modellen/${id}.json`, { type: "json" });
}

async function allesVanModel(id) {
  const s = opslag();
  const { blobs } = await s.list({ prefix: `delen/${id}/` });
  return blobs.map((b) => b.key);
}

async function alleLinks() {
  const s = opslag();
  const { blobs } = await s.list({ prefix: "links/" });
  const links = await Promise.all(blobs.map(async (b) => ({ token: b.key.slice(6), ...(await s.get(b.key, { type: "json" })) })));
  return links.filter((l) => l.model);
}

export default async (req) => {
  if (!wachtwoord()) return fout(503, "De viewer is nog niet ingesteld (VIEWER_WACHTWOORD ontbreekt of is korter dan 12 tekens).");

  const url = new URL(req.url);
  const pad = url.pathname.replace(/^\/api\/viewer\/?/, "").split("/").filter(Boolean);
  const m = req.method;
  const s = opslag();

  // ---------- aanmelden ----------
  if (pad[0] === "aanmelden" && m === "POST") {
    let body = {};
    try { body = await req.json(); } catch {}
    if (!(await wachtwoordKlopt(body.wachtwoord))) {
      await new Promise((r) => setTimeout(r, 1500)); // vertraagt raden
      return fout(401, "Wachtwoord klopt niet.");
    }
    const sessie = await onderteken({ r: "beheer", exp: Math.floor(Date.now() / 1000) + DUUR_BEHEER });
    return json({ ok: true }, 200, { "set-cookie": zetCookie(COOKIE_BEHEER, sessie, DUUR_BEHEER) });
  }
  if (pad[0] === "afmelden" && m === "POST") {
    const h = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
    h.append("set-cookie", zetCookie(COOKIE_BEHEER, "", 0));
    h.append("set-cookie", zetCookie(COOKIE_KLANT, "", 0));
    return new Response('{"ok":true}', { headers: h });
  }

  const beheer = await isBeheerder(req);
  if (pad[0] === "ik" && m === "GET") return json({ beheer });

  // ---------- klant: model achter een link ----------
  if (pad[0] === "link" && pad[1] && m === "GET") {
    const link = await leesLink(pad[1]);
    const model = link && (await leesModel(link.model));
    if (!model || !model.klaar) return fout(404, "Deze link is niet (meer) geldig.");
    return json(publiekModel(model));
  }

  // ---------- model downloaden (klant met link of beheerder) ----------
  if (pad[0] === "model" && pad[1] && m === "GET") {
    const model = await leesModel(pad[1]);
    if (!model || !model.klaar) return fout(404, "Model niet gevonden.");
    if (!beheer) {
      const link = await leesLink(url.searchParams.get("l"));
      if (!link || link.model !== model.id) return fout(403, "Geen toegang.");
    }
    if (pad.length === 2) return json(publiekModel(model));
    if (pad[2] === "deel" && /^\d+$/.test(pad[3] || "")) {
      const n = Number(pad[3]);
      if (n >= model.delen) return fout(404, "Deel bestaat niet.");
      const data = await s.get(`delen/${model.id}/${n}`, { type: "arrayBuffer" });
      if (!data) return fout(404, "Deel ontbreekt.");
      // Een deel verandert nooit (nieuw model = nieuw id): de browser mag het bewaren, zodat een klant
      // die het model opnieuw opent het niet opnieuw downloadt. Dat spaart bandbreedte (Netlify-credits).
      return new Response(data, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=2592000, immutable" } });
    }
    return fout(404, "Onbekende vraag.");
  }

  // ---------- alles hieronder enkel voor de beheerder ----------
  if (!beheer) return fout(401, "Meld je eerst aan.");

  if (pad[0] === "modellen") {
    if (pad.length === 1 && m === "GET") {
      const { blobs } = await s.list({ prefix: "modellen/" });
      const modellen = (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
      const links = await alleLinks();
      modellen.sort((a, b) => b.gemaakt - a.gemaakt);
      return json({
        deelGrootte: DEEL_GROOTTE,
        modellen: modellen.map((x) => ({ ...x, links: links.filter((l) => l.model === x.id).sort((a, b) => b.gemaakt - a.gemaakt) })),
      });
    }
    if (pad.length === 1 && m === "POST") {
      let b = {};
      try { b = await req.json(); } catch {}
      const naam = String(b.naam || "").trim().slice(0, 120);
      const bestand = String(b.bestand || "").trim().slice(0, 200);
      const grootte = Number(b.grootte);
      const ext = bestand.split(".").pop().toLowerCase();
      if (!naam) return fout(400, "Geef het model een naam.");
      if (!["glb", "gltf", "ifc", "fbx", "obj"].includes(ext)) return fout(400, "Enkel glb, gltf, ifc, fbx of obj.");
      if (!(grootte > 0 && grootte <= MAX_GROOTTE)) return fout(400, "Het bestand is leeg of groter dan 2 GB.");
      const model = { id: willekeurig(12), naam, bestand, grootte, delen: Math.ceil(grootte / DEEL_GROOTTE), klaar: false, gemaakt: Date.now() };
      await s.setJSON(`modellen/${model.id}.json`, model);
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
      const aanwezig = await allesVanModel(model.id);
      if (aanwezig.length !== model.delen) return fout(400, `Er zijn ${aanwezig.length} van ${model.delen} delen opgeladen.`);
      await s.setJSON(`modellen/${model.id}.json`, { ...model, klaar: true });
      return json({ ok: true });
    }
    if (pad.length === 2 && m === "DELETE") {
      const sleutels = await allesVanModel(model.id);
      const links = (await alleLinks()).filter((l) => l.model === model.id);
      await Promise.all([...sleutels.map((k) => s.delete(k)), ...links.map((l) => s.delete("links/" + l.token))]);
      await s.delete(`modellen/${model.id}.json`);
      return json({ ok: true });
    }
  }

  if (pad[0] === "links") {
    if (pad.length === 1 && m === "POST") {
      let b = {};
      try { b = await req.json(); } catch {}
      const model = await leesModel(b.model);
      if (!model || !model.klaar) return fout(400, "Kies een opgeladen model.");
      const dagen = Number(b.dagen) || 0;
      const link = {
        model: model.id,
        klant: String(b.klant || "").trim().slice(0, 120) || "Zonder naam",
        gemaakt: Date.now(),
        vervalt: dagen > 0 ? Date.now() + dagen * 86_400_000 : null,
      };
      const token = willekeurig(24);
      await s.setJSON("links/" + token, link);
      return json({ token, ...link, url: new URL("/viewer/?l=" + token, req.url).href }, 201);
    }
    if (pad.length === 2 && m === "DELETE") {
      if (!/^[A-Za-z0-9_-]{20,64}$/.test(pad[1])) return fout(400, "Ongeldige link.");
      await s.delete("links/" + pad[1]);
      return json({ ok: true });
    }
  }

  return fout(404, "Onbekende vraag.");
};

export const config = { path: ["/api/viewer/*"] };
