const { GoogleAuth } = require("google-auth-library");
const { createHash } = require("node:crypto");
const auth = new GoogleAuth({
  scopes: ["https://www.googleapis.com/auth/cloud-platform"],
});
const name = (key) =>
  (key.startsWith("keep:") ? "persistent-" : "") +
  createHash("sha256").update(key).digest("hex");

// A conditional delete must succeed before the OAuth library can issue new tokens.
function storage(bucket) {
  const path = "https://storage.googleapis.com/storage/v1/b/" + bucket + "/o";
  async function request(method, url, data) {
    const headers = await auth.getRequestHeaders(url);
    headers.set("Content-Type", "application/json");
    const response = await fetch(url, {
      headers,
      method,
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    });
    if ([404, 412].includes(response.status) && method !== "POST") return null;
    if (!response.ok) throw Error("storage " + response.status);
    if (method === "GET") {
      const row = await response.json();
      row.generation = response.headers.get("x-goog-generation");
      return row;
    }
    await response.body?.cancel();
    return true;
  }
  return {
    put: (key, data, generation = "0") =>
      request(
        "POST",
        path.replace("/storage/", "/upload/storage/") +
          "?uploadType=media&ifGenerationMatch=" +
          generation +
          "&name=" +
          name(key),
        data,
      ),
    get: (key) => request("GET", path + "/" + name(key) + "?alt=media"),
    remove: (key) =>
      request("DELETE", path + "/" + name(key) + "?ifGenerationNotMatch=0"),
  };
}
function backend(url) {
  const client = auth.getIdTokenClient(url);
  return async (req, res) => {
    const headers = new Headers(await (await client).getRequestHeaders());
    headers.set("x-moodle-credential", res.locals.account.token);
    headers.set("x-moodle-subject", String(res.locals.account.id));
    for (const k of [
      "accept",
      "content-type",
      "mcp-protocol-version",

      "mcp-method",
      "mcp-name",
    ]) {
      if (req.get(k)) headers.set(k, req.get(k));
    }
    const upstream = await fetch(url + "/mcp", {
      method: req.method,
      headers,
      redirect: "error",
      body: req.method === "POST" ? JSON.stringify(req.body) : undefined,
      signal: AbortSignal.timeout(110000),
    });
    res.status(upstream.status);
    for (const k of ["content-type", "mcp-protocol-version", "allow"]) {
      if (upstream.headers.has(k)) res.set(k, upstream.headers.get(k));
    }
    if (!upstream.body) return res.end();
    const { pipeline } = require("node:stream/promises");
    await pipeline(upstream.body, res);
  };
}
module.exports = { storage, backend };
