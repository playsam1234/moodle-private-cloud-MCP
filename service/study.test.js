process.env.ISSUER = "https://moodle-private-oauth-123456789012.asia-east1.run.app";
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerStudy } from "./study.js";
const now = Math.floor(Date.now() / 1000);
const assignment = {
  course: 2,
  name: "資料庫實作",
  intro: "提交報告 PDF。字數至少 1000。評分 30%。",
  allowsubmissionsfromdate: 0,
};
function fixture() {
  const tools = {},
    calls = [];
  const call = async (name, args) => {
    calls.push(name);
    switch (name) {
      case "core_webservice_get_site_info":
        return { userid: 4 };
      case "core_enrol_get_users_courses":
        return [{ id: 2, fullname: "DB" }];
      case "core_course_get_contents":
        return [
          {
            name: "教材",
            modules: [
              {
                id: 5,
                name: "資料庫教材",
                contents: [
                  {
                    type: "file",
                    filename: "notes.pdf",
                    fileurl:
                      "https://moodle2.ntust.edu.tw/webservice/pluginfile.php/1/notes.pdf?token=sample-redaction-value",
                    filesize: 42,
                  },
                ],
              },
            ],
          },
        ];
      case "core_course_search_courses":
        return { total: 1, courses: [{ id: 7, fullname: "other" }] };
      case "core_enrol_get_course_enrolment_methods":
        return [{ id: 8, courseid: 7, type: "self", status: true }];
      case "enrol_self_get_instance_info":
        return {
          id: 8,
          courseid: 7,
          type: "self",
          status: true,
          enrolpassword: true,
        };
      case "mod_assign_get_assignments":
        return {
          courses: [
            {
              id: 2,
              assignments: [-1000, -500, -100, 500, 1000, 2000].map((s, i) => ({
                ...assignment,
                id: 10 + i,
                duedate: now + s,
              })),
            },
          ],
        };
      case "mod_assign_get_submission_status": {
        const id = args.assignid;
        if (id === 15) throw Error("denied");
        return {
          lastattempt: {
            submission: {
              status: id === 11 ? "submitted" : "new",
              timemodified: now - 500,
            },
            extensionduedate: id === 12 ? now + 3000 : 0,
            graded: id === 11,
          },
          feedback: id === 11 ? { gradeddate: now - 40 } : undefined,
        };
      }
      case "mod_forum_get_forums_by_courses":
        return [
          { type: "news", id: 1 },
          { type: "general", id: 2 },
        ];
      case "mod_forum_get_forum_discussions":
        assert.equal(args.forumid, 1);
        return { discussions: [{ id: 9, name: "class" }] };
      case "core_course_get_updates_since":
        return { instances: [] };
      case "core_completion_get_activities_completion_status":
        return {
          statuses: [
            { tracking: 1, state: 1 },
            { tracking: 1, state: 0 },
          ],
        };
      case "gradereport_user_get_grade_items":
        return { usergrades: [] };
      case "gradereport_overview_get_course_grades":
        return { grades: [] };
      case "core_calendar_get_calendar_upcoming_view":
        return { events: [] };
      default:
        throw Error(name);
    }
  };
  call.file=async()=>Buffer.from("%PDF-test");
  registerStudy((name, desc, schema, fn) => {
    tools[name] = fn;
  }, call);
  return { tools, calls };
}
test("all 27 new tools, links do not expose tokens or enrol users", async () => {
  const { tools, calls } = fixture();
  assert.equal(Object.keys(tools).length, 27);
  for (const [name, fn] of Object.entries(tools)) {
    const r = await fn({
      courseId: 2,
      assignmentId: 10,
      moduleId: 5,
      instanceId: 8,
      query: "資料庫",
      question: "作業",
    });
    assert(r);
    assert(!JSON.stringify(r).includes("sample-redaction-value"));
  }
  assert(!calls.includes("enrol_self_enrol_user"));
  assert(
    (
      await tools.download_course_file({ courseId: 2, moduleId: 5, delivery:"web" })
    ).url.includes("notes.pdf"),
  );
  assert(
    (await tools.self_enrol_course({ courseId: 7 })).url.includes("instance=8"),
  );
  await assert.rejects(tools.get_assignments({ courseIds: [2, 7] }));
  assert.equal((await tools.get_course_announcements({})).items.length, 1);
  assert.equal((await tools.get_course_progress({})).items[0].percent, 50);
});
test("deadlines respect extensions, errors, submitted work, pages and plans", async () => {
  const { tools: t } = fixture();
  const r = await t.get_overdue_assignments({});
  assert.deepEqual(
    r.overdue.map((a) => a.id),
    [10],
  );
  assert.deepEqual(r.unavailableAssignmentIds, [15]);
  assert.deepEqual(
    (await t.get_upcoming_deadlines({})).deadlines.map((a) => a.id),
    [13, 14, 12],
  );
  assert.equal((await t.get_actionable_tasks({ limit: 2 })).nextOffset, 2);
  assert.equal((await t.weekly_review({})).submittedCount, 1);
  assert.equal(
    (await t.ask_moodle({ question: "所有逾期作業" })).source,
    "get_overdue_assignments",
  );
  const plan = await t.create_implementation_plan({ assignmentId: 10 });
  assert.equal(plan.materials[0].moduleId, 5);
  assert.equal(plan.requirements.evaluation.length, 1);
  assert(plan.plan.risks.length);
  assert.equal(plan.plan.criticalPath.length, plan.plan.steps.length);
});
import {exportMaterial,fetchFile,readMaterial,saveMaterials} from "./files.js";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
test("authenticated file transfer, local save and origin checks",async()=>{
  const args={courseId:2,moduleId:5};
  const site="https://moodle2.ntust.edu.tw";
  const f={type:"file",filename:"test.txt",fileurl:site+"/webservice/pluginfile.php/5/test.txt"};
  const call=async n=>({core_webservice_get_site_info:{userid:1},core_enrol_get_users_courses:[{id:2}],
    core_course_get_contents:[{modules:[{id:5,contents:[f]}]}]})[n];
  const data="a".repeat(50000);
  let downloads=0;
  call.file=x=>fetchFile(site,"dummy",async(u,o)=>{
    assert.equal(o.redirect,"error");
    assert.equal(u.searchParams.get("token"),"dummy");
    downloads++;
    return new Response(data);
  },x);
  const full=await exportMaterial(call,args);
  assert.equal(downloads,1);
  assert.equal(Buffer.from(full.base64,"base64").toString(),data);
  assert.equal(full.size,50000);
  assert.equal((await readMaterial(call,args)).text.length,20000);
  await assert.rejects(readMaterial(call,{...args,courseId:8}));
  await assert.rejects(call.file({...f,fileurl:"https://example.org/webservice/pluginfile.php/x"}));
  const dir=await mkdtemp(join(tmpdir(),"moodle-test-"));
  try {
    assert.equal((await saveMaterials(call,args,dir))[0].status,"saved");
    assert.equal(await readFile(join(dir,"2","test.txt"),"utf8"),data);
    assert.equal((await saveMaterials(call,args,dir))[0].status,"exists");
  } finally {await rm(dir,{recursive:true});}
});

test("cloud defaults to folder picker and preserves explicit direct mode",async()=>{
  const {tools}=fixture();
  assert.ok((await tools.download_course_file({courseId:2,moduleId:5})).url);
  const picked=await tools.download_course_files({courseId:2,moduleIds:[5]});
  assert.equal(new URL(picked.url).searchParams.get("modules"),"5");
  await assert.rejects(tools.download_course_files({courseId:2,moduleIds:[5,999]}));
  const single=await tools.download_course_file({courseId:2,moduleId:5,delivery:"direct"});
  assert.equal(Buffer.from(single.base64,"base64").toString(),"%PDF-test");
  assert.equal(single.url,undefined);
  const batch=await tools.download_course_files({courseId:2,delivery:"direct"});
  assert.deepEqual(batch.files,[single]);
  assert.equal(batch.nextOffset,null);
  assert.deepEqual(batch.errors,[]);
  assert.ok((await tools.download_course_files({courseId:2,delivery:"web"})).url);
  await assert.rejects(tools.download_course_files({courseId:7}));
});
