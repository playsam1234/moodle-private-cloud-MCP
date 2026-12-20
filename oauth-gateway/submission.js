const express = require("express");
const { randomBytes } = require("node:crypto");
const site = "https://moodle2.ntust.edu.tw";
const limit = 10 * 1024 * 1024;
const valid = (n) => Number.isSafeInteger(n) && n > 0;
const yes = (x) => x === true || x === 1 || x === "1";
const no = (x) => x === false || x === 0 || x === "0";
function check(ok) {
  if (!ok) throw Error("Not eligible");
}
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const page = (
  body,
) => `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Moodle Cloud MCP｜繳交作業</title>
<style>body{font:18px/1.65 system-ui;color:#123347;max-width:38rem;margin:6vh auto;padding:1rem;overflow-wrap:anywhere}button,input{font:inherit;max-width:100%}button{background:#006858;color:white;padding:.6rem 1rem;border:0;border-radius:.4rem}section{background:#eef6f6;padding:1rem}</style>
<h1>Moodle Cloud MCP</h1>${body}</html>`;
function client(token, request) {
  async function post(path, body) {
    const r = await request(site + path, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    check(r.ok);
    const data = await r.json();
    check(data && !data.exception && !data.errorcode && !data.warnings?.length);
    return data;
  }
  const call = (wsfunction, params = {}) =>
    post(
      "/webservice/rest/server.php",
      new URLSearchParams({
        wstoken: token,
        wsfunction,
        moodlewsrestformat: "json",
        ...params,
      }),
    );
  const status = async (id) =>
    (await call("mod_assign_get_submission_status", { assignid: id }))
      .lastattempt;
  async function inspect({ id, course, assignment }) {
    const info = await call("core_webservice_get_site_info");
    check(
      info.userid === id &&
        yes(info.uploadfiles) &&
        info.username &&
        info.username !== "guest",
    );
    const courses = await call("core_enrol_get_users_courses", { userid: id });
    const c = courses.find((x) => x.id === course);
    check(c);
    const list = await call("mod_assign_get_assignments", {
      "courseids[0]": course,
    });
    const a = list.courses
      .find((x) => x.id === course)
      ?.assignments.find((x) => x.id === assignment);
    check(
      a &&
        a.course === course &&
        no(a.teamsubmission) &&
        no(a.nosubmissions) &&
        no(a.requiresubmissionstatement) &&
        no(a.timelimit) &&
        (yes(a.submissiondrafts) || no(a.submissiondrafts)),
    );
    const names = info.functions.map((x) => x.name);
    check(
      names.includes("mod_assign_save_submission") &&
        (!yes(a.submissiondrafts) ||
          names.includes("mod_assign_submit_for_grading")),
    );
    const config = Object.fromEntries(
      a.configs
        .filter((x) => x.subtype === "assignsubmission" && x.plugin === "file")
        .map((x) => [x.name, x.value]),
    );
    check(yes(config.enabled) && Number(config.maxfilesubmissions) > 0);
    const l = await status(assignment);
    check(
      yes(l.canedit) &&
        yes(l.submissionsenabled) &&
        no(l.locked) &&
        no(l.graded) &&
        (!l.submission ||
          (l.submission.status === "new" &&
            l.submission.userid === id &&
            !l.submission.plugins?.some(
              (p) =>
                p.fileareas?.some((f) => f.files?.length) ||
                p.editorfields?.some((e) => e.text),
            ))),
    );
    return {
      username: info.username,
      courseName: c.fullname,
      name: a.name,
      cmid: a.cmid,
      drafts: yes(a.submissiondrafts),
      due: l.extensionduedate || a.duedate,
      modified: a.timemodified,
      max: Math.min(limit, Number(config.maxsubmissionsizebytes) || limit),
      types: config.filetypeslist || "",
    };
  }
  async function submit(row, file) {
    const { assignment, id, details } = row;
    const verify = async () =>
      check(JSON.stringify(await inspect(row)) === JSON.stringify(details));
    await verify();
    check(
      file.size > 0 &&
        file.size <= details.max &&
        !/[\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(file.name),
    );
    const body = new FormData();
    body.set("token", token);
    body.set("file_1", file);
    const uploaded = await post("/webservice/upload.php", body);
    const f = uploaded[0];
    check(
      uploaded.length === 1 &&
        !f.error &&
        valid(Number(f.itemid)) &&
        f.filename === file.name &&
        Number(f.filesize) === file.size,
    );
    await verify();
    const saved = await call("mod_assign_save_submission", {
      assignmentid: assignment,
      "plugindata[files_filemanager]": f.itemid,
    });
    check(Array.isArray(saved) && !saved.length);
    async function confirmState(expected) {
      const l = await status(assignment),
        s = l.submission;
      check(
        s?.userid === id &&
          s.assignment === assignment &&
          s.status === expected,
      );
      const files = s.plugins
        .filter((p) => p.type === "file")
        .flatMap((p) => p.fileareas.flatMap((a) => a.files));
      check(
        files.length === 1 &&
          files[0].filename === file.name &&
          Number(files[0].filesize) === file.size,
      );
      return l;
    }
    if (details.drafts) {
      const draft = await confirmState("draft");
      check(yes(draft.cansubmit) && no(draft.locked));
      const sent = await call("mod_assign_submit_for_grading", {
        assignmentid: assignment,
        acceptsubmissionstatement: 0,
      });
      check(Array.isArray(sent) && !sent.length);
    }
    await confirmState("submitted");
  }
  return { inspect, submit };
}
function mount(app, issuer, db, request = fetch) {
  const fresh = () => randomBytes(32).toString("base64url");
  const code = (s) => typeof s === "string" && /^[\w-]{43}$/.test(s);
  app.use("/submit", (req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    if (req.method !== "GET" && req.get("origin") !== issuer)
      return res.sendStatus(403);
    next();
  });
  app.get("/submit", (req, res) => {
    const course = Number(req.query.course),
      assignment = Number(req.query.assignment);
    if (!valid(course) || !valid(assignment)) return res.sendStatus(400);
    res.send(
      page(`<h2>確認身分</h2>課程編號 ${course} ／ 作業編號 ${assignment}
    <p>在個人電腦使用 MoodleCloudMCP.exe 取得新配對碼。此碼僅供本次繳交驗證，請勿貼入聊天。下一步只查詢作業資料。</p>
    <form action="/submit/review" method="post"><input type="hidden" name="course" value="${course}"><input type="hidden" name="assignment" value="${assignment}">
    <input type="password" name="pair" required maxlength="43" autocomplete="off" placeholder="一次性配對碼"> <button>核對作業</button></form>`),
    );
  });
  app.post(
    "/submit/review",
    express.urlencoded({ extended: false, limit: "2kb" }),
    async (req, res) => {
      try {
        const { pair, course, assignment } = req.body;
        check(code(pair) && valid(Number(course)) && valid(Number(assignment)));
        const who = await db.get("pair:" + pair);
        check(who && (await db.remove("pair:" + pair)));
        const row = {
          id: who.id,
          token: who.token,
          course: Number(course),
          assignment: Number(assignment),
          until: Date.now() + 300000,
        };
        const d = (row.details = await client(row.token, request).inspect(row));
        const ticket = fresh();
        await db.put("submit:" + ticket, row);
        const due = d.due
          ? new Date(d.due * 1000).toLocaleString("zh-TW", {
              timeZone: "Asia/Taipei",
            })
          : "未設定";
        res.send(
          page(`<h2>核對後再繳交</h2><section>帳號　${esc(d.username)}<br>課程　${esc(d.courseName)}<br>作業　${esc(d.name)}<br>期限　${esc(due)}（台灣時間）</section>
      <p>限單一檔案，最多 ${d.max} bytes。格式依課程設定 ${esc(d.types)}。請在五分鐘內完成，取消請直接關閉本頁。</p>
      <form action="/submit/confirm" enctype="multipart/form-data" method="post">
      <input type="hidden" name="ticket" value="${ticket}"><input type="file" required name="file">
      <p>按下按鈕後，服務會將檔案傳至 Moodle，${d.drafts ? "儲存草稿後立即送評" : "儲存時直接繳交"}。正式繳交後可能無法修改。</p>
      <p><label><input required type="checkbox" name="consent" value="submit"> 我已核對帳號、作業和所選檔案，同意正式繳交。</label></p>
      <button>確認並正式繳交</button></form>`),
        );
      } catch {
        res
          .status(403)
          .send(
            page(
              "無法驗證配對碼或作業不符合首次個人檔案繳交條件。尚未上傳，請至 Moodle 核對。",
            ),
          );
      }
    },
  );
  app.post(
    "/submit/confirm",
    express.raw({ type: "multipart/form-data", limit: limit + 16384 }),
    async (req, res) => {
      try {
        check(Buffer.isBuffer(req.body));
        const data = await new Response(req.body, {
          headers: { "Content-Type": req.get("content-type") },
        }).formData();
        const ticket = data.get("ticket"),
          file = data.get("file");
        check(
          code(ticket) &&
            data.get("consent") === "submit" &&
            file instanceof File &&
            data.getAll("file").length === 1,
        );
        const key = "submit:" + ticket,
          row = await db.get(key);
        check(row && (await db.remove(key)));
        const lock = "busy:" + row.id + ":" + row.assignment;
        await db.put(lock, { until: Date.now() + 300000 });
        try {
          await client(row.token, request).submit(row, file);
        } finally {
          await db.remove(lock);
        }
        res.send(
          page(
            `<h2>已核對 Moodle 繳交狀態</h2>${esc(row.details.name)} ／ ${esc(file.name)} 已正式繳交。`,
          ),
        );
      } catch {
        res
          .status(409)
          .send(
            page(
              "無法確認繳交成功。可能已送出或留下草稿，請先回 Moodle 核對檔案及狀態，切勿重複送出。",
            ),
          );
      }
    },
  );
}
module.exports = { mount };
