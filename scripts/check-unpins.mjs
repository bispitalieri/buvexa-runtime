#!/usr/bin/env node

import {readFile, writeFile, appendFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {runtimeNeedsRebuild} from "./runtime-versions.mjs";

const executable = process.env.UNPIN_BIN || "unpin";
const lockPath = new URL("../unpins-lock.json", import.meta.url);
const lock = JSON.parse(await readFile(lockPath, "utf8"));
const versions = {unpins: {}, github: {}};

function githubApiHeaders(accept = "application/vnd.github+json") {
  const headers = {Accept: accept, "User-Agent": "buvexa-runtime-update-check", "X-GitHub-Api-Version": "2022-11-28"};
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = "Bearer " + token;
  return headers;
}

async function fetchPublishedRuntimeVersions() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error("GITHUB_REPOSITORY non impostato: impossibile leggere la release runtime-latest.");
  const headers = githubApiHeaders();

  const releaseResponse = await fetch(`https://api.github.com/repos/${repository}/releases/tags/runtime-latest`, {headers});
  if (releaseResponse.status === 404) return undefined;
  if (!releaseResponse.ok) throw new Error(`Lettura release runtime-latest fallita: HTTP ${releaseResponse.status}`);
  const release = await releaseResponse.json();
  const asset = release.assets?.find((item) => item.name === "runtime-versions.json");
  if (!asset) return undefined;

  const assetResponse = await fetch(asset.url, {headers: {...headers, Accept: "application/octet-stream"}});
  if (!assetResponse.ok) throw new Error(`Download runtime-versions.json fallito: HTTP ${assetResponse.status}`);
  try {
    return JSON.parse(await assetResponse.text());
  } catch (error) {
    throw new Error("runtime-versions.json nella release non è un JSON valido: " + error.message);
  }
}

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

for (const [name, repository] of [["magick", "ImageMagick/ImageMagick"], ["yt-dlp", "yt-dlp/yt-dlp"], ["vips", "libvips/build-win64-mxe"]]) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {headers: githubApiHeaders()});
  if (!response.ok) throw new Error(`Controllo release ${repository} fallito: HTTP ${response.status}`);
  const release = await response.json();
  if (!release.tag_name || release.draft || release.prerelease) throw new Error(`Release stabile non trovata per ${repository}`);
  versions.github[name] = release.tag_name;
  if (name === "vips") {
    const asset = release.assets?.find((item) => /^vips-dev-x64-web-.*-static\.zip$/i.test(item.name));
    if (!asset) throw new Error("La release libvips più recente non contiene l'archivio Windows atteso.");
    versions.github.vipsAsset = asset.name;
  }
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

const published = await fetchPublishedRuntimeVersions();
const sourceVersionsChanged = Object.entries(versions).some(([source, entries]) => Object.entries(entries).some(([name, version]) => lock[source]?.[name] !== version));
const publishedRuntimeNeedsBuild = runtimeNeedsRebuild(published, versions);
const pendingBuild = sourceVersionsChanged || publishedRuntimeNeedsBuild || lock.pendingBuild === true;
const updatedLock = {schemaVersion: 1, ...versions, pendingBuild};
const normalize = (value) => Array.isArray(value) ? value.map(normalize) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])])) : value;
const lockChanged = JSON.stringify(normalize(lock)) !== JSON.stringify(normalize(updatedLock));
if (lockChanged) await writeFile(lockPath, JSON.stringify(updatedLock, null, 2) + "\n");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${lockChanged}\npending_build=${pendingBuild}\n`);
console.log(pendingBuild ? `Build runtime richiesta: ${sourceVersionsChanged ? "versioni upstream aggiornate" : publishedRuntimeNeedsBuild ? "la release non corrisponde alle versioni upstream" : "una build precedente è ancora pendente"}.` : "Versioni runtime pubblicate e upstream invariate.");
