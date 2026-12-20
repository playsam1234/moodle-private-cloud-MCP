const {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} = require("node:crypto");
const site = "https://moodle2.ntust.edu.tw";
async function identify(token) {
  const r = await fetch(site + "/webservice/rest/server.php", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      wstoken: token,
      wsfunction: "core_webservice_get_site_info",
      moodlewsrestformat: "json",
    }),
  });
  if (!r.ok) throw Error("Moodle unavailable");
  const data = await r.json();
  if (
    data.exception ||
    !Number.isSafeInteger(data.userid) ||
    data.userid <= 0 ||
    data.username === "guest" ||
    data.siteurl?.replace(/\/$/, "") !== site
  )
    return null;
  return data.userid;
}

// Bind every ciphertext to its intended lookup key. A copied object cannot
// substitute a different user's grant, code or access/refresh token.
function sealed(db, secret) {
  const key = Buffer.from(secret, "base64url");
  if (key.length !== 32) throw Error("Invalid VAULT_KEY");
  const context = (id) =>
    createHash("sha256")
      .update("ntust-v2:" + id)
      .digest();
  return {
    async put(id, value, generation) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      c.setAAD(context(id));
      const body = Buffer.concat([
        c.update(JSON.stringify(value), "utf8"),
        c.final(),
      ]);
      await db.put(
        id,
        {
          v: 2,
          box: Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url"),
        },
        generation,
      );
    },
    async get(id) {
      const row = await db.get(id);
      if (row?.v !== 2) return null;
      try {
        const b = Buffer.from(row.box, "base64url");
        const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
        d.setAAD(context(id));
        d.setAuthTag(b.subarray(12, 28));
        const value = JSON.parse(
          Buffer.concat([d.update(b.subarray(28)), d.final()]).toString(),
        );
        if (id.startsWith("keep:") && value.until === null && row.generation)
          return { ...value, generation: row.generation };
        return Number.isSafeInteger(value.until) && value.until > Date.now()
          ? value
          : null;
      } catch {
        return null;
      }
    },
    remove: (id) => db.remove(id),
  };
}
module.exports = { sealed, identify };
