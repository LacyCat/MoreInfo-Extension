// 로컬 워커(npm run dev, http://localhost:8787)에 붙는 확장을 dev-build/{chrome,firefox}에 만든다
import { execSync } from "node:child_process";
import fs from "node:fs";

const PROD = "https://moreinfo.lacycat.org";
const DEV = "http://localhost:8787";
const root = new URL("../", import.meta.url);
const at = (p) => new URL(p, root);

execSync("npx tsc", { cwd: root, stdio: "inherit" });
for (const [target, manifestFile] of [["chrome", "manifest.json"], ["firefox", "manifest_firefox.json"]]) {
  const out = `dev-build/${target}`;
  fs.rmSync(at(out), { recursive: true, force: true });
  fs.cpSync(at("dist"), at(`${out}/dist`), { recursive: true });
  fs.copyFileSync(at("popup.html"), at(`${out}/popup.html`));

  const config = fs.readFileSync(at("dist/config.js"), "utf8");
  if (!config.includes(PROD)) throw new Error("dist/config.js에서 서버 주소를 찾지 못함");
  fs.writeFileSync(at(`${out}/dist/config.js`), config.replace(PROD, DEV));

  const manifest = JSON.parse(fs.readFileSync(at(manifestFile), "utf8"));
  manifest.name += " (DEV)";
  manifest.host_permissions = [`${DEV}/*`];
  fs.writeFileSync(at(`${out}/manifest.json`), JSON.stringify(manifest, null, 2));
}
console.log("dev-build/chrome, dev-build/firefox 준비됨");
