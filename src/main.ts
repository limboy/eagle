// Eagle's page: the library sidebar, the photo grid, filters, the inspector
// and the viewer. Go owns the library (src/mygo.ts is generated from it);
// this page keeps a copy of it and renders what the user asks to see.
import { isMyGo, onFileDrop } from "mygo-runtime";
import { Library, events, type Folder, type Image, type Kind, type SmartFolder, type SmartRule } from "./mygo";
import { icons } from "./icons";

if (isMyGo()) document.documentElement.classList.add("mygo");

// ---------------------------------------------------------------- helpers

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]!);
const DAY = 864e5;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function fmtBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do {
    n /= 1000;
    i++;
  } while (n >= 1000 && i < units.length - 1);
  return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}
const fmtInt = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many = one + "s") => `${fmtInt(n)} ${n === 1 ? one : many}`;
const startOfDay = (t = Date.now()) => new Date(new Date(t).toDateString()).getTime();
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dateFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long" });
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

function fmtDate(ms: number): string {
  const today = startOfDay();
  if (ms >= today) return `Today, ${timeFmt.format(ms)}`;
  if (ms >= today - DAY) return `Yesterday, ${timeFmt.format(ms)}`;
  return `${dateFmt.format(ms)}, ${timeFmt.format(ms)}`;
}

/** The heading an image of a date goes under, and the dates it is for. */
function dateGroup(ms: number): { label: string; from: number; to: number } {
  const today = startOfDay();
  const week = today - 6 * DAY;
  if (ms >= today) return { label: "Today", from: today, to: Infinity };
  if (ms >= today - DAY) return { label: "Yesterday", from: today - DAY, to: today };
  if (ms >= week) return { label: "This Week", from: week, to: today - DAY };
  const d = new Date(ms);
  const now = new Date();
  const month = new Date(d.getFullYear(), d.getMonth());
  const thisMonth = month.getTime() === new Date(now.getFullYear(), now.getMonth()).getTime();
  return {
    label: thisMonth ? `Earlier in ${monthFmt.format(d)}` : monthYearFmt.format(d),
    from: month.getTime(),
    to: Math.min(week, new Date(d.getFullYear(), d.getMonth() + 1).getTime()),
  };
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^mygo: /, "");
const fail = (e: unknown) => toast(errorMessage(e));

/** Whether a key press belongs to an input method, such as the Return that
 * picks a Chinese or Japanese word. WebKit reports that one after the
 * composition ended, with only the key code to tell. */
const isIME = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// ---------------------------------------------------------------- vocabulary

type Shape = "landscape" | "portrait" | "square" | "panorama";
type DateRange = "any" | "today" | "week" | "month" | "year";
type SortKey = "added" | "modified" | "name" | "size" | "dimensions";
type Layout = "justified" | "grid";
type Source =
  | { kind: "all" | "recent" | "favorites" | "untagged" }
  | { kind: "folder"; id: string; dir: string }
  | { kind: "tag"; tag: string }
  | { kind: "smart"; id: string };

const COLORS = [
  { name: "red", hex: "#E5484D" },
  { name: "orange", hex: "#F76B15" },
  { name: "yellow", hex: "#F5C443" },
  { name: "green", hex: "#46A758" },
  { name: "teal", hex: "#12A594" },
  { name: "blue", hex: "#3E7BFA" },
  { name: "purple", hex: "#8E4EC6" },
  { name: "pink", hex: "#E93D82" },
  { name: "brown", hex: "#8F6A4A" },
  { name: "black", hex: "#1C1C1E" },
  { name: "gray", hex: "#8E8E93" },
  { name: "white", hex: "#F5F5F7" },
];
const colorHex = (name: string) => COLORS.find((c) => c.name === name)?.hex ?? "#8E8E93";

const KINDS: Kind[] = ["JPG", "HEIC", "PNG", "WEBP", "GIF", "RAW", "TIFF", "AVIF", "JXL", "BMP"];
const KIND_LABEL: Record<Kind, string> = {
  JPG: "JPEG image", PNG: "PNG image", HEIC: "HEIC image", WEBP: "WebP image", GIF: "GIF image",
  TIFF: "TIFF image", BMP: "BMP image", AVIF: "AVIF image", JXL: "JPEG XL image", RAW: "Camera RAW",
};
const KIND_COLOR: Record<Kind, string> = {
  JPG: "#3E7BFA", HEIC: "#12A594", PNG: "#F5C443", WEBP: "#8E4EC6", GIF: "#E93D82",
  RAW: "#F76B15", TIFF: "#8F6A4A", AVIF: "#46A758", JXL: "#0090FF", BMP: "#8E8E93",
};
const TAG_COLORS = ["#46A758", "#F76B15", "#3E7BFA", "#8E4EC6", "#E93D82", "#12A594", "#F5C443", "#E5484D"];
const tagColor = (t: string) => TAG_COLORS[hash(t) % TAG_COLORS.length]!;

const SHAPES: { id: Shape; label: string; icon: string }[] = [
  { id: "landscape", label: "Landscape", icon: icons.landscape },
  { id: "portrait", label: "Portrait", icon: icons.portrait },
  { id: "square", label: "Square", icon: icons.square },
  { id: "panorama", label: "Panorama", icon: icons.panorama },
];
function shapeOf(img: Image): Shape | null {
  if (!img.width || !img.height) return null;
  const r = img.width / img.height;
  if (r >= 2) return "panorama";
  if (r > 1.1) return "landscape";
  if (r < 0.9) return "portrait";
  return "square";
}

const RESOLUTIONS = [
  { min: 0, label: "Any size", chip: "" },
  { min: 1920, label: "HD and up", chip: "HD and up" },
  { min: 3840, label: "4K and up", chip: "4K and up" },
  { min: 5120, label: "5K and up", chip: "5K and up" },
];
const DATES: { id: DateRange; label: string }[] = [
  { id: "any", label: "Any time" },
  { id: "today", label: "Today" },
  { id: "week", label: "Past 7 days" },
  { id: "month", label: "Past 30 days" },
  { id: "year", label: "This year" },
];
const SORTS: { id: SortKey; label: string }[] = [
  { id: "added", label: "Date Added" },
  { id: "modified", label: "Date Modified" },
  { id: "name", label: "Name" },
  { id: "size", label: "File Size" },
  { id: "dimensions", label: "Dimensions" },
];
const RECENT_DAYS = 30;

const thumbURL = (img: Image) => `eagle://localhost/thumb/${img.id}?v=${img.version}`;
const fullURL = (img: Image) => `eagle://localhost/full/${img.id}?v=${img.version}`;
const dims = (img: Image) => (img.width ? `${fmtInt(img.width)} × ${fmtInt(img.height)}` : "—");
const aspect = (img: Image) => (img.width && img.height ? clamp(img.width / img.height, 0.33, 4) : 1.5);
const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);

// ---------------------------------------------------------------- state

interface Filters {
  query: string;
  colors: Set<string>;
  kinds: Set<Kind>;
  shapes: Set<Shape>;
  minRes: number;
  minRating: number;
  date: DateRange;
}
const emptyFilters = (): Filters => ({
  query: "", colors: new Set(), kinds: new Set(), shapes: new Set(), minRes: 0, minRating: 0, date: "any",
});

interface Prefs { layout: Layout; zoom: number; sidebar: number; inspector: boolean; filterbar: boolean; sortKey: SortKey; sortDir: 1 | -1 }
/** How wide the sidebar can be, in pixels. */
const SIDEBAR = { min: 180, usual: 240, max: 480 };
const PREFS_KEY = "eagle.prefs.v1";
const EXPANDED_KEY = "eagle.expanded.v1";
function loadPrefs(): Prefs {
  const base: Prefs = { layout: "justified", zoom: 220, sidebar: SIDEBAR.usual, inspector: true, filterbar: true, sortKey: "added", sortDir: -1 };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") };
  } catch {
    return base;
  }
}

const S = {
  loaded: false,
  folders: [] as Folder[],
  images: new Map<string, Image>(),
  source: { kind: "all" } as Source,
  f: emptyFilters(),
  ...loadPrefs(),
  selection: new Set<string>(),
  anchor: null as string | null,
  focus: null as string | null,
  /** Folders open in the sidebar, by nodeKey. */
  expanded: loadExpanded(),
  smart: new Map<string, Smart>(),
  /** The smart folder whose filters are being edited. */
  editing: null as string | null,
};

const nodeKey = (folder: string, dir: string) => (dir ? `${folder}/${dir}` : folder);
function loadExpanded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}
function saveExpanded() {
  // Those of folders taken out of the library are forgotten.
  const keys = [...S.expanded].filter((k) => S.folders.some((f) => k === f.id || k.startsWith(f.id + "/")));
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(keys));
  } catch {
    // As for preferences.
  }
}

function savePrefs() {
  const p: Prefs = { layout: S.layout, zoom: S.zoom, sidebar: S.sidebar, inspector: S.inspector, filterbar: S.filterbar, sortKey: S.sortKey, sortDir: S.sortDir };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // Preferences are a convenience; the page works without them.
  }
}

// ---------------------------------------------------------------- the list

/** The date images are grouped and filtered by: when they were added, unless
 * they are sorted by when they were modified. */
type DateBy = "added" | "modified";
const dateBy = (): DateBy => (S.sortKey === "modified" ? "modified" : "added");
const dateOf = (img: Image) => img[dateBy()];

function inSource(img: Image, src: Source = S.source): boolean {
  switch (src.kind) {
    case "all":
      return true;
    case "recent":
      return img.added >= Date.now() - RECENT_DAYS * DAY;
    case "favorites":
      return img.favorite;
    case "untagged":
      return img.tags.length === 0;
    case "tag":
      return img.tags.includes(src.tag);
    case "folder":
      return img.folder === src.id && (!src.dir || img.dir === src.dir || img.dir.startsWith(src.dir + "/"));
    case "smart": {
      const smart = S.smart.get(src.id);
      return !!smart && inSmart(img, smart);
    }
  }
}

function folderName(id: string) {
  return S.folders.find((f) => f.id === id)?.name ?? "";
}

/** Whether every word of query is in what the image is known by. */
function wordsMatch(img: Image, query: string): boolean {
  const hay = `${img.name} ${img.tags.join(" ")} ${img.dir} ${folderName(img.folder)} ${img.author} ${img.caption}`.toLowerCase();
  for (const word of query.toLowerCase().split(/\s+/)) if (word && !hay.includes(word)) return false;
  return true;
}

/** Whether an image passes filters, leaving out one of them. */
function passes(img: Image, f: Filters, by: DateBy, except?: keyof Filters): boolean {
  if (except !== "colors" && f.colors.size && !img.colors.some((c) => f.colors.has(c))) return false;
  if (except !== "kinds" && f.kinds.size && !f.kinds.has(img.kind)) return false;
  if (except !== "shapes" && f.shapes.size) {
    const s = shapeOf(img);
    if (!s || !f.shapes.has(s)) return false;
  }
  if (except !== "minRes" && f.minRes && Math.max(img.width, img.height) < f.minRes) return false;
  if (except !== "minRating" && f.minRating && img.rating < f.minRating) return false;
  if (except !== "date" && f.date !== "any") {
    const now = Date.now();
    const since =
      f.date === "today" ? startOfDay() :
      f.date === "week" ? now - 7 * DAY :
      f.date === "month" ? now - 30 * DAY :
      new Date(new Date().getFullYear(), 0, 1).getTime();
    if (img[by] < since) return false;
  }
  // The words last, as they take the longest.
  return except === "query" || !f.query || wordsMatch(img, f.query);
}
const matches = (img: Image, except?: keyof Filters) => passes(img, S.f, dateBy(), except);

const hasFilters = () => {
  const f = S.f;
  return f.colors.size + f.kinds.size + f.shapes.size > 0 || f.minRes > 0 || f.minRating > 0 || f.date !== "any";
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function compare(a: Image, b: Image): number {
  let d = 0;
  switch (S.sortKey) {
    case "added": d = a.added - b.added; break;
    case "modified": d = a.modified - b.modified; break;
    case "name": d = collator.compare(a.name, b.name); break;
    case "size": d = a.size - b.size; break;
    case "dimensions": d = a.width * a.height - b.width * b.height; break;
  }
  return d * S.sortDir || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1);
}

/** Grows whenever the images or what is known of them changed. */
let revision = 0;

/** The images of the source on show, before filters. */
function members(): Image[] {
  if (membersOf.revision !== revision || membersOf.source !== S.source) {
    const images: Image[] = [];
    for (const img of S.images.values()) if (inSource(img)) images.push(img);
    membersOf = { revision, source: S.source, images };
  }
  return membersOf.images;
}
let membersOf: { revision: number; source: Source | null; images: Image[] } = { revision: -1, source: null, images: [] };

let listCache: Image[] | null = null;
function list(): Image[] {
  listCache ??= members().filter((img) => matches(img)).sort(compare);
  return listCache;
}

function sourceImages(except?: keyof Filters): Image[] {
  return except === undefined ? members() : members().filter((img) => matches(img, except));
}

/** Recomputes the list after the library changed. */
function refresh() {
  revision++;
  refilter();
}

/** Recomputes the list after only the filters or the order changed. */
function refilter() {
  const before = listCache;
  listCache = null;
  const after = list();
  if (!before || before.length !== after.length || before.some((x, i) => x !== after[i])) layoutDirty = true;
  // Only what shows can be selected, so nothing hidden by a filter is
  // trashed or tagged by mistake.
  if (S.selection.size || S.focus) {
    const shown = new Set(after.map((i) => i.id));
    for (const id of S.selection) if (!shown.has(id)) S.selection.delete(id);
    if (S.focus && !shown.has(S.focus)) S.focus = null;
    if (S.anchor && !shown.has(S.anchor)) S.anchor = null;
  }
  schedule("all");
}

// ---------------------------------------------------------------- render loop

type Part = "all" | "chrome" | "sidebar" | "toolbar" | "filterbar" | "grid" | "selection" | "inspector" | "status";
const dirty = new Set<Part>();
let frame = 0;
function schedule(...parts: Part[]) {
  for (const p of parts) dirty.add(p);
  if (!frame) frame = requestAnimationFrame(flush);
}
function flush() {
  frame = 0;
  const d = new Set(dirty);
  dirty.clear();
  const all = d.has("all");
  // A part that is held keeps its elements, and is rendered once let go.
  const free = (p: Part) => {
    if (held !== p && !(p === "inspector" && composingTag)) return true;
    dirty.add(p);
    return false;
  };
  if (all || d.has("chrome")) renderChrome();
  if ((all || d.has("sidebar")) && free("sidebar")) renderSidebar();
  if ((all || d.has("toolbar")) && free("toolbar")) renderToolbar();
  if ((all || d.has("filterbar")) && free("filterbar")) renderFilterbar();
  if (all || d.has("grid")) renderGrid();
  if (all || d.has("grid") || d.has("selection")) renderSelection();
  if ((all || d.has("inspector") || d.has("selection")) && free("inspector")) renderInspector();
  if (all || d.has("status") || d.has("selection")) renderStatus();
}

// Rendering replaces a part's elements, and a button replaced between the
// press and the release of the mouse gets no click. While a folder is indexed
// that is several times a second, so the part under a pressed mouse waits.
const HOLDS: [string, Part][] = [["#sidebar", "sidebar"], [".toolbar", "toolbar"], ["#filterbar", "filterbar"], ["#inspector", "inspector"]];
let held: Part | null = null;
/** Whether an input method is composing in the tag field; replacing the field
 * would cut the word short. */
let composingTag = false;
window.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  held = HOLDS.find(([sel]) => (e.target as HTMLElement).closest(sel))?.[1] ?? null;
}, true);
function release() {
  held = null;
  if (dirty.size) schedule();
}
// The click comes right after the release: let it find its button first.
window.addEventListener("pointerup", () => setTimeout(release), true);
window.addEventListener("pointercancel", release, true);
window.addEventListener("blur", release);

const win = $("#window");
const content = $("#content");
const canvas = $("#canvas");

const isWelcome = () => S.loaded && S.folders.length === 0;

function renderChrome() {
  win.classList.toggle("welcome", isWelcome());
  win.classList.toggle("no-inspector", !S.inspector);
  $("#filterbar").classList.toggle("collapsed", !S.filterbar);
  fitSidebar();
}

// ---------------------------------------------------------------- sidebar width

const sideEdge = $("#side-resize");
/** The widest the sidebar can be now, with room left for the images. */
const sidebarMax = () => clamp(innerWidth - (S.inspector && !isWelcome() ? 300 : 0) - 400, SIDEBAR.usual, SIDEBAR.max);
/** The width shown: the one chosen, or less while the window is too narrow. */
const sidebarWidth = () => clamp(S.sidebar, SIDEBAR.min, sidebarMax());

function fitSidebar() {
  const w = sidebarWidth();
  document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
  sideEdge.setAttribute("aria-valuemin", String(SIDEBAR.min));
  sideEdge.setAttribute("aria-valuemax", String(sidebarMax()));
  sideEdge.setAttribute("aria-valuenow", String(w));
}
fitSidebar();
window.addEventListener("resize", fitSidebar);

function setSidebar(width: number) {
  S.sidebar = clamp(Math.round(width), SIDEBAR.min, sidebarMax());
  fitSidebar();
}

let sideDrag: { x: number; width: number } | null = null;
// Without this the edge takes the focus, and the arrow keys with it.
sideEdge.addEventListener("mousedown", (e) => e.preventDefault());
sideEdge.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  sideDrag = { x: e.clientX, width: sidebarWidth() };
  sideEdge.setPointerCapture(e.pointerId);
});
sideEdge.addEventListener("pointermove", (e) => {
  if (sideDrag && e.clientX !== sideDrag.x + sidebarWidth() - sideDrag.width) setSidebar(sideDrag.width + e.clientX - sideDrag.x);
});
sideEdge.addEventListener("lostpointercapture", () => {
  sideDrag = null;
  savePrefs();
});
sideEdge.addEventListener("dblclick", () => {
  setSidebar(SIDEBAR.usual);
  savePrefs();
});
sideEdge.addEventListener("keydown", (e) => {
  const by = { ArrowLeft: -10, ArrowRight: 10 }[e.key];
  if (!by || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  e.stopPropagation();
  setSidebar(sidebarWidth() + by);
  savePrefs();
});

/** What tells an element from its siblings, for patch to find it again. */
function keyOf(node: Node): string {
  if (!(node instanceof HTMLElement)) return "";
  const d = node.dataset;
  const [name, value] = Object.entries({ key: d.key, src: d.src, folder: d.folder, smart: d.smart, tag: d.tag, chip: d.chip, color: d.color, act: d.act }).find(([, v]) => v !== undefined) ?? [];
  return name ? `${name} ${value} ${d.dir ?? ""}` : "";
}

/** Makes an element's content the given HTML, changing only what differs.
 * WebKit doesn't hover an element put under a resting pointer until the
 * pointer moves, so replacing them all would make buttons blink. */
function patch(el: Element, html: string) {
  const t = document.createElement("template");
  t.innerHTML = html;
  patchChildren(el, t.content);
}

function patchChildren(el: Element, next: ParentNode & Node) {
  const blank = (n: Node) => n.nodeType === Node.TEXT_NODE && !n.nodeValue!.trim();
  const want = [...next.childNodes].filter((n) => !blank(n));
  const wanted = new Set(want.map(keyOf));
  // What is gone goes first, so what stays needn't move.
  const keyed = new Map<string, ChildNode>();
  for (const n of [...el.childNodes]) {
    const key = keyOf(n);
    if (blank(n) || !wanted.has(key) && key) n.remove();
    else if (key) keyed.set(key, n);
  }
  let at = el.firstChild;
  for (const n of want) {
    const key = keyOf(n);
    const old = key ? keyed.get(key) : at && !keyOf(at) ? at : undefined;
    if (!old || old.nodeName !== n.nodeName) {
      el.insertBefore(n, at);
      continue;
    }
    if (old === at) at = at.nextSibling;
    else el.insertBefore(old, at);
    if (old.isEqualNode(n)) continue;
    if (!(old instanceof Element && n instanceof Element)) {
      old.nodeValue = n.nodeValue;
      continue;
    }
    for (const { name } of [...old.attributes]) if (!n.hasAttribute(name)) old.removeAttribute(name);
    for (const { name, value } of n.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
    patchChildren(old, n);
  }
  while (at) {
    const rest = at.nextSibling;
    at.remove();
    at = rest;
  }
}

// ---------------------------------------------------------------- sidebar

/** A folder in the tree of the sidebar, with the images in it and below. */
interface TreeNode { name: string; dir: string; count: number; children: Map<string, TreeNode> }
interface Stats { recent: number; favorites: number; untagged: number; bytes: number; trees: Map<string, TreeNode>; tags: Map<string, number> }

/** What the sidebar counts, counted again only when the library changed. */
function stats(): Stats {
  if (statsOf?.revision === revision) return statsOf.stats;
  const st: Stats = { recent: 0, favorites: 0, untagged: 0, bytes: 0, trees: new Map(), tags: new Map() };
  const recentSince = Date.now() - RECENT_DAYS * DAY;
  const dirs = new Map<string, Map<string, number>>();
  for (const img of S.images.values()) {
    if (img.added >= recentSince) st.recent++;
    if (img.favorite) st.favorites++;
    if (!img.tags.length) st.untagged++;
    for (const t of img.tags) st.tags.set(t, (st.tags.get(t) ?? 0) + 1);
    st.bytes += img.size;
    if (img.dir) {
      let m = dirs.get(img.folder);
      if (!m) dirs.set(img.folder, (m = new Map()));
      m.set(img.dir, (m.get(img.dir) ?? 0) + 1);
    }
  }
  for (const [folder, counts] of dirs) {
    const root: TreeNode = { name: "", dir: "", count: 0, children: new Map() };
    st.trees.set(folder, root);
    for (const [dir, count] of counts) {
      let at = root;
      for (const name of dir.split("/")) {
        let next = at.children.get(name);
        if (!next) at.children.set(name, (next = { name, dir: at.dir ? `${at.dir}/${name}` : name, count: 0, children: new Map() }));
        next.count += count;
        at = next;
      }
    }
  }
  statsOf = { revision, stats: st };
  return st;
}
let statsOf: { revision: number; stats: Stats } | null = null;

/** The node of a folder's tree at dir, "" being the folder itself. */
function treeNode(folder: string, dir: string): TreeNode | undefined {
  let at = stats().trees.get(folder);
  for (const name of dir ? dir.split("/") : []) at = at?.children.get(name);
  return at;
}

let sidebarHTML = "";
function renderSidebar() {
  const st = stats();
  const src = S.source;
  const active = (k: string) => src.kind === k;
  const item = (key: string, icon: string, label: string, count: number) =>
    `<button type="button" class="side-item${active(key) ? " active" : ""}" data-src="${key}">${icon}<span class="label">${label}</span><span class="count">${fmtInt(count)}</span></button>`;

  const indent = (depth: number) => `style="padding-left:${6 + depth * 14}px"`;
  const disclose = (open: boolean, some: boolean) =>
    `<span class="disclose${open ? " open" : ""}${some ? "" : " none"}" data-toggle>${icons.chevron}</span>`;
  /** The subfolders of a node, and theirs where they are open. */
  const branch = (f: Folder, node: TreeNode | undefined, depth: number): string => {
    if (!node?.children.size || !S.expanded.has(nodeKey(f.id, node.dir))) return "";
    return [...node.children.values()].sort((a, b) => collator.compare(a.name, b.name)).map((sub) => {
      const on = src.kind === "folder" && src.id === f.id && src.dir === sub.dir;
      const open = S.expanded.has(nodeKey(f.id, sub.dir));
      return `<button type="button" class="side-item folder${on ? " active" : ""}" data-folder="${f.id}" data-dir="${esc(sub.dir)}" title="${esc(`${f.path}/${sub.dir}`)}" ${indent(depth)}${sub.children.size ? ` aria-expanded="${open}"` : ""}>
        ${disclose(open, sub.children.size > 0)}
        ${icons.folder}<span class="label">${esc(sub.name)}</span><span class="count">${fmtInt(sub.count)}</span></button>${branch(f, sub, depth + 1)}`;
    }).join("");
  };

  let folders = "";
  for (const f of S.folders) {
    const tree = st.trees.get(f.id);
    const some = !!tree?.children.size;
    const open = S.expanded.has(f.id);
    const isActive = src.kind === "folder" && src.id === f.id && !src.dir;
    let ring = "";
    if (f.indexing && f.indexing.total > 0) {
      const { done, total } = f.indexing;
      const pct = Math.min(100, (done / total) * 100);
      ring = `<span class="ring" title="Indexing ${fmtInt(done)} of ${fmtInt(total)} (${Math.floor(pct)}%)" role="progressbar" aria-valuenow="${Math.floor(pct)}" aria-valuemin="0" aria-valuemax="100"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.25"/><circle cx="7" cy="7" r="5.25" pathLength="100" stroke-dasharray="${pct.toFixed(1)} 100"/></svg></span>`;
    }
    folders += `<button type="button" class="side-item folder${isActive ? " active" : ""}${f.missing ? " missing" : ""}" data-folder="${f.id}" title="${esc(f.path)}"${some ? ` aria-expanded="${open}"` : ""}>
      ${disclose(open, some)}
      ${f.missing ? icons.folderAlert : icons.folder}<span class="label">${esc(f.name)}</span>${ring}<span class="count">${fmtInt(f.count)}</span></button>${branch(f, tree, 1)}`;
  }
  if (!S.folders.length) {
    folders = `<button type="button" class="add-folder" data-act="add-folder">${icons.folderPlus}<span>Add Folder…</span></button>`;
  }

  const topTags = [...st.tags].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0])).slice(0, 12);
  const tagHTML = topTags
    .map(([t, c]) => {
      const on = src.kind === "tag" && src.tag === t;
      return `<button type="button" class="side-item${on ? " active" : ""}" data-tag="${esc(t)}"><span class="dot" style="background:${tagColor(t)}"></span><span class="label">${esc(t)}</span><span class="count">${fmtInt(c)}</span></button>`;
    })
    .join("");

  const counts = smartCounts();
  const smarts = [...S.smart.values()].sort((a, b) => collator.compare(a.name, b.name)).map((m) => {
    const on = src.kind === "smart" ? src.id === m.id : S.editing === m.id;
    return `<button type="button" class="side-item${on ? " active" : ""}" data-smart="${m.id}" title="${esc(describe(m).join(" · "))}">${icons.smart}<span class="label">${esc(m.name)}</span><span class="count">${fmtInt(counts.get(m.id) ?? 0)}</span></button>`;
  }).join("");

  const html = `
    <div class="side-scroll">
      <div class="side-section">
        <div class="side-heading">Library</div>
        ${item("all", icons.photos, "All Images", S.images.size)}
        ${item("recent", icons.clock, "Recent", st.recent)}
        ${item("favorites", icons.heart, "Favorites", st.favorites)}
        ${item("untagged", icons.tag, "Untagged", st.untagged)}
      </div>
      ${S.folders.length || smarts ? `<div class="side-section" data-key="smart">
        <div class="side-heading"><span>Smart Folders</span><button type="button" data-act="save-smart" aria-label="Save the filters as a smart folder" title="Save the filters as a smart folder (⌥⌘N)">${icons.plus}</button></div>
        ${smarts}
      </div>` : ""}
      <div class="side-section" data-key="folders">
        <div class="side-heading"><span>Folders</span><button type="button" data-act="add-folder" aria-label="Add folder" title="Add Folder… (⌘O)">${icons.plus}</button></div>
        ${folders}
      </div>
      ${topTags.length ? `<div class="side-section" data-key="tags"><div class="side-heading">Tags</div>${tagHTML}</div>` : ""}
    </div>
    ${S.images.size ? `<div class="side-foot num">${plural(S.images.size, "image")} · ${fmtBytes(st.bytes)}</div>` : ""}`;
  if (html === sidebarHTML) return;
  sidebarHTML = html;
  patch($("#sidebar"), html);
}

$("#sidebar").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const toggle = t.closest<HTMLElement>("[data-toggle]");
  if (toggle && !toggle.classList.contains("none")) {
    const { folder, dir } = toggle.closest<HTMLElement>("[data-folder]")!.dataset;
    // As in Finder, ⌥ opens or closes everything below too.
    expand(folder!, dir ?? "", !S.expanded.has(nodeKey(folder!, dir ?? "")), e.altKey);
    return;
  }
  if (t.closest("[data-act=add-folder]")) return void addFolder();
  if (t.closest("[data-act=save-smart]")) return saveSmart();
  const el = t.closest<HTMLElement>("[data-src],[data-folder],[data-tag],[data-smart]");
  if (!el) return;
  if (el.dataset.src) setSource({ kind: el.dataset.src as "all" });
  else if (el.dataset.folder) setSource({ kind: "folder", id: el.dataset.folder, dir: el.dataset.dir ?? "" });
  else if (el.dataset.tag) setSource({ kind: "tag", tag: el.dataset.tag });
  else if (el.dataset.smart) setSource({ kind: "smart", id: el.dataset.smart });
});

/** Opens or closes a folder in the sidebar, with deep everything below it. */
function expand(folder: string, dir: string, open: boolean, deep = false) {
  const set = (dir: string) => {
    if (open) S.expanded.add(nodeKey(folder, dir));
    else S.expanded.delete(nodeKey(folder, dir));
  };
  set(dir);
  if (deep) {
    const all = (node: TreeNode) => {
      for (const sub of node.children.values()) {
        if (sub.children.size) set(sub.dir);
        all(sub);
      }
    };
    const node = treeNode(folder, dir);
    if (node) all(node);
  }
  saveExpanded();
  schedule("sidebar");
}

$("#sidebar").addEventListener("contextmenu", (e) => {
  const at = { x: e.clientX, y: e.clientY };
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-folder],[data-smart]");
  if (!el) return;
  e.preventDefault();
  if (el.dataset.smart) return smartMenu(S.smart.get(el.dataset.smart)!, at);
  const id = el.dataset.folder!;
  const dir = el.dataset.dir ?? "";
  const node = treeNode(id, dir);
  const nested = [...(node?.children.values() ?? [])].some((sub) => sub.children.size);
  openMenu(at, [
    { label: "Show in Finder", run: () => Library.openFolder(id, dir).catch(fail) },
    ...(dir ? [] : [{ label: "Look for Changes", run: () => Library.rescan(id).catch(fail) }]),
    ...(nested ? ["-" as const, { label: "Expand All", run: () => expand(id, dir, true, true) }, { label: "Collapse All", run: () => expand(id, dir, false, true) }] : []),
    ...(dir ? [] : ["-" as const, {
      label: "Remove from Library",
      danger: true,
      run: () => {
        const name = folderName(id);
        Library.removeFolder(id).then(() => toast(`Removed ${name || "the folder"}. Its files are untouched.`)).catch(fail);
      },
    }]),
  ]);
});

function setSource(src: Source) {
  S.source = src;
  if (src.kind === "smart") S.editing = null;
  S.selection.clear();
  S.focus = S.anchor = null;
  content.scrollTop = 0;
  refresh();
  layoutDirty = true;
}

function sourceTitle(): string {
  const src = S.source;
  switch (src.kind) {
    case "all": return "All Images";
    case "recent": return "Recent";
    case "favorites": return "Favorites";
    case "untagged": return "Untagged";
    case "tag": return src.tag;
    case "smart": return S.smart.get(src.id)?.name ?? "Smart Folder";
    case "folder": {
      const name = folderName(src.id) || "Folder";
      return src.dir ? `${name} › ${src.dir.replaceAll("/", " › ")}` : name;
    }
  }
}

// ---------------------------------------------------------------- smart folders

/** A saved search: where to look and what for. */
interface Smart { id: string; name: string; scope: Source; f: Filters; by: DateBy }

function toSmart(s: SmartFolder): Smart {
  const { scope, ...r } = s.rule;
  return {
    id: s.id,
    name: s.name,
    scope:
      scope.kind === "folder" ? { kind: "folder", id: scope.folder, dir: scope.dir } :
      scope.kind === "tag" ? { kind: "tag", tag: scope.tag } :
      scope.kind === "recent" || scope.kind === "favorites" || scope.kind === "untagged" ? { kind: scope.kind } :
      { kind: "all" },
    f: {
      query: r.query, colors: new Set(r.colors), kinds: new Set(r.kinds), shapes: new Set(r.shapes as Shape[]),
      minRes: r.minRes, minRating: r.minRating, date: (r.date || "any") as DateRange,
    },
    by: r.dateBy === "modified" ? "modified" : "added",
  };
}

function toRule({ scope, f, by }: Pick<Smart, "scope" | "f" | "by">): SmartRule {
  return {
    scope: {
      kind: scope.kind,
      folder: scope.kind === "folder" ? scope.id : "",
      dir: scope.kind === "folder" ? scope.dir : "",
      tag: scope.kind === "tag" ? scope.tag : "",
    },
    query: f.query, colors: [...f.colors], kinds: [...f.kinds], shapes: [...f.shapes],
    minRes: f.minRes, minRating: f.minRating, date: f.date, dateBy: by,
  };
}

const inSmart = (img: Image, m: Smart) => inSource(img, m.scope) && passes(img, m.f, m.by);

/** What a smart folder looks for, in words. */
function describe({ scope, f, by }: Pick<Smart, "scope" | "f" | "by">): string[] {
  const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  const out: string[] = [];
  if (f.colors.size) out.push([...f.colors].map(cap).join(", "));
  if (f.query) out.push(`“${f.query}”`);
  if (f.kinds.size) out.push([...f.kinds].join(", "));
  if (f.shapes.size) out.push(SHAPES.filter((x) => f.shapes.has(x.id)).map((x) => x.label).join(", "));
  if (f.minRes) out.push(RESOLUTIONS.find((x) => x.min === f.minRes)?.chip ?? `${f.minRes} px and up`);
  if (f.minRating) out.push(f.minRating === 5 ? "★★★★★" : `${"★".repeat(f.minRating)} and up`);
  if (f.date !== "any") out.push(`${cap(by)} ${DATES.find((d) => d.id === f.date)!.label.toLowerCase()}`);
  if (scope.kind === "folder") out.push(scope.dir.split("/").pop() || folderName(scope.id) || "a folder not in the library");
  else if (scope.kind !== "all") out.push(scope.kind === "tag" ? scope.tag : cap(scope.kind));
  return out.length ? out : ["All Images"];
}

/** How many images each smart folder has. Going through the library for each
 * takes a while, so while it keeps changing, as when it is indexed, they are
 * counted once a second. */
function smartCounts(): Map<string, number> {
  if (counted.revision === revision || !S.smart.size) return counted.counts;
  const wait = counted.at + 1000 - performance.now();
  if (wait > 0) {
    countTimer ||= window.setTimeout(() => {
      countTimer = 0;
      schedule("sidebar");
    }, wait + 10);
    return counted.counts;
  }
  const counts = new Map<string, number>();
  for (const m of S.smart.values()) {
    let n = 0;
    for (const img of S.images.values()) if (inSmart(img, m)) n++;
    counts.set(m.id, n);
  }
  counted = { revision, at: performance.now(), counts };
  return counts;
}
let counted = { revision: -1, at: -1e9, counts: new Map<string, number>() };
let countTimer = 0;

function keepSmart(s: SmartFolder): Smart {
  const m = toSmart(s);
  S.smart.set(m.id, m);
  counted.at = -1e9; // count it now
  return m;
}

const canSaveSmart = () => S.source.kind !== "smart" && !S.editing && (hasFilters() || !!S.f.query);

/** Saves where the user is and the filters that are on as a smart folder. */
function saveSmart() {
  if (isWelcome()) return;
  if (viewer.open) closeViewer();
  if (S.editing) return void updateSmart();
  if (!canSaveSmart()) {
    if (!S.filterbar) {
      S.filterbar = true;
      savePrefs();
      schedule("chrome");
    }
    return toast(S.source.kind === "smart" ? "To change this smart folder, right-click it and choose Edit Filters" : "Choose filters or search first, then save them as a smart folder");
  }
  const what = { scope: S.source, f: S.f, by: dateBy() };
  const anchor = S.filterbar ? $("#filterbar").querySelector<HTMLElement>("[data-act=save-smart]") : null;
  askName(anchor ?? search.parentElement!, "New smart folder", describe(what).slice(0, 3).join(" · "), async (name) => {
    try {
      const m = keepSmart(await Library.saveSmartFolder({ id: "", name, rule: toRule(what) }));
      showSmart(m.id);
      toast(`Saved ${m.name}`);
    } catch (e) {
      fail(e);
    }
  });
}

/** Shows a smart folder as it is saved, with no other filters on. */
function showSmart(id: string) {
  S.editing = null;
  S.f = emptyFilters();
  search.value = "";
  setSource({ kind: "smart", id });
}

function smartMenu(m: Smart, at: { x: number; y: number }) {
  openMenu(at, [
    { label: "Edit Filters", run: () => editSmart(m) },
    // The menu closes after this runs, so the question comes after that.
    { label: "Rename…", run: () => void setTimeout(() => askName(at, "Rename smart folder", m.name, (name) => putSmart({ ...m, name }))) },
    "-",
    { label: "Delete Smart Folder", danger: true, run: () => removeSmart(m) },
  ]);
}

async function putSmart(m: Smart): Promise<boolean> {
  try {
    keepSmart(await Library.saveSmartFolder({ id: m.id, name: m.name, rule: toRule(m) }));
    refresh();
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

/** Puts the filters of a smart folder in the filter bar, to change them. */
function editSmart(m: Smart) {
  S.f = { ...m.f, colors: new Set(m.f.colors), kinds: new Set(m.f.kinds), shapes: new Set(m.f.shapes) };
  search.value = S.f.query;
  S.filterbar = true;
  // Dates are about the one the folder was saved with.
  if (m.f.date !== "any" && m.by !== dateBy()) S.sortKey = m.by;
  savePrefs();
  setSource(m.scope);
  S.editing = m.id;
}

async function updateSmart() {
  const m = S.editing && S.smart.get(S.editing);
  if (!m || S.source.kind === "smart") return;
  if (await putSmart({ ...m, scope: S.source, f: S.f, by: dateBy() })) {
    showSmart(m.id);
    toast(`Updated ${m.name}`);
  }
}

async function removeSmart(m: Smart) {
  try {
    await Library.removeSmartFolder(m.id);
  } catch (e) {
    return fail(e);
  }
  S.smart.delete(m.id);
  if (S.editing === m.id) S.editing = null;
  if (S.source.kind === "smart" && S.source.id === m.id) setSource({ kind: "all" });
  else refresh();
  toast(`Deleted ${m.name}. Its images are untouched.`, { label: "Undo", run: () => void putSmart(m) });
}

// ---------------------------------------------------------------- toolbar

$("#layout-justified").innerHTML = icons.justified;
$("#layout-grid").innerHTML = icons.grid;
$("#zoom-small").innerHTML = icons.small;
$("#zoom-large").innerHTML = icons.large;
$("#search-icon").innerHTML = icons.search;
$("#search-clear").innerHTML = icons.closeSmall;
$("#toggle-inspector").innerHTML = icons.sidebarRight;
$("#dropzone-icon").innerHTML = icons.drop;

const search = $<HTMLInputElement>("#search");
const zoomInput = $<HTMLInputElement>("#zoom");

function renderToolbar() {
  const items = list();
  const total = sourceImages().length;
  $("#title").textContent = isWelcome() ? "Eagle" : sourceTitle();
  const filtered = hasFilters() || S.f.query;
  let sub = filtered
    ? `${fmtInt(items.length)} of ${plural(total, "image")} match`
    : `${plural(items.length, "image")} · ${fmtBytes(items.reduce((a, i) => a + i.size, 0))}`;
  if (S.source.kind === "folder") {
    const f = S.folders.find((x) => S.source.kind === "folder" && x.id === S.source.id);
    if (f?.indexing && f.indexing.total) sub += ` · Indexing ${fmtInt(f.indexing.done)} of ${fmtInt(f.indexing.total)}`;
    if (f?.missing) sub = "Folder not found";
  }
  $("#subtitle").textContent = isWelcome() ? "" : sub;
  $("#layout-justified").classList.toggle("on", S.layout === "justified");
  $("#layout-grid").classList.toggle("on", S.layout === "grid");
  zoomInput.value = String(S.zoom);
  $("#sort").innerHTML = `${icons.sort}<span>${SORTS.find((s) => s.id === S.sortKey)!.label}</span>`;
  if (document.activeElement !== search) search.value = S.f.query;
  search.parentElement!.classList.toggle("filled", !!S.f.query);
  $("#search-clear").hidden = !S.f.query;
  $("#toggle-inspector").classList.toggle("on", S.inspector);
}

$("#layout-justified").addEventListener("click", () => setLayout("justified"));
$("#layout-grid").addEventListener("click", () => setLayout("grid"));
zoomInput.addEventListener("input", () => setZoom(Number(zoomInput.value)));
$("#toggle-inspector").addEventListener("click", () => toggleInspector());
function searchChanged() {
  S.f.query = search.value.trim();
  refilter();
}
// Half-typed words of an input method aren't searched for.
search.addEventListener("input", (e) => {
  if (!(e as InputEvent).isComposing) searchChanged();
});
search.addEventListener("compositionend", searchChanged);
search.addEventListener("keydown", (e) => {
  if (isIME(e)) return;
  if (e.key === "Escape") {
    if (search.value) {
      search.value = "";
      S.f.query = "";
      refilter();
    } else search.blur();
    e.stopPropagation();
  } else if (e.key === "Enter" || e.key === "ArrowDown") {
    search.blur();
    const first = list()[0];
    if (first && !S.selection.size) selectOnly(first.id);
    content.focus();
  }
});
$("#search-clear").addEventListener("click", () => {
  search.value = "";
  S.f.query = "";
  refilter();
  search.focus();
});
$("#sort").addEventListener("click", (e) => openSortMenu(e.currentTarget as HTMLElement));

function setLayout(layout: Layout) {
  if (S.layout === layout) return;
  S.layout = layout;
  layoutDirty = true;
  savePrefs();
  schedule("toolbar", "grid");
}
function setZoom(zoom: number) {
  S.zoom = clamp(Math.round(zoom / 10) * 10, 100, 380);
  layoutDirty = true;
  savePrefs();
  schedule("toolbar", "grid");
}
function toggleInspector(on = !S.inspector) {
  S.inspector = on;
  savePrefs();
  schedule("chrome", "toolbar", "inspector");
}

// ---------------------------------------------------------------- filter bar

function chipLabel(label: string, value: string) {
  return value ? `${label}: <strong>${esc(value)}</strong>` : label;
}

function renderFilterbar() {
  const f = S.f;
  const colorCounts = new Map<string, number>();
  for (const img of sourceImages("colors")) for (const c of img.colors) colorCounts.set(c, (colorCounts.get(c) ?? 0) + 1);
  const swatches = COLORS.map((c) => {
    const n = colorCounts.get(c.name) ?? 0;
    const on = f.colors.has(c.name);
    const cap = c.name[0]!.toUpperCase() + c.name.slice(1);
    return `<button type="button" class="swatch${on ? " on" : ""}${n === 0 && !on ? " none" : ""}" data-color="${c.name}" style="background:${c.hex}" aria-pressed="${on}" aria-label="${cap}" title="${cap} · ${plural(n, "image")}"></button>`;
  }).join("");

  const list2 = (xs: string[]) => (xs.length <= 2 ? xs.join(", ") : `${xs.length} selected`);
  const kinds = KINDS.filter((k) => f.kinds.has(k));
  const shapes = SHAPES.filter((s) => f.shapes.has(s.id)).map((s) => s.label);
  const res = RESOLUTIONS.find((r) => r.min === f.minRes)!.chip;
  const rating = f.minRating ? (f.minRating === 5 ? "★★★★★" : `${"★".repeat(f.minRating)} and up`) : "";
  const date = f.date === "any" ? "" : DATES.find((d) => d.id === f.date)!.label;
  const chip = (id: string, label: string, value: string) =>
    `<button type="button" class="chip${value ? " on" : ""}" data-chip="${id}" aria-haspopup="true">${chipLabel(label, value)}${icons.chevronDown}</button>`;

  patch($("#filterbar"), `
    <div class="swatches${f.colors.size ? " some" : ""}" role="group" aria-label="Filter by colour">${swatches}</div>
    ${chip("kinds", "Type", list2(kinds))}
    ${chip("shapes", "Shape", list2(shapes))}
    ${chip("res", "Resolution", res)}
    ${chip("rating", "Rating", rating)}
    ${chip("date", "Date", date)}
    <span class="spacer"></span>
    <span class="filter-acts">${
      S.editing
        ? `<button type="button" class="link" data-act="cancel-smart">Cancel</button><button type="button" class="btn primary" data-act="update-smart" title="Save these filters in “${esc(S.smart.get(S.editing)?.name ?? "")}”">Update</button>`
        : `${hasFilters() ? `<button type="button" class="link" data-act="clear-filters">Clear</button>` : ""}${canSaveSmart() ? `<button type="button" class="link" data-act="save-smart" title="Save as Smart Folder (⌥⌘N)">Save…</button>` : ""}`
    }</span>`);
}

$("#filterbar").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const sw = t.closest<HTMLElement>("[data-color]");
  if (sw) {
    toggleColor(sw.dataset.color!, e.metaKey || e.shiftKey);
    return;
  }
  const chip = t.closest<HTMLElement>("[data-chip]");
  if (chip) return openFilterPopover(chip, chip.dataset.chip!);
  if (t.closest("[data-act=clear-filters]")) clearFilters();
  else if (t.closest("[data-act=save-smart]")) saveSmart();
  else if (t.closest("[data-act=update-smart]")) void updateSmart();
  else if (t.closest("[data-act=cancel-smart]")) showSmart(S.editing!);
});

/** Picks a color to filter by; with ⌘ or ⇧ it adds to the colors picked. */
function toggleColor(name: string, add = false) {
  const c = S.f.colors;
  if (c.has(name)) c.delete(name);
  else {
    if (!add) c.clear();
    c.add(name);
  }
  refilter();
}

function clearFilters() {
  const q = S.f.query;
  S.f = emptyFilters();
  S.f.query = q;
  refilter();
}

// ---------------------------------------------------------------- popovers and menus

const popover = $("#popover");
let pop: { anchor: HTMLElement | null; render: () => string; act: (el: HTMLElement) => boolean | void } | null = null;

function showPopover(at: HTMLElement | { x: number; y: number }, render: () => string, act: (el: HTMLElement) => boolean | void) {
  pop = { anchor: at instanceof HTMLElement ? at : null, render, act };
  popover.innerHTML = render();
  popover.hidden = false;
  const r = at instanceof HTMLElement ? at.getBoundingClientRect() : { left: at.x, bottom: at.y, top: at.y };
  const pw = popover.offsetWidth;
  const ph = popover.offsetHeight;
  let x = r.left;
  let y = r.bottom + (at instanceof HTMLElement ? 6 : 2);
  if (x + pw > innerWidth - 8) x = innerWidth - pw - 8;
  if (y + ph > innerHeight - 8) y = Math.max(8, (at instanceof HTMLElement ? r.top - 6 : r.top) - ph);
  popover.style.left = `${Math.max(8, x)}px`;
  popover.style.top = `${y}px`;
}

function closePopover() {
  pop = null;
  popover.hidden = true;
}

popover.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el || !pop || el.hasAttribute("disabled")) return;
  const keepOpen = pop.act(el);
  if (keepOpen && pop) {
    popover.innerHTML = pop.render();
    popover.querySelector("input")?.select();
  }
  else closePopover();
});
document.addEventListener("mousedown", (e) => {
  if (!pop) return;
  const t = e.target as Node;
  if (popover.contains(t) || (pop.anchor && pop.anchor.contains(t))) return;
  closePopover();
}, true);
window.addEventListener("blur", closePopover);
window.addEventListener("resize", closePopover);

/** Asks for a name in a popover. */
function askName(at: HTMLElement | { x: number; y: number }, title: string, value: string, done: (name: string) => void) {
  showPopover(at, () => `<div class="pop-title">${esc(title)}</div>
    <div class="pop-name"><input type="text" value="${esc(value)}" maxlength="80" aria-label="Name" spellcheck="false"><button type="button" class="btn primary" data-act="name">Save</button></div>`,
    () => {
      const name = popover.querySelector("input")!.value.trim();
      if (!name) return true;
      done(name);
    });
  popover.querySelector("input")!.select();
}
popover.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || isIME(e) || !(e.target as HTMLElement).matches("input")) return;
  e.preventDefault();
  popover.querySelector<HTMLElement>("[data-act]")?.click();
});

const chk = (on: boolean) => `<span class="chk">${on ? icons.check : ""}</span>`;
const popItem = (act: string, value: string, on: boolean, label: string, n?: number | string, extra = "") =>
  `<button type="button" class="pop-item" data-act="${act}" data-v="${esc(value)}"${extra}>${chk(on)}<span class="lbl">${label}</span>${n !== undefined ? `<span class="n">${typeof n === "number" ? fmtInt(n) : n}</span>` : ""}</button>`;

function openFilterPopover(anchor: HTMLElement, which: string) {
  if (pop && pop.anchor === anchor) return closePopover();
  const foot = () => `<div class="pop-sep"></div><div class="pop-foot"><span>Showing ${plural(list().length, "image")}</span><button type="button" class="link" data-act="reset">Reset</button></div>`;
  const f = () => S.f;
  const render = (): string => {
    switch (which) {
      case "kinds": {
        const counts = new Map<Kind, number>();
        for (const img of sourceImages("kinds")) counts.set(img.kind, (counts.get(img.kind) ?? 0) + 1);
        const kinds = KINDS.filter((k) => counts.get(k) || f().kinds.has(k));
        return `<div class="pop-title">File type</div>${kinds.map((k) => popItem("kind", k, f().kinds.has(k), k, counts.get(k) ?? 0)).join("") || `<div class="pop-foot">No images</div>`}${foot()}`;
      }
      case "shapes": {
        const counts = new Map<Shape, number>();
        for (const img of sourceImages("shapes")) {
          const s = shapeOf(img);
          if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
        }
        return `<div class="pop-title">Shape</div>${SHAPES.map((s) => popItem("shape", s.id, f().shapes.has(s.id), `<span style="display:flex;align-items:center;gap:8px">${s.icon}${s.label}</span>`, counts.get(s.id) ?? 0)).join("")}${foot()}`;
      }
      case "res": {
        const imgs = sourceImages("minRes");
        return `<div class="pop-title">Long edge</div>${RESOLUTIONS.map((r) => popItem("res", String(r.min), f().minRes === r.min, r.label, imgs.filter((i) => Math.max(i.width, i.height) >= r.min).length)).join("")}${foot()}`;
      }
      case "rating": {
        const imgs = sourceImages("minRating");
        const rows = [0, 1, 2, 3, 4, 5].map((n) =>
          popItem("rating", String(n), f().minRating === n, n === 0 ? "Any rating" : `<span style="color:var(--star);letter-spacing:1px">${"★".repeat(n)}</span>${n < 5 ? " and up" : ""}`, imgs.filter((i) => i.rating >= n).length));
        return `<div class="pop-title">Rating</div>${rows.join("")}${foot()}`;
      }
      default: {
        return `<div class="pop-title">${S.sortKey === "modified" ? "Modified" : "Added"}</div>${DATES.map((d) => popItem("date", d.id, f().date === d.id, d.label)).join("")}${foot()}`;
      }
    }
  };
  showPopover(anchor, render, (el) => {
    const v = el.dataset.v!;
    const fl = S.f;
    switch (el.dataset.act) {
      case "kind": fl.kinds.has(v as Kind) ? fl.kinds.delete(v as Kind) : fl.kinds.add(v as Kind); break;
      case "shape": fl.shapes.has(v as Shape) ? fl.shapes.delete(v as Shape) : fl.shapes.add(v as Shape); break;
      case "res": fl.minRes = Number(v); break;
      case "rating": fl.minRating = Number(v); break;
      case "date": fl.date = v as DateRange; break;
      case "reset":
        if (which === "kinds") fl.kinds.clear();
        else if (which === "shapes") fl.shapes.clear();
        else if (which === "res") fl.minRes = 0;
        else if (which === "rating") fl.minRating = 0;
        else fl.date = "any";
        break;
    }
    refilter();
    // Lists of choices stay open; single choices close.
    return which === "kinds" || which === "shapes";
  });
}

function openSortMenu(anchor: HTMLElement) {
  if (pop && pop.anchor === anchor) return closePopover();
  showPopover(anchor, () =>
    `<div class="pop-title">Sort by</div>${SORTS.map((s) => popItem("key", s.id, S.sortKey === s.id, s.label)).join("")}
     <div class="pop-sep"></div>
     ${popItem("dir", "-1", S.sortDir === -1, S.sortKey === "name" ? "Z to A" : S.sortKey === "modified" || S.sortKey === "added" ? "Newest first" : "Largest first")}
     ${popItem("dir", "1", S.sortDir === 1, S.sortKey === "name" ? "A to Z" : S.sortKey === "modified" || S.sortKey === "added" ? "Oldest first" : "Smallest first")}`,
    (el) => {
      if (el.dataset.act === "key") {
        const key = el.dataset.v as SortKey;
        if (key !== S.sortKey) S.sortDir = key === "name" ? 1 : -1;
        S.sortKey = key;
      } else S.sortDir = Number(el.dataset.v) as 1 | -1;
      savePrefs();
      refilter();
      layoutDirty = true;
      return true;
    });
}

type MenuItem = "-" | { label: string; kbd?: string; danger?: boolean; disabled?: boolean; run: () => void };
function openMenu(at: { x: number; y: number }, items: MenuItem[]) {
  const runs: (() => void)[] = [];
  showPopover(at, () =>
    items.map((it) => {
      if (it === "-") return `<div class="pop-sep"></div>`;
      runs.push(it.run);
      return `<button type="button" class="pop-item${it.danger ? " danger" : ""}" data-act="menu" data-v="${runs.length - 1}"${it.disabled ? " disabled" : ""}><span class="lbl">${esc(it.label)}</span>${it.kbd ? `<kbd>${it.kbd}</kbd>` : ""}</button>`;
    }).join(""),
    (el) => {
      runs[Number(el.dataset.v)]?.();
    });
}

// ---------------------------------------------------------------- grid layout

interface Placed { img: Image; x: number; w: number; h: number }
interface Block { top: number; height: number; head?: { label: string; count: number }; items?: Placed[] }

let blocks: Block[] = [];
let layoutDirty = true;
let layoutWidth = 0;
// Lay out as if the scrollbar were always there. Measuring the space left
// beside it instead would loop when the grid is about one screen tall: the
// scrollbar appears, tiles shrink, it goes away, tiles grow, and so on.
const SCROLLBAR = 11; // .content::-webkit-scrollbar
const viewWidth = () => content.offsetWidth - SCROLLBAR;
const where = new Map<string, { block: number; x: number; w: number; top: number; h: number }>();
const heads = new Map<string, HTMLElement>(); // mounted group headings by label
const tiles = new Map<string, HTMLElement>(); // mounted tiles by image ID

const GAP = 6;
const HEAD = 46;

function justify(items: Image[], width: number, target: number): Placed[][] {
  const rows: Placed[][] = [];
  let row: Image[] = [];
  let sum = 0;
  const place = (row: Image[], h: number, full: boolean) => {
    let x = 0;
    const out = row.map((img, i) => {
      const w = i === row.length - 1 && full ? width - x : Math.round(aspect(img) * h);
      const p = { img, x, w, h: Math.round(h) };
      x += w + GAP;
      return p;
    });
    rows.push(out);
  };
  for (const img of items) {
    row.push(img);
    sum += aspect(img);
    if (sum * target + GAP * (row.length - 1) >= width) {
      place(row, (width - GAP * (row.length - 1)) / sum, true);
      row = [];
      sum = 0;
    }
  }
  if (row.length) place(row, Math.min(target, (width - GAP * (row.length - 1)) / sum), false);
  return rows;
}

function computeLayout() {
  const width = Math.max(200, viewWidth() - 40);
  layoutWidth = viewWidth();
  blocks = [];
  where.clear();
  const items = list();
  const groups: { label: string; items: Image[] }[] = [];
  if (S.sortKey === "modified" || S.sortKey === "added") {
    // Working out the heading is slow, and most have that of the one before.
    let group = { label: "", from: 0, to: 0 };
    for (const img of items) {
      const date = dateOf(img);
      if (!(date >= group.from && date < group.to)) {
        group = dateGroup(date);
        if (groups[groups.length - 1]?.label !== group.label) groups.push({ label: group.label, items: [] });
      }
      groups[groups.length - 1]!.items.push(img);
    }
  } else groups.push({ label: "", items });

  let y = groups[0]?.label ? 0 : 16;
  for (const g of groups) {
    if (g.label) {
      blocks.push({ top: y, height: HEAD, head: { label: g.label, count: g.items.length } });
      y += HEAD;
    }
    let rows: Placed[][];
    let rowGap = GAP;
    if (S.layout === "justified") rows = justify(g.items, width, S.zoom);
    else {
      const min = Math.round(S.zoom * 0.72);
      const colGap = 14;
      const cols = Math.max(1, Math.floor((width + colGap) / (min + colGap)));
      const cw = (width - colGap * (cols - 1)) / cols;
      rows = [];
      for (let i = 0; i < g.items.length; i += cols)
        rows.push(g.items.slice(i, i + cols).map((img, c) => ({ img, x: Math.round(c * (cw + colGap)), w: Math.floor(cw), h: Math.floor(cw) + 40 })));
      rowGap = 18;
    }
    for (const row of rows) {
      const h = row[0]!.h;
      const index = blocks.length;
      blocks.push({ top: y, height: h, items: row });
      for (const p of row) where.set(p.img.id, { block: index, x: p.x, w: p.w, top: y, h });
      y += h + rowGap;
    }
    y += 4;
  }
  canvas.style.height = `${y + 24}px`;
}

function tileFor(p: Placed, top: number): HTMLElement {
  const img = p.img;
  const grid = S.layout === "grid";
  let el = tiles.get(img.id);
  if (!el || el.dataset.layout !== S.layout || el.dataset.v !== img.version) {
    el = document.createElement("div");
    el.dataset.id = img.id;
    el.dataset.layout = S.layout;
    el.dataset.v = img.version;
    el.className = grid ? "card" : "tile";
    el.innerHTML = grid
      ? `<div class="frame"><img alt="" decoding="async" src="${thumbURL(img)}"><span class="deco"></span></div><div class="caption"></div>`
      : `<img alt="" decoding="async" src="${thumbURL(img)}"><span class="deco"></span>`;
  }
  el.style.top = `${top}px`;
  el.style.left = `${p.x}px`;
  el.style.width = `${p.w}px`;
  el.style.height = `${p.h}px`;
  decorate(el, img);
  return el;
}

/** Updates what a tile shows besides its picture: badges, the favorite
 * heart, and its caption. */
function decorate(el: HTMLElement, img: Image) {
  const sig = `${img.favorite}|${img.width}|${img.name}|${img.palette[0] ?? ""}`;
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  const deco = el.querySelector(".deco")!;
  if (el.classList.contains("card")) {
    deco.innerHTML = `<span class="check">${icons.check}</span>${img.favorite ? `<span class="fav">${icons.heartSmall}</span>` : ""}`;
    el.querySelector(".caption")!.innerHTML = `<b>${esc(img.name)}</b><span>${dims(img)}</span>`;
  } else {
    el.style.background = img.palette[0] ?? "";
    deco.innerHTML =
      (img.kind !== "JPG" ? `<span class="badge">${img.kind}</span>` : "") +
      (img.favorite ? `<span class="fav">${icons.heartSmall}</span>` : "") +
      `<div class="meta"><b>${esc(img.name)}</b><span>${dims(img)}</span></div>`;
  }
}

function firstVisible(top: number): number {
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const b = blocks[mid]!;
    if (b.top + b.height < top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Puts what is near the view on the page and takes the rest off. After a new
 * layout, what is there already is moved, never taken off and put back: that
 * would restart its animations and drop the pointer's hover, which blinks when
 * images arrive several times a second. */
function mountVisible(moved = false) {
  const top = content.scrollTop - 900;
  const bottom = content.scrollTop + content.clientHeight + 900;
  const keep = new Set<HTMLElement>();
  for (let i = firstVisible(top); i < blocks.length && blocks[i]!.top <= bottom; i++) {
    const b = blocks[i]!;
    if (b.head) {
      let el = heads.get(b.head.label);
      if (!el || moved) {
        if (!el) {
          el = document.createElement("div");
          el.className = "group-head";
          heads.set(b.head.label, el);
          canvas.append(el);
        }
        el.style.top = `${b.top}px`;
        el.style.height = `${b.height}px`;
        el.innerHTML = `<h2>${esc(b.head.label)}</h2><span>${plural(b.head.count, "image")}</span>`;
      }
      keep.add(el);
    }
    for (const p of b.items ?? []) {
      const old = tiles.get(p.img.id);
      const el = !old || moved ? tileFor(p, b.top) : old;
      if (el !== old) {
        old?.remove();
        tiles.set(p.img.id, el);
        markSelected(p.img.id, el);
        canvas.append(el);
      }
      keep.add(el);
    }
  }
  for (const mounted of [heads, tiles]) {
    for (const [key, el] of mounted) {
      if (keep.has(el)) continue;
      el.remove();
      mounted.delete(key);
    }
  }
}

function renderGrid() {
  const relayout = layoutDirty || viewWidth() !== layoutWidth;
  if (relayout) {
    // Keep the image at the top of the view where it is.
    let anchorId: string | null = null;
    let offset = 0;
    const st = content.scrollTop;
    const focusPos = S.focus ? where.get(S.focus) : undefined;
    if (focusPos && focusPos.top >= st && focusPos.top < st + content.clientHeight) {
      anchorId = S.focus;
      offset = focusPos.top - st;
    } else {
      const b = blocks[firstVisible(st)];
      const firstItem = b?.items?.[0] ?? blocks[firstVisible(st) + 1]?.items?.[0];
      if (firstItem && st > 0) {
        anchorId = firstItem.img.id;
        offset = (where.get(anchorId)?.top ?? 0) - st;
      }
    }
    computeLayout();
    layoutDirty = false;
    clearTimeout(sizesTimer);
    sizesTimer = 0;
    if (anchorId && where.has(anchorId)) content.scrollTop = where.get(anchorId)!.top - offset;
    mountVisible(true);
  } else {
    mountVisible();
    for (const [id, el] of tiles) {
      const img = S.images.get(id);
      if (img) decorate(el, img);
    }
  }
  renderEmpty();
}

/** Lays out again for images off screen whose sizes became known. It can wait,
 * and does while the pointer is on an image, which would move away under it. */
let sizesTimer = 0;
function layoutForSizes() {
  sizesTimer = window.setTimeout(() => {
    if (canvas.querySelector(".tile:hover")) return layoutForSizes();
    sizesTimer = 0;
    layoutDirty = true;
    schedule("grid");
  }, 1000);
}

content.addEventListener("scroll", () => {
  if (sizesTimer) {
    // They may be coming into view.
    layoutDirty = true;
    schedule("grid");
  } else if (!frame) requestAnimationFrame(() => mountVisible());
}, { passive: true });
new ResizeObserver(() => {
  if (viewWidth() !== layoutWidth) schedule("grid");
}).observe(content);

// Pictures fade in once loaded.
document.addEventListener("load", (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName === "IMG") t.classList.add("loaded");
}, true);
document.addEventListener("error", (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName !== "IMG") return;
  const tile = t.closest<HTMLElement>(".tile");
  if (tile && !tile.querySelector(".failed")) {
    const img = S.images.get(tile.dataset.id ?? "");
    tile.insertAdjacentHTML("beforeend", `<span class="failed">${img?.kind ?? "?"}</span>`);
  }
}, true);

// ---------------------------------------------------------------- empty states

function renderEmpty() {
  const empty = $("#empty");
  let html = "";
  if (isWelcome()) {
    html = `<div class="welcome-view">
      <div class="welcome-art" aria-hidden="true"><i class="card-a"></i><i class="card-b"></i><i class="card-c"></i><span class="plus">${icons.plus}</span></div>
      <h2>Bring your images in</h2>
      <p>Add a folder and Eagle indexes it where it is. Nothing is copied or moved, and new files show up as soon as they land.</p>
      <div class="actions"><button type="button" class="btn primary" data-act="add-folder">Add Folder… <kbd>⌘O</kbd></button></div>
      <div class="hint">${icons.drop}<span>Or drop folders anywhere in this window</span></div>
      <div class="features">
        <div><span class="dots"><i style="background:#E5484D"></i><i style="background:#F5C443"></i><i style="background:#3E7BFA"></i></span><strong>Filter by colour</strong><span>Every image gets a palette as it is indexed.</span></div>
        <div><span class="key">⌘F</span><strong>Find anything</strong><span>Search names, tags and folders as you type.</span></div>
        <div><span class="key">Space</span><strong>Look closer</strong><span>Open any image full-window and flip with the arrows.</span></div>
      </div>
    </div>`;
  } else if (S.loaded && list().length === 0) {
    const src = S.source;
    const folder = src.kind === "folder" ? S.folders.find((f) => f.id === src.id) : undefined;
    if (sourceImages().length && S.f.query && !hasFilters()) {
      html = `<h3>Nothing matches “${esc(S.f.query)}”</h3><p>Search looks at file names, tags, folder names, captions and authors.</p><button type="button" class="btn" data-act="clear-all">Clear Search</button>`;
    } else if (sourceImages().length && (hasFilters() || S.f.query)) {
      html = `<h3>No images match</h3><p>Try another colour or type, or clear the filters.</p><button type="button" class="btn" data-act="clear-all">Clear Filters</button>`;
    } else if (folder?.missing) {
      html = `<h3>Folder not found</h3><p>${esc(folder.path)} can't be read. If it is on a disk that isn't connected, connect it and look again.</p><div class="actions" style="display:flex;gap:8px"><button type="button" class="btn" data-act="rescan" data-v="${folder.id}">Look Again</button><button type="button" class="btn danger" data-act="remove-folder" data-v="${folder.id}">Remove from Library</button></div>`;
    } else if (folder ? folder.indexing || folder.count > 0 : S.folders.some((f) => f.indexing?.total === 0)) {
      // A folder not listed yet has nothing to index so far.
      html = `<h3>Looking for images…</h3>${folder ? `<p>${esc(folder.path)}</p>` : ""}`;
    } else {
      const copy: Record<string, [string, string]> = {
        all: ["No images yet", "The folders you added have no images in them yet."],
        recent: ["Nothing recent", `No image was added in the past ${RECENT_DAYS} days.`],
        favorites: ["No favorites yet", "Mark images with the heart in the inspector, or press F."],
        untagged: ["Everything is tagged", "Every image has at least one tag."],
        tag: ["No images with this tag", ""],
        folder: ["No images here", "Images you put in this folder show up here."],
        smart: ["No images match", src.kind === "smart" && S.smart.has(src.id) ? `This smart folder shows ${describe(S.smart.get(src.id)!).join(" · ")}.` : ""],
      };
      const [h, p] = copy[src.kind]!;
      html = `<h3>${h}</h3>${p ? `<p>${esc(p)}</p>` : ""}`;
    }
  }
  empty.innerHTML = html;
  empty.hidden = !html;
}

$("#empty").addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  if (act === "add-folder") addFolder();
  else if (act === "clear-all") {
    S.f = emptyFilters();
    refilter();
  } else if (act === "rescan") Library.rescan(el.dataset.v!).catch(fail);
  else if (act === "remove-folder") Library.removeFolder(el.dataset.v!).catch(fail);
});

// ---------------------------------------------------------------- selection

function renderSelection() {
  for (const [id, el] of tiles) markSelected(id, el);
}

function markSelected(id: string, el: HTMLElement) {
  el.classList.toggle("selected", S.selection.has(id));
  el.classList.toggle("focus", S.focus === id && !S.selection.has(id));
}

function selectOnly(id: string) {
  S.selection = new Set([id]);
  S.anchor = S.focus = id;
  reveal(id);
  schedule("selection");
}

function toggleSelect(id: string) {
  if (S.selection.has(id)) S.selection.delete(id);
  else S.selection.add(id);
  S.anchor = S.focus = id;
  schedule("selection");
}

function selectRange(from: string, to: string) {
  const items = list();
  let a = items.findIndex((i) => i.id === from);
  let b = items.findIndex((i) => i.id === to);
  if (a < 0) a = b;
  if (a > b) [a, b] = [b, a];
  S.selection = new Set(items.slice(a, b + 1).map((i) => i.id));
  S.focus = to;
  reveal(to);
  schedule("selection");
}

function clearSelection() {
  if (!S.selection.size) return;
  S.selection.clear();
  schedule("selection");
}

function selected(): Image[] {
  return list().filter((i) => S.selection.has(i.id));
}

/** Scrolls the grid so an image shows. */
function reveal(id: string) {
  const p = where.get(id);
  if (!p) return;
  const st = content.scrollTop;
  const h = content.clientHeight;
  if (p.top < st + 8) content.scrollTop = p.top - (blocks[p.block - 1]?.head ? HEAD + 8 : 16);
  else if (p.top + p.h > st + h - 8) content.scrollTop = p.top + p.h - h + 20;
  mountVisible();
}

/** Moves the focus with the arrow keys; with ⇧ it extends the selection. */
function move(dir: "left" | "right" | "up" | "down", extend: boolean) {
  const items = list();
  if (!items.length) return;
  const cur = S.focus && where.has(S.focus) ? S.focus : null;
  let next: string | undefined;
  if (!cur) next = items[0]!.id;
  else if (dir === "left" || dir === "right") {
    const i = items.findIndex((x) => x.id === cur);
    next = items[clamp(i + (dir === "right" ? 1 : -1), 0, items.length - 1)]?.id;
  } else {
    const p = where.get(cur)!;
    const center = p.x + p.w / 2;
    let i = p.block + (dir === "down" ? 1 : -1);
    while (blocks[i] && !blocks[i]!.items) i += dir === "down" ? 1 : -1;
    const row = blocks[i]?.items;
    if (row) {
      let best = row[0]!;
      for (const q of row) if (Math.abs(q.x + q.w / 2 - center) < Math.abs(best.x + best.w / 2 - center)) best = q;
      next = best.img.id;
    }
  }
  if (!next) return;
  if (extend && S.anchor) selectRange(S.anchor, next);
  else selectOnly(next);
}

content.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  const t = e.target as HTMLElement;
  if (t.closest("#empty")) return;
  const el = t.closest<HTMLElement>("[data-id]");
  content.focus({ preventScroll: true });
  if (!el) return clearSelection();
  const id = el.dataset.id!;
  if (e.shiftKey && S.anchor) selectRange(S.anchor, id);
  else if (e.metaKey) toggleSelect(id);
  else if (!S.selection.has(id) || e.detail > 1) selectOnly(id);
  else {
    S.focus = S.anchor = id;
    schedule("selection");
  }
});
content.addEventListener("click", (e) => {
  // A plain click inside a multiple selection narrows it to that image.
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
  if (el && !e.shiftKey && !e.metaKey && S.selection.size > 1 && e.detail === 1) selectOnly(el.dataset.id!);
});
content.addEventListener("dblclick", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
  if (el) openViewer(el.dataset.id!);
});
content.addEventListener("contextmenu", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
  if (!el) return;
  e.preventDefault();
  const id = el.dataset.id!;
  if (!S.selection.has(id)) selectOnly(id);
  flush();
  const sel = selected();
  const one = sel.length === 1 ? sel[0]! : null;
  const allFav = sel.every((i) => i.favorite);
  openMenu({ x: e.clientX, y: e.clientY }, [
    { label: sel.length > 1 ? `Open ${sel.length} in Viewer` : "Open in Viewer", kbd: "Space", run: () => openViewer(id) },
    { label: "Quick Look", kbd: "⌘Y", run: () => Library.quickLook(id).catch(fail) },
    { label: "Open with Default App", disabled: !one, run: () => Library.openExternally(id).catch(fail) },
    { label: "Show in Finder", kbd: "⇧⌘R", run: () => Library.reveal(id).catch(fail) },
    ...(one?.link ? [{ label: linkLabel(one.link), run: () => openLink(one.link) }] : []),
    "-",
    { label: allFav ? "Remove from Favorites" : "Add to Favorites", kbd: "F", run: () => setFavorite(sel, !allFav) },
    { label: sel.length > 1 ? `Copy ${fmtInt(sel.length)} Images` : "Copy Image", kbd: "⌘C", run: () => copyImages() },
    { label: sel.length > 1 ? "Copy Paths" : "Copy Path", run: () => copyText(sel.map((i) => i.path).join("\n")) },
    "-",
    { label: "Move to Trash…", kbd: "⌘⌫", danger: true, run: () => trash() },
  ]);
});

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch (e) {
    fail(e);
  }
}

/** Puts the selected images, or the one in the viewer, on the clipboard. */
async function copyImages() {
  const ids = viewer.open ? viewer.ids.slice(viewer.i, viewer.i + 1) : selected().map((i) => i.id);
  if (!ids.length) return;
  try {
    await Library.copy(ids);
    toast(`Copied ${plural(ids.length, "image")}`);
  } catch (e) {
    fail(e);
  }
}

/** Whether copying means text: some is selected, or a field has the focus. */
const copiesText = () => !!document.activeElement?.matches("input:not([type=range]), textarea") || !!getSelection()?.toString();
// Edit › Copy, where the web view passes it on; ⌘C comes as a key press.
document.addEventListener("copy", (e) => {
  if (copiesText()) return;
  e.preventDefault();
  copyImages();
});

// ---------------------------------------------------------------- editing

/** Images with edits Go hasn't confirmed yet, and how many each. A folder
 * listed meanwhile still has their old ratings and tags. */
const editing = new Map<string, number>();
function saveEdit(imgs: Image[], save: (ids: string[]) => Promise<void>) {
  const ids = imgs.map((i) => i.id);
  for (const id of ids) editing.set(id, (editing.get(id) ?? 0) + 1);
  save(ids).catch(fail).finally(() => {
    for (const id of ids) {
      const n = editing.get(id)! - 1;
      if (n) editing.set(id, n);
      else editing.delete(id);
    }
  });
}

function setRating(imgs: Image[], rating: number) {
  if (!imgs.length) return;
  for (const i of imgs) i.rating = rating;
  saveEdit(imgs, (ids) => Library.setRating(ids, rating));
  refresh();
}

function setFavorite(imgs: Image[], favorite: boolean) {
  if (!imgs.length) return;
  for (const i of imgs) i.favorite = favorite;
  saveEdit(imgs, (ids) => Library.setFavorite(ids, favorite));
  refresh();
  if (viewer.open) renderViewerChrome();
}

function addTag(imgs: Image[], tag: string) {
  tag = tag.trim().toLowerCase();
  if (!tag || !imgs.length) return;
  for (const i of imgs) if (!i.tags.includes(tag)) i.tags = [...i.tags, tag];
  saveEdit(imgs, (ids) => Library.addTag(ids, tag));
  refresh();
}

function removeTag(imgs: Image[], tag: string) {
  for (const i of imgs) i.tags = i.tags.filter((t) => t !== tag);
  saveEdit(imgs, (ids) => Library.removeTag(ids, tag));
  refresh();
}

async function trash() {
  // In the viewer, only the image it shows: the rest of the selection is out
  // of sight.
  const ids = viewer.open ? viewer.ids.slice(viewer.i, viewer.i + 1) : [...S.selection];
  if (!ids.length) return;
  try {
    const { moved, problem } = await Library.trash(ids);
    if (!moved.length) {
      if (problem) toast(problem);
      return;
    }
    const left = problem ? `. ${fmtInt(ids.length - moved.length)} couldn't be moved` : "";
    toast(`Moved ${plural(moved.length, "image")} to the Trash${left}`, {
      label: "Undo",
      run: () => Library.restore(moved).catch(fail),
    });
  } catch (e) {
    fail(e);
  }
}

async function addFolder() {
  try {
    added(await Library.addFolder());
  } catch (e) {
    fail(e);
  }
}

async function addPaths(paths: string[]) {
  try {
    added(await Library.addPaths(paths));
  } catch (e) {
    fail(e);
  }
}

function added(folders: Folder[]) {
  if (!folders.length) return;
  for (const f of folders) if (!S.folders.some((x) => x.id === f.id)) S.folders.push(f);
  setSource({ kind: "folder", id: folders[0]!.id, dir: "" });
  toast(folders.length === 1 ? `Added ${folders[0]!.name}` : `Added ${folders.length} folders`);
}

// ---------------------------------------------------------------- captions

const URL_RE = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** A caption as HTML: escaped, with its web links made clickable. */
function captionHTML(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    out += esc(text.slice(last, m.index));
    const url = m[0];
    const shown = url.replace(/^https?:\/\/(www\.)?/, "");
    out += `<a href="${esc(url)}" data-act="open-link" data-v="${esc(url)}" title="${esc(url)}">${esc(shown.length > 40 ? shown.slice(0, 39) + "…" : shown)}</a>`;
    last = m.index + url.length;
  }
  return out + esc(text.slice(last));
}

function linkLabel(link: string): string {
  try {
    const host = new URL(link).hostname.replace(/^www\./, "");
    return host === "x.com" || host === "twitter.com" ? "View on X" : `Open on ${host}`;
  } catch {
    return "Open Original";
  }
}

function openLink(url: string) {
  Library.openLink(url).catch(fail);
}

/** Long captions start folded; this remembers which image was unfolded. */
let expandedCaption: string | null = null;
const isLongCaption = (text: string) => text.length > 280 || text.split("\n").length > 6;

function captionSection(img: Image): string {
  if (!img.caption && !img.author && !img.link) return "";
  const long = isLongCaption(img.caption);
  const open = expandedCaption === img.id;
  return `
    <div class="ins-section caption">
      ${img.author ? `<div class="cap-author" title="${esc(img.author)}">${esc(img.author)}</div>` : ""}
      ${img.caption ? `<p class="cap-text${long && !open ? " folded" : ""}">${captionHTML(img.caption)}</p>` : ""}
      ${long || img.link ? `<div class="cap-actions">
        ${long ? `<button type="button" class="link" data-act="caption-more">${open ? "Show Less" : "Show More"}</button>` : ""}
        ${img.link ? `<button type="button" class="link" data-act="open-link" data-v="${esc(img.link)}" title="${esc(img.link)}">${esc(linkLabel(img.link))}</button>` : ""}
      </div>` : ""}
    </div>`;
}

// ---------------------------------------------------------------- inspector

/** The images the inspector shows, to tell whether a tag being typed is still
 * meant for them. */
let inspected: string[] = [];

function renderInspector() {
  const el = $("#inspector");
  const typed = el.querySelector<HTMLInputElement>("input[data-act=tag]");
  const typing = typed !== null && document.activeElement === typed;
  const before = inspected;
  inspected = [];
  if (!S.inspector || isWelcome()) {
    el.innerHTML = "";
    return;
  }
  const sel = selected();
  inspected = sel.map((i) => i.id);
  let html: string;
  if (sel.length === 1) html = inspectOne(sel[0]!);
  else if (sel.length > 1) html = inspectMany(sel);
  else html = inspectView();
  el.innerHTML = `<div class="ins">${html}</div>`;
  // A tag half typed stays, and so does the focus: without it the next keys
  // would rate the image or make it a favorite.
  const input = el.querySelector<HTMLInputElement>("input[data-act=tag]");
  if (!typed || !input || before.length !== inspected.length || before.some((id, i) => id !== inspected[i])) return;
  input.value = typed.value;
  if (typing) {
    input.focus({ preventScroll: true });
    input.setSelectionRange(typed.selectionStart, typed.selectionEnd);
  }
}

function paletteHTML(colors: string[], thin = false) {
  if (!colors.length) return `<div class="palette pending${thin ? " thin" : ""}" title="Finding colours…"></div>`;
  return `<div class="palette${thin ? " thin" : ""}">${colors
    .map((hex) => {
      const n = parseInt(hex.slice(1), 16);
      const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
      return `<button type="button" data-act="palette" data-v="${hex}" style="background:${hex};color:${lum > 150 ? "rgba(0,0,0,.7)" : "rgba(255,255,255,.9)"}" title="Find images with this colour"><span>${hex}</span></button>`;
    })
    .join("")}</div>`;
}

function starsHTML(rating: number, mixed = false) {
  return `<div class="stars${mixed ? " mixed" : ""}" role="group" aria-label="Rating">${[1, 2, 3, 4, 5]
    .map((n) => `<button type="button" data-act="rate" data-v="${n}" class="${n <= rating ? "on" : ""}" aria-label="${n} star${n > 1 ? "s" : ""}">${icons.star}</button>`)
    .join("")}</div>`;
}

function folderPath(img: Image) {
  const name = folderName(img.folder);
  return img.dir ? `${name} › ${img.dir.replaceAll("/", " › ")}` : name;
}

function inspectOne(img: Image) {
  const ar = img.width ? `${img.width} / ${img.height}` : "3 / 2";
  // Tall images are kept short, so the details stay in view.
  const maxW = Math.round(240 * aspect(img));
  return `
    <div class="preview" style="aspect-ratio:${ar};width:min(100%, ${maxW}px);margin-inline:auto;background:${img.palette[0] ?? "var(--tile-bg)"}">
      <img alt="" src="${thumbURL(img)}">
      <button type="button" data-act="viewer" aria-label="Open in viewer" title="Open in viewer (Space)">${icons.expand}</button>
    </div>
    <div class="ins-name" title="${esc(img.name)}">${esc(img.name)}</div>
    <div class="ins-sub">${img.kind} · ${dims(img)} · ${fmtBytes(img.size)}</div>
    ${captionSection(img)}
    <div class="ins-section" style="padding-top:16px">${paletteHTML(img.palette)}</div>
    <div class="ins-section">
      <div class="ins-row"><h4>Rating</h4><div style="display:flex;align-items:center;gap:4px">${starsHTML(img.rating)}<button type="button" class="fav-btn${img.favorite ? " on" : ""}" data-act="fav" aria-pressed="${img.favorite}" aria-label="Favorite" title="Favorite (F)">${img.favorite ? icons.heartFill : icons.heart}</button></div></div>
      <h4>Tags</h4>
      <div class="tags">${img.tags.map((t) => `<span class="t">${esc(t)}<button type="button" data-act="untag" data-v="${esc(t)}" aria-label="Remove tag ${esc(t)}">${icons.closeSmall}</button></span>`).join("")}<input data-act="tag" placeholder="Add tag" aria-label="Add tag" spellcheck="false"></div>
    </div>
    <div class="ins-section">
      <dl class="info">
        <dt>Dimensions</dt><dd>${img.width ? `${dims(img)} px` : "—"}</dd>
        <dt>File size</dt><dd>${fmtBytes(img.size)}</dd>
        <dt>Kind</dt><dd>${KIND_LABEL[img.kind]}</dd>
        <dt>Added</dt><dd>${fmtDate(img.added)}</dd>
        <dt>Modified</dt><dd>${fmtDate(img.modified)}</dd>
        <dt>Folder</dt><dd title="${esc(img.path)}">${esc(folderPath(img))}</dd>
      </dl>
    </div>
    <div class="ins-section"><div class="actions"><button type="button" class="btn primary" data-act="viewer">Open</button><button type="button" class="btn" data-act="reveal">Show in Finder</button></div></div>`;
}

function inspectMany(sel: Image[]) {
  const top = sel.slice(0, 3).reverse();
  const bytes = sel.reduce((a, i) => a + i.size, 0);
  const kinds = [...new Set(sel.map((i) => i.kind))];
  // The palette the images share: their colors, weighted by coverage.
  const weight = new Map<string, number>();
  for (const img of sel) img.palette.forEach((hex, i) => weight.set(hex, (weight.get(hex) ?? 0) + (img.weights[i] ?? 0)));
  const shared: string[] = [];
  for (const [hex] of [...weight].sort((a, b) => b[1] - a[1])) {
    if (shared.length === 5) break;
    if (!shared.some((h) => colorDistance(h, hex) < 40)) shared.push(hex);
  }
  const ratings = new Set(sel.map((i) => i.rating));
  const rating = ratings.size === 1 ? sel[0]!.rating : 0;
  const tagCount = new Map<string, number>();
  for (const img of sel) for (const t of img.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const tags = [...tagCount].sort((a, b) => b[1] - a[1]);
  const allFav = sel.every((i) => i.favorite);
  return `
    <div class="stack" aria-hidden="true">${top.map((i) => `<img alt="" src="${thumbURL(i)}" style="background:${i.palette[0] ?? "var(--tile-bg)"}">`).join("")}<span class="n">${fmtInt(sel.length)}</span></div>
    <div class="ins-name">${plural(sel.length, "image")} selected</div>
    <div class="ins-sub">${kinds.slice(0, 3).join(", ")}${kinds.length > 3 ? "…" : ""} · ${fmtBytes(bytes)} total</div>
    <div class="ins-section" style="padding-top:16px"><h4>Shared palette</h4>${paletteHTML(shared, true)}</div>
    <div class="ins-section">
      <div class="ins-row"><h4>Rating${ratings.size > 1 ? " · mixed" : ""}</h4><div style="display:flex;align-items:center;gap:4px">${starsHTML(rating, ratings.size > 1)}<button type="button" class="fav-btn${allFav ? " on" : ""}" data-act="fav" aria-label="Favorite all">${allFav ? icons.heartFill : icons.heart}</button></div></div>
      <h4>Tags</h4>
      <div class="tags">${tags.map(([t, n]) => `<span class="t${n < sel.length ? " partial" : ""}" title="${n < sel.length ? `On ${n} of ${sel.length}` : "On all"}">${esc(t)}${n < sel.length ? ` · ${n}` : ""}<button type="button" data-act="untag" data-v="${esc(t)}" aria-label="Remove tag ${esc(t)} from all">${icons.closeSmall}</button></span>`).join("")}<input data-act="tag" placeholder="Tag all" aria-label="Add a tag to all" spellcheck="false"></div>
    </div>
    <div class="ins-section actions-col">
      <button type="button" class="btn primary" data-act="viewer">Open ${fmtInt(sel.length)} in Viewer</button>
      <div class="actions"><button type="button" class="btn" data-act="reveal">Show in Finder</button><button type="button" class="btn danger" data-act="trash">Move to Trash…</button></div>
    </div>`;
}

function inspectView() {
  const items = list();
  const bytes = items.reduce((a, i) => a + i.size, 0);
  const byKind = new Map<Kind, number>();
  const byColor = new Map<string, number>();
  for (const i of items) {
    byKind.set(i.kind, (byKind.get(i.kind) ?? 0) + 1);
    for (const c of i.colors) byColor.set(c, (byColor.get(c) ?? 0) + 1);
  }
  const kinds = KINDS.filter((k) => byKind.get(k));
  const maxColor = Math.max(1, ...byColor.values());
  const colors = COLORS.filter((c) => byColor.get(c.name)).sort((a, b) => byColor.get(b.name)! - byColor.get(a.name)!);
  return `
    <h4 style="margin:0;font-size:11px;font-weight:600;color:var(--text-2)">${esc(sourceTitle())}</h4>
    <div class="big-num">${fmtInt(items.length)}</div>
    <div class="ins-sub">${items.length === 1 ? "image" : "images"} · ${fmtBytes(bytes)}</div>
    ${kinds.length ? `<div class="ins-section" style="margin-top:8px"><h4>Types</h4>
      <div class="breakdown">${kinds.map((k) => `<i style="flex:${byKind.get(k)};background:${KIND_COLOR[k]}"></i>`).join("")}</div>
      <div class="legend">${kinds.map((k) => `<div><i style="background:${KIND_COLOR[k]}"></i>${k}<span>${fmtInt(byKind.get(k)!)}</span></div>`).join("")}</div></div>` : ""}
    ${colors.length ? `<div class="ins-section"><h4>Colours</h4><div class="color-bars">${colors
      .map((c) => `<button type="button" data-act="color" data-v="${c.name}"><span class="sw" style="background:${c.hex}"></span><span class="lbl">${c.name}</span><span class="track"><i style="width:${(byColor.get(c.name)! / maxColor) * 100}%;background:${c.hex}"></i></span><span class="n">${fmtInt(byColor.get(c.name)!)}</span></button>`)
      .join("")}</div></div>` : ""}
    <div class="ins-section"><p style="margin:0;font-size:12px;color:var(--text-2);line-height:1.5">Select an image to see its details. Double-click or press Space to open it.</p></div>`;
}

$("#inspector").addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el) return;
  const sel = selected();
  const v = el.dataset.v ?? "";
  switch (el.dataset.act) {
    case "open-link": e.preventDefault(); openLink(v); break;
    case "caption-more":
      expandedCaption = expandedCaption === sel[0]?.id ? null : sel[0]?.id ?? null;
      schedule("inspector");
      break;
    case "viewer": openViewer(); break;
    case "reveal": if (sel[0]) Library.reveal(sel[0].id).catch(fail); break;
    case "trash": trash(); break;
    case "rate": {
      const n = Number(v);
      const same = sel.length === 1 && sel[0]!.rating === n;
      setRating(sel, same ? 0 : n);
      break;
    }
    case "fav": setFavorite(sel, !sel.every((i) => i.favorite)); break;
    case "untag": removeTag(sel, v); break;
    case "palette": {
      const family = colorFamilyOf(v);
      S.f.colors = new Set([family]);
      refilter();
      break;
    }
    case "color": toggleColor(v); break;
  }
});
$("#inspector").addEventListener("keydown", (e) => {
  const input = e.target as HTMLInputElement;
  if (input.dataset.act !== "tag" || isIME(e)) return;
  if (e.key === "Enter") {
    const tag = input.value;
    input.value = "";
    addTag(selected(), tag);
  } else if (e.key === "Escape") {
    input.value = "";
    input.blur();
    e.stopPropagation();
  }
});

$("#inspector").addEventListener("compositionstart", () => (composingTag = true));
$("#inspector").addEventListener("compositionend", () => {
  composingTag = false;
  if (dirty.size) schedule();
});

function colorDistance(a: string, b: string): number {
  const x = parseInt(a.slice(1), 16);
  const y = parseInt(b.slice(1), 16);
  return Math.hypot(((x >> 16) & 255) - ((y >> 16) & 255), ((x >> 8) & 255) - ((y >> 8) & 255), (x & 255) - (y & 255));
}

/** Mirrors colorFamily in imaging.go, for colors clicked in a palette. */
function colorFamilyOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2, d = mx - mn;
  let h = 0, s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  if (l < 0.13) return "black";
  if (l > 0.86 && d < 0.2) return "white";
  if (d < 0.1 || s < 0.12) return l > 0.78 ? "white" : l < 0.24 ? "black" : "gray";
  if ((h < 45 || h >= 340) && l < 0.46 && s < 0.65) return "brown";
  if (h >= 345 || h < 14) return "red";
  if (h < 42) return "orange";
  if (h < 66) return "yellow";
  if (h < 160) return "green";
  if (h < 195) return "teal";
  if (h < 252) return "blue";
  if (h < 292) return "purple";
  return "pink";
}

// ---------------------------------------------------------------- status bar

function renderStatus() {
  const items = list();
  const n = S.selection.size;
  const left = n
    ? `${fmtInt(n)} of ${plural(items.length, "image")} selected · ${fmtBytes(selected().reduce((a, i) => a + i.size, 0))}`
    : plural(items.length, "image");
  $("#statusbar").innerHTML = `<span>${left}</span><span class="spacer"></span><span>Space to view · ⌘I inspector</span>`;
}

// ---------------------------------------------------------------- viewer

const viewerEl = $("#viewer");
const viewer = {
  open: false,
  ids: [] as string[],
  i: 0,
  zoom: 0, // 0 fits the image to the window; otherwise its scale
  panX: 0,
  panY: 0,
  info: true,
  natural: { w: 0, h: 0 },
  version: "", // of the image on show
};

/** A full image, loading or loaded. */
interface Full { el: HTMLImageElement; version: string; ready: boolean; done: Promise<void> }
/** The full images of the one on show and its neighbours, by image ID, so
 * flipping to the next doesn't wait. */
const fulls = new Map<string, Full>();

function loadFull(img: Image): Full {
  const have = fulls.get(img.id);
  if (have?.version === img.version) return have;
  const el = new window.Image();
  el.src = fullURL(img);
  const full: Full = { el, version: img.version, ready: false, done: Promise.resolve() };
  // Decoded before it shows, so it doesn't appear in strips.
  full.done = el.decode().then(() => void (full.ready = true), () => {});
  fulls.set(img.id, full);
  return full;
}

/** Forgets full images but those of ids. Taking the address away stops the
 * ones still loading, and the conversions they wait for. */
function dropFulls(ids: string[] = []) {
  for (const [id, full] of fulls) {
    if (ids.includes(id)) continue;
    fulls.delete(id);
    full.el.removeAttribute("src");
  }
}

function showPhoto(el: HTMLImageElement) {
  const photo = viewerEl.querySelector("img.photo")!;
  if (photo === el) return;
  el.className = "photo";
  el.alt = "";
  el.draggable = false;
  photo.replaceWith(el);
}

function openViewer(startId?: string) {
  const items = list();
  if (!items.length) return;
  const sel = selected();
  const ids = sel.length > 1 ? sel.map((i) => i.id) : items.map((i) => i.id);
  const start = startId ?? S.focus ?? sel[0]?.id ?? ids[0]!;
  viewer.ids = ids;
  viewer.i = Math.max(0, ids.indexOf(start));
  viewer.open = true;
  closePopover();
  viewerEl.innerHTML = `
    <img class="ambient" alt="" aria-hidden="true">
    <div class="vignette" aria-hidden="true"></div>
    <header>
      <div class="side"></div>
      <div class="title"><b></b><span></span></div>
      <div class="side right">
        <button type="button" class="v-btn fav" data-act="fav" aria-label="Favorite" title="Favorite (F)"></button>
        <button type="button" class="v-btn" data-act="info" aria-label="Show info" title="Info (I)">${icons.info}</button>
        <button type="button" class="v-btn" data-act="close" aria-label="Close viewer" title="Close (Esc)">${icons.close}</button>
      </div>
    </header>
    <div class="stage">
      <img class="photo" alt="" draggable="false">
      <button type="button" class="nav prev" data-act="prev" aria-label="Previous image">${icons.chevronLeft}</button>
      <button type="button" class="nav next" data-act="next" aria-label="Next image">${icons.chevronRight}</button>
      <div class="zoombar">
        <button type="button" class="v-btn" data-act="zoom-out" aria-label="Zoom out">${icons.minus}</button>
        <span class="pct"></span>
        <button type="button" class="v-btn" data-act="zoom-in" aria-label="Zoom in">${icons.plusLg}</button>
        <span class="sep"></span>
        <button type="button" class="v-btn" data-act="fit">Fit</button>
        <button type="button" class="v-btn" data-act="actual">1:1</button>
      </div>
      <aside class="hud" aria-label="Image info"></aside>
    </div>
    <nav class="filmstrip" aria-label="Filmstrip"></nav>`;
  viewerEl.hidden = false;
  showCurrent();
}

function closeViewer() {
  viewer.open = false;
  viewerEl.hidden = true;
  viewerEl.innerHTML = "";
  dropFulls();
  const id = viewer.ids[viewer.i];
  if (id && S.selection.size <= 1) selectOnly(id);
  content.focus({ preventScroll: true });
}

const current = () => S.images.get(viewer.ids[viewer.i] ?? "");

function showCurrent() {
  const img = current();
  if (!img) return closeViewer();
  viewer.zoom = 0;
  viewer.panX = viewer.panY = 0;
  viewer.natural = { w: img.width, h: img.height };
  viewer.version = img.version;
  viewerEl.querySelector<HTMLImageElement>(".ambient")!.src = thumbURL(img);
  const full = loadFull(img);
  const showFull = () => {
    // A preview of a HEIC or RAW file can be smaller than the original:
    // zoom is measured against the original's size when it is known.
    if (!img.width) viewer.natural = { w: full.el.naturalWidth, h: full.el.naturalHeight };
    showPhoto(full.el);
  };
  if (full.ready) showFull();
  else {
    // The thumbnail shows at once; the full image replaces it once loaded.
    const thumb = new window.Image();
    thumb.src = thumbURL(img);
    showPhoto(thumb);
  }
  const near = [viewer.i, viewer.i + 1, viewer.i - 1].flatMap((i) => viewer.ids[i] ?? []);
  dropFulls(near);
  full.done.then(() => {
    if (!viewer.open || fulls.get(img.id) !== full || viewer.ids[viewer.i] !== img.id) return;
    if (full.ready) {
      showFull();
      layoutPhoto(false);
    }
    // The neighbours wait until this one is there.
    for (const id of near) {
      const next = S.images.get(id);
      if (next) loadFull(next);
    }
  });
  renderViewerChrome();
  renderFilmstrip();
  layoutPhoto(false);
  if (S.selection.size <= 1) {
    S.selection = new Set([img.id]);
    S.focus = S.anchor = img.id;
  }
}

/** Takes changes of the library into the viewer: images that are gone leave it,
 * and when the one on show does, the next takes its place. */
function syncViewer() {
  if (!viewer.open) return;
  const shown = viewer.ids[viewer.i]!;
  const before = viewer.ids.slice(0, viewer.i).filter((id) => S.images.has(id)).length;
  const ids = viewer.ids.filter((id) => S.images.has(id));
  if (ids.length === viewer.ids.length) {
    // The file on show may have been edited.
    return current()?.version === viewer.version ? renderViewerChrome() : showCurrent();
  }
  viewer.ids = ids;
  viewer.i = clamp(before, 0, Math.max(0, ids.length - 1));
  if (ids[viewer.i] !== shown) return showCurrent();
  renderViewerChrome();
  renderFilmstrip();
}

function renderViewerChrome() {
  const img = current();
  if (!img) return;
  viewerEl.querySelector(".title b")!.textContent = img.name;
  viewerEl.querySelector(".title span")!.textContent = `${fmtInt(viewer.i + 1)} of ${fmtInt(viewer.ids.length)} · ${fmtDate(dateOf(img))}`;
  const fav = viewerEl.querySelector<HTMLElement>("[data-act=fav]")!;
  fav.classList.toggle("on", img.favorite);
  fav.innerHTML = img.favorite ? icons.heartFill : icons.heart;
  viewerEl.querySelector("[data-act=info]")!.classList.toggle("on", viewer.info);
  viewerEl.querySelector<HTMLButtonElement>(".nav.prev")!.disabled = viewer.i === 0;
  viewerEl.querySelector<HTMLButtonElement>(".nav.next")!.disabled = viewer.i === viewer.ids.length - 1;
  const hud = viewerEl.querySelector<HTMLElement>(".hud")!;
  hud.hidden = !viewer.info;
  hud.innerHTML = `
    <div><b>${esc(img.name)}</b><div class="sub">${img.kind} · ${dims(img)} · ${fmtBytes(img.size)}</div></div>
    ${img.caption || img.author ? `<div class="cap">
      ${img.author ? `<div class="cap-author">${esc(img.author)}</div>` : ""}
      ${img.caption ? `<p class="cap-text">${captionHTML(img.caption)}</p>` : ""}
      ${img.link ? `<button type="button" class="cap-link" data-act="open-link" data-v="${esc(img.link)}">${esc(linkLabel(img.link))}</button>` : ""}
    </div>` : ""}
    ${img.palette.length ? `<div class="pal">${img.palette.map((h) => `<i style="background:${h}"></i>`).join("")}</div>` : ""}
    <dl>
      <dt>Rating</dt><dd class="${img.rating ? "rate" : ""}">${img.rating ? stars(img.rating) : "Not rated"}</dd>
      ${img.tags.length ? `<dt>Tags</dt><dd>${esc(img.tags.join(", "))}</dd>` : ""}
      <dt>Folder</dt><dd title="${esc(img.path)}">${esc(folderPath(img))}</dd>
    </dl>`;
  // Fade the caption's bottom edge while there's more of it to scroll to.
  const cap = hud.querySelector<HTMLElement>(".cap-text");
  if (cap) {
    const fade = () => cap.classList.toggle("more", cap.scrollTop + cap.clientHeight < cap.scrollHeight - 2);
    cap.addEventListener("scroll", fade, { passive: true });
    if (!hud.hidden) fade();
  }
}

function renderFilmstrip() {
  const strip = viewerEl.querySelector<HTMLElement>(".filmstrip")!;
  const from = Math.max(0, viewer.i - 40);
  const to = Math.min(viewer.ids.length, viewer.i + 41);
  let html = "";
  for (let k = from; k < to; k++) {
    const img = S.images.get(viewer.ids[k]!);
    if (!img) continue;
    html += `<button type="button" data-act="go" data-v="${k}" class="${k === viewer.i ? "on" : ""}" aria-label="${esc(img.name)}" style="aspect-ratio:${aspect(img)}"><img alt="" src="${thumbURL(img)}"></button>`;
  }
  strip.innerHTML = html;
  const on = strip.querySelector<HTMLElement>(".on");
  if (on) {
    strip.style.scrollBehavior = "auto";
    strip.scrollLeft = on.offsetLeft + on.offsetWidth / 2 - strip.clientWidth / 2;
    strip.style.scrollBehavior = "";
  }
}

function fitScale() {
  const stage = viewerEl.querySelector<HTMLElement>(".stage")!;
  const { w, h } = viewer.natural;
  if (!w || !h) return 1;
  // Room for the arrows at the sides and the zoom bar below.
  return Math.min((stage.clientWidth - 180) / w, (stage.clientHeight - 150) / h, 1);
}
const scaleNow = () => (viewer.zoom || fitScale());

function layoutPhoto(animate = true) {
  const stage = viewerEl.querySelector<HTMLElement>(".stage");
  const photo = viewerEl.querySelector<HTMLImageElement>("img.photo");
  if (!stage || !photo) return;
  let { w, h } = viewer.natural;
  if (!w || !h) {
    w = photo.naturalWidth || 1200;
    h = photo.naturalHeight || 800;
    viewer.natural = { w, h };
  }
  const scale = scaleNow();
  const pw = w * scale;
  const ph = h * scale;
  const maxX = Math.max(0, (pw - stage.clientWidth) / 2);
  const maxY = Math.max(0, (ph - stage.clientHeight) / 2);
  viewer.panX = clamp(viewer.panX, -maxX, maxX);
  viewer.panY = clamp(viewer.panY, -maxY, maxY);
  stage.classList.toggle("animate", animate);
  stage.classList.toggle("zoomed", viewer.zoom > 0 && (maxX > 0 || maxY > 0));
  photo.style.width = `${pw}px`;
  photo.style.height = `${ph}px`;
  photo.style.transform = `translate(calc(-50% + ${viewer.panX}px), calc(-50% + ${viewer.panY}px))`;
  viewerEl.querySelector(".pct")!.textContent = `${Math.round(scale * 100)}%`;
  viewerEl.querySelector("[data-act=fit]")!.classList.toggle("on", !viewer.zoom);
}

function zoomTo(scale: number, cx = 0, cy = 0, animate = true) {
  const fit = fitScale();
  const before = scaleNow();
  const next = clamp(scale, Math.min(fit, 1) * 0.999, 8);
  if (next <= fit) {
    viewer.zoom = 0;
    viewer.panX = viewer.panY = 0;
  } else {
    // Keep the point under the cursor where it is.
    viewer.panX = (viewer.panX - cx) * (next / before) + cx;
    viewer.panY = (viewer.panY - cy) * (next / before) + cy;
    viewer.zoom = next;
  }
  layoutPhoto(animate);
}

function go(i: number) {
  if (i < 0 || i >= viewer.ids.length || i === viewer.i) return;
  viewer.i = i;
  showCurrent();
}

viewerEl.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el) return;
  const img = current();
  switch (el.dataset.act) {
    case "open-link": e.preventDefault(); openLink(el.dataset.v ?? ""); break;
    case "close": closeViewer(); break;
    case "prev": go(viewer.i - 1); break;
    case "next": go(viewer.i + 1); break;
    case "go": go(Number(el.dataset.v)); break;
    case "info": viewer.info = !viewer.info; renderViewerChrome(); break;
    case "fav": if (img) setFavorite([img], !img.favorite); break;
    case "zoom-in": zoomTo(scaleNow() * 1.5); break;
    case "zoom-out": zoomTo(scaleNow() / 1.5); break;
    case "fit": zoomTo(0); break;
    case "actual": zoomTo(1); break;
  }
});

viewerEl.addEventListener("dblclick", (e) => {
  if (!(e.target as HTMLElement).matches("img.photo")) return;
  const stage = viewerEl.querySelector<HTMLElement>(".stage")!.getBoundingClientRect();
  const cx = e.clientX - stage.left - stage.width / 2;
  const cy = e.clientY - stage.top - stage.height / 2;
  if (viewer.zoom) zoomTo(0);
  else zoomTo(Math.max(1, fitScale() * 2), cx, cy);
});

viewerEl.addEventListener("wheel", (e) => {
  const t = e.target as HTMLElement;
  // The info panel scrolls its own caption.
  if (!viewer.open || !t.closest(".stage") || t.closest(".hud")) return;
  e.preventDefault();
  const stage = viewerEl.querySelector<HTMLElement>(".stage")!.getBoundingClientRect();
  if (e.ctrlKey) {
    // Pinch on the trackpad.
    const cx = e.clientX - stage.left - stage.width / 2;
    const cy = e.clientY - stage.top - stage.height / 2;
    zoomTo(scaleNow() * Math.exp(-e.deltaY * 0.01), cx, cy, false);
  } else if (viewer.zoom) {
    viewer.panX -= e.deltaX;
    viewer.panY -= e.deltaY;
    layoutPhoto(false);
  }
}, { passive: false });

let drag: { x: number; y: number; px: number; py: number } | null = null;
viewerEl.addEventListener("pointerdown", (e) => {
  const t = e.target as HTMLElement;
  if (!viewer.zoom || !t.matches("img.photo")) return;
  drag = { x: e.clientX, y: e.clientY, px: viewer.panX, py: viewer.panY };
  t.setPointerCapture(e.pointerId);
  viewerEl.querySelector(".stage")!.classList.add("dragging");
});
viewerEl.addEventListener("pointermove", (e) => {
  if (!drag) return;
  viewer.panX = drag.px + e.clientX - drag.x;
  viewer.panY = drag.py + e.clientY - drag.y;
  layoutPhoto(false);
});
viewerEl.addEventListener("pointerup", () => {
  drag = null;
  viewerEl.querySelector(".stage")?.classList.remove("dragging");
});
window.addEventListener("resize", () => {
  if (viewer.open) layoutPhoto(false);
});

function viewerKey(e: KeyboardEvent) {
  const img = current();
  switch (e.key) {
    case "Escape":
    case " ":
      closeViewer();
      break;
    case "ArrowLeft":
      go(viewer.i - 1);
      break;
    case "ArrowRight":
      go(viewer.i + 1);
      break;
    case "+":
    case "=":
      zoomTo(scaleNow() * 1.5);
      break;
    case "-":
      zoomTo(scaleNow() / 1.5);
      break;
    case "0":
      zoomTo(0);
      break;
    case "1":
      zoomTo(1);
      break;
    case "i":
      viewer.info = !viewer.info;
      renderViewerChrome();
      break;
    case "f":
      if (img) setFavorite([img], !img.favorite);
      break;
    default:
      return;
  }
  e.preventDefault();
}

// ---------------------------------------------------------------- keyboard & commands

function runCommand(cmd: string) {
  if (viewer.open) {
    if (cmd === "zoomIn") return zoomTo(scaleNow() * 1.5);
    if (cmd === "zoomOut") return zoomTo(scaleNow() / 1.5);
    if (cmd === "openViewer") return closeViewer();
  }
  const focusId = viewer.open ? viewer.ids[viewer.i] : S.focus ?? [...S.selection][0];
  switch (cmd) {
    case "addFolder": addFolder(); break;
    case "saveSmart": saveSmart(); break;
    case "openViewer": openViewer(); break;
    case "quickLook": if (focusId) Library.quickLook(focusId).catch(fail); break;
    case "reveal": if (focusId) Library.reveal(focusId).catch(fail); break;
    case "copy": copyImages(); break;
    case "trash": trash(); break;
    case "layoutJustified": setLayout("justified"); break;
    case "layoutGrid": setLayout("grid"); break;
    case "zoomIn": setZoom(S.zoom + 40); break;
    case "zoomOut": setZoom(S.zoom - 40); break;
    case "toggleFilters":
      S.filterbar = !S.filterbar;
      savePrefs();
      schedule("chrome");
      break;
    case "toggleInspector": toggleInspector(); break;
    case "find":
      if (viewer.open) closeViewer();
      search.focus();
      search.select();
      break;
  }
}
events.command.on(runCommand);

// Outside MyGo there is no menu bar, so the page takes its shortcuts.
const BROWSER_SHORTCUTS: Record<string, string> = {
  o: "addFolder", f: "find", i: "toggleInspector", "1": "layoutJustified", "2": "layoutGrid",
  "=": "zoomIn", "-": "zoomOut", Backspace: "trash", y: "quickLook",
};

document.addEventListener("keydown", (e) => {
  if (isIME(e)) return;
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "c" && !copiesText()) {
    e.preventDefault();
    if (!e.repeat) copyImages();
    return;
  }
  if (viewer.open) return viewerKey(e);
  const t = e.target as HTMLElement;
  const typing = t.matches("input, textarea, [contenteditable]");
  if (e.key === "Escape") {
    if (pop) closePopover();
    else if (typing) t.blur();
    else clearSelection();
    return;
  }
  if (typing) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !isMyGo() && BROWSER_SHORTCUTS[e.key]) {
    e.preventDefault();
    return runCommand(BROWSER_SHORTCUTS[e.key]!);
  }
  if (mod && e.key.toLowerCase() === "a") {
    e.preventDefault();
    S.selection = new Set(list().map((i) => i.id));
    schedule("selection");
    return;
  }
  if (mod || e.altKey) return;
  switch (e.key) {
    case "ArrowLeft": move("left", e.shiftKey); break;
    case "ArrowRight": move("right", e.shiftKey); break;
    case "ArrowUp": move("up", e.shiftKey); break;
    case "ArrowDown": move("down", e.shiftKey); break;
    case " ":
    case "Enter":
      if (S.selection.size || S.focus) openViewer();
      break;
    case "f":
      setFavorite(selected(), !selected().every((i) => i.favorite));
      break;
    default:
      if (/^[0-5]$/.test(e.key)) {
        setRating(selected(), Number(e.key));
        break;
      }
      return;
  }
  e.preventDefault();
});

// ---------------------------------------------------------------- toast

const toastEl = $("#toast");
let toastTimer = 0;
function toast(message: string, action?: { label: string; run: () => void }) {
  toastEl.innerHTML = `<span>${esc(message)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
  toastEl.classList.toggle("has-action", !!action);
  toastEl.classList.add("on");
  const btn = toastEl.querySelector("button");
  if (btn && action) btn.onclick = () => {
    toastEl.classList.remove("on");
    action.run();
  };
  toastLife = action ? 10000 : 3500;
  armToast();
}
let toastLife = 3500;
function armToast() {
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("on"), toastLife);
}
// The toast waits while the pointer is on it, so Undo stays reachable.
toastEl.addEventListener("mouseenter", () => clearTimeout(toastTimer));
toastEl.addEventListener("mouseleave", () => {
  if (toastEl.classList.contains("on")) armToast();
});

// ---------------------------------------------------------------- drag and drop

// Enters and leaves can't be counted to tell when a drag is over: a tile
// removed under the pointer, as happens while indexing, never says it was
// left. Instead the drop zone covers the page and takes the drag itself, and
// goes away when left, or when the drag stops reporting.
const dropzone = $("#dropzone");
let dropTimer = 0;
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
function showDropzone() {
  clearTimeout(dropTimer);
  // dragover repeats for as long as files are over the page, even held still.
  dropTimer = window.setTimeout(hideDropzone, 1000);
  if (dropzone.classList.contains("on")) return;
  closePopover();
  dropzone.classList.add("on");
}
function hideDropzone() {
  clearTimeout(dropTimer);
  dropzone.classList.remove("on");
}
window.addEventListener("dragenter", (e) => {
  if (hasFiles(e)) showDropzone();
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  showDropzone();
});
dropzone.addEventListener("dragleave", hideDropzone);
window.addEventListener("drop", (e) => {
  e.preventDefault();
  hideDropzone();
});
if (isMyGo()) onFileDrop(({ paths }) => addPaths(paths));

// ---------------------------------------------------------------- library events

events.folders.on((folders) => {
  // Their names count in searches; how far indexing is does not.
  const names = (fs: Folder[]) => fs.map((f) => `${f.id} ${f.name}`).join("\n");
  const changed = names(folders) !== names(S.folders);
  S.folders = folders;
  if (S.source.kind === "folder" && !folders.some((f) => S.source.kind === "folder" && f.id === S.source.id)) S.source = { kind: "all" };
  if (changed) refresh();
  else schedule("chrome", "sidebar", "toolbar", "grid");
});

events.images.on(({ images, gone }) => {
  const old = new Map<string, Image>();
  for (const id of editing.keys()) if (S.images.has(id)) old.set(id, S.images.get(id)!);
  for (const id of gone) S.images.delete(id);
  for (const img of images) {
    const mine = old.get(img.id);
    S.images.set(img.id, mine ? { ...img, rating: mine.rating, favorite: mine.favorite, tags: mine.tags } : img);
  }
  refresh();
  syncViewer();
});

events.folderRemoved.on((folder) => {
  for (const [id, img] of S.images) if (img.folder === folder) S.images.delete(id);
  S.folders = S.folders.filter((f) => f.id !== folder);
  if (S.source.kind === "folder" && S.source.id === folder) S.source = { kind: "all" };
  refresh();
  syncViewer();
});

events.imageUpdates.on((updates) => {
  let resized: "no" | "off screen" | "on screen" = "no";
  let selectedChanged = false;
  for (const u of updates) {
    const img = S.images.get(u.id);
    if (!img) continue;
    if ((img.width !== u.width || img.height !== u.height) && resized !== "on screen") resized = tiles.has(u.id) ? "on screen" : "off screen";
    if (S.selection.has(u.id)) selectedChanged = true;
    img.width = u.width;
    img.height = u.height;
    img.palette = u.palette;
    img.weights = u.weights;
    img.colors = u.colors;
  }
  revision++;
  // The grid's cells are the same whatever the images' shape.
  if (S.layout === "justified") {
    if (resized === "on screen") layoutDirty = true;
    else if (resized === "off screen" && !sizesTimer) layoutForSizes();
  }
  if (S.f.colors.size || S.f.shapes.size || S.f.minRes || S.sortKey === "dimensions") refresh();
  else {
    schedule("grid", "filterbar", "status");
    if (selectedChanged || !S.selection.size) schedule("inspector");
  }
});

// ---------------------------------------------------------------- start

async function start() {
  try {
    const snap = await Library.snapshot();
    S.folders = snap.folders;
    for (const s of snap.smart) keepSmart(s);
    for (const img of snap.images) S.images.set(img.id, img);
  } catch (e) {
    if (isMyGo()) fail(e);
  }
  S.loaded = true;
  refresh();
}
start();
