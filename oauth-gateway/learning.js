const express = require("express");
const { randomBytes } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const site = "https://moodle2.ntust.edu.tw";
const id = (n) => Number.isSafeInteger(n) && n > 0;
const code = (s) => typeof s === "string" && /^[\w-]{43}$/.test(s);
const yes = (x) => x === true || x === 1 || x === "1";
function check(x) {
  if (!x) throw Error("Not allowed");
}
function esc(x) {
  return String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
const page = (body) =>
  `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Moodle Cloud MCP｜課程服務</title><style>body{font:18px/1.7 system-ui;color:#10283a;max-width:44rem;margin:5vh auto;padding:1rem;overflow-wrap:anywhere}input,button{font:inherit;max-width:100%}button{padding:.5rem;background:#006858;color:white;border:0;border-radius:.4rem}li{margin:1rem 0}</style><h1>Moodle Cloud MCP</h1>${body}</html>`;
function target(q) {
  const course = Number(q.course),
    action = q.action;
  check(id(course));
  if (action === "enrol") {
    const instance = Number(q.instance);
    check(id(instance));
    return { action, course, instance };
  }
  check(action === "files");
  if (q.modules !== undefined) {
    const modules = q.modules;
    check(q.module === "selected" && typeof modules === "string" &&
      /^[1-9]\d{0,15}(,[1-9]\d{0,15}){0,79}$/.test(modules) &&
      modules.split(",").every(v => id(Number(v))));
    return { action, course, module: "selected", modules };
  }
  if (q.module === undefined) return { action, course };
  const module = Number(q.module);
  check(
    id(module) &&
      typeof q.name === "string" &&
      q.name.length <= 255 &&
      typeof q.path === "string" &&
      q.path.length <= 1024,
  );
  return { action, course, module, name: q.name, path: q.path };
}
function localFile(raw) {
  const url = new URL(raw);
  check(
    url.origin === site &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith("/webservice/pluginfile.php/") &&
      !/%2f|%5c|%2e/i.test(url.pathname),
  );
  url.search = "";
  url.hash = "";
  return url;
}
function mount(app, issuer, db, request = fetch) {
  const form = express.urlencoded({
    extended: false,
    limit: "8kb",
    parameterLimit: 12,
  });
  app.use("/learning", (req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    res.set("Referrer-Policy", "no-referrer");
    if (req.method !== "GET" && req.get("origin") !== issuer)
      return res.sendStatus(403);
    next();
  });
  app.get("/learning/save.js", (_, res) =>
    res.sendFile(__dirname + "/save.js"),
  );
  app.get("/learning", (req, res) => {
    try {
      const t = target(req.query);
      res.send(
        page(`<h2>${t.action === "files" ? "下載教材" : "自行加入 Moodle 課程"}</h2>課程編號 ${t.course}
 <p>請在自己的電腦取得新配對碼，僅在本頁輸入。核對資料不會加選或下載。</p>
 <form method="post" action="/learning/review">${Object.entries(t)
   .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
   .join("")}
 <input type="password" name="pair" maxlength="43" required autocomplete="off" placeholder="一次性配對碼"> <button>驗證並預覽</button></form>`),
      );
    } catch {
      res.sendStatus(400);
    }
  });
  async function authenticate(r) {
    async function call(wsfunction, args = {}) {
      const result = await request(site + "/webservice/rest/server.php", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        body: new URLSearchParams({
          wsfunction,
          wstoken: r.token,
          moodlewsrestformat: "json",
          ...args,
        }),
      });
      check(result.ok);
      const d = await result.json();
      check(d && !d.errorcode && !d.exception && !d.warnings?.length);
      return d;
    }
    const me = await call("core_webservice_get_site_info");
    check(me.userid === r.id && me.username && me.username !== "guest");
    const enrolled = async () =>
      (await call("core_enrol_get_users_courses", { userid: r.id })).find(
        (c) => c.id === r.course,
      );
    const c = await enrolled();
    if (r.action === "files") {
      check(c && yes(me.downloadfiles));
      return { call, account: me.username, title: c.fullname };
    }
    check(!c);
    const method = (
      await call("core_enrol_get_course_enrolment_methods", {
        courseid: r.course,
      })
    ).find(
      (m) =>
        m.id === r.instance && m.courseid === r.course && m.type === "self",
    );
    check(method && yes(method.status));
    const info = await call("enrol_self_get_instance_info", {
      instanceid: r.instance,
    });
    check(
      info.id === r.instance &&
        info.courseid === r.course &&
        info.type === "self" &&
        yes(info.status),
    );
    const course = (
      await call("core_course_get_courses_by_field", {
        field: "id",
        value: r.course,
      })
    ).courses.find((c) => c.id === r.course);
    check(course?.fullname);
    return {
      call,
      enrolled,
      account: me.username,
      title: course.fullname,
      method: method.name,
      key: yes(info.enrolpassword),
    };
  }
  app.post("/learning/review", form, async (req, res) => {
    try {
      const t = target(req.body),
        pair = req.body.pair;
      check(code(pair));
      const who = await db.get("pair:" + pair);
      check(who && (await db.remove("pair:" + pair)));
      const r = {
        ...t,
        id: who.id,
        token: who.token,
        until: Date.now() + (t.action === "files" ? 1800000 : 300000),
      };
      const { call, account, title, method, key } = await authenticate(r);
      const ticket = randomBytes(32).toString("base64url");
      const head = `<h2>${esc(title)}</h2>帳號　${esc(account)} ／ 課程編號 ${r.course}`;
      if (r.action === "enrol") {
        Object.assign(r, { account, title, method, key });
        await db.put("learn:" + ticket, r);
        return res.send(
          page(
            head +
              `<p>選課方式　${esc(method)}（編號 ${r.instance}）</p><p>此動作將加入 Moodle 課程，不代表完成校務系統選課。五分鐘內有效，取消請關閉網頁。</p>
 <form method="post" action="/learning/confirm"><input type="hidden" name="ticket" value="${ticket}">
 ${key ? '<input type="password" name="key" maxlength="255" required autocomplete="off" placeholder="課程密鑰">' : ""}
 <p><label><input type="checkbox" name="consent" value="join" required>我已確認帳號與課程，同意加入。</label></p><button>確認加入課程</button></form>`,
          ),
        );
      }
      const sections = await call("core_course_get_contents", {
        courseid: r.course,
      });
      const selected = r.modules && new Set(r.modules.split(",").map(Number));
      const files = [];
      for (const s of sections)
        for (const m of s.modules || []) {
          if (
            s.uservisible === false ||
            (selected && !selected.has(m.id)) ||
            m.uservisible === false ||
            !id(m.id) ||
            (!selected && r.module && r.module !== m.id)
          )
            continue;
          for (const f of m.contents || []) {
            if (
              f.type !== "file" ||
              !f.fileurl ||
              (!selected && r.module &&
                (r.name !== f.filename || r.path !== (f.filepath || "/")))
            )
              continue;
            let url;
            try {
              url = localFile(f.fileurl).href;
            } catch {
              continue;
            }
            files.push({
              url,
              name: f.filename,
              module: m.id,
              path: f.filepath || "/",
              size: f.filesize,
              modified: f.timemodified,
            });
          }
        }
      check(files.length && (selected || !r.module || files.length === 1));
      check(!selected || new Set(files.map(f => f.module)).size === selected.size);
      r.files = files;
      await db.put("learn:" + ticket, r);
      const items = files
        .map(
          (f, i) =>
            `<li><button data-index="${i}">下載</button> ${esc(f.module)} ／ ${esc(f.path)}${esc(f.name)}（${esc(f.size)} bytes）<br><small></small></li>`,
        )
        .join("");
      const meta = JSON.stringify(files.map(({ url, ...item }) => item));
      res.send(
        page(
          head +
            `<p>共 ${files.length} 份教材。下載授權限 30 分鐘。批次下載請在桌面 Chrome 或 Edge 選擇專用資料夾。已核對的檔案會略過，衝突檔案不會覆寫。</p><button id="batch">選擇儲存位置並下載</button><p id="status"></p><ol id="files" data-ticket="${ticket}" data-course="${r.course}" data-files="${esc(meta)}">${items}</ol><script src="/learning/save.js" defer></script>`,
        ),
      );
    } catch {
      res
        .status(403)
        .send(
          page("無法驗證帳號、檔案或選課資格。未執行加選，請至 Moodle 核對。"),
        );
    }
  });
  app.post("/learning/confirm", form, async (req, res) => {
    try {
      const { ticket, key = "", consent } = req.body;
      check(
        code(ticket) &&
          consent === "join" &&
          typeof key === "string" &&
          key.length <= 255,
      );
      const k = "learn:" + ticket,
        r = await db.get(k);
      check(
        r?.action === "enrol" && (!r.key || key.length) && (await db.remove(k)),
      );
      const data = await authenticate(r);
      check(
        ["account", "title", "method", "key"].every((k) => data[k] === r[k]),
      );
      const result = await data.call("enrol_self_enrol_user", {
        courseid: r.course,
        instanceid: r.instance,
        password: r.key ? key : "",
      });
      check(yes(result.status) && (await data.enrolled()));
      res.send(page("已核對你的 Moodle 課程清單，成功加入 " + esc(r.title)));
    } catch {
      res
        .status(409)
        .send(
          page("未能確認加選結果，請先回 Moodle 核對選課清單，勿重複送出。"),
        );
    }
  });
  app.post("/learning/file", form, async (req, res) => {
    try {
      const { ticket, index } = req.body;
      check(
        code(ticket) && typeof index === "string" && /^\d{1,6}$/.test(index),
      );
      const r = await db.get("learn:" + ticket);
      check(r?.action === "files");
      const f = r.files[Number(index)];
      check(f);
      const url = localFile(f.url);
      url.searchParams.set("token", r.token);
      const response = await request(url, {
        redirect: "error",
        signal: AbortSignal.timeout(120000),
      });
      check(response.status === 200 && response.body);
      const type = response.headers.get("content-type") || "";
      check(!/json|html/i.test(type) || /\.(json|html?)$/i.test(f.name));
      res
        .type("application/octet-stream")
        .set("Content-Disposition", "attachment");
      await pipeline(Readable.fromWeb(response.body), res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.sendStatus(403);
    }
  });
}
module.exports = { mount };
