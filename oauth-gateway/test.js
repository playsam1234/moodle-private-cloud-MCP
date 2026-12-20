const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, createHash } = require("node:crypto");
const gateway = require("./index");
const issuer = "https://gateway.example";
const owner = randomBytes(32).toString("hex");
const db = new Map();
let generation = 0;
const server = gateway(
  issuer,
  randomBytes(32).toString("base64url"),
  owner,
  {
    put: (k, v, expected) => {
      if (db.get(k)?.generation !== expected) throw Error("precondition");
      db.set(k, { ...v, generation: String(++generation) });
    },
    get: (k) => db.get(k),
    remove: (k) => db.delete(k),
  },
  (_, res) => res.json({ subject: res.locals.account.id, write: res.locals.account.write }),
  async (token) =>
    token === "a".repeat(32) ? 101 : token === "b".repeat(32) ? 202 : null,
  "101",
).listen(0, "127.0.0.1");
test.after(() => server.close());
test("OAuth with PKCE", async (t) => {
  const url = "http://127.0.0.1:" + server.address().port;
  const post = (path, data, headers = {}) =>
    fetch(url + path, {
      method: "POST",
      redirect: "manual",
      headers,
      body: new URLSearchParams(data),
    });
  const register = (uri, method) =>
    fetch(url + "/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [uri],
        token_endpoint_auth_method: method,
      }),
    });
  assert.equal((await fetch(url + "/mcp")).status, 401);
  assert.equal((await register("https://example.com", "none")).status, 400);
  const accounts = [];
  const json = (path, data) =>
    fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  assert.equal((await json("/pair", { token: "b".repeat(32),id:101 })).status, 403);
  assert.equal((await json("/pair", { token: "c".repeat(32) })).status, 403);
  for (const [uri, method] of [
    ["https://chatgpt.com/connector_platform_oauth_redirect", "none"],
    ["https://claude.ai/api/mcp/auth_callback", "client_secret_post"],
    ["https://claude.ai/api/mcp/auth_callback", "client_secret_basic"],
    ["https://chatgpt.com/connector_platform_oauth_redirect", "none"],
  ]) {
    const { client_id, client_secret } = await (
      await register(uri, method)
    ).json();
    const creds =
      method === "client_secret_post"
        ? { client_id, client_secret }
        : { client_id };
    const headers =
      method === "client_secret_basic"
        ? {
            authorization:
              "Basic " +
              Buffer.from(client_id + ":" + client_secret).toString("base64"),
          }
        : {};
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const path =
      "/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri: uri,
        response_type: "code",
        state: "test",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: issuer + "/mcp",
      });
    const who = "a";
    let unlink;
    async function authorize() {
      const page = await fetch(url + path);
      assert.equal(page.status, 200);
      const nonce = (await page.text()).match(
        /name="nonce" value="([^"]+)"/,
      )[1];
      assert.equal(page.headers.get("referrer-policy"), "same-origin");
      const other = await fetch(url + path);
      const second = other.headers.get("set-cookie").split(";")[0];
      const first = page.headers.get("set-cookie").split(";")[0];
      assert.notEqual(first.split("=")[0], second.split("=")[0]);
      const h = {
        cookie: second + "; " + first,
        origin: issuer,
      };
      assert.equal((await post(path, { nonce, key: "bad" }, h)).status, 403);
      const pair = await (
        await json("/pair", { token: who.repeat(32), id: 999 })
      ).json();
      assert.equal(pair.persistent, who === "a");
      unlink = pair.unlink;
      const input = { nonce, key: pair.pair };
      if (method === "client_secret_post") input.write = "yes";
      assert.equal(
        (await post(path, input, { ...h, cookie: second })).status,
        403,
      );
      assert.equal(
        (await post(path, input, { ...h, origin: "null" })).status,
        403,
      );
      const response = await post(path, input, h);
      assert.equal(response.status, 303);
      assert.equal((await post(path, input, h)).status, 403);
      const target = new URL(response.headers.get("location"));
      assert.equal(target.searchParams.get("iss"), issuer);
      return target.searchParams.get("code");
    }
    const data = {
      ...creds,
      redirect_uri: uri,
      grant_type: "authorization_code",
      code_verifier: verifier,
      code: await authorize(),
    };
    assert.equal(
      (
        await post(
          "/token",
          { ...data, code_verifier: "X".repeat(43) },
          headers,
        )
      ).status,
      400,
    );
    data.code = await authorize();
    const token = await post("/token", data, headers);
    assert.equal(token.status, 200);
    const t = await token.json();
    assert.equal((await post("/token", data, headers)).status, 400);
    assert.equal(
      (
        await fetch(url + "/mcp", {
          headers: { authorization: "Bearer " + t.access_token },
        })
      ).status,
      200,
    );
    const refresh = {
      ...creds,
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    };
    const renewed = await post("/token", refresh, headers);
    assert.equal(renewed.status, 200);
    const fresh = await renewed.json();
    accounts.push({
      access: fresh.access_token,
      refresh: fresh.refresh_token,
      unlink,
      creds,
      headers,
    });
    assert.equal((await post("/token", refresh, headers)).status, 400);
  }

  const query = ({ access }) =>
    fetch(url + "/mcp", {
      headers: {
        authorization: "Bearer " + access,
        "x-moodle-subject": "999",
        "x-moodle-credential": "x".repeat(32),
      },
    });
  const ids = await Promise.all(
    accounts.map(
      async (account) => (await (await query(account)).json()).subject,
    ),
  );
  assert.deepEqual(ids, [101, 101, 101, 101]);
  assert.equal((await (await query(accounts[0])).json()).write, false);
  assert.equal((await (await query(accounts[1])).json()).write, true);
  assert.ok(!JSON.stringify([...db.values()]).includes("a".repeat(32)));
  const [a, b] = accounts;
  assert.equal((await json("/unlink", { unlink: a.unlink })).status, 204);
  assert.equal((await query(a)).status, 401);
  assert.equal((await query(b)).status, 200);
  const saved = db.get(b.access);
  db.set(b.access, db.get(a.access));
  assert.equal((await query(b)).status, 401);
  db.set(b.access, saved);
  assert.equal(
    (
      await post(
        "/token",
        { ...a.creds, grant_type: "refresh_token", refresh_token: a.refresh },
        a.headers,
      )
    ).status,
    400,
  );
  assert.equal(
    (await post("/revoke", { ...a.creds, token: b.refresh }, a.headers)).status,
    200,
  );
  assert.equal((await query(b)).status, 200);
  assert.equal(
    (await post("/revoke", { ...b.creds, token: b.refresh }, b.headers)).status,
    200,
  );
  assert.equal((await query(b)).status, 401);
  assert.equal((await query(accounts[2])).status, 200);
  const renew = (x) =>
    post(
      "/token",
      { ...x.creds, grant_type: "refresh_token", refresh_token: x.refresh },
      x.headers,
    );
  const regular = accounts[2],
    long = accounts[3];
  const day = 86400000;
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 29 * day);
  const ok = await renew(regular);
  assert.equal(ok.status, 200);
  regular.refresh = (await ok.json()).refresh_token;
  Date.now.mock.mockImplementation(() => now + 31 * day);
  assert.equal((await renew(regular)).status, 200);
  Date.now.mock.mockImplementation(() => now + 730 * day);
  assert.equal((await query(long)).status, 401);
  const after = await renew(long);
  assert.equal(after.status, 200);
  assert.equal((await renew(long)).status, 400);
  const fresh = await after.json();
  assert.equal((await query({ access: fresh.access_token })).status, 200);
  assert.equal((await json("/unlink", { unlink: long.unlink })).status, 204);
  assert.equal(
    (await renew({ ...long, refresh: fresh.refresh_token })).status,
    400,
  );
  assert.equal((await query({ access: fresh.access_token })).status, 401);
});
