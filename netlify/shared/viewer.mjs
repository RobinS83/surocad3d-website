// Gedeelde logica voor de beveiligde 3D-viewer (gebruikt door de edge function en de API-functie).
// Werkt zowel in Deno (edge) als in Node 18+ (functions): enkel Web Crypto en @netlify/blobs.
import { getStore } from "@netlify/blobs";

export const COOKIE_BEHEER = "svw_beheer"; // Robin (beheerder)
export const COOKIE_KLANT = "svw_klant"; // klant die via een persoonlijke link binnenkwam
export const DUUR_BEHEER = 60 * 60 * 24 * 30; // 30 dagen
export const DUUR_KLANT = 60 * 60 * 12; // 12 uur; de link zelf blijft werken zolang hij geldig is
export const DEEL_GROOTTE = 4_000_000; // bytes per deel (onder de 4,5 MB-grens van Netlify Functions)

const enc = new TextEncoder();

export function wachtwoord() {
  const w = globalThis.Netlify?.env?.get("VIEWER_WACHTWOORD") ?? "";
  return w.length >= 12 ? w : ""; // te kort of niet ingesteld = viewer dicht
}

export const opslag = () => getStore({ name: "surocad-viewer", consistency: "strong" });

const b64url = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const vanB64url = (t) => {
  const s = atob(t.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function sleutel() {
  const w = wachtwoord();
  if (!w) return null;
  // De ondertekensleutel is afgeleid van het wachtwoord: wachtwoord wijzigen = alle sessies ongeldig.
  const ruw = await crypto.subtle.digest("SHA-256", enc.encode("surocad-viewer|" + w));
  return crypto.subtle.importKey("raw", ruw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function onderteken(inhoud) {
  const k = await sleutel();
  if (!k) throw new Error("VIEWER_WACHTWOORD ontbreekt");
  const data = b64url(enc.encode(JSON.stringify(inhoud)));
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(data));
  return data + "." + b64url(sig);
}

export async function controleer(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const k = await sleutel();
  if (!k) return null;
  const [data, sig] = token.split(".");
  try {
    const ok = await crypto.subtle.verify("HMAC", k, vanB64url(sig), enc.encode(data));
    if (!ok) return null;
    const inhoud = JSON.parse(new TextDecoder().decode(vanB64url(data)));
    if (!inhoud.exp || inhoud.exp * 1000 < Date.now()) return null;
    return inhoud;
  } catch {
    return null;
  }
}

// Vergelijkt een ingegeven wachtwoord zonder dat de rekentijd iets verraadt.
export async function wachtwoordKlopt(poging) {
  const w = wachtwoord();
  if (!w || typeof poging !== "string") return false;
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(poging)),
    crypto.subtle.digest("SHA-256", enc.encode(w)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let verschil = 0;
  for (let i = 0; i < x.length; i++) verschil |= x[i] ^ y[i];
  return verschil === 0;
}

export function cookieWaarde(req, naam) {
  const kop = req.headers.get("cookie") || "";
  for (const deel of kop.split(";")) {
    const [k, ...v] = deel.trim().split("=");
    if (k === naam) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function zetCookie(naam, waarde, maxAge) {
  return `${naam}=${encodeURIComponent(waarde)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export const isBeheerder = async (req) => (await controleer(cookieWaarde(req, COOKIE_BEHEER)))?.r === "beheer";

export const geldigLinkFormaat = (t) => typeof t === "string" && /^[A-Za-z0-9_-]{10,64}$/.test(t);

// Geeft de link terug als hij bestaat en niet vervallen is, anders null.
export async function leesLink(token) {
  if (!geldigLinkFormaat(token)) return null;
  const link = await opslag().get("links/" + token, { type: "json" });
  if (!link) return null;
  if (link.vervalt && link.vervalt < Date.now()) return null;
  return link;
}

export function willekeurig(bytes = 24) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}
