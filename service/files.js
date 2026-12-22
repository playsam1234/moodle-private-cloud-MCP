import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";

export async function materials(call,{courseId,moduleId,filename,filepath}) {
  const {userid}=await call("core_webservice_get_site_info");
  const courses=await call("core_enrol_get_users_courses",{userid});
  if (!courses.some(c=>c.id===courseId)) throw Error("Not enrolled");
  const sections=await call("core_course_get_contents",{courseid:courseId});
  const files=sections.filter(s=>s.uservisible!==false).flatMap(s=>s.modules||[])
    .filter(m=>m.uservisible!==false && (!moduleId || m.id===moduleId))
    .flatMap(m=>(m.contents||[]).filter(f=>f.type==="file" && f.fileurl &&
      (!filename || filename===f.filename) && (!filepath || filepath===(f.filepath||"/"))));
  if (!files.length || (moduleId && files.length!==1)) throw Error("Check file selection");
  return files;
}

export async function fetchFile(site,token,request,f) {
  const u=new URL(f.fileurl);
  const limit=32*1024*1024;
  if(u.origin!==new URL(site).origin || u.protocol!=="https:" || u.username || u.password ||
    !u.pathname.startsWith("/webservice/pluginfile.php/") || /%2f|%5c|%2e/i.test(u.pathname) ||
    f.filesize>limit) throw Error("Invalid file");
  u.search=""; u.hash=""; u.searchParams.set("token",token);
  const res=await request(u,{redirect:"error",signal:AbortSignal.timeout(45000)});
  if(!res.ok || /html|json/i.test(res.headers.get("content-type"))) throw Error("Invalid response");
  let size=0;
  const chunks=[];
  for await(const chunk of res.body){
    size+=chunk.length;
    if(size>limit) throw Error("Too large");
    chunks.push(chunk);
  }
  const bytes=Buffer.concat(chunks);
  if(!size || (f.filesize && size!==Number(f.filesize)) ||
     (/\.pdf$/i.test(f.filename) && !bytes.subarray(0,5).equals(Buffer.from("%PDF-"))))
    throw Error("Invalid content");
  return bytes;
}

export async function readMaterial(call,args) {
  const [f]=await materials(call,args);
  if(!/\.(pdf|txt|md|csv)$/i.test(f.filename)) throw Error("Unsupported format");
  const bytes=await call.file(f);
  const page=args.page||1;
  let body=bytes.toString("utf8");
  if(/\.pdf$/i.test(f.filename)) body=await new Promise((resolve,reject)=>{
    const child=execFile("pdftotext",["-f",String(page),"-l",String(page+4),"-enc","UTF-8","-","-"],
      {timeout:15000,maxBuffer:2097152},(err,out)=>err?reject(err):resolve(out));
    child.stdin.on("error",()=>{});
    child.stdin.end(bytes);
  });
  const offset=args.offset||0;
  return {filename:f.filename,page,text:body.slice(offset,offset+20000),
    nextOffset:body.length>offset+20000?offset+20000:null};
}

export async function saveMaterials(call,args,root) {
  const files=await materials(call,args);
  const dir=join(root,String(args.courseId));
  await mkdir(dir,{recursive:true});
  const results=[];
  for(const f of files){
    const name=f.filename;
    if(!/^[^<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]+\.(pdf|txt|md|csv|pptx|docx|xlsx|zip)$/i.test(name) ||
       /^(con|prn|aux|nul|com\d|lpt\d)[ .]/i.test(name)) {results.push({name,status:"skipped"});continue;}
    try {
      const data=await call.file(f);
      await writeFile(join(dir,name),data,{flag:"wx"});
      results.push({name,status:"saved",bytes:data.length});
    } catch(e) {results.push({name,status:e.code==="EEXIST"?"exists":"failed"});}
  }
  return results;
}

export async function exportMaterial(call,args) {
  const [file]=await materials(call,args);
  return encodeMaterial(call,args.courseId,file);
}

async function encodeMaterial(call,courseId,file) {
  const data=await call.file(file);
  return {courseId,filename:file.filename,size:data.length,
    sha256:createHash("sha256").update(data).digest("hex"),base64:data.toString("base64")};
}

// Limit a response by whole files. Never split or silently omit a file.
export async function exportBatch(call,{courseId,offset=0}) {
  const all=await materials(call,{courseId});
  const files=[], errors=[];
  let bytes=0, i=offset;
  for(;i<all.length && i-offset<20;i++){
    const f=all[i];
    const size=Number(f.filesize);
    if (files.length && (!size || bytes+size>8*1024*1024)) break;
    try {
      const item=await encodeMaterial(call,courseId,f);
      files.push(item);
      bytes+=item.size;
    } catch {
      errors.push({filename:f.filename,reason:"Download failed or exceeds 32 MiB"});
    }
    if(!size || bytes>=8*1024*1024){i++;break;}
  }
  return {courseId,files,errors,total:all.length,nextOffset:i<all.length?i:null};
}
