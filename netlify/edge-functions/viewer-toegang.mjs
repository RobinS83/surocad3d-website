// Poortwachter voor /viewer/*: enkel Robin (beheerder) en klanten met een geldige persoonlijke link
// krijgen de viewer en zijn bestanden. Iedereen anders gaat naar de infopagina /3d-viewer.
import {
  COOKIE_KLANT, DUUR_KLANT, controleer, cookieWaarde, isBeheerder, leesLink, onderteken, wachtwoord, zetCookie,
} from "../shared/viewer.mjs";

const naarInfo = (req, reden) => {
  const u = new URL("/3d-viewer", req.url);
  if (reden) u.searchParams.set("link", reden);
  return new Response(null, { status: 302, headers: { location: u.href, "cache-control": "no-store" } });
};

async function doorlaten(req, context, extraCookie) {
  const res = await context.next();
  const h = new Headers(res.headers);
  // Bibliotheken (lib/) mogen een week in de browser van de bezoeker blijven: scheelt bandbreedte (Netlify-credits).
  // De pagina zelf nooit, zodat de toegang bij elk bezoek opnieuw gecontroleerd wordt.
  const isLib = new URL(req.url).pathname.startsWith("/viewer/lib/");
  h.set("cache-control", isLib && res.ok ? "private, max-age=604800" : "private, no-store");
  h.set("x-robots-tag", "noindex, nofollow");
  h.set("referrer-policy", "no-referrer"); // de link (met sleutel) lekt niet naar andere sites
  if (extraCookie) h.append("set-cookie", extraCookie);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export default async (req, context) => {
  if (!wachtwoord()) return new Response("De 3D-viewer is nog niet ingesteld.", { status: 503 });

  // Korte link /v/<code>: controleren en doorsturen naar de viewer.
  const pad = new URL(req.url).pathname;
  if (pad.startsWith("/v/")) {
    const code = pad.slice(3).replace(/\/+$/, "");
    if (!(await leesLink(code))) return naarInfo(req, "ongeldig");
    return new Response(null, { status: 302, headers: { location: "/viewer/?l=" + code, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }

  if (await isBeheerder(req)) return doorlaten(req, context);

  const token = new URL(req.url).searchParams.get("l");
  if (token) {
    const link = await leesLink(token);
    if (!link) return naarInfo(req, "ongeldig");
    const sessie = await onderteken({ r: "klant", l: token, exp: Math.floor(Date.now() / 1000) + DUUR_KLANT });
    return doorlaten(req, context, zetCookie(COOKIE_KLANT, sessie, DUUR_KLANT));
  }

  // Bestanden van de viewer (lib/...) worden opgevraagd met de cookie die bij het openen van de link gezet werd.
  const sessie = await controleer(cookieWaarde(req, COOKIE_KLANT));
  // De link wordt telkens opnieuw nagekeken: een ingetrokken link sluit de viewer meteen af.
  if (sessie?.r === "klant" && (await leesLink(sessie.l))) return doorlaten(req, context);

  return naarInfo(req);
};

export const config = {
  path: ["/viewer", "/viewer/*", "/v/*"],
  excludedPath: ["/viewer/beheer", "/viewer/beheer/*"],
};
