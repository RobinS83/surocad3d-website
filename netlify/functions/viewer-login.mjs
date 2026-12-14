// Aanmelden als beheerder. Aparte functie zodat Netlify het aantal pogingen streng kan beperken.
import { COOKIE_BEHEER, DUUR_BEHEER, onderteken, wachtwoord, wachtwoordKlopt, zetCookie } from "../shared/viewer.mjs";

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });

export default async (req) => {
  if (!wachtwoord()) return json({ fout: "De viewer is nog niet ingesteld." }, 503);
  if (req.method !== "POST") return json({ fout: "Enkel POST." }, 405);
  let body = {};
  try { body = await req.json(); } catch {}
  if (!(await wachtwoordKlopt(body.wachtwoord))) {
    await new Promise((r) => setTimeout(r, 1500)); // vertraagt raden
    return json({ fout: "Wachtwoord klopt niet." }, 401);
  }
  const sessie = await onderteken({ r: "beheer", exp: Math.floor(Date.now() / 1000) + DUUR_BEHEER });
  return json({ ok: true }, 200, { "set-cookie": zetCookie(COOKIE_BEHEER, sessie, DUUR_BEHEER) });
};

export const config = {
  path: "/api/viewer/aanmelden",
  // Max. 5 pogingen per minuut per IP: wachtwoord raden wordt zo onbegonnen werk.
  rateLimit: { windowLimit: 5, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
