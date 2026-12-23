// Sync client, built like the one in tnaftali/tasks. The sync code is the secret: one hash of it is the blob's address,
// others are the write key and the AES-GCM key. The server only ever sees an address, a write key and encrypted bytes.
import { merge, normalize, sig } from "./logic.js";

// Shared with the tasks app's server. Every hash below starts with "groceries:", so even the same code pasted into both apps
// gives a different address and different keys: the two apps' data never share a blob.
export const API = "https://task-capture.tobias-naftali-337.workers.dev/b/";
// Backup route (on Vercel) for when the Worker is unreachable: Spanish ISPs block Cloudflare during football (LaLiga).
// After a failure the relay is used for 10 minutes. Empty url = no relay.
export const relay = { url: "https://tasks-relay-one.vercel.app/api", until: 0 };
const WORKER = API.replace(/\/b\/$/, "");
const SALT = "groceries:";

// net() throws only when no HTTP answer came (blocked, offline, timed out); an HTTP error is a real answer and is not retried.
async function route(path, opts) {
  const viaRelay = () => net(relay.url + path, opts);
  if (relay.url && Date.now() < relay.until) return viaRelay();
  try {
    return await net(WORKER + path, opts);
  } catch (e) {
    if (!relay.url) throw e;
    relay.until = Date.now() + 10 * 60e3;
    return viaRelay();
  }
}

// Every request gives up after limits.ms, so a stalled request never leaves "Syncing…" forever.
export const limits = { ms: 15000 };
const net = (url, opts = {}) => {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), limits.ms);
  return fetch(url, { ...opts, signal: ac.signal }).then(
    async (res) => { // read the body inside the timeout too
      const body = await res.text();
      clearTimeout(t);
      return { status: res.status, headers: res.headers, text: async () => body };
    },
    (e) => {
      clearTimeout(t);
      throw ac.signal.aborted ? new Error("timed out") : e;
    },
  );
};

const enc = new TextEncoder();
const b64 = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));

// 128 random bits as 22 URL-safe characters.
export const newCode = () => b64(crypto.getRandomValues(new Uint8Array(16))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const validCode = (c) => /^[A-Za-z0-9_-]{22}$/.test(c);
// Accepts a bare code or a link with #sync=<code>.
export const parseCode = (s) => {
  const c = s.trim().replace(/^.*#sync=/, "");
  return validCode(c) ? c : null;
};

// Three unrelated hashes of the code: the address, the write key and the encryption key.
export async function derive(code) {
  if (!globalThis.crypto?.subtle) throw new Error("encryption needs HTTPS or localhost");
  const hex = async (s) => [...(await sha(s))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", await sha(SALT + "key:" + code), "AES-GCM", false, ["encrypt", "decrypt"]);
  return { id: await hex(SALT + "id:" + code), wk: await hex(SALT + "w:" + code), key };
}

// base64 of IV (12 bytes) ‖ AES-GCM ciphertext of the JSON.
export async function encrypt(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}

export async function decrypt(key, text) {
  const raw = unb64(text);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12) }, key, raw.subarray(12));
  return JSON.parse(new TextDecoder().decode(pt));
}

// Pull, merge, push if the merge changed anything. Returns the merged side. Throws on failure.
// A 412 means another device pushed first, so pull again and redo the merge.
export async function sync(code, local) {
  const { id, wk, key } = await derive(code);
  for (let i = 0; i < 3; i++) {
    const res = await route("/b/" + id, { cache: "no-store" });
    let etag = '"0"', remote = null;
    if (res.status === 200) {
      etag = res.headers.get("ETag");
      remote = normalize(await decrypt(key, await res.text()));
    } else if (res.status !== 404) throw new Error(`GET ${res.status}`);
    const state = remote ? merge(local, remote) : local;
    if (remote && sig(state) === sig(remote)) return state;
    const put = await route("/b/" + id, { method: "PUT", headers: { "If-Match": etag, "X-Write-Key": wk }, body: await encrypt(key, state) });
    if (put.status === 204) return state;
    if (put.status === 413) throw new Error("list too large to sync");
    if (put.status !== 412) throw new Error(`PUT ${put.status}`);
  }
  throw new Error("busy");
}
