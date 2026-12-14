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

async function doorlaten(context, extraCookie) {
  const res = await context.next();
  const h = new Headers(res.headers);
  h.set("cache-control", "private, no-store");
  h.set("x-robots-tag", "noindex, nofollow");
  h.set("referrer-policy", "no-referrer"); // de link (met sleutel) lekt niet naar andere sites
  if (extraCookie) h.append("set-cookie", extraCookie);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

export default async (req, context) => {
  if (!wachtwoord()) return new Response("De 3D-viewer is nog niet ingesteld.", { status: 503 });

  if (await isBeheerder(req)) return doorlaten(context);

  const token = new URL(req.url).searchParams.get("l");
  if (token) {
    const link = await leesLink(token);
    if (!link) return naarInfo(req, "ongeldig");
    const sessie = await onderteken({ r: "klant", l: token, exp: Math.floor(Date.now() / 1000) + DUUR_KLANT });
    return doorlaten(context, zetCookie(COOKIE_KLANT, sessie, DUUR_KLANT));
  }

  // Bestanden van de viewer (lib/...) worden opgevraagd met de cookie die bij het openen van de link gezet werd.
  const sessie = await controleer(cookieWaarde(req, COOKIE_KLANT));
  // De link wordt telkens opnieuw nagekeken: een ingetrokken link sluit de viewer meteen af.
  if (sessie?.r === "klant" && (await leesLink(sessie.l))) return doorlaten(context);

  return naarInfo(req);
};

export const config = {
  path: ["/viewer", "/viewer/*"],
  excludedPath: ["/viewer/beheer", "/viewer/beheer/*"],
};
