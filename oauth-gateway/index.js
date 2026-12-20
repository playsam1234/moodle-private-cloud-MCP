const express = require("express");
const helmet = require("helmet");
const OAuth = require("@node-oauth/oauth2-server");
const { randomBytes, createHmac, timingSafeEqual } = require("node:crypto");
const { storage, backend } = require("./storage");
const grants = ["authorization_code", "refresh_token"];
const scope = "moodle.read";
const writeScope = "moodle.submit";
const supported = [scope, writeScope];
const scopesFor = binding => binding.write ? supported : [scope];
const validScope = value => !value || (typeof value === "string" &&
  value.split(" ").every(item => supported.includes(item)));
const callbacks = [
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://claude.ai/api/mcp/auth_callback",
];
const random = () => randomBytes(32).toString("base64url");
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const { sealed, identify } = require("./accounts");
function gateway(
  issuer,
  vault,
  key,
  store,
  proxy,
  lookup = identify,
  ownerId = "",
) {
  if (!/^[1-9]\d{0,15}$/.test(ownerId)) throw Error("Set MOODLE_OWNER_ID");
  const encrypted = sealed(store, vault);
  const db = {...encrypted, async get(key) {
    const row = await encrypted.get(key);
    const subject = row?.id ?? row?.user?.id;
    if (subject !== undefined && String(subject) !== ownerId) return null;
    return row;
  }};
  if (vault === key || !key || key.length < 40) throw Error("Missing secrets");
  const permanent = (id) =>
    Number.isSafeInteger(id) && id > 0 && String(id) === ownerId;
  const resource = issuer + "/mcp";
  const mac = (s) => createHmac("sha256", key).update(s).digest("base64url");
  const sign = (type, data) => data + "." + mac(type + ":" + data);
  function check(type, value) {
    if (typeof value !== "string" || value.length > 2048) return false;
    const data = value.split(".")[0];
    return equal(sign(type, data), value) && data;
  }
  // Stateless registration avoids a public database write on every DCR request.
  function client(id) {
    const data = check("client", id);
    if (!data) return null;
    const [index, method] = data.split("_");
    return {
      id,
      method: methods[Number(method)],
      redirectUris: [callbacks[index]],
      grants,
    };
  }
  async function read(type, value, field) {
    const data = check(type, value);
    if (!data) return null;
    // A permanent refresh token identifies one grant. Only its current MAC
    // is accepted. An atomic generation match prevents double rotation.
    if (type === "refresh" && /^P_[\w-]{86}$/.test(data)) {
      const grant = data.slice(2, 45);
      const b = await db.get("keep:" + grant);
      if (
        !b ||
        !permanent(b.id) ||
        b.resource !== resource ||
        !equal(b.current, mac(value))
      )
        return null;
      return {
        user: { id: b.id, grant, rotation: b.generation },
        client: client(b.clientId),
        scope: scopesFor(b),
        handle: value,
      };
    }
    const record = await db.get(value);
    if (
      !record?.user?.grant ||
      record.resource !== resource ||
      record.until <= Date.now()
    )
      return null;
    const binding = permanent(record.user.id)
      ? (await db.get("keep:" + record.user.grant)) ||
        (await db.get(record.user.grant))
      : await db.get(record.user.grant);
    if (
      !binding ||
      binding.id !== record.user.id ||
      binding.clientId !== record.client.id
    )
      return null;
    return {
      ...record,
      ...(type === "access" ? { binding } : {}),
      [field]: new Date(record.until),
      handle: value,
      user: record.user,
    };
  }
  const server = new OAuth({
    requirePKCE: true,
    alwaysIssueNewRefreshToken: true,
    requireClientAuthentication: {
      authorization_code: false,
      refresh_token: false,
    },
    accessTokenLifetime: 3600,
    refreshTokenLifetime: 2592000,
    model: {
      getClient(id, secret) {
        const c = client(id);
        if (
          !c ||
          (c.method === "none" ? !!secret : !equal(secret, mac("secret:" + id)))
        )
          return null;
        return c;
      },
      getAuthorizationCode: (code) => read("code", code, "expiresAt"),
      revokeAuthorizationCode: (c) => db.remove(c.handle),
      getRefreshToken: (t) => read("refresh", t, "refreshTokenExpiresAt"),
      // Persistent rotation is committed in saveToken with a conditional write.
      revokeToken: (t) => (t.user.rotation ? true : db.remove(t.handle)),
      generateAccessToken: () => sign("access", random()),
      generateRefreshToken: (_, user) =>
        sign(
          "refresh",
          (permanent(user.id) ? "P_" + user.grant : "") + random(),
        ),
      async saveToken(t, c, user) {
        const { id, grant, rotation } = user;
        const keep = "keep:" + grant;
        const binding = await db.get(rotation ? keep : grant);
        if (!binding || binding.id !== id || binding.clientId !== c.id)
          throw Error("Inactive grant");
        const base = {
          client: c,
          resource,
          scope: scopesFor(binding),
          user: { id, grant },
        };
        if (permanent(id)) {
          if (rotation && binding.generation !== rotation)
            throw Error("Already rotated");
          if (!rotation && !(await db.remove(grant)))
            throw Error("Inactive grant");
          await db.put(
            keep,
            {
              id,
              token: binding.token,
              write: binding.write === true,
              resource,
              clientId: c.id,
              until: null,
              current: mac(t.refreshToken),
            },
            rotation,
          );
          delete t.refreshTokenExpiresAt;
        } else {
          await db.put(t.refreshToken, {
            ...base,
            until: Math.min(binding.until, +t.refreshTokenExpiresAt),
          });
        }
        await db.put(t.accessToken, {
          ...base,
          until: +t.accessTokenExpiresAt,
        });
        return { ...t, client: c, user };
      },
    },
  });
  const app = express();
  app.use(
    helmet({
      referrerPolicy: { policy: "same-origin" },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          formAction: ["'self'", "https://chatgpt.com", "https://claude.ai"],
          frameAncestors: ["'none'"],
        },
      },
    }),
  );
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  require("./submission").mount(app, issuer, db);
  require("./learning").mount(app, issuer, db);
  const metadata = issuer + "/.well-known/oauth-protected-resource/mcp";
  app.get(
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ],
    (_, res) =>
      res.json({
        resource,
        authorization_servers: [issuer],
        scopes_supported: supported,
        bearer_methods_supported: ["header"],
      }),
  );
  const methods = ["none", "client_secret_post", "client_secret_basic"];
  app.get("/.well-known/oauth-authorization-server", (_, res) =>
    res.json({
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      revocation_endpoint: issuer + "/revoke",
      revocation_endpoint_auth_methods_supported: methods,
      registration_endpoint: issuer + "/register",
      authorization_response_iss_parameter_supported: true,
      response_types_supported: ["code"],
      grant_types_supported: grants,
      scopes_supported: supported,
      token_endpoint_auth_methods_supported: methods,
      code_challenge_methods_supported: ["S256"],
    }),
  );
  const bad = (res) => res.status(400).json({ error: "invalid_request" });
  app.post("/register", express.json({ limit: "12kb" }), (req, res) => {
    const {
      redirect_uris: uris,
      token_endpoint_auth_method: method = "client_secret_basic",
    } = req.body || {};
    if (
      !Array.isArray(uris) ||
      uris.length !== 1 ||
      !callbacks.includes(uris[0])
    )
      return res.status(400).json({ error: "invalid_redirect_uri" });
    if (!methods.includes(method)) return bad(res);
    const id = sign(
      "client",
      callbacks.indexOf(uris[0]) +
        "_" +
        methods.indexOf(method) +
        "_" +
        random(),
    );
    res.status(201).json({
      client_id: id,
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      grant_types: grants,
      response_types: ["code"],
      scope: supported.join(" "),
      ...(method === "none"
        ? {}
        : {
            client_secret: mac("secret:" + id),
            client_secret_expires_at: 0,
          }),
    });
  });
  const form = express.urlencoded({
    extended: false,
    limit: "12kb",
    parameterLimit: 20,
  });
  function valid(q) {
    const c = client(q.client_id);
    return (
      c &&
      c.redirectUris[0] === q.redirect_uri &&
      q.response_type === "code" &&
      q.code_challenge_method === "S256" &&
      typeof q.code_challenge === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(q.code_challenge) &&
      validScope(q.scope) &&
      (q.resource === undefined || q.resource === resource) &&
      typeof q.state === "string" &&
      q.state.length > 0 &&
      q.state.length <= 1024
    );
  }
  app.post("/pair", express.json({ limit: "2kb" }), async (req, res) => {
    if (req.get("origin")) return res.sendStatus(403);
    const token = req.body?.token;
    if (typeof token !== "string" || !/^[a-zA-Z0-9]{32}$/.test(token))
      return bad(res);
    const id = await lookup(token);
    if (!permanent(id)) return res.sendStatus(403);
    const pair = random(),
      unlink = random();
    await db.put("pair:" + pair, {
      id,
      token,
      grant: mac("unlink:" + unlink),
      until: Date.now() + 300000,
    });
    res.json({ pair, unlink, expires_in: 300, persistent: permanent(id) });
  });
  async function unlink(grant) {
    if (await db.remove(grant)) return true;
    return db.remove("keep:" + grant);
  }
  app.post("/unlink", express.json({ limit: "2kb" }), async (req, res) => {
    const secret = req.body?.unlink;
    if (
      req.get("origin") ||
      typeof secret !== "string" ||
      !/^[\w-]{43}$/.test(secret)
    )
      return bad(res);
    const grant = mac("unlink:" + secret);
    if (!(await unlink(grant))) return res.sendStatus(404);
    res.sendStatus(204);
  });
  app.get("/authorize", (req, res) => {
    if (!valid(req.query)) return bad(res);
    const nonce = random();
    res.cookie(
      "__Host-consent-" + nonce,
      sign("form", nonce + "_" + Date.now() + "_" + mac(req.originalUrl)),
      {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: 600000,
        path: "/",
      },
    );
    const name = req.query.redirect_uri === callbacks[0] ? "ChatGPT" : "Claude";
    res.type("html")
      .send(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Moodle 授權</title><style>body{background:#f3f7fa;color:#163452;font:17px/1.7 system-ui;margin:8vh auto;max-width:28em;padding:1em}main{background:white;padding:2em;border-radius:18px}input,button{width:100%;box-sizing:border-box;padding:1em;border:1px solid #afbcc7;border-radius:8px;margin:.6em 0}button{background:#17598a;color:white;font-size:1em}small{color:#486280}</style>
      <main><small>臺科大 Moodle · 個人連線</small><h1>授權 ${name} 存取 Moodle</h1>
      <p>允許讀取你在臺科大的課程、作業、成績和討論內容。僅開放個人專案擁有者。授權持續有效，直到撤銷或校方憑證失效。</p>
      <p>僅在你剛從自己的 ${name} 帳戶發起連線時繼續。若收到他人傳來的連結，請關閉此頁。</p>
      <form method="post"><input type="hidden" name="nonce" value="${nonce}">
      <label>個人配對碼<input type="password" name="key" required autocomplete="off"></label>
      <small>在自己的電腦啟動新版 MoodleCloudMCP.exe，以台科大帳號登入後取得 5 分鐘有效的一次性配對碼。每個平台需重新配對。請勿輸入學校密碼或 Moodle Token。</small>
      ${!req.query.scope || req.query.scope.split(" ").includes(writeScope) ?
        '<label><input style="width:auto" type="checkbox" name="write" value="yes">允許 AI 上傳、正式繳交及覆蓋個人與團體作業。此權限持續至解除連線，可能影響全組成員。</label>' :
        '<p>此連線只要求讀取權限。</p>'}
      <button>同意並返回 ${name}</button></form></main></html>`);
  });
  app.post("/authorize", form, async (req, res) => {
    const q = req.query;
    const nonce = req.body?.nonce;
    if (typeof nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(nonce))
      return bad(res);
    const cookieName = "__Host-consent-" + nonce;
    const cookie = req.headers.cookie
      ?.split(/;\s*/)
      .find((x) => x.startsWith(cookieName + "="))
      ?.split("=")[1];
    const proof = check("form", cookie);
    const issued = Number(proof && proof.slice(44, 57));
    if (
      !valid(q) ||
      req.get("origin") !== issuer ||
      !issued ||
      Date.now() - issued > 600000 ||
      proof !== nonce + "_" + issued + "_" + mac(req.originalUrl)
    )
      return res
        .status(403)
        .send(
          "授權頁已失效或來源不符。請由原平台重新連線，並在 10 分鐘內完成。",
        );
    const pair = typeof req.body.key === "string" ? req.body.key.trim() : "";
    const pairing = /^[\w-]{43}$/.test(pair)
      ? await db.get("pair:" + pair)
      : null;
    if (!pairing || !(await db.remove("pair:" + pair)))
      return res
        .status(403)
        .send("配對碼無效、已使用或已過期。請重新取得個人配對碼。");
    const { id, grant, token } = pairing;
    const write = req.body.write === "yes" && (!q.scope || q.scope.split(" ").includes(writeScope));
    await db.put(grant, {
      id, write,
      token,
      clientId: q.client_id,
      until: Date.now() + 30 * 86400000,
    });
    res.clearCookie(cookieName, { secure: true, path: "/" });
    const code = sign("code", random());
    await db.put(code, {
      user: { id, grant },
      resource,
      until: Date.now() + 120000,
      client: client(q.client_id),
      redirectUri: q.redirect_uri,
      scope: scopesFor({ write }),
      codeChallenge: q.code_challenge,
      codeChallengeMethod: "S256",
    });
    const target = new URL(q.redirect_uri);
    target.search = new URLSearchParams({ code, state: q.state, iss: issuer });
    res.redirect(303, target.href);
  });
  app.post("/revoke", form, async (req, res) => {
    const b = req.body;
    if (!b || typeof b.token !== "string") return bad(res);
    let id = b.client_id,
      secret = b.client_secret;
    if (req.get("authorization")?.startsWith("Basic ")) {
      const pair = Buffer.from(
        req.get("authorization").slice(6),
        "base64",
      ).toString();
      [id, secret] = pair.split(":");
    }
    const c = client(id);
    if (!c || (c.method !== "none" && !equal(secret, mac("secret:" + id))))
      return res.status(401).json({ error: "invalid_client" });
    const entry =
      (await read("refresh", b.token, "expiresAt")) ||
      (await read("access", b.token, "expiresAt"));
    if (entry && entry.client.id === id) await unlink(entry.user.grant);
    res.status(200).end();
  });
  app.post("/token", form, async (req, res) => {
    const b = req.body;
    if (
      !b ||
      !grants.includes(b.grant_type) ||
      (b.resource !== undefined && b.resource !== resource) ||
      !validScope(b.scope) ||
      Object.values(b).some((v) => typeof v !== "string")
    )
      return bad(res);
    try {
      const out = new OAuth.Response();
      await server.token(
        new OAuth.Request({
          method: "POST",
          headers: req.headers,
          query: {},
          body: b,
        }),
        out,
      );
      res.json(out.body);
    } catch (e) {
      if (e.code >= 500) console.error("token backend error", e.name);
      res
        .status(e.code === 500 ? 500 : 400)
        .json({ error: e.code === 500 ? "server_error" : "invalid_grant" });
    }
  });
  app.all(
    "/mcp",
    async (req, res, next) => {
      if (req.get("origin") && req.get("origin") !== issuer)
        return res.sendStatus(403);
      const token = /^Bearer ([\w.-]+)$/i.exec(
        req.get("authorization") || "",
      )?.[1];
      const session = await read("access", token, "accessTokenExpiresAt");
      const binding = session?.binding;
      if (
        !binding ||
        binding.id !== session.user.id ||
        binding.clientId !== session.client.id
      ) {
        res.set(
          "WWW-Authenticate",
          'Bearer resource_metadata="' +
            metadata +
            '", scope="' +
            supported.join(" ") +
            '"' +
            (token ? ', error="invalid_token"' : ""),
        );
        return res.sendStatus(401);
      }
      res.locals.account = { ...binding, write: binding.write === true && session.scope?.includes(writeScope) };
      res.locals.grant = session.user.grant;
      next();
    },
    express.json({ limit: "16mb" }),
    require("./direct").direct(db),
    proxy,
  );
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy();
    if (err.status === 400 || err.status === 413) return bad(res);
    console.error("gateway failure", err.name);
    res.sendStatus(502);
  });
  return app;
}
module.exports = gateway;
if (require.main === module) {
  const { ISSUER, VAULT_KEY, SIGNING_KEY, BUCKET, UPSTREAM, PORT } =
    process.env;
  gateway(
    ISSUER,
    VAULT_KEY,
    SIGNING_KEY,
    storage(BUCKET),
    backend(UPSTREAM),
    identify,
    process.env.MOODLE_OWNER_ID,
  ).listen(Number(PORT || 8080));
}
