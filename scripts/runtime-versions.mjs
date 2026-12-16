#!/usr/bin/env node

import {readFile, writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";

export const runtimeTargets = [
  "x86_64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
];

function versionRecord(source) {
  if (!source || typeof source.provider !== "string") throw new Error("Record sorgente runtime non valido.");
  const record = {provider: source.provider};
  if (typeof source.version === "string") record.version = source.version;
  if (typeof source.asset === "string") record.asset = source.asset;
  if (Array.isArray(source.packages)) {
    record.packages = source.packages
      .map(({name, version}) => ({name, version}))
      .sort((left, right) => left.name.localeCompare(right.name));
  }
  return record;
}

export function mergeRuntimeManifests(manifests) {
  const targets = {};
  for (const manifest of manifests) {
    const target = manifest?.targetTriple;
    if (!runtimeTargets.includes(target)) throw new Error("Target runtime non supportato: " + target);
    if (targets[target]) throw new Error("Manifest duplicato per il target " + target + ".");
    if (manifest.schemaVersion !== 2 || !/^1\.\d+\.\d+$/.test(manifest.runtimeVersion ?? "")) {
      throw new Error("Manifest runtime non valido per " + target + ".");
    }
    if (!Array.isArray(manifest.tools) || !manifest.tools.length || !manifest.binaryVersions
      || !manifest.tools.every((tool) => typeof manifest.binaryVersions[tool] === "string" && manifest.binaryVersions[tool].length > 0)) {
      throw new Error("Versioni dei binari mancanti nel manifest per " + target + ".");
    }
    if (!Array.isArray(manifest.sources)) throw new Error("Fonti runtime mancanti nel manifest per " + target + ".");

    const sources = manifest.sources
      .filter((source) => source.provider !== "unpins/unpin")
      .map(versionRecord);
    const sourceByProvider = new Map(sources.map((source) => [source.provider, source]));
    const requiredProviders = [
      "github.com/unpins",
      target.includes("apple-darwin") ? "https://mendelson.org/imagemagick.html" : "ImageMagick/ImageMagick",
      "yt-dlp/yt-dlp",
      ...(target === "x86_64-pc-windows-msvc" ? ["libvips/build-win64-mxe"] : []),
    ];
    if (requiredProviders.some((provider) => !sourceByProvider.has(provider))) {
      throw new Error("Fonti binarie incomplete nel manifest per " + target + ".");
    }
    const unpins = sourceByProvider.get("github.com/unpins");
    if (!["ffmpeg", "poppler-utils"].every((name) => unpins.packages?.some((item) => item.name === name && item.version))) {
      throw new Error("Versioni FFmpeg/Poppler mancanti nel manifest per " + target + ".");
    }
    if (requiredProviders.slice(1).some((provider) => {
      const source = sourceByProvider.get(provider);
      return !source.version || !source.asset;
    })) throw new Error("Versione o asset sorgente mancante nel manifest per " + target + ".");

    targets[target] = {
      runtimeVersion: manifest.runtimeVersion,
      tools: [...manifest.tools],
      binaryVersions: Object.fromEntries(manifest.tools.map((tool) => [tool, manifest.binaryVersions[tool]])),
      sources: sources.sort((left, right) => left.provider.localeCompare(right.provider)),
    };
  }

  const missingTargets = runtimeTargets.filter((target) => !targets[target]);
  if (missingTargets.length) throw new Error("Manifest runtime mancanti per: " + missingTargets.join(", ") + ".");
  return {schemaVersion: 1, targets: Object.fromEntries(runtimeTargets.map((target) => [target, targets[target]]))};
}

export function runtimeNeedsRebuild(published, latest) {
  if (published?.schemaVersion !== 1 || !published.targets || !latest?.unpins || !latest?.github) return true;
  console.log(published);
  console.log("\n");
  console.log(latest);
  for (const target of runtimeTargets) {
    const runtime = published.targets[target];
    if (!runtime || !runtime.binaryVersions || !Array.isArray(runtime.sources) || !Array.isArray(runtime.tools) || !runtime.tools.length) return true;
    if (!runtime.tools?.every((tool) => typeof runtime.binaryVersions[tool] === "string" && runtime.binaryVersions[tool].length > 0)) return true;

    const unpins = runtime.sources.find((source) => source.provider === "github.com/unpins");
    for (const packageName of ["ffmpeg", "poppler-utils"]) {
      const current = unpins?.packages?.find((item) => item.name === packageName)?.version;
      if (!current || current !== latest.unpins[packageName]) return true;
    }

    const isMac = target.includes("apple-darwin");
    const imagemagick = runtime.sources.find((source) => source.provider === (isMac
      ? "https://mendelson.org/imagemagick.html"
      : "ImageMagick/ImageMagick"));
    if (!imagemagick) return true;
    if (isMac ? imagemagick.asset !== latest.github.magickMacAsset : imagemagick.version !== latest.github.magick) return true;

    const ytDlp = runtime.sources.find((source) => source.provider === "yt-dlp/yt-dlp");
    if (!ytDlp || ytDlp.version !== latest.github["yt-dlp"]) return true;

    if (target === "x86_64-pc-windows-msvc") {
      const vips = runtime.sources.find((source) => source.provider === "libvips/build-win64-mxe");
      if (!vips || vips.version !== latest.github.vips || vips.asset !== latest.github.vipsAsset) return true;
    }
  }
  return false;
}

async function mergeFromDirectory(directory, outputPath) {
  const manifests = await Promise.all(runtimeTargets.map(async (target) => {
    const contents = await readFile(resolve(directory, target + ".json"), "utf8");
    return JSON.parse(contents);
  }));
  const versions = mergeRuntimeManifests(manifests);
  await writeFile(resolve(outputPath), JSON.stringify(versions, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, directory, outputPath] = process.argv.slice(2);
  if (command !== "merge" || !directory || !outputPath) {
    console.error("Uso: node scripts/runtime-versions.mjs merge <directory-manifest> <file-output>");
    process.exitCode = 1;
  } else {
    try {
      await mergeFromDirectory(directory, outputPath);
      console.log("Indice runtime aggregato: " + resolve(outputPath));
    } catch (error) {
      console.error("Merge versioni runtime non riuscito: " + error.message);
      process.exitCode = 1;
    }
  }
}