import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

const gateway = (process.env.ISSUER || "").replace(/(\/mcp)?\/?$/, "");
if (!/^https:\/\/moodle-private-oauth-[1-9]\d{5,19}\.asia-east1\.run\.app$/.test(gateway)) throw Error("Set ISSUER to your own Cloud Run URL");
const site = "https://moodle2.ntust.edu.tw";
const rl = createInterface({ input: process.stdin, output: process.stdout });
async function send(path, body) {
  return fetch(gateway + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
async function run() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error();
  if (process.argv.includes("--unlink")) {
    const unlink = (await rl.question("請輸入該次連線的解除碼：")).trim();
    if (!/^[\w-]{43}$/.test(unlink)) throw Error();
    const r = await send("/unlink", { unlink });
    console.log(
      r.status === 204
        ? "已解除這次連線。"
        : "未解除。請確認解除碼及連線是否仍有效。",
    );
    return;
  }
  if (!process.argv.includes("--existing")) {
    rl.pause();
    const exe = process.platform === "win32" ? "moodle-mcp.exe" : "moodle-mcp";
    const auth = spawnSync(exe, ["auth", "login", "--url", site], {
      stdio: "inherit",
      shell: false,
    });
    rl.resume();
    if (auth.status !== 0) {
      console.error(
        "登入失敗。請確認已安裝支援台科大登入的 moodle-mcp 並加入 PATH。",
      );
      process.exitCode = 1;
      return;
    }
  }
  const root =
    process.platform === "win32"
      ? process.env.APPDATA
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  const { url, token } = JSON.parse(
    await readFile(join(root, "moodle-mcp", "credentials.json"), "utf8"),
  );
  if (url?.replace(/\/$/, "") !== site || !/^[a-zA-Z0-9]{32}$/.test(token))
    throw Error();
  const check = await fetch(site + "/webservice/rest/server.php", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      wsfunction: "core_webservice_get_site_info",
      wstoken: token,
      moodlewsrestformat: "json",
    }),
  });
  const account = await check.json();
  if (!Number.isSafeInteger(account.userid)) throw Error();
  console.log("目前 Moodle 帳號", JSON.stringify(account.username));
  console.log(
    "同意將此帳號的 Moodle Token 傳給 " +
      gateway +
      " 嗎？服務以加密方式儲存，僅允許已指定的帳號，授權無閒置期限，可隨時解除。",
  );
  console.log("服務管理者能管理執行環境，僅在信任服務時繼續。請勿分享配對碼。");
  if ((await rl.question("確認為本人帳號並同意請輸入 YES：")).trim() !== "YES")
    return;
  const r = await send("/pair", { token });
  if (!r.ok) throw Error();
  const { pair, unlink } = await r.json();
  console.log("一次性配對碼（5 分鐘內貼入自己發起的授權頁）：", pair);
  console.log(
    "請自行安全保存下列解除碼，日後使用 node pair.mjs --unlink 撤銷：",
    unlink,
  );
}
try {
  await run();
} catch {
  console.error("操作未完成，請確認個人登入、網路與台科大 Moodle 服務。");
  process.exitCode = 1;
} finally {
  rl.close();
}
