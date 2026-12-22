const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");

test("retry truncated PDF and write once to the chosen directory", async () => {
  const bytes = Buffer.alloc(21264858);
  bytes.write("%PDF-");
  let attempts = 0, writes = 0;
  const folder = {
    async getFileHandle(name, options) {
      if (!options) throw new DOMException("missing", "NotFoundError");
      return {
        getFile: async () => ({size:0}),
        createWritable: async () => ({
          write: async data => {assert.ok(bytes.equals(Buffer.from(data))); writes++;},
          close: async () => {}
        })
      };
    }
  };
  const list = {
    dataset: {files:JSON.stringify([{module:1,name:"教材.pdf",size:bytes.length}])},
    children:[{querySelector:()=>({})}], querySelectorAll:()=>[]
  };
  const batch = {}, status = {};
  const nodes = {"#files":list,"#batch":batch,"#status":status};
  vm.runInNewContext(fs.readFileSync(__dirname+"/save.js","utf8"), {
    document:{querySelector:key=>nodes[key], querySelectorAll:()=>[batch]},
    window:{showDirectoryPicker:async()=>folder},
    crypto, TextEncoder, TextDecoder, URLSearchParams, localStorage:{setItem(){}},
    setTimeout:fn=>fn(), fetch:async()=>new Response(++attempts===1?bytes.subarray(0,10):bytes)
  });
  await batch.onclick();
  assert.equal(attempts,2);
  assert.equal(writes,1);
  assert.match(status.textContent,/未完成 0/);
});
