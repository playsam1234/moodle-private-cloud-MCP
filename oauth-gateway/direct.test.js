const test = require("node:test");
const assert = require("node:assert/strict");
const { direct } = require("./direct");

for (const groupId of [0, 71, 72]) test("multi-file submission group " + groupId, async () => {
  const rows = new Map();
  const db = {
    put(k, v) { assert(!rows.has(k)); rows.set(k, JSON.parse(JSON.stringify(v))); },
    get: k => rows.get(k), remove: k => rows.delete(k),
  };
  const assignment = {
    id: 8, course: 5, name: "Report", teamsubmission: +!!groupId,
    requireallteammemberssubmit: +(groupId === 72),
    nosubmissions: 0, requiresubmissionstatement: 0, timelimit: 0, submissiondrafts: 1,
    configs: ["enabled", "maxfilesubmissions"].map((name, i) =>
      ({ name, plugin: "file", subtype: "assignsubmission", value: String(i + 1) })),
  };
  let status = "submitted", modified = 1, saves = 0, sent = 0, downloads = 0;
  let files = [{ filename: "old.pdf", filesize: 1 }];
  let draft = [];
  const handler = direct(db, async (url, { body, redirect }) => {
    if (url instanceof URL) {
      assert.equal(redirect, "error");
      downloads++;
      return new Response("abc", { headers: { "content-length": "3" } });
    }
    if (url.endsWith("/upload.php")) {
      const raw = await new Response(body).text();
      if (!raw.includes('name="itemid"')) draft = [];
      else assert(raw.includes('name="itemid"\r\n\r\n22'));
      const filename = raw.match(/filename="([^"]+)"/)[1];
      draft.push({ filename, filesize: 3 });
      return Response.json([{ filename, filesize: 3, itemid: 22 }]);
    }
    const submission = { assignment: 8, userid: groupId ? 0 : 9, groupid: groupId,
      status, timemodified: modified, plugins: [{ type: "file", fileareas: [{ files }] }] };
    switch (body.get("wsfunction")) {
      case "core_webservice_get_site_info":
        return Response.json({ userid: 9, username: "owner", uploadfiles: 1,
          functions: ["mod_assign_save_submission","mod_assign_submit_for_grading"].map(name => ({name})) });
      case "core_enrol_get_users_courses": return Response.json([{ id: 5 }]);
      case "mod_assign_get_assignments":
        return Response.json({ courses: [{ id: 5, assignments: [assignment] }] });
      case "mod_assign_get_submission_status":
        return Response.json({ lastattempt: { canedit: true, submissionsenabled: true,
          locked: false, cansubmit: true, submissiongroup: groupId,
          [groupId ? "teamsubmission" : "submission"]: submission,
          submissiongroupmemberswhoneedtosubmit: [12] } });
      case "mod_assign_save_submission":
        assert.equal(body.get("plugindata[files_filemanager]"), "22");
        saves++; files = draft; status = "draft"; return Response.json([]);
      case "mod_assign_submit_for_grading":
        sent++; if (groupId !== 72) status = "submitted"; return Response.json([]);
      default: throw Error("unexpected");
    }
  });
  const target = { courseId: 5, assignmentId: 8, groupId };
  const invoke = async (name, args, grant = "a", write = true) => {
    const res = { locals: { account: { id: 9, token: "fake", write }, grant }, json: x => x.result };
    return handler({ method: "POST", body: { method: "tools/call", jsonrpc: "2.0", id: 1,
      params: { name, arguments: { ...target, ...args } } } }, res);
  };
  const input = { files: [{ file_id: "f", file_name: "report.pdf",
    download_url: "https://files.oaiusercontent.com/demo" }],
    inlineFiles: [{ file_name: "code.zip", base64: "YWJj" }] };
  const upload = "upload_assignment_files";
  const submit = "submit_assignment";
  assert((await invoke(upload, input, "a", false)).isError);
  assert((await invoke(upload, { ...input, groupId: 123 })).isError);
  assert((await invoke(upload, { files: [{...input.files[0], download_url: "http://localhost"}] })).isError);
  assert.equal(downloads, 0);
  const stage = async () => {
    const r = await invoke(upload, input);
    assert.equal(r.isError, false);
    return JSON.parse(r.content[0].text).ticket;
  };
  const args = { ticket: await stage(), confirm: true, replaceExisting: true };
  assert((await invoke(submit, args, "b")).isError);
  assert((await invoke(submit, { ...args, confirm: false })).isError);
  assert((await invoke(submit, { ...args, replaceExisting: false })).isError);
  modified++;
  assert((await invoke(submit, args)).isError);
  assert.equal(saves, 0);
  args.ticket = await stage();
  const r = await invoke(submit, args);
  assert.equal(r.isError, false);
  assert.equal(JSON.parse(r.content[0].text).status, groupId === 72 ? "waiting_for_teammates" : "submitted");
  assert((await invoke(submit, args)).isError);
  assert.equal(sent, 1);
  assert.equal(saves, 1);
  assert.deepEqual(files.map(f => f.filename), ["report.pdf", "code.zip"]);
});
