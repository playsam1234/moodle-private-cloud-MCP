const express = require("express");
const { randomBytes } = require("node:crypto");
const site = "https://moodle2.ntust.edu.tw";
const chunkSize = 2 * 1024 * 1024;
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
  async function post(path, body, options = {}) {
    const r = await request(site + path, {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      ...options,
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
  async function inspect({ id, course, assignment, groupId = 0, direct = false }) {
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
        (groupId ? yes(a.teamsubmission) : no(a.teamsubmission)) &&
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
        no(l.locked),
    );
    if (groupId) check(direct && valid(groupId) && l.submissiongroup === groupId);
    const previous = groupId ? l.teamsubmission : l.submission;
    const files = [];
    if (previous) {
      check((groupId ? previous.groupid === groupId : previous.userid === id) && previous.assignment === assignment &&
        ["new", "draft", "submitted", "reopened"].includes(previous.status));
      for (const plugin of previous.plugins || []) {
        check(!plugin.editorfields?.some(field => field.text));
        for (const area of plugin.fileareas || []) {
          for (const f of area.files || []) {
            check(plugin.type === "file" && (direct || files.length === 0));
            files.push([f.filename, f.filesize, f.timemodified]);
          }
        }
      }
    }
    return {
      maxFiles: Number(config.maxfilesubmissions),
      groupId, allMembers: yes(a.requireallteammemberssubmit),
      previous: [previous?.id, previous?.attemptnumber, previous?.status, previous?.timemodified, files],
      replacing: files[0]?.[0],
      username: info.username,
      courseName: c.fullname,
      name: a.name,
      cmid: a.cmid,
      drafts: yes(a.submissiondrafts),
      due: l.extensionduedate || a.duedate,
      modified: a.timemodified,
      max: Number(config.maxsubmissionsizebytes) > 0 ? Number(config.maxsubmissionsizebytes) : null,
      types: config.filetypeslist || "",
    };
  }
  async function upload(file, item = 0) {
    // Moodle expects one multipart file. Stream the encrypted staging parts in order.
    const boundary = randomBytes(24).toString("hex");
    const head = Buffer.from("--" + boundary +
      '\r\nContent-Disposition: form-data; name="token"\r\n\r\n' + token +
      (item ? '\r\n--' + boundary + '\r\nContent-Disposition: form-data; name="itemid"\r\n\r\n' + item : '') +
      "\r\n--" + boundary +
      '\r\nContent-Disposition: form-data; name="file_1"; filename="' + file.name +
      '"\r\nContent-Type: application/octet-stream\r\n\r\n');
    const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
    async function* multipart() {
      yield head;
      yield* file.parts();
      yield tail;
    }
    const uploaded = await post("/webservice/upload.php", multipart(), {
      headers: {
        "Content-Type": "multipart/form-data; boundary=" + boundary,
        "Content-Length": String(head.length + file.size + tail.length),
      },
      duplex: "half",
      signal: AbortSignal.timeout(210000),
    });
    const f = uploaded[0];
    check(
      uploaded.length === 1 &&
        !f.error &&
        valid(Number(f.itemid)) &&
        f.filename === file.name &&
        Number(f.filesize) === file.size,
    );
    check(!item || Number(f.itemid) === item);
    return Number(f.itemid);
  }
  async function verify(row) {
    check(JSON.stringify(await inspect(row)) === JSON.stringify(row.details));
  }
  async function submit(row, file) {
    await verify(row);
    const item = await upload(file);
    return finish(row, item, [file]);
  }
  async function finish(row, item, manifest) {
    const { assignment, id, details, groupId } = row;
    await verify(row);
    const saved = await call("mod_assign_save_submission", {
      assignmentid: assignment,
      "plugindata[files_filemanager]": item,
    });
    check(Array.isArray(saved) && !saved.length);
    async function confirmState(expected) {
      const l = await status(assignment),
        s = groupId ? l.teamsubmission : l.submission;
      check(
        (groupId ? l.submissiongroup === groupId && s?.groupid === groupId : s?.userid === id) &&
          s.assignment === assignment &&
          expected.includes(s.status),
      );
      const files = s.plugins
        .filter((p) => p.type === "file")
        .flatMap((p) => p.fileareas.flatMap((a) => a.files));
      check(
        files.length === manifest.length &&
          manifest.every(file => files.some(f => f.filename === file.name && Number(f.filesize) === file.size)),
      );
      return l;
    }
    if (details.drafts) {
      const draft = await confirmState(["draft", "submitted"]);
      if ((groupId ? draft.teamsubmission : draft.submission).status === "submitted") return "submitted";
      check(yes(draft.cansubmit) && no(draft.locked));
      const sent = await call("mod_assign_submit_for_grading", {
        assignmentid: assignment,
        acceptsubmissionstatement: 0,
      });
      check(Array.isArray(sent) && !sent.length);
    }
    const pending = groupId && details.allMembers && details.drafts;
    const last = await confirmState(pending ? ["submitted", "draft"] : ["submitted"]);
    if (pending && last.teamsubmission.status === "draft") {
      const remaining = last.submissiongroupmemberswhoneedtosubmit;
      check(remaining?.length && !remaining.includes(id));
      return "waiting_for_teammates";
    }
    return "submitted";
  }
  return { inspect, submit, upload, finish };
}
function browserUpload(ticket, chunkSize) {
  const button = document.querySelector("button");
  const message = document.querySelector("output");
  button.onclick = async () => {
    const file = document.querySelector("input").files[0];
    if (!file?.size) {
      message.textContent = "請選擇非空白檔案。";
      return;
    }
    button.disabled = true;
    document.querySelector("input").disabled = true;
    try {
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const end = Math.min(offset + chunkSize, file.size);
        message.textContent = end === file.size ? "正在上傳最後一段並正式繳交，請勿關閉。" :
          "上傳中 " + Math.floor(100 * offset / file.size) + "%";
        const response = await fetch("/submit/chunk", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Ticket": ticket,
            "X-Filename": encodeURIComponent(file.name),
            "X-Size": String(file.size),
            "X-Offset": String(offset),
          },
          body: file.slice(offset, end),
        });
        if (response.status === 413) {
          message.textContent = "超出作業允許的大小，請重新核對作業。";
          return;
        }
        if (!response.ok) throw Error();
        const result = await response.json();
        if (result.submitted && end === file.size) {
          message.textContent = file.name + " 已正式繳交，Moodle 狀態已核對。";
          return;
        }
        if (!result.ticket) throw Error();
        ticket = result.ticket;
      }
      throw Error();
    } catch {
      message.textContent = "無法確認成功，可能已繳交或留下草稿。請先到 Moodle 核對，勿直接重送。";
    }
  };
}
function mount(app, issuer, db, request = fetch) {
  const fresh = () => randomBytes(32).toString("base64url");
  const code = (s) => typeof s === "string" && /^[\w-]{43}$/.test(s);
  app.use("/submit", (req, res, next) => {
    const nonce = res.locals.nonce = fresh();
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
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
      <p>一次一個檔案，${d.max ? "作業上限 " + d.max + " bytes" : "大小依 Moodle 限制"}。格式依課程設定 ${esc(d.types)}。請在五分鐘內開始。</p>
      ${d.replacing ? "<p>此次繳交會取代原檔「" + esc(d.replacing) + "」。</p>" : ""}
      <input type="file">
      <p>送出後會自動正式繳交，可能無法再修改。</p>
      <button type="button">上傳並正式繳交</button> <output aria-live="polite"></output>
      <noscript>請啟用 JavaScript。</noscript>
      <script nonce="${res.locals.nonce}">(${browserUpload.toString()})("${ticket}",${chunkSize})</script>`),
        );
      } catch {
        res
          .status(403)
          .send(
            page(
              "無法驗證配對碼或作業不符合個人檔案繳交條件。尚未上傳，請至 Moodle 核對。",
            ),
          );
      }
    },
  );
  app.post(
    "/submit/chunk",
    express.raw({ type: "application/octet-stream", limit: chunkSize, inflate: false }),
    async (req, res) => {
      try {
        const ticket = req.get("X-Ticket");
        const name = decodeURIComponent(req.get("X-Filename") || "");
        const size = Number(req.get("X-Size"));
        const offset = Number(req.get("X-Offset"));
        check(code(ticket) && valid(size) && name && !/["\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name));
        const key = "submit:" + ticket;
        const row = await db.get(key);
        check(row && offset === (row.offset ?? 0) &&
          (!offset || (row.name === name && row.size === size)) &&
          Buffer.isBuffer(req.body) && req.body.length === Math.min(chunkSize, size - offset));
        if (row.details.max && size > row.details.max) return res.sendStatus(413);
        check(await db.remove(key));
        const upload = row.upload || fresh();
        const part = pos => "part:" + upload + ":" + pos;
        if (offset + req.body.length < size) {
          await db.put(part(offset), {
            id: row.id, data: req.body.toString("base64"), until: Date.now() + 86400000,
          });
          const next = fresh();
          await db.put("submit:" + next, {
            ...row, upload, name, size, offset: offset + chunkSize, until: Date.now() + 1800000,
          });
          return res.json({ ticket: next });
        }
        async function* parts() {
          for (let pos = 0; pos < offset; pos += chunkSize) {
            const saved = await db.get(part(pos));
            check(saved?.id === row.id);
            const bytes = Buffer.from(saved.data, "base64");
            check(bytes.length === chunkSize);
            yield bytes;
          }
          yield req.body;
        }
        const lock = "busy:" + row.id + ":" + row.assignment;
        try {
          await db.put(lock, { until: Date.now() + 300000 });
          try {
            await client(row.token, request).submit(row, { name, size, parts });
          } finally {
            await db.remove(lock);
          }
        } finally {
          for (let pos = 0; pos < offset; pos += chunkSize) {
            try { await db.remove(part(pos)); } catch { /* Bucket lifecycle fallback. */ }
          }
        }
        res.json({ submitted: true });
      } catch {
        res.sendStatus(409);
      }
    },
  );
}
module.exports = { mount, client };
