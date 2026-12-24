// node scripts/package.mjs chrome|firefox → build/moreinfo.zip | build/moreinfo-firefox.zip
// PowerShell 5.1의 Compress-Archive는 경로를 "dist\api.js"로 넣어 Firefox/AMO가 못 읽으므로 Windows 내장 tar를 씀
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TARGETS = {
  chrome: ["manifest.json", "build/moreinfo.zip"],
  firefox: ["manifest_firefox.json", "build/moreinfo-firefox.zip"],
};
const target = TARGETS[process.argv[2]];
if (!target) throw new Error("사용법: node scripts/package.mjs chrome|firefox");
const [manifest, zip] = target;

const root = path.resolve(import.meta.dirname, "..");
fs.mkdirSync(path.join(root, "build"), { recursive: true });
const stage = fs.mkdtempSync(path.join(root, "build", "pack-"));
try {
  fs.cpSync(path.join(root, "dist"), path.join(stage, "dist"), { recursive: true });
  fs.copyFileSync(path.join(root, manifest), path.join(stage, "manifest.json"));
  fs.copyFileSync(path.join(root, "popup.html"), path.join(stage, "popup.html"));
  fs.rmSync(path.join(root, zip), { force: true });
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "bsdtar";
  execFileSync(tar, ["-a", "-c", "-f", path.join(root, zip), "manifest.json", "popup.html", "dist"], { cwd: stage, stdio: "inherit" });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
console.log(`${zip} 완성`);
