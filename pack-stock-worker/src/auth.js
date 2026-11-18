// Shopify session (ID) tokens for the screen inside Shopify admin.
// App Bridge gives the page a token that lasts one minute, signed with the app's client secret (HS256).
// We check: the signature, alg HS256, aud = our client id, dest = our shop, exp/nbf with a small leeway.
const LEEWAY_S = 10;

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

/** Returns the token's claims when it is valid for this shop and app, otherwise null. */
export async function verifySessionToken(token, env, nowMs = Date.now()) {
  if (!token || !env.SHOPIFY_CLIENT_SECRET || !env.SHOPIFY_CLIENT_ID || !env.SHOP) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header;
  let claims;
  let sig;
  try { header = b64urlJson(h); claims = b64urlJson(p); sig = b64urlBytes(s); } catch { return null; }
  if (header?.alg !== 'HS256') return null; // never accept "none" or anything else
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SHOPIFY_CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(`${h}.${p}`)))) return null;
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.exp !== 'number' || claims.exp < now - LEEWAY_S) return null;
  if (typeof claims.nbf === 'number' && claims.nbf > now + LEEWAY_S) return null;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(env.SHOPIFY_CLIENT_ID)) return null;
  let dest;
  let iss;
  try { dest = new URL(claims.dest).host; iss = claims.iss ? new URL(claims.iss).host : dest; } catch { return null; }
  if (dest !== env.SHOP || iss !== env.SHOP) return null;
  return claims;
}

/** For tests: make a token the way Shopify does. */
export async function signSessionToken(claims, secret) {
  const enc = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const h = enc({ alg: 'HS256', typ: 'JWT' });
  const p = enc(claims);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${h}.${p}`)));
  const s = btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${h}.${p}.${s}`;
}
