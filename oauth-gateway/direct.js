const { randomBytes } = require("node:crypto");
const { client } = require("./submission");

function requireValue(ok) {
  if (!ok) throw Error("Invalid submission");
}
const positive = n => Number.isSafeInteger(n) && n > 0;
function validateName(name) {
  requireValue(typeof name === "string" && name.trim() === name && name &&
    !/["\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name) &&
    name !== "." && name !== "..");
}

// Only retrieve platform-hosted attachments. Never forward credentials or follow redirects.
async function source(input, inline, request) {
  if (inline) {
    const bytes = Buffer.from(input.base64, "base64");
    requireValue(bytes.length && bytes.toString("base64") === input.base64);
    return { size: bytes.length, parts: () => [bytes] };
  }
  const url = new URL(input.download_url);
  requireValue(input.file_id && url.protocol === "https:" && !url.username && !url.password &&
    !url.port && (url.hostname.endsWith(".oaiusercontent.com") ||
     ["files.openai.com", "files.anthropic.com", "oaiusercontent.com"].includes(url.hostname)));
  const r = await request(url, { redirect: "error", headers: { "accept-encoding": "identity" },
    signal: AbortSignal.timeout(200000) });
  const size = Number(r.headers.get("content-length"));
  if (r.status !== 200 || !positive(size) || r.headers.has("content-encoding")) {
    await r.body?.cancel();
    throw Error("Attachment unavailable");
  }
  return { size, parts: () => r.body, cancel: () => r.body.cancel() };
}

function direct(db, request = fetch) {
  return async (req, res, next) => {
    const { method, params, id, jsonrpc } = req.body || {};
    const upload = params?.name === "upload_assignment_files";
    if (method !== "tools/call" || (!upload && params?.name !== "submit_assignment")) return next();
    if (req.method !== "POST" || jsonrpc !== "2.0" ||
      !(typeof id === "string" || Number.isSafeInteger(id))) return res.sendStatus(400);
    const result = (value, isError = false) => res.json({ jsonrpc, id, result: {
      isError, content: [{ type: "text", text: JSON.stringify(value) }],
    } });
    const account = res.locals.account;
    const grant = res.locals.grant;
    if (!account?.write || !grant) return result("唯讀連線。請重新授權一次並勾選作業繳交。", true);
    let saving = false;
    try {
      const a = params.arguments;
      const { courseId: course, assignmentId: assignment, groupId = 0 } = a;
      requireValue(positive(course) && positive(assignment) && (groupId === 0 || positive(groupId)));
      const api = client(account.token, request);
      if (upload) {
        const files = a.files ?? [];
        const inline = a.inlineFiles ?? [];
        requireValue(Array.isArray(files) && Array.isArray(inline));
        const row = { id: account.id, course, assignment, groupId, direct: true, grant };
        const details = row.details = await api.inspect(row);
        const inputs = [...files, ...inline];
        requireValue(inputs.length && inputs.length <= details.maxFiles);
        const names = inputs.map(f => f.file_name);
        names.forEach(validateName);
        requireValue(new Set(names.map(n => n.normalize().toLowerCase())).size === inputs.length);
        const manifest = [];
        let item = 0;
        for (const [i, input] of inputs.entries()) {
          const file = await source(input, i >= files.length, request);
          if (details.max && file.size > details.max) {
            await file.cancel?.();
            return result("檔案超過作業大小限制，未正式繳交。", true);
          }
          item = await api.upload({ ...file, name: names[i] }, item);
          manifest.push({ name: names[i], size: file.size });
        }
        const ticket = randomBytes(32).toString("base64url");
        await db.put("direct:" + ticket, { ...row, item, manifest, until: Date.now() + 900000 });
        return result({ status: "staged", ticket, course, assignment, groupId,
          title: details.name, files: manifest, replaces: details.previous[4].map(f => f[0]) });
      }
      requireValue(a.confirm === true && typeof a.ticket === "string" && /^[\w-]{43}$/.test(a.ticket));
      const key = "direct:" + a.ticket;
      const row = await db.get(key);
      requireValue(row && row.id === account.id && row.grant === grant &&
        row.course === course && row.assignment === assignment && row.groupId === groupId &&
        (row.details.previous[4].length === 0 || a.replaceExisting === true));
      const lock = "busy:" + row.id + ":" + assignment;
      await db.put(lock, { until: Date.now() + 300000 });
      try {
        requireValue(await db.remove(key));
        saving = true;
        const status = await api.finish(row, row.item, row.manifest);
        return result({ status, course, assignment, groupId, files: row.manifest });
      } finally {
        try { await db.remove(lock); } catch { /* Preserve the verified result. */ }
      }
    } catch {
      return result(saving ? "無法確認繳交結果，請先用 submission_status 核對，勿自動重送。" :
        "未正式繳交。請核對帳號、可編輯狀態、群組、檔案來源與格式、覆蓋同意及暫存票證。", true);
    }
  };
}
module.exports = { direct };
