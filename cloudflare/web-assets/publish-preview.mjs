#!/usr/bin/env node
// publish-preview.mjs — puts web builds of unreleased games behind the site's private page, /preview.
//
//   node publish-preview.mjs [--local] [--title "…"] [--note "…"] <game folder> [<game folder> …]   add or update games
//   node publish-preview.mjs --remove <slug> [--local]                                              take one game away
//   node publish-preview.mjs --revoke [--local]                                                     take everything away
//
// Every game gets its own link, https://oceanrootproductions.com/preview/<slug>, and /preview lists what a code opens.
// Publishing a game adds it to what the code already opens (or replaces that game); the other games are left alone.
// The access code comes from $PREVIEW_CODE, or is asked for (typed unseen). It is never printed and never written to a file.
//
// HOW THE CODE PROTECTS THE GAMES. The site's repository is public, so nothing about an unreleased game may be in it:
// not its files, not its name. Everything is uploaded to the R2 bucket instead, into a folder whose name is worked out
// from the access code (PBKDF2, with the numbers in src/data/previewKey.json). The page works out the same name from
// what a visitor types and asks for that folder's manifest.json. The file server lists nothing, so without the code
// there is no address to ask for, and a wrong code is a folder that is not there.
// To change the code: publish the games again with the new one, then --revoke with the old one.
// A game for another client: publish it with a different code, and that code opens only that game.
//
// WHAT A GAME FOLDER GIVES (an Ocean Engine project):
//   build/web/                 Build ▸ Build for Web
//   web-preview/page.json      the page's words: the fields of a game in src/data/games.ts (slug, title, tagline,
//                              description, tags, howToPlay, controls, details…), plus "trailer": a film in the game folder
//   web-preview/cover.jpg      the picture behind the Play button and on the list (or "cover" in page.json names another)
//
// WHAT IS UPLOADED, under previews/<folder>/:
//   manifest.json              what the page shows (the games' words and where their files are) — written LAST
//   index.json                 every file this tool put there and its fingerprint: a second publish uploads only what
//                              changed and removes what is gone, and --remove / --revoke know what to delete
//   <slug>/…                   the web build as built, except: assets.pack is cut into parts (pack/…, listed in
//                              pack.json — the upload takes at most 300 MiB a file) and index.html loads
//                              preview-loader.js, which hands the player those parts as the one file it asks for
//
// --local works on `wrangler dev`'s own storage (run `npx wrangler dev` here, and the site with
// VITE_PREVIEW_BASE=http://localhost:8787 npm run dev) — the whole thing can be tried without publishing anything.
import { spawn } from "node:child_process";
import { createHash, pbkdf2Sync } from "node:crypto";
import {
  closeSync, createReadStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUCKET = "oceanroot-web"; // wrangler.jsonc, r2_buckets
const PAGE = "https://oceanrootproductions.com/preview";
const PART_BYTES = 32 * 1024 * 1024; // a pack part: far under the upload limit, and small enough for a browser to keep
const UPLOADS_AT_ONCE = 4;
const MIN_CODE = 8;
const KEY = JSON.parse(readFileSync(join(HERE, "..", "..", "src", "data", "previewKey.json"), "utf8"));
const WRANGLER = join(HERE, "node_modules", ".bin", "wrangler");

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".png": "image/png", ".webp": "image/webp", ".mp4": "video/mp4",
};
const typeOf = (name) => TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
const mb = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
const fail = (message) => { console.error(`publish-preview: ${message}`); process.exit(1); };

// ---------------------------------------------------------------- the command line
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const local = flag("--local");
const revoke = flag("--revoke");
const dropped = option("--remove");
const title = option("--title");
const note = option("--note");
const where = local ? "--local" : "--remote";
const games = args.map((a) => resolve(a));
if (args.some((a) => a.startsWith("--"))) fail(`unknown option ${args.find((a) => a.startsWith("--"))}`);
if (!revoke && !dropped && games.length === 0) fail("name at least one game folder (or --remove <slug>, or --revoke). The top of this file says how.");
if ((revoke || dropped) && games.length) fail("--remove and --revoke take no game folders");
if (!existsSync(WRANGLER)) fail("wrangler is not installed here: run `npm install` in cloudflare/web-assets first");

// ---------------------------------------------------------------- the access code and the folder it names
function askUnseen(question) {
  return new Promise((done) => {
    process.stdout.write(question);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = () => {}; // nothing typed is shown
    rl.question("", (answer) => { rl.close(); process.stdout.write("\n"); done(answer); });
  });
}
const code = (process.env.PREVIEW_CODE ?? (await askUnseen("Access code: "))).trim();
if (code.length < MIN_CODE) fail(`the access code needs at least ${MIN_CODE} characters: anyone can try codes on the page`);
// The same sum as previewKey() in src/data/previews.ts.
const folder = pbkdf2Sync(code, KEY.salt, KEY.iterations, KEY.bytes, "sha256").toString("hex");
const prefix = `previews/${folder}`;

// ---------------------------------------------------------------- wrangler
function wrangler(argv) {
  return new Promise((done) => {
    const p = spawn(WRANGLER, argv, { cwd: HERE, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (status) => done({ ok: status === 0, out }));
  });
}
async function put(key, file) {
  for (let attempt = 1; ; attempt++) {
    const r = await wrangler(["r2", "object", "put", `${BUCKET}/${key}`, "--file", file, "--content-type", typeOf(key), where]);
    if (r.ok) return;
    if (attempt === 3) fail(`could not upload ${key}:\n${r.out.trim().split("\n").slice(-6).join("\n")}`);
  }
}
/** Delete one file; answers whether it is gone. */
async function remove(key) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await wrangler(["r2", "object", "delete", `${BUCKET}/${key}`, where]);
    if (r.ok) return true;
    if (attempt === 3) console.warn(`  could not delete ${key}: ${r.out.trim().split("\n").filter((l) => /error/i.test(l)).pop() ?? "wrangler failed"}`);
  }
  return false;
}
/** Delete files (keys under the prefix); answers the ones still there. */
async function removeAll(keys) {
  const left = [];
  await inTurns(keys, async (key) => { if (!(await remove(`${prefix}/${key}`))) left.push(key); });
  return left;
}
/** A JSON file from the bucket, or null when it is not there. */
async function fetchJson(key, scratch) {
  const file = join(scratch, "fetched.json");
  rmSync(file, { force: true });
  const r = await wrangler(["r2", "object", "get", `${BUCKET}/${key}`, "--file", file, where]);
  if (!r.ok || !existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}
async function inTurns(items, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(UPLOADS_AT_ONCE, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

// ---------------------------------------------------------------- files
function sha(file) {
  return new Promise((done, broke) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => done(h.digest("hex"))).on("error", broke);
  });
}
function walk(dir, under = "") {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".DS_Store") continue;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), `${under}${e.name}/`));
    else out.push(`${under}${e.name}`);
  }
  return out;
}
/** Cut a pack into parts in `dir`; answers [{ file, size }] as pack.json lists them. */
function cutPack(pack, dir, stem) {
  mkdirSync(dir, { recursive: true });
  const fd = openSync(pack, "r");
  const buffer = Buffer.allocUnsafe(PART_BYTES);
  const parts = [];
  for (let i = 0; ; i++) {
    let filled = 0;
    for (;;) { // a read may come back short of what was asked before the file ends
      const n = readSync(fd, buffer, filled, PART_BYTES - filled, null);
      if (n <= 0) break;
      filled += n;
      if (filled === PART_BYTES) break;
    }
    if (filled === 0) break;
    const name = `${stem}.${String(i).padStart(3, "0")}`;
    writeFileSync(join(dir, name), buffer.subarray(0, filled));
    parts.push({ file: `pack/${name}`, size: filled });
    if (filled < PART_BYTES) break;
  }
  closeSync(fd);
  return parts;
}
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Stage one game: answers its manifest entry and the files to upload ([{ key, file }], keys under the prefix). */
async function stageGame(game, scratch) {
  const pageFile = join(game, "web-preview", "page.json");
  if (!existsSync(pageFile)) fail(`${game}: no web-preview/page.json (the top of this file says what goes in it)`);
  const page = JSON.parse(readFileSync(pageFile, "utf8"));
  for (const field of ["slug", "title", "tagline", "description", "tags", "details"])
    if (page[field] === undefined) fail(`${pageFile}: "${field}" is missing`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(page.slug)) fail(`${pageFile}: "slug" is lower-case letters, digits and dashes`);
  const build = join(game, "build", "web");
  for (const needed of ["index.html", "game.json", "assets.pack"])
    if (!existsSync(join(build, needed))) fail(`${game}: no build/web/${needed} — make the web build first (Build ▸ Build for Web)`);
  const cover = join(game, "web-preview", page.cover ?? "cover.jpg");
  if (!existsSync(cover)) fail(`${game}: no cover picture at ${cover}`);
  const trailer = page.trailer ? join(game, page.trailer) : null;
  if (trailer && !existsSync(trailer)) fail(`${game}: the trailer ${trailer} is not there`);

  const stage = join(scratch, page.slug);
  mkdirSync(stage, { recursive: true });
  const files = []; // { key: "<slug>/…", file }
  let bytes = 0;
  for (const name of walk(build)) {
    const from = join(build, name);
    bytes += statSync(from).size;
    if (name === "assets.pack") {
      const stem = (await sha(from)).slice(0, 12); // the parts are named after the pack's contents
      const parts = cutPack(from, join(stage, "pack"), stem);
      for (const part of parts) files.push({ key: `${page.slug}/${part.file}`, file: join(stage, part.file) });
      writeFileSync(join(stage, "pack.json"), JSON.stringify({ total: statSync(from).size, parts }));
      files.push({ key: `${page.slug}/pack.json`, file: join(stage, "pack.json") });
    } else if (name === "index.html") {
      const engine = '<script src="engine.js"></script>';
      const html = readFileSync(from, "utf8");
      if (!html.includes(engine)) fail(`${from}: not the page this tool knows (no ${engine}) — the engine's web page changed`);
      writeFileSync(join(stage, "index.html"), html
        .replace(engine, `<script src="preview-loader.js"></script>\n${engine}`)
        .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(page.title)}</title>`));
      files.push({ key: `${page.slug}/index.html`, file: join(stage, "index.html") });
    } else {
      files.push({ key: `${page.slug}/${name}`, file: from });
    }
  }
  files.push({ key: `${page.slug}/preview-loader.js`, file: join(HERE, "preview-loader.js") });
  const coverName = `cover${extname(cover).toLowerCase()}`;
  files.push({ key: `${page.slug}/${coverName}`, file: cover });
  if (trailer) files.push({ key: `${page.slug}/trailer.mp4`, file: trailer });

  const { cover: _c, trailer: _t, ...words } = page;
  const details = [...page.details];
  if (!details.some((d) => d.label === "Download"))
    details.splice(Math.max(0, details.length - 1), 0, { label: "Download", value: `About ${Math.max(5, Math.round(bytes / 1048576 / 5) * 5)} MB` });
  const entry = {
    ...words, details,
    cover: `${page.slug}/${coverName}`,
    build: `${page.slug}/index.html`,
    ...(trailer ? { trailer: `${page.slug}/trailer.mp4` } : {}),
  };
  console.log(`  ${page.title}: ${files.length} files, ${mb(bytes)} to download`);
  return { entry, files };
}

// ---------------------------------------------------------------- the jobs
const scratch = mkdtempSync(join(tmpdir(), "oceanroot-preview-"));
const slugOf = (key) => key.slice(0, key.indexOf("/")); // a file's game: its first folder
try {
  const before = (await fetchJson(`${prefix}/index.json`, scratch)) ?? { files: {} };
  const shown = await fetchJson(`${prefix}/manifest.json`, scratch); // what the page shows under this code now, or null
  const listed = (files) => { writeFileSync(join(scratch, "index.json"), JSON.stringify({ files })); return put(`${prefix}/index.json`, join(scratch, "index.json")); };
  const show = (manifest) => { writeFileSync(join(scratch, "manifest.json"), JSON.stringify(manifest)); return put(`${prefix}/manifest.json`, join(scratch, "manifest.json")); };
  const links = (entries) => entries.map((g) => `  ${g.title}: ${local ? "http://localhost:5173/preview" : PAGE}/${g.slug}`).join("\n");

  const removeEverything = async () => {
    const keys = Object.keys(before.files);
    if (keys.length === 0 && !shown) fail("nothing is published under this code");
    console.log(`Removing everything under this code (${keys.length} files)…`);
    if (!(await remove(`${prefix}/manifest.json`))) fail("could not remove the manifest — nothing was changed, try again"); // first: the page stops opening at once
    const left = await removeAll(keys);
    if (left.length) {
      await listed(Object.fromEntries(left.map((key) => [key, before.files[key]]))); // so running it again finishes the job
      fail(`the page no longer opens, but ${left.length} files could not be deleted. Run --revoke again to remove them.`);
    }
    await remove(`${prefix}/index.json`);
    console.log("Removed. The code no longer opens anything.");
  };

  if (revoke) {
    await removeEverything();
  } else if (dropped) {
    const stay = (shown?.games ?? []).filter((g) => g.slug !== dropped);
    const keys = Object.keys(before.files).filter((key) => slugOf(key) === dropped);
    if (keys.length === 0 && stay.length === (shown?.games ?? []).length) fail(`no game "${dropped}" is published under this code`);
    if (stay.length === 0) {
      await removeEverything(); // it was the only one
    } else {
      await show({ ...shown, games: stay }); // first: the page stops showing it at once
      console.log(`Removing ${dropped} (${keys.length} files)…`);
      const left = await removeAll(keys);
      await listed(Object.fromEntries(Object.entries(before.files).filter(([key]) => slugOf(key) !== dropped || left.includes(key))));
      if (left.length) fail(`${dropped} is off the page, but ${left.length} files could not be deleted. Run --remove ${dropped} again.`);
      console.log(`Removed. The code still opens:\n${links(stay)}`);
    }
  } else {
    console.log(`Staging ${games.length === 1 ? "the game" : `${games.length} games`}…`);
    const staged = [];
    for (const game of games) staged.push(await stageGame(game, scratch));
    const slugs = staged.map((s) => s.entry.slug);
    if (new Set(slugs).size !== slugs.length) fail(`two games share a slug: ${slugs.join(", ")}`);

    // Only these games' files are compared and cleaned up; another game under the same code is left as it is.
    const others = Object.fromEntries(Object.entries(before.files).filter(([key]) => !slugs.includes(slugOf(key))));
    const files = staged.flatMap((s) => s.files);
    const after = {};
    for (const f of files) after[f.key] = await sha(f.file);
    const changed = files.filter((f) => before.files[f.key] !== after[f.key]);
    const gone = Object.keys(before.files).filter((key) => slugs.includes(slugOf(key)) && !(key in after));
    const size = changed.reduce((sum, f) => sum + statSync(f.file).size, 0);
    console.log(`Uploading ${changed.length} of ${files.length} files (${mb(size)})${local ? " to wrangler dev's storage" : ""}…`);
    // The list is written BEFORE the uploads, naming the files about to be sent (with no fingerprint yet, so a publish
    // that is cut short sends them again) beside what is already there: whatever happens next, --revoke knows every
    // file that may be under this code.
    await listed({ ...before.files, ...Object.fromEntries(changed.map((f) => [f.key, ""])) });
    let sent = 0;
    await inTurns(changed, async (f) => {
      await put(`${prefix}/${f.key}`, f.file);
      sent++;
      if (process.stdout.isTTY) process.stdout.write(`\r  ${sent} of ${changed.length}`);
    });
    if (process.stdout.isTTY && changed.length) process.stdout.write("\n");

    const entries = [...(shown?.games ?? [])]; // a game already shown keeps its place; a new one goes last
    for (const { entry } of staged) {
      const at = entries.findIndex((g) => g.slug === entry.slug);
      if (at >= 0) entries[at] = entry;
      else entries.push(entry);
    }
    const words = note ?? shown?.note;
    await show({ // last: the page shows only what is all there
      title: title ?? shown?.title ?? (entries.length === 1 ? entries[0].title : "Private previews"),
      ...(words ? { note: words } : {}),
      games: entries,
    });
    let left = [];
    if (gone.length) {
      console.log(`Removing ${gone.length} files an earlier publish left…`);
      left = await removeAll(gone);
    }
    await listed({ ...others, ...after, ...Object.fromEntries(left.map((key) => [key, before.files[key]])) });
    console.log(`Published. The code opens:\n${links(entries)}`);
    if (local) console.log("(the site started with VITE_PREVIEW_BASE=http://localhost:8787 npm run dev)");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
