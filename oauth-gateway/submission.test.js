const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { mount } = require("./submission");
for (const drafts of [0, 1])
  test("browser confirmation and Moodle mode " + drafts, async (t) => {
    const app = express(),
      origin = "https://app.example",
      pair = "p".repeat(43);
    const rows = new Map(),
      writes = [];
    const db = {
      put(k, v) {
        assert(!rows.has(k));
        rows.set(k, v);
      },
      get: (k) => rows.get(k),
      remove: (k) => rows.delete(k),
    };
    let status = "new",
      uid = 9,
      team = 0;
    const a = {
      id: 8,
      course: 5,
      name: "<Test>",
      teamsubmission: 0,
      nosubmissions: 0,
      requiresubmissionstatement: 0,
      timelimit: 0,
      submissiondrafts: drafts,
      configs: ["enabled", "maxfilesubmissions"].map((name) => ({
        name,
        plugin: "file",
        subtype: "assignsubmission",
        value: "1",
      })),
    };
    mount(app, origin, db, async (url, { body }) => {
      const fn = body.get("wsfunction");
      let data;
      switch (fn) {
        case "core_webservice_get_site_info":
          data = {
            userid: uid,
            username: "student",
            uploadfiles: 1,
            functions: [
              "mod_assign_save_submission",
              "mod_assign_submit_for_grading",
            ].map((name) => ({ name })),
          };
          break;
        case "core_enrol_get_users_courses":
          data = [{ id: 5, fullname: "Class" }];
          break;
        case "mod_assign_get_assignments":
          data = {
            courses: [{ id: 5, assignments: [{ ...a, teamsubmission: team }] }],
          };
          break;
        case "mod_assign_get_submission_status":
          data = {
            lastattempt: {
              canedit: true,
              submissionsenabled: true,
              cansubmit: true,
              graded: false,
              locked: false,
              submission: {
                userid: 9,
                assignment: 8,
                status,
                plugins:
                  status === "new"
                    ? []
                    : [
                        {
                          type: "file",
                          fileareas: [
                            { files: [{ filename: "test.pdf", filesize: 3 }] },
                          ],
                        },
                      ],
              },
            },
          };
          break;
        case null:
          assert(url.endsWith("/webservice/upload.php"));
          writes.push("upload");
          data = [{ itemid: 12, filename: "test.pdf", filesize: 3 }];
          break;
        case "mod_assign_save_submission":
          assert.equal(body.get("plugindata[files_filemanager]"), "12");
          writes.push("save");
          status = drafts ? "draft" : "submitted";
          data = [];
          break;
        case "mod_assign_submit_for_grading":
          assert.equal(body.get("acceptsubmissionstatement"), "0");
          writes.push("submit");
          status = "submitted";
          data = [];
          break;
        default:
          throw Error(fn);
      }
      return Response.json(data);
    });
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((r) => server.once("listening", r));
    const post = (path, body, source = origin) =>
      fetch("http://127.0.0.1:" + server.address().port + "/submit/" + path, {
        method: "POST",
        headers: { origin: source },
        body,
      });
    const review = async () => {
      rows.set("pair:" + pair, { id: 9, token: "fake" });
      return post(
        "review",
        new URLSearchParams({ pair, course: 5, assignment: 8 }),
      );
    };
    uid = 10;
    assert.equal((await review()).status, 403);
    uid = 9;
    team = 1;
    assert.equal((await review()).status, 403);
    team = 0;
    status = "draft";
    assert.equal((await review()).status, 403);
    status = "new";
    const html = await (await review()).text();
    assert(html.includes("&lt;Test&gt;"));
    const form = new FormData();
    form.set("ticket", html.match(/name="ticket" value="([^"]+)"/)[1]);
    form.set("file", new File(["pdf"], "test.pdf"));
    assert.equal((await post("confirm", form)).status, 409);
    form.set("consent", "submit");
    assert.equal(
      (await post("confirm", form, "https://other.example")).status,
      403,
    );
    assert.deepEqual(writes, []);
    assert.equal((await post("confirm", form)).status, 200);
    assert.equal((await post("confirm", form)).status, 409);
    assert.deepEqual(
      writes,
      drafts ? ["upload", "save", "submit"] : ["upload", "save"],
    );
  });
