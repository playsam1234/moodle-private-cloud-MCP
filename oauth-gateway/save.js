"use strict";
const list = document.querySelector("#files");
const files = JSON.parse(list.dataset.files);
const statusLine = document.querySelector("#status");
const batch = document.querySelector("#batch");
const buttons = Array.from(document.querySelectorAll("button"));
const hash = async (bytes) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
async function download(i, folder) {
  const f = files[i],
    out = list.children[i].querySelector("small");
  try {
    const name = f.name
      .replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "_")
      .replace(/[. ]+$/, "");
    if (!name || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
      throw Error();
    const key = await hash(
      new TextEncoder().encode(JSON.stringify([list.dataset.course, f])),
    );
    const target = f.module + "-" + key.slice(0, 12) + "-" + name;
    if (folder) {
      let existing;
      try {
        existing = await folder.getFileHandle(target);
      } catch (e) {
        if (e.name !== "NotFoundError") throw e;
      }
      if (existing) {
        const digest = await hash(
          await (await existing.getFile()).arrayBuffer(),
        );
        if (f.modified && localStorage.getItem(key) === digest) {
          out.textContent = "已驗證，略過 SHA-256 " + digest;
          return true;
        }
        out.textContent = "檔案已存在且無法核對，請換資料夾或另存。";
        return false;
      }
    }
    out.textContent = "下載中…";
    let bytes;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch("/learning/file", {
          method: "POST",
          body: new URLSearchParams({
            ticket: list.dataset.ticket,
            index: String(i),
          }),
          redirect: "error",
        });
        if (!response.ok) throw Error();
        bytes = await response.arrayBuffer();
        if (f.size != null && bytes.byteLength !== Number(f.size)) throw Error();
        if (/\.pdf$/i.test(name) && new TextDecoder().decode(bytes.slice(0,5)) !== "%PDF-")
          throw Error("Invalid PDF");
        break;
      } catch (error) {
        if (attempt === 3) throw error;
        out.textContent = "重新下載 " + attempt + "/2";
        await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
      }
    }
    const digest = await hash(bytes);
    if (folder) {
      const handle = await folder.getFileHandle(target, { create: true });
      if ((await handle.getFile()).size !== 0) throw Error();
      const writer = await handle.createWritable();
      try {
        await writer.write(bytes);
        await writer.close();
      } catch (e) {
        await writer.abort().catch(() => {});
        throw e;
      }
      localStorage.setItem(key, digest);
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([bytes], { type: "application/octet-stream" }),
      );
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    out.textContent =
      (folder ? target + " 已儲存" : "已交給瀏覽器下載") +
      " ／ SHA-256 " +
      digest;
    return true;
  } catch {
    out.textContent =
      "無法完成下載。請確認配對期限、權限、檔案大小和磁碟空間。";
    return false;
  }
}
async function run(index) {
  buttons.forEach((b) => (b.disabled = true));
  try {
    if (index !== undefined) {
      await download(index);
      return;
    }
    if (!window.showDirectoryPicker) {
      statusLine.textContent =
        "此瀏覽器不支援資料夾存取，請逐一下載或改用桌面 Chrome、Edge。";
      return;
    }
    const folder = await window.showDirectoryPicker({ id: "moodle-course", mode: "readwrite" });
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      statusLine.textContent =
        "處理第 " + (i + 1) + " / " + files.length + " 份";
      if (await download(i, folder)) ok++;
    }
    statusLine.textContent =
      "已完成或略過 " + ok + " 份，未完成 " + (files.length - ok) + " 份。";
  } catch {
    statusLine.textContent = "未取得資料夾權限或已取消。";
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
batch.onclick = () => run();
list
  .querySelectorAll("button")
  .forEach((b) => (b.onclick = () => run(Number(b.dataset.index))));
