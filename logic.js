// Pure-ish list logic: no DOM, no storage. Tested by logic.test.mjs.

export const emptyState = () => ({
  v: 1,
  items: [],
  categories: [],
  tags: [],
  prefs: { showAll: false, uncategorizedOpen: true, lastExport: null, theme: "system", categoriesOrdered: true },
});

// Case- and accent-insensitive: "atun" matches "Atún".
const norm = (s) => s.trim().toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

// Catppuccin accent hues, in palette order. Tags store the name; CSS maps it to --ctp-<name>.
// Categories still carry a color (kept in backups), but nothing shows it.
export const COLORS = ["rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach", "yellow", "green", "teal", "sky", "sapphire", "blue", "lavender"];

// Empty query: the Pending/All filter applies. While searching, every item can match.
// A tag filter narrows either way.
export function visibleItems(state, query = "", tagId = null) {
  const q = norm(query);
  const items = tagId ? state.items.filter((i) => i.tagIds.includes(tagId)) : state.items;
  if (q) return items.filter((i) => norm(i.name).includes(q));
  return state.prefs.showAll ? items : items.filter((i) => i.needed);
}

// First color the list doesn't use yet, so a new tag or category differs from the rest until all 14 are taken.
export const nextColor = (list) => COLORS.find((c) => !list.some((x) => x.color === c)) ?? COLORS[list.length % COLORS.length];

// Uncategorized first, then categories in their saved order. Empty groups dropped. Unknown categoryId → uncategorized.
export function groupByCategory(items, categories) {
  const groups = [{ category: null, items: [] }, ...categories.map((category) => ({ category, items: [] }))];
  const byId = new Map(groups.map((g) => [g.category?.id ?? null, g]));
  for (const item of items) (byId.get(item.categoryId) ?? groups[0]).items.push(item);
  return groups.filter((g) => g.items.length).map((g) => ({ ...g, items: g.items.sort(byName) }));
}

// Returns an error message, or null when the name is fine. Duplicates are case-insensitive.
export function validateName(name, list, selfId = null) {
  const n = norm(name);
  if (!n) return "Name is required";
  if (list.some((x) => x.id !== selfId && norm(x.name) === n)) return `"${name.trim()}" already exists`;
  return null;
}

export const findByName = (list, name) => list.find((x) => norm(x.name) === norm(name));

// Mutates state. A one-time item leaves the list for good once you have it (iOS ItemView.swift:22-24).
export function toggle(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return state;
  if (item.needed && item.oneTime) state.items = state.items.filter((i) => i !== item);
  else item.needed = !item.needed;
  return state;
}

// Trust boundary: used for file imports and for whatever sits in localStorage.
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Not a valid JSON file");
  }
  const named = (x) => typeof x?.id === "string" && typeof x.name === "string";
  if (data?.v !== 1 || !Array.isArray(data.items) || !Array.isArray(data.categories) || ![...data.items, ...data.categories].every(named)) {
    throw new Error("Not a Groceries+ backup");
  }
  const base = emptyState();
  // Backups from before tags have no tags list or tagIds. Unknown colors fall back to blue.
  const tags = Array.isArray(data.tags) ? data.tags.filter(named).map((t) => ({ ...t, color: COLORS.includes(t.color) ? t.color : "blue" })) : [];
  // Backups from before category colors: give each category a distinct color.
  const categories = [];
  for (const c of data.categories) categories.push({ ...c, color: COLORS.includes(c.color) ? c.color : nextColor(categories) });
  // Before manual ordering, categories showed A→Z. Sort once so old lists look the same.
  if (!data.prefs?.categoriesOrdered) categories.sort(byName);
  const tagIds = new Set(tags.map((t) => t.id));
  const items = data.items.map((i) => ({ ...i, tagIds: Array.isArray(i.tagIds) ? i.tagIds.filter((id) => tagIds.has(id)) : [] }));
  return { ...base, ...data, items, categories, tags, prefs: { ...base.prefs, ...data.prefs } };
}

// Moves the entry with `id` to where `toId` sits: after it when moving down, before it when moving up.
export function move(list, id, toId) {
  const to = list.findIndex((x) => x.id === toId);
  list.splice(to, 0, ...list.splice(list.findIndex((x) => x.id === id), 1));
}

// ---------- Sync merge ----------
// The synced copy ("side"): { app, items, categories, tags, tomb: { id: deletedAt }, ou: { c, t } }.
// Each item, category and tag has `u`, its last edit time; `ou.c` / `ou.t` are the last reorder of categories / tags.
// Per-device things never sync: prefs (theme, view, last export) and which categories are open.
// shortcut: device clocks decide who wins, so a badly skewed clock can lose an edit.

export const APP = "groceries"; // inside the encrypted blob too: a blob from another app is refused, never merged
export const TOMB_DAYS = 90;

const str = (x, max) => (typeof x === "string" ? x.trim().slice(0, max) : "");
const time = (x) => (Number.isFinite(x) ? x : 0);
const color = (c) => (COLORS.includes(c) ? c : "blue");

// The synced fields of each kind. Anything else on an object stays on this device.
const pickItem = (i) => ({
  id: i.id,
  name: str(i.name, 200),
  needed: i.needed === true,
  categoryId: typeof i.categoryId === "string" ? i.categoryId : null,
  quantity: Math.min(20, Math.max(1, Math.round(Number(i.quantity)) || 1)),
  oneTime: i.oneTime === true,
  important: i.important === true,
  tagIds: [...new Set(Array.isArray(i.tagIds) ? i.tagIds.filter((t) => typeof t === "string") : [])],
  createdAt: typeof i.createdAt === "string" ? i.createdAt : null,
});
const pickNamed = (x) => ({ id: x.id, name: str(x.name, 100), color: color(x.color) });

// Strict: drops anything malformed or duplicated.
const clean = (arr, pick) => {
  const seen = new Set();
  return (Array.isArray(arr) ? arr : [])
    .filter((x) => x && typeof x.id === "string" && x.id && str(x.name, 200) && !seen.has(x.id) && seen.add(x.id))
    .map((x) => ({ ...pick(x), u: time(x.u) }));
};

// Clean a side that came from the network or from this device. Throws on another app's blob.
export function normalize(s, now = Date.now()) {
  if (s?.app !== APP) throw new Error("not a Groceries+ list");
  const tomb = {};
  for (const [id, ts] of Object.entries(s.tomb ?? {})) if (Number.isFinite(ts) && ts > now - TOMB_DAYS * 864e5) tomb[id] = ts;
  return {
    app: APP,
    items: clean(s.items, pickItem),
    categories: clean(s.categories, pickNamed),
    tags: clean(s.tags, pickNamed),
    tomb,
    ou: { c: time(s.ou?.c), t: time(s.ou?.t) },
  };
}

// This device's state as a side.
export const sideOf = (state) => normalize({ app: APP, ...state, ...state.sync });

// Newest edit wins per object; a tie keeps a's (this device's). A delete beats anything not edited since.
// The side with the newer order (ou) sets the order; objects only the other side has go on top.
const mergeList = (a, b, tomb, aWinsOrder) => {
  const byId = new Map();
  for (const x of [...b, ...a]) { // a goes last, so a wins a tie
    const cur = byId.get(x.id);
    if (!cur || x.u >= cur.u) byId.set(x.id, x);
  }
  const [win, lose] = aWinsOrder ? [a, b] : [b, a];
  const known = new Set(win.map((x) => x.id));
  const order = [...lose.map((x) => x.id).filter((id) => !known.has(id)), ...win.map((x) => x.id)];
  return order.map((id) => byId.get(id)).filter((x) => x.u > (tomb[x.id] ?? -1));
};

export function merge(a, b) {
  const tomb = { ...a.tomb };
  for (const [id, ts] of Object.entries(b.tomb)) tomb[id] = Math.max(tomb[id] ?? 0, ts);
  return {
    app: APP,
    // items show sorted by name, so their array order does not matter
    items: mergeList(a.items, b.items, tomb, true),
    categories: mergeList(a.categories, b.categories, tomb, a.ou.c >= b.ou.c),
    tags: mergeList(a.tags, b.tags, tomb, a.ou.t >= b.ou.t),
    tomb,
    ou: { c: Math.max(a.ou.c, b.ou.c), t: Math.max(a.ou.t, b.ou.t) },
  };
}

// Cheap equality for two sides, used to skip no-op saves and uploads. Covers every synced field.
export const sig = (s) => JSON.stringify([s.items, s.categories, s.tags, Object.entries(s.tomb).sort(), s.ou]);

// What a save compares to spot edits: each object's synced fields, and the order of categories and tags.
export function snapshot(state) {
  const of = (list, pick) => new Map(list.map((x) => [x.id, JSON.stringify(pick(x))]));
  return {
    items: of(state.items, pickItem),
    categories: of(state.categories, pickNamed),
    tags: of(state.tags, pickNamed),
    order: { c: state.categories.map((x) => x.id).join(), t: state.tags.map((x) => x.id).join() },
  };
}

// Called on every save: stamps what changed since `snap` with an edit time, and tombstones what was removed.
// So every edit path (dialogs, toggles, import, clear) is tracked without each one having to remember.
// Returns the new snapshot.
export function stamp(state, snap, now = Date.now()) {
  const sync = (state.sync = { tomb: { ...(state.sync?.tomb ?? {}) }, ou: { c: time(state.sync?.ou?.c), t: time(state.sync?.ou?.t) } });
  const next = snapshot(state);
  for (const kind of ["items", "categories", "tags"]) {
    for (const x of state[kind]) {
      if (next[kind].get(x.id) !== snap[kind].get(x.id)) x.u = Math.max(now, time(x.u) + 1);
      delete sync.tomb[x.id]; // back (an import, an undo): no longer deleted
    }
    for (const id of snap[kind].keys()) if (!next[kind].has(id)) sync.tomb[id] = now;
  }
  if (next.order.c !== snap.order.c) sync.ou.c = Math.max(now, sync.ou.c + 1);
  if (next.order.t !== snap.order.t) sync.ou.t = Math.max(now, sync.ou.t + 1);
  for (const [id, ts] of Object.entries(sync.tomb)) if (ts <= now - TOMB_DAYS * 864e5) delete sync.tomb[id];
  return next;
}

// Puts a merged side into this device's state. Keeps per-device fields: prefs, and each category's open/closed.
export function applySide(state, side) {
  const open = new Map(state.categories.map((c) => [c.id, c.open]));
  state.items = side.items.map((i) => ({ ...i }));
  state.categories = side.categories.map((c) => ({ ...c, open: open.get(c.id) ?? true }));
  state.tags = side.tags.map((t) => ({ ...t }));
  state.sync = { tomb: { ...side.tomb }, ou: { ...side.ou } };
  return state;
}
