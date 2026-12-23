// Run: node --test
// The end-to-end tests use a copy of the /b/ contract of the tasks app's Worker. To run them against the real Worker code,
// point TASKS_REPO at a checkout of tnaftali/tasks: TASKS_REPO=../tasks node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { merge, normalize, sig, stamp, snapshot, sideOf, applySide, emptyState, APP, TOMB_DAYS } from "./logic.js";
import { newCode, parseCode, derive, encrypt, decrypt, sync, API, relay, limits } from "./sync.js";

relay.url = ""; // tests talk to the (fake) Worker only, unless a test sets it

const I = (id, u, extra = {}) => ({ id, name: id, needed: true, categoryId: null, quantity: 1, oneTime: false, important: false, tagIds: [], createdAt: null, u, ...extra });
const C = (id, u, extra = {}) => ({ id, name: id, color: "blue", u, ...extra });
const S = ({ items = [], categories = [], tags = [], tomb = {}, ou = { c: 0, t: 0 } } = {}) => ({ app: APP, items, categories, tags, tomb, ou });
const ids = (list) => list.map((x) => x.id).join("");
const NOW = Date.UTC(2026, 11, 23);

// ---------- merge ----------

test("merge: newest edit wins per item, new items from both sides survive", () => {
  const m = merge(S({ items: [I("x", 5, { name: "new" }), I("a", 1)] }), S({ items: [I("x", 3, { name: "old" }), I("b", 2)] }));
  assert.equal(m.items.find((i) => i.id === "x").name, "new");
  assert.deepEqual(ids(m.items).split("").sort(), ["a", "b", "x"]);
});

test("merge: a tie keeps this device's copy", () => {
  const m = merge(S({ items: [I("x", 5, { needed: false })] }), S({ items: [I("x", 5, { needed: true })] }));
  assert.equal(m.items[0].needed, false);
});

test("merge: a delete beats an older edit, a newer edit beats the delete", () => {
  assert.equal(merge(S({ items: [I("x", 2)] }), S({ tomb: { x: 5 } })).items.length, 0);
  assert.equal(merge(S({ items: [I("x", 9)] }), S({ tomb: { x: 5 } })).items.length, 1);
  assert.equal(merge(S({ categories: [C("c", 2)] }), S({ tomb: { c: 5 } })).categories.length, 0);
});

test("merge: the newer reorder sets category order, unknown ones go on top; tags order on their own", () => {
  const a = S({ categories: [C("1", 1), C("2", 1), C("3", 1)], tags: [C("x", 1), C("y", 1)], ou: { c: 10, t: 1 } });
  const b = S({ categories: [C("n", 1), C("3", 1), C("2", 1), C("1", 1)], tags: [C("y", 1), C("x", 1)], ou: { c: 5, t: 7 } });
  for (const m of [merge(a, b), merge(b, a)]) {
    assert.equal(ids(m.categories), "n123");
    assert.equal(ids(m.tags), "yx");
    assert.deepEqual(m.ou, { c: 10, t: 7 });
  }
});

test("merge: the same result from either side", () => {
  const a = S({ items: [I("a", 3), I("x", 4, { quantity: 2 })], tomb: { b: 9 } });
  const b = S({ items: [I("b", 2), I("x", 6, { quantity: 5 }), I("c", 1)] });
  assert.equal(sig(merge(a, b)).length, sig(merge(b, a)).length);
  assert.deepEqual(ids(merge(a, b).items).split("").sort(), ids(merge(b, a).items).split("").sort());
});

// ---------- normalize ----------

test("normalize: drops malformed objects and bad tombstones, keeps only synced fields", () => {
  const s = normalize({
    app: APP,
    items: [{ id: "a", name: "ok", needed: true, quantity: 99, secret: 1 }, { id: 1, name: "x" }, null, { id: "b", name: " " }, { id: "a", name: "dup" }],
    categories: [{ id: "c", name: "Veg", open: false, color: "nope" }],
    tomb: { a: "x", z: NOW },
    ou: { c: "x" },
    prefs: { theme: "dark" },
  }, NOW);
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].quantity, 20);
  assert.equal("secret" in s.items[0], false);
  assert.deepEqual(s.categories, [{ id: "c", name: "Veg", color: "blue", u: 0 }]);
  assert.deepEqual(s.tomb, { z: NOW });
  assert.deepEqual(s.ou, { c: 0, t: 0 });
  assert.equal("prefs" in s, false);
});

test("normalize: refuses a blob from another app, so it is never merged", () => {
  assert.throws(() => normalize({ tasks: [], tomb: {}, ou: 0 }), /not a Groceries\+ list/);
  assert.throws(() => normalize(null));
});

test("normalize: forgets tombstones older than 90 days", () => {
  const s = normalize(S({ tomb: { old: NOW - (TOMB_DAYS + 1) * 864e5, recent: NOW - 864e5 } }), NOW);
  assert.deepEqual(Object.keys(s.tomb), ["recent"]);
});

// ---------- stamp (edit tracking) ----------

const local = () => ({
  ...emptyState(),
  categories: [{ id: "c1", name: "Veg", open: true, color: "green" }, { id: "c2", name: "Dairy", open: true, color: "blue" }],
  tags: [{ id: "t1", name: "Costco", color: "red" }],
  items: [I("milk", undefined, { categoryId: "c2" }), I("eggs", undefined)].map((i) => (delete i.u, i)),
});

test("stamp: only what changed gets an edit time", () => {
  const s = local(), snap = snapshot(s);
  s.items[0].needed = false;
  stamp(s, snap, NOW);
  assert.equal(s.items[0].u, NOW);
  assert.equal(s.items[1].u, undefined);
  assert.equal(s.categories[0].u, undefined);
});

test("stamp: a delete leaves a tombstone, a reorder bumps ou, nothing else", () => {
  const s = local(), snap = snapshot(s);
  s.items = s.items.filter((i) => i.id !== "eggs");
  s.categories.reverse();
  stamp(s, snap, NOW);
  assert.deepEqual(s.sync.tomb, { eggs: NOW });
  assert.deepEqual(s.sync.ou, { c: NOW, t: 0 });
  assert.equal(s.categories[0].u, undefined, "a move is not an edit");
});

test("stamp: per-device changes (open/closed, theme, view) are not edits", () => {
  const s = local(), snap = snapshot(s);
  s.categories[0].open = false;
  s.prefs.theme = "dark";
  s.prefs.showAll = true;
  stamp(s, snap, NOW);
  assert.equal(s.categories[0].u, undefined);
  assert.deepEqual(s.sync, { tomb: {}, ou: { c: 0, t: 0 } });
});

test("stamp: an edit time always moves forward, even with a clock behind", () => {
  const s = local(), snap = snapshot(s);
  s.items[0].u = NOW + 5000;
  s.items[0].name = "Milk!";
  stamp(s, snap, NOW);
  assert.equal(s.items[0].u, NOW + 5001);
});

test("stamp: clear all tombstones everything, so other devices clear too", () => {
  let s = local();
  const snap = snapshot(s);
  s = emptyState();
  stamp(s, snap, NOW);
  assert.deepEqual(Object.keys(s.sync.tomb).sort(), ["c1", "c2", "eggs", "milk", "t1"]);
});

test("applySide: keeps this device's open/closed categories and prefs", () => {
  const s = local();
  s.categories[0].open = false;
  s.prefs.theme = "dark";
  applySide(s, S({ categories: [C("c1", 5, { name: "Veggies" }), C("c9", 5)], items: [I("bread", 5)] }));
  assert.deepEqual(s.categories.map((c) => [c.id, c.name, c.open]), [["c1", "Veggies", false], ["c9", "c9", true]]);
  assert.equal(s.prefs.theme, "dark");
  assert.deepEqual(ids(s.items), "bread");
});

// ---------- code and crypto ----------

test("code: 22 chars, parses from a link, rejects junk", () => {
  const c = newCode();
  assert.equal(c.length, 22);
  assert.equal(parseCode(`https://tnaftali.github.io/groceries/#sync=${c}`), c);
  assert.equal(parseCode(" " + c + " "), c);
  assert.equal(parseCode("short"), null);
});

test("crypto: round trip, wrong key fails", async () => {
  const a = await derive(newCode()), b = await derive(newCode());
  const text = await encrypt(a.key, { hi: "there" });
  assert.deepEqual(await decrypt(a.key, text), { hi: "there" });
  await assert.rejects(decrypt(b.key, text));
});

test("separate from tasks: the same code gives a different address, write key and data key", async () => {
  const code = newCode(), g = await derive(code);
  const tasksHex = (p) => createHash("sha256").update(p + code).digest("hex"); // how the tasks app derives them
  assert.notEqual(g.id, tasksHex("id:"));
  assert.notEqual(g.wk, tasksHex("w:"));
  for (const p of ["id:", "w:", "c:", "key:"]) {
    assert.notEqual(g.id, tasksHex(p));
    assert.notEqual(g.wk, tasksHex(p));
  }
  // and the data key cannot read a blob the tasks app would write
  const tasksKey = await crypto.subtle.importKey("raw", createHash("sha256").update("key:" + code).digest(), "AES-GCM", false, ["encrypt", "decrypt"]);
  await assert.rejects(decrypt(g.key, await encrypt(tasksKey, { tasks: [] })));
});

// ---------- end to end, through the Worker ----------

// The /b/ part of the tasks Worker (worker/index.js): GET → blob + ETag; PUT needs X-Write-Key (the first PUT stores it)
// and If-Match (412 on a stale version); bodies over 256 KiB → 413.
const fakeWorkerCode = {
  async fetch(req, env) {
    const reply = (body, status, headers = {}) => new Response(body, { status, headers });
    const m = new URL(req.url).pathname.match(/^\/b\/([0-9a-f]{64})$/);
    if (!m) return reply("not found", 404);
    const { value, metadata } = await env.BLOBS.getWithMetadata(m[1]);
    if (req.method === "GET") return value === null ? reply("not found", 404) : reply(value, 200, { ETag: `"${metadata?.v ?? 0}"` });
    const w = req.headers.get("X-Write-Key") ?? "";
    if (!/^[0-9a-f]{64}$/.test(w)) return reply("write key required", 401);
    const body = await req.text();
    if (body.length > 256 * 1024) return reply("too large", 413);
    if (metadata?.w && metadata.w !== w) return reply("forbidden", 403);
    const cur = metadata?.v ?? 0, want = req.headers.get("If-Match");
    if (want !== null && want.replace(/^W\//, "") !== `"${cur}"`) return reply("conflict", 412, { ETag: `"${cur}"` });
    await env.BLOBS.put(m[1], body, { metadata: { v: cur + 1, w } });
    return reply(null, 204, { ETag: `"${cur + 1}"` });
  },
};
const worker = process.env.TASKS_REPO ? (await import(`${process.env.TASKS_REPO}/worker/index.js`)).default : fakeWorkerCode;
if (process.env.TASKS_REPO) console.log("# using the real Worker from", process.env.TASKS_REPO);

function fakeWorker() {
  const kv = new Map();
  const env = {
    BLOBS: {
      async getWithMetadata(k) { const e = kv.get(k); return e ? { value: e.value, metadata: e.metadata } : { value: null, metadata: null }; },
      async get(k) { return kv.get(k)?.value ?? null; },
      async put(k, value, opts) { kv.set(k, { value, metadata: opts?.metadata }); },
    },
  };
  globalThis.fetch = (url, init) => worker.fetch(new Request(url, { ...init, headers: { Origin: "https://tnaftali.github.io", ...init?.headers } }), env);
  return kv;
}

// A device: its local state, edited and saved like app.js does (stamp on every save), synced like runSync.
function device(state = emptyState()) {
  let snap = snapshot(state);
  return {
    get state() { return state; },
    edit(fn, now) { fn(state); snap = stamp(state, snap, now); },
    async sync(code) {
      const out = await sync(code, sideOf(state));
      applySide(state, out);
      snap = snapshot(state);
    },
    names: () => state.items.map((i) => i.name).sort().join(","),
  };
}

test("two devices with existing lists: the first sync merges both, nothing is lost", async () => {
  const kv = fakeWorker(), code = newCode();
  const phone = device(local()), laptop = device({ ...emptyState(), items: [I("bread")].map((i) => (delete i.u, i)) });
  await phone.sync(code);
  await laptop.sync(code);
  await phone.sync(code);
  assert.equal(phone.names(), "bread,eggs,milk");
  assert.equal(laptop.names(), "bread,eggs,milk");
  assert.equal(laptop.state.categories.length, 2);
  assert.equal(kv.size, 1);
  for (const { value } of kv.values()) assert.ok(!value.includes("milk"), "the stored blob is not plaintext");
});

test("edits, deletes and reorders converge; the theme and open categories stay per device", async () => {
  fakeWorker();
  const code = newCode(), phone = device(local()), laptop = device();
  await phone.sync(code);
  await laptop.sync(code);
  phone.edit((s) => { s.items.find((i) => i.id === "milk").needed = false; s.prefs.theme = "dark"; s.categories[0].open = false; }, NOW);
  laptop.edit((s) => { s.items = s.items.filter((i) => i.id !== "eggs"); s.categories.reverse(); }, NOW + 1);
  await phone.sync(code);
  await laptop.sync(code);
  await phone.sync(code);
  for (const d of [phone, laptop]) {
    assert.equal(d.names(), "milk");
    assert.equal(d.state.items[0].needed, false);
    assert.equal(ids(d.state.categories), "c2c1");
  }
  assert.equal(laptop.state.prefs.theme, "system");
  assert.equal(laptop.state.categories.find((c) => c.id === "c1").open, true);
  assert.equal(phone.state.categories.find((c) => c.id === "c1").open, false);
});

test("a device opened days later does not bring back what others deleted or undo newer edits", async () => {
  fakeWorker();
  const code = newCode(), phone = device(local()), old = device();
  await phone.sync(code);
  await old.sync(code); // then the old device sits in a drawer
  phone.edit((s) => { s.items = s.items.filter((i) => i.id !== "eggs"); s.items[0].quantity = 3; }, NOW + 3 * 864e5);
  await phone.sync(code);
  old.edit((s) => s.items.push({ ...I("jam"), u: undefined }), NOW + 4 * 864e5); // edited offline before its first sync
  await old.sync(code);
  await phone.sync(code);
  for (const d of [phone, old]) {
    assert.equal(d.names(), "jam,milk");
    assert.equal(d.state.items.find((i) => i.id === "milk").quantity, 3);
  }
});

test("two devices saving at the same time: the second one pulls again and merges (412)", async () => {
  fakeWorker();
  const code = newCode(), a = device(), b = device();
  await a.sync(code);
  await b.sync(code);
  a.edit((s) => s.items.push(I("a1")), NOW);
  b.edit((s) => s.items.push(I("b1")), NOW);
  const realFetch = globalThis.fetch;
  let sneaked = false;
  globalThis.fetch = async (url, init) => { // b pushes in between a's GET and a's PUT
    if (init?.method === "PUT" && !sneaked) { sneaked = true; globalThis.fetch = realFetch; await b.sync(code); }
    return realFetch(url, init);
  };
  await a.sync(code);
  globalThis.fetch = realFetch;
  await b.sync(code);
  assert.equal(a.names(), "a1,b1");
  assert.equal(b.names(), "a1,b1");
});

test("a blob at the address that is not a Groceries+ list is never merged or overwritten", async () => {
  const kv = fakeWorker(), code = newCode(), { id, wk, key } = await derive(code);
  await fetch(API + id, { method: "PUT", headers: { "X-Write-Key": wk, "If-Match": '"0"' }, body: await encrypt(key, { tasks: [{ id: "t", text: "x" }] }) });
  const before = kv.get(id).value;
  await assert.rejects(device(local()).sync(code), /not a Groceries\+ list/);
  assert.equal(kv.get(id).value, before);
});

test("the Worker is unreachable: falls back to the relay for 10 minutes", async () => {
  fakeWorker();
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = (url, init) => {
    seen.push(url.split("/b/")[0]);
    if (url.startsWith(API.replace(/\/b\/$/, ""))) return Promise.reject(new TypeError("Failed to fetch"));
    return real(url.replace("https://relay.test/api", API.replace(/\/b\/$/, "")), init);
  };
  relay.url = "https://relay.test/api";
  try {
    const d = device(local());
    await d.sync(newCode());
    assert.ok(relay.until > Date.now());
    assert.deepEqual(seen.slice(0, 2), ["https://task-capture.tobias-naftali-337.workers.dev", "https://relay.test/api"]);
    assert.equal(seen.slice(2).every((u) => u === "https://relay.test/api"), true, "keeps using the relay");
  } finally {
    relay.url = ""; relay.until = 0; globalThis.fetch = real;
  }
});

test("a stalled request times out instead of hanging", async () => {
  const real = globalThis.fetch, ms = limits.ms;
  globalThis.fetch = (url, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))));
  limits.ms = 50;
  try {
    await assert.rejects(device().sync(newCode()), /timed out/);
  } finally {
    limits.ms = ms; globalThis.fetch = real;
  }
});
