const test = require("node:test"),
  assert = require("node:assert/strict"),
  express = require("express"),
  { mount } = require("./learning");
test("learning pages keep downloads local to Moodle and require explicit one-use enrolment", async (t) => {
  const app = express(),
    origin = "https://gateway.example",
    rows = new Map(),
    pair = "p".repeat(43);
  let joined = false,
    uid = 3,
    writes = 0;
  const db = {
    get: (k) => rows.get(k),
    put: (k, v) => rows.set(k, v),
    remove: (k) => rows.delete(k),
  };
  mount(app, origin, db, async (url, { body, redirect }) => {
    assert.equal(redirect, "error");
    if (!body) {
      assert.equal(url.origin, "https://moodle2.ntust.edu.tw");
      assert.equal(url.searchParams.get("token"), "secret");
      return new Response("ok");
    }
    const method = {
      id: 9,
      courseid: 4,
      type: "self",
      name: "join",
      status: true,
    };
    switch (body.get("wsfunction")) {
      case "core_webservice_get_site_info":
        return Response.json({
          userid: uid,
          username: "test",
          downloadfiles: 1,
        });
      case "core_enrol_get_users_courses":
        return Response.json(
          joined ? [{ id: 2 }, { id: 4 }] : [{ id: 2, fullname: "<Test>" }],
        );
      case "core_course_get_contents":
        return Response.json([
          {
            modules: [
              {
                id: 1,
                contents: [
                  "https://evil.example/webservice/pluginfile.php/a",
                  "https://moodle2.ntust.edu.tw/webservice/pluginfile.php/b",
                ].map((fileurl, i) => ({
                  type: "file",
                  fileurl,
                  filename: i ? "ok.pdf" : "attack",
                  filesize: 2,
                })),
              },
            ],
          },
        ]);
      case "core_enrol_get_course_enrolment_methods":
        return Response.json([method]);
      case "enrol_self_get_instance_info":
        return Response.json({ ...method, enrolpassword: true });
      case "core_course_get_courses_by_field":
        return Response.json({ courses: [{ id: 4, fullname: "new" }] });
      case "enrol_self_enrol_user":
        assert.equal(body.get("password"), "correct");
        writes++;
        joined = true;
        return Response.json({ status: true });
      default:
        throw Error("unexpected");
    }
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((r) => server.once("listening", r));
  const root = "http://127.0.0.1:" + server.address().port + "/learning";
  const post = (route, args, source = origin) =>
    fetch(root + "/" + route, {
      method: "POST",
      body: new URLSearchParams(args),
      headers: { origin: source },
    });
  const review = (args) => {
    rows.set("pair:" + pair, { id: 3, token: "secret" });
    return post("review", { ...args, pair });
  };
  const files = { action: "files", course: 2 },
    enrol = { action: "enrol", course: 4, instance: 9 };
  uid = 7;
  assert.equal((await review(files)).status, 403);
  uid = 3;
  assert.equal((await review({ ...files, course: 4 })).status, 403);
  const html = await (await review(files)).text();
  assert(
    html.includes("ok.pdf") &&
      html.includes("&lt;Test&gt;") &&
      !html.includes("attack") &&
      !html.includes("secret"),
  );
  const ticket = html.match(/data-ticket="([^"]+)"/)[1];
  assert.equal((await post("file", { ticket, index: 1 })).status, 403);
  assert.equal(await (await post("file", { ticket, index: 0 })).text(), "ok");
  assert.equal(
    (await post("confirm", { ticket, consent: "join" })).status,
    409,
  );
  const form = await (await review(enrol)).text();
  const data = {
    ticket: form.match(/name="ticket" value="([^"]+)"/)[1],
    key: "correct",
  };
  assert.equal((await post("confirm", data)).status, 409);
  data.consent = "join";
  assert.equal(
    (await post("confirm", data, "https://other.example")).status,
    403,
  );
  assert.equal(writes, 0);
  assert.equal((await post("confirm", data)).status, 200);
  assert.equal((await post("confirm", data)).status, 409);
  assert.equal(writes, 1);
});
