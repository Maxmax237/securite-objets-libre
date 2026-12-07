import migration from '../drizzle/0002_password_profiles.sql' with {type:'text'};

// Older private pilots may still be on migration 0001 when their Worker updates.
const schemas = new WeakMap();
export async function ensureProfiles(db) {
  if (!schemas.has(db)) {
    const ready = db.prepare(migration).bind().run();
    schemas.set(db, ready);
    try { await ready; } catch (error) { schemas.delete(db); throw error; }
  }
  return schemas.get(db);
}
const encoder = new TextEncoder();
const domain = encoder.encode('securite-password-profile-v1');
const decode = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const encode = value => btoa(String.fromCharCode(...new Uint8Array(value)));
async function verifierKey(password, salt) {
  const input = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-512', salt, iterations:100000}, input, 256);
  return crypto.subtle.importKey('raw', bits, {name:'HMAC', hash:'SHA-256'}, false, ['sign','verify']);
}
export async function newVerifier(password) {
  const salt = crypto.getRandomValues(new Uint8Array(24));
  const key = await verifierKey(password, salt);
  return {salt:encode(salt), verifier:encode(await crypto.subtle.sign('HMAC', key, domain))};
}
export async function matchesPassword(profile, password) {
  const key = await verifierKey(password, decode(profile.salt));
  return crypto.subtle.verify('HMAC', key, decode(profile.verifier), domain);
}
