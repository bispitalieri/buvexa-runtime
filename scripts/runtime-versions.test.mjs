import assert from "node:assert/strict";
import test from "node:test";
import {mergeRuntimeManifests, runtimeNeedsRebuild, runtimeTargets} from "./runtime-versions.mjs";

const latest = {
  unpins: {ffmpeg: "ffmpeg-1", "poppler-utils": "poppler-1"},
  github: {
    magick: "magick-1",
    "yt-dlp": "yt-dlp-1",
    magickMacAsset: "https://example.test/magick.dmg",
    vips: "vips-1",
    vipsAsset: "vips.zip",
  },
};

function manifests() {
  return runtimeTargets.map((targetTriple) => {
    const isWindows = targetTriple.includes("windows");
    const isMac = targetTriple.includes("apple-darwin");
    const tools = ["ffmpeg", "ffprobe", "magick", "convert", "pdftoppm", "pdfunite", "yt-dlp", ...(isWindows ? ["vips"] : [])];
    return {
      schemaVersion: 2,
      targetTriple,
      runtimeVersion: "1.0.0",
      tools,
      binaryVersions: Object.fromEntries(tools.map((tool) => [tool, tool + " version 1"])),
      sources: [
        {provider: "unpins/unpin", version: "installer-1"},
        {provider: "github.com/unpins", packages: [{name: "ffmpeg", version: "ffmpeg-1"}, {name: "poppler-utils", version: "poppler-1"}]},
        {provider: isMac ? "https://mendelson.org/imagemagick.html" : "ImageMagick/ImageMagick", version: "magick-1", asset: isMac ? latest.github.magickMacAsset : "magick.zip"},
        {provider: "yt-dlp/yt-dlp", version: "yt-dlp-1", asset: "yt-dlp"},
        ...(isWindows ? [{provider: "libvips/build-win64-mxe", version: "vips-1", asset: "vips.zip"}] : []),
      ],
    };
  });
}

test("merges complete runtime manifests and keeps actual binary versions", () => {
  const versions = mergeRuntimeManifests(manifests());
  assert.deepEqual(Object.keys(versions.targets), runtimeTargets);
  assert.equal(versions.targets["x86_64-unknown-linux-gnu"].binaryVersions.ffmpeg, "ffmpeg version 1");
  assert.equal(versions.targets["x86_64-unknown-linux-gnu"].sources.some((source) => source.provider === "unpins/unpin"), false);
});

test("rejects incomplete or invalid runtime manifests", () => {
  assert.throws(() => mergeRuntimeManifests(manifests().slice(1)), /Manifest runtime mancanti/);
  const invalid = manifests();
  delete invalid[0].binaryVersions.ffmpeg;
  assert.throws(() => mergeRuntimeManifests(invalid), /Versioni dei binari mancanti/);

  const missingSource = manifests();
  missingSource[0].sources = missingSource[0].sources.filter((source) => source.provider !== "yt-dlp/yt-dlp");
  assert.throws(() => mergeRuntimeManifests(missingSource), /Fonti binarie incomplete/);
});

test("accepts a published index matching current upstream versions", () => {
  assert.equal(runtimeNeedsRebuild(mergeRuntimeManifests(manifests()), latest), false);
});

test("requests a rebuild when any target differs from its upstream source", () => {
  const published = mergeRuntimeManifests(manifests());
  published.targets["x86_64-pc-windows-msvc"].sources.find((source) => source.provider === "github.com/unpins").packages[0].version = "old";
  assert.equal(runtimeNeedsRebuild(published, latest), true);
});

test("requests a rebuild when macOS DMG or Windows libvips changes", () => {
  const macPublished = mergeRuntimeManifests(manifests());
  macPublished.targets["aarch64-apple-darwin"].sources.find((source) => source.provider === "https://mendelson.org/imagemagick.html").asset = "https://example.test/old.dmg";
  assert.equal(runtimeNeedsRebuild(macPublished, latest), true);

  const vipsPublished = mergeRuntimeManifests(manifests());
  vipsPublished.targets["x86_64-pc-windows-msvc"].sources.find((source) => source.provider === "libvips/build-win64-mxe").version = "old";
  assert.equal(runtimeNeedsRebuild(vipsPublished, latest), true);
});

test("requests a rebuild when ImageMagick or yt-dlp releases change", () => {
  const magickPublished = mergeRuntimeManifests(manifests());
  magickPublished.targets["x86_64-unknown-linux-gnu"].sources.find((source) => source.provider === "ImageMagick/ImageMagick").version = "old";
  assert.equal(runtimeNeedsRebuild(magickPublished, latest), true);

  const ytDlpPublished = mergeRuntimeManifests(manifests());
  ytDlpPublished.targets["x86_64-apple-darwin"].sources.find((source) => source.provider === "yt-dlp/yt-dlp").version = "old";
  assert.equal(runtimeNeedsRebuild(ytDlpPublished, latest), true);
});

test("requests a rebuild when the release index is absent", () => {
  assert.equal(runtimeNeedsRebuild(undefined, latest), true);
});