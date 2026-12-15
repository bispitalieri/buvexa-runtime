#!/usr/bin/env node

import {readFile, writeFile, appendFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";

const executable = process.env.UNPIN_BIN || "unpin";
const lockPath = new URL("../unpins-lock.json", import.meta.url);
const lock = JSON.parse(await readFile(lockPath, "utf8"));
const versions = {unpins: {}, github: {}};

function parseUnpinInfoVersion(output) {
  const normalized = output
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^\uFEFF/, "");
  const version = normalized.match(/^\s*Version\s*:\s*([^\s"'()]+)/im)?.[1];
  const active = normalized.match(/^\s*Active\s*:\s*([^\s"'()]+)/im)?.[1];
  return version ?? active;
}

for (const name of ["ffmpeg", "poppler-utils"]) {
  const result = spawnSync(executable, ["info", name], {encoding: "utf8", stdio: "pipe"});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`unpin info ${name} non riuscito: ${(result.stderr || result.stdout).trim()}`);
  const output = result.stdout + "\n" + result.stderr;
  const version = parseUnpinInfoVersion(output);
  if (!version) throw new Error(`Versione di ${name} non trovata nell'output di unpin info; lock lasciato invariato: ${output.trim().slice(0, 300) || "output vuoto"}`);
  versions.unpins[name] = version;
}

for (const [name, repository] of [["magick", "ImageMagick/ImageMagick"], ["yt-dlp", "yt-dlp/yt-dlp"]]) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {headers: {Accept: "application/vnd.github+json", "User-Agent": "buvexa-runtime-update-check"}});
  if (!response.ok) throw new Error(`Controllo release ${repository} fallito: HTTP ${response.status}`);
  const release = await response.json();
  if (!release.tag_name || release.draft || release.prerelease) throw new Error(`Release stabile non trovata per ${repository}`);
  versions.github[name] = release.tag_name;
}
const imagemagickPage = await fetch("https://mendelson.org/imagemagick.html");
if (!imagemagickPage.ok) throw new Error(`Controllo DMG ImageMagick fallito: HTTP ${imagemagickPage.status}`);
const pageUrl = "https://mendelson.org/imagemagick.html";
const html = await imagemagickPage.text();
const dmgLink = [...html.matchAll(/href\s*=\s*["']([^"']+\.dmg(?:\?[^"']*)?)["']/gi)]
  .map((match) => new URL(match[1], pageUrl).toString())
  .find((url) => /ImageMagick/i.test(url));
if (!dmgLink) throw new Error("DMG ImageMagick non trovato sulla pagina del distributore macOS");
versions.github.magickMacAsset = dmgLink;

const changed = Object.entries(versions).some(([source, entries]) => Object.entries(entries).some(([name, version]) => lock[source]?.[name] !== version));
const pendingBuild = changed || lock.pendingBuild === true;
if (changed) await writeFile(lockPath, JSON.stringify({schemaVersion: 1, ...versions, pendingBuild: true}, null, 2) + "\n");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\npending_build=${pendingBuild}\n`);
console.log(changed ? `Versioni upstream aggiornate: ${JSON.stringify(versions)}` : pendingBuild ? "Build precedente ancora da completare: verrà ritentata." : "Versioni upstream invariate.");
