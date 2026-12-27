// Copy the canonical long pool audio to the legacy /spike benchmark route.
// The source is committed at public/songs/long.webm; the destination is a
// generated static asset so it is recreated on every web prebuild.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "../public");
const source = path.join(publicDir, "songs", "long.webm");
const destinationDir = path.join(publicDir, "spike");
const destination = path.join(destinationDir, "long.webm");

if (!existsSync(source)) {
  throw new Error(`copy-spike-benchmark: source asset is missing: ${source}`);
}
mkdirSync(destinationDir, { recursive: true });
copyFileSync(source, destination);
console.log(`[copy-spike-benchmark] copied ${path.relative(publicDir, source)} → ${path.relative(publicDir, destination)}`);
