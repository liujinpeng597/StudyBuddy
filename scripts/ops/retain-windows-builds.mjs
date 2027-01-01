import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const installer = /^Kvali-Setup-(\d+\.\d+\.\d+)-x64\.exe$/;
const stage = /^Kvali-[a-zA-Z0-9]{6}$/;
const renderer = /^renderer-[a-zA-Z0-9]{6}$/;
const stamp = ".kvali-verified-version";
const numeric = new Intl.Collator("en", { numeric: true });

function regular(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}

// Accept the original unmarked Windows stages only with their packaging layout.
function stageVersion(dir) {
  const app = path.join(dir, "resources/app");
  const manifest = path.join(app, "package.json");
  if (!regular(manifest) || !regular(path.join(dir, "Kvali.exe"))) return;
  if (path.relative(dir, realpathSync(app)) !== path.join("resources", "app")) return;
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  if (pkg.name !== "Kvali" || pkg.main !== "main.cjs") return;
  if (["main.cjs", "web/links.json", "web/ops/kvali-core.exe"].every(f => regular(path.join(app, f))))
    return pkg.version;
}

// Called only after the extracted installer passed check-desktop. Cleanup is
// best-effort: a locked old build must not break build or update:local.
export function retainWindowsBuilds(dist, version, currentStage, webBuild, generatedWeb) {
  try {
    if (!/^\d+\.\d+\.\d+$/.test(version) || !lstatSync(dist).isDirectory()) return;
    if (path.dirname(currentStage) !== dist || !stage.test(path.basename(currentStage)) ||
        !lstatSync(currentStage).isDirectory() || stageVersion(currentStage) !== version) return;

    const entries = readdirSync(dist, { withFileTypes: true });
    const versions = new Map();
    for (const entry of entries) {
      const match = installer.exec(entry.name);
      if (match && entry.isFile() && regular(path.join(dist, entry.name)))
        versions.set(match[1], entry.name);
    }
    if (!versions.has(version)) return;
    const mark = dir => writeFileSync(path.join(dir, stamp), version, { flag: "wx" });
    mark(currentStage);
    const web = generatedWeb ? path.resolve(webBuild) : realpathSync(webBuild);
    if (generatedWeb && path.dirname(web) === dist && renderer.test(path.basename(web)) &&
        lstatSync(web).isDirectory()) mark(web);

    const ordered = [...versions.keys()].sort((a, b) => numeric.compare(b, a));
    // A deliberate build of an older release must remain available to its caller.
    if (ordered[0] !== version) return;
    const expired = new Set(ordered.slice(3));
    const removed = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !(stage.test(entry.name) || renderer.test(entry.name))) continue;
      const dir = path.join(dist, entry.name);
      if (dir === currentStage || dir === web || web.startsWith(dir + path.sep)) continue;
      try {
        if (!lstatSync(dir).isDirectory()) continue;
        const marker = path.join(dir, stamp);
        const tagged = regular(marker) ? readFileSync(marker, "utf8") : undefined;
        const built = stage.test(entry.name) ? stageVersion(dir) : tagged;
        if (!built || (tagged !== undefined && tagged !== built)) continue;
        const obsolete = expired.has(built) || (tagged && /^\d+\.\d+\.\d+$/.test(tagged) &&
          ordered.length >= 3 && numeric.compare(tagged, ordered[2]) < 0);
        if (!obsolete && tagged !== version) continue;
        if (renderer.test(entry.name) && !regular(path.join(dir, "start.mjs"))) continue;
        rmSync(dir, { recursive: true, maxRetries: 2 });
        removed.push(entry.name);
      } catch (error) {
        console.warn("Skipped Kvali output:", entry.name, error.message);
      }
    }
    for (const old of expired) {
      const file = versions.get(old);
      try {
        rmSync(path.join(dist, file));
        removed.push(file);
      } catch (error) {
        console.warn("Skipped Kvali installer:", file, error.message);
      }
    }
    if (removed.length) console.log("Removed old Kvali outputs:", removed.join(", "));
  } catch (error) {
    console.warn("Skipped Kvali build cleanup:", error.message);
  }
}
