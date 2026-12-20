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
    let size = 3, uploadedSize = 3, locked = false;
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
    mount(app, origin, db, async (url, { body, headers }) => {
      const fn = body.get?.("wsfunction") ?? null;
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
              locked,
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
                            { files: [{ filename: "test.pdf", filesize: uploadedSize }] },
                          ],
                        },
                      ],
              },
            },
          };
          break;
        case null:
          assert(url.endsWith("/webservice/upload.php"));
          const raw = await new Response(body).arrayBuffer();
          assert.equal(raw.byteLength, Number(headers["Content-Length"]));
          const form = await new Response(raw, { headers }).formData();
          assert.equal(form.get("token"), "fake");
          const file = form.get("file_1");
          assert.equal(file.name, "test.pdf");
          assert.equal(file.size, size);
          const bytes = Buffer.from(await file.arrayBuffer());
          assert.equal(bytes.at(-1), 99);
          assert(bytes.subarray(0, -1).equals(Buffer.alloc(size - 1, 42)));
          writes.push("upload");
          data = [{ itemid: 12, filename: "test.pdf", filesize: size }];
          break;
        case "mod_assign_save_submission":
          assert.equal(body.get("plugindata[files_filemanager]"), "12");
          writes.push("save");
          uploadedSize = size;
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
    a.requiresubmissionstatement = 1;
    assert.equal((await review()).status, 403);
    a.requiresubmissionstatement = 0;
    async function start() {
      const html = await (await review()).text();
      assert(html.includes("&lt;Test&gt;"));
      if (status !== "new") assert(html.includes("test.pdf"));
      const [, ticket, length] = html.match(/\}\)\("([\w-]{43})",(\d+)\)/);
      return { ticket, length: Number(length) };
    }
    const chunk = (ticket, offset, body, source = origin) =>
      fetch("http://127.0.0.1:" + server.address().port + "/submit/chunk", {
        method: "POST",
        headers: {
          origin: source, "X-Ticket": ticket, "X-Offset": String(offset),
          "X-Size": String(size), "X-Filename": "test.pdf",
          "Content-Type": "application/octet-stream",
        },
        body,
      });
    const small = Buffer.from([42, 42, 99]);
    a.configs.push({ ...a.configs[0], name: "maxsubmissionsizebytes", value: "2" });
    assert.equal((await chunk((await start()).ticket, 0, small)).status, 413);
    a.configs.pop();
    const stale = await start();
    locked = true;
    assert.equal((await chunk(stale.ticket, 0, small)).status, 409);
    assert.equal((await review()).status, 403);
    locked = false;
    const first = await start();
    assert.equal((await chunk(first.ticket, 0, small, "https://other.example")).status, 403);
    assert.deepEqual(writes, []);
    assert.equal((await chunk(first.ticket, 0, small)).status, 200);
    assert.equal((await chunk(first.ticket, 0, small)).status, 409);
    const expected = drafts ? ["upload", "save", "submit"] : ["upload", "save"];
    assert.deepEqual(writes, expected);
    if (drafts) status = "reopened";
    size = 33 * 1024 * 1024;
    let { ticket, length } = await start();
    for (let offset = 0; offset < size; offset += length) {
      const body = Buffer.alloc(Math.min(length, size - offset), 42);
      const last = offset + body.length === size;
      if (last) body[body.length - 1] = 99;
      const response = await chunk(ticket, offset, body);
      assert.equal(response.status, 200);
      const result = await response.json();
      if (last) assert.equal(result.submitted, true);
      else {
        assert.deepEqual(writes, expected);
        ticket = result.ticket;
      }
    }
    assert.deepEqual(writes, [...expected, ...expected]);
    assert(![...rows.keys()].some(k => k.startsWith("part:")));
  });
