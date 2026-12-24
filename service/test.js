process.env.ISSUER = "https://moodle-private-oauth-123456789012.asia-east1.run.app";
import { test } from "node:test";
import assert from "node:assert/strict";
import { app, moodle } from "./server.js";

test("retry transient course reads once without disclosing request data", async t => {
  const log = t.mock.method(console, "warn", () => {});
  let calls = 0;
  const api = moodle("https://example.org", "secret-token", async () => {
    if (++calls === 2) return Response.json({userid: 3});
    throw new Error("secret-token", {cause: {code: "UND_ERR_CONNECT_TIMEOUT"}});
  });
  assert.deepEqual(await api("core_webservice_get_site_info"), {userid: 3});
  await assert.rejects(api("core_enrol_get_users_courses"), /UND_ERR_CONNECT_TIMEOUT/);
  assert.equal(calls, 4);
  await assert.rejects(api("mod_assign_submit_for_grading"), /UND_ERR_CONNECT_TIMEOUT/);
  assert.equal(calls, 5);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(c => c.arguments)), /secret-token/);
});

test("never retry denied requests or echo Moodle error details", async t => {
  const log = t.mock.method(console, "warn", () => {});
  for (const [response, code] of [
    [new Response("private", {status: 403}), "HTTP_403"],
    [Response.json({errorcode: "invalidtoken", message: "private"}), "invalidtoken"],
    [Response.json({errorcode: "private"}), "MOODLE_REJECTED"],
  ]) {
    const request = t.mock.fn(async () => response);
    await assert.rejects(moodle("https://example.org", "private", request)("core_course_search_courses"), {message: code});
    assert.equal(request.mock.callCount(), 1);
  }
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(c => c.arguments)), /private/);
});

test("HTTP discovery and read-only course lookup", async (t) => {
  const calls = [];
  const mock = moodle(
    "https://example.org",
    "fake-token",
    async (url, config) => {
      assert.equal(config.method, "POST");
      assert.equal(config.redirect, "error");
      calls.push(config.body.get("wsfunction"));
      if (config.body.get("wsfunction") === "mod_assign_get_assignments")
        return Response.json({
          courses: [{ id: 5, assignments: [{ id: 8, name: "report" }] }],
        });
      return Response.json(
        calls.length === 1
          ? { userid: 4 }
          : [{ id: 5, fullname: "fake-token", shortname: "A" }],
      );
    },
  );
  const http = app(mock, "127.0.0.1").listen(0, "127.0.0.1");
  t.after(() => http.close());
  await new Promise((resolve) => http.once("listening", resolve));
  const url = "http://127.0.0.1:" + http.address().port + "/mcp";
  const post = (method, params, extra = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  assert.equal(
    (await post("tools/list", {}, { origin: "https://example.org" })).status,
    403,
  );
  const rpc = async (method, params) =>
    (await (await post(method, params)).json()).result;
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    clientInfo: { name: "check", version: "1" },
    capabilities: {},
  });
  assert.equal(init.serverInfo.name, "moodle-cloud");
  const { tools } = await rpc("tools/list", {});
  assert.equal(tools.length, 47);
  assert.deepEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name),
    ["upload_assignment_files", "submit_assignment"]);
  assert.deepEqual(tools.find(t => t.name === "upload_assignment_files")._meta["openai/fileParams"], ["files"]);
  const result = await rpc("tools/call", {
    name: "list_courses",
    arguments: {},
  });
  assert.equal(
    JSON.parse(result.content[0].text).courses[0].fullname,
    "[redacted]",
  );
  assert.deepEqual(calls, [
    "core_webservice_get_site_info",
    "core_enrol_get_users_courses",
  ]);
  const link = await rpc("tools/call", {
    name: "assignment_submission_link",
    arguments: { courseId: 5, assignmentId: 8 },
  });
  assert.equal(
    JSON.parse(link.content[0].text).url,
    "https://moodle-private-oauth-123456789012.asia-east1.run.app/submit?course=5&assignment=8",
  );
  assert.equal(calls.at(-1), "mod_assign_get_assignments");
  assert.throws(() => moodle("http://example.org", "fake-token"));
});

test("concurrent identities and enrollment checks", async () => {
  const { personal } = await import("./server.js");
  const account = (id, credential = id) =>
    personal(
      {
        get: (k) =>
          k === "x-moodle-subject" ? String(id) : String(credential).repeat(32),
      },
      async (url, { body }) => {
        const user = Number(body.get("wstoken")[0]);
        const op = body.get("wsfunction");
        if (op === "core_webservice_get_site_info")
          return Response.json({ userid: user });
        if (op === "core_enrol_get_users_courses")
          return Response.json([{ id: user + 100 }]);
        return Response.json({ user });
      },
    );
  const a = account(1),
    b = account(2);
  assert.equal(personal({ get: () => undefined }), null);
  assert.deepEqual(
    await Promise.all([
      a("grades", { courseid: 101 }),
      b("grades", { courseid: 102 }),
    ]),
    [{ user: 1 }, { user: 2 }],
  );
  await assert.rejects(a("grades", { courseid: 102 }), /Not enrolled/);
  await assert.rejects(
    a("mod_assign_get_assignments", {
      "courseids[0]": 101,
      "courseids[1]": 102,
    }),
    /Not enrolled/,
  );
  assert.deepEqual(
    await a("core_enrol_get_course_enrolment_methods", { courseid: 102 }),
    { user: 1 },
  );
  await assert.rejects(b("grades", { userid: 1 }), /Subject mismatch/);
  await assert.rejects(account(1, 2)("grades", {}), /Subject mismatch/);
});
