import {exportMaterial,exportBatch} from "./files.js";
import { z } from "zod";
export function personalGateway() {
  const host=process.env.ISSUER;
  if(!/^https:\/\/moodle-private-oauth-[1-9]\d{5,19}\.asia-east1\.run\.app$/.test(host)) throw Error("Set ISSUER to the personal Cloud Run origin");
  return host;
}
const id = z.number().int().positive(),
  query = z.string().trim().min(1).max(180);
const course = { courseId: id },
  optional = { courseId: id.optional() },
  assignment = { assignmentId: id };
const scope = { courseIds: z.array(id).max(80).min(1).optional() };
const day = 86400;
const plain = (v = "") =>
  String(v ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
function keywords(s) {
  const words =
    plain(s)
      .toLowerCase()
      .match(/[a-z0-9]{2,}|[\p{Script=Han}]+/gu) || [];
  return [
    ...new Set(
      words.flatMap((w) =>
        /[\p{Script=Han}]/u.test(w) && w.length > 2
          ? Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2))
          : [w],
      ),
    ),
  ]
    .filter(
      (w) =>
        !["the", "and", "for", "this", "with", "作業", "繳交", "請於"].includes(
          w,
        ),
    )
    .slice(0, 100);
}
async function pool(items, fn) {
  const results = [],
    errors = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const n = i++;
      try {
        results[n] = await fn(items[n]);
      } catch {
        errors.push(items[n].id);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, 4) }, worker));
  return { results: results.filter(Boolean), errors };
}
const localDay = (t) => Math.floor((t + 28800) / day) * day - 28800;
const monday = (t) =>
  localDay(t) - ((new Date((t + 28800) * 1000).getUTCDay() + 6) % 7) * day;
const iso = (t) => new Date((t + 28800) * 1000).toISOString().slice(0, 10);
function modules(sections) {
  return sections.flatMap((s) =>
    (s.modules || [])
      .filter((m) => m.uservisible !== false)
      .map((m) => ({
        moduleId: m.id,
        section: plain(s.name),
        name: plain(m.name),
        type: m.modname,
        description: plain(m.description).slice(0, 800),
        files: (m.contents || [])
          .filter((f) => f.type === "file" && f.fileurl)
          .map((f) => ({
            filename: f.filename,
            filepath: f.filepath || "/",
            size: f.filesize,
            modified: f.timemodified,
          })),
      })),
  );
}
function requirements(a) {
  const lines = plain(
    (a.intro || "").replace(/<\/?(?:p|li|br|div)\b[^>]*>/gi, "。"),
  )
    .split(/[。；;!?！？]|(?<=\.)\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const filter = (re) => lines.filter((x) => re.test(x)).slice(0, 15);
  return {
    source: lines.join("\n").slice(0, 4500),
    deliverables: filter(
      /提交|繳交|上傳|報告|檔案|交付|submit|upload|deliver|report/i,
    ),
    constraints: filter(
      /限制|不得|至少|最多|必須|字數|格式|頁|must|limit|maximum|minimum|pdf|zip/i,
    ),
    evaluation: filter(/配分|評分|比重|成績|%|rubric|grade|criteria|points/i),
    settings: (a.configs || [])
      .filter((c) => c.subtype === "assignsubmission" && c.plugin === "file")
      .map(({ name, value }) => ({ name, value })),
    attachments: (a.introattachments || a.introfiles || []).map(
      (f) => f.filename,
    ),
    note: "依說明文字擷取，未解讀附件；空白欄位需向教師確認。",
  };
}
function plan(a, r, now) {
  const outputs = r.deliverables.slice(0, 6);
  const work = outputs.length ? outputs : ["完成「" + a.name + "」主要內容"];
  const tasks = [
    ["核對題目、附件與格式", 25],
    ...work.map((x) => [x, 90]),
    ["依評分規準檢查與修正", 40],
    ["確認檔案並由本人繳交", 15],
  ];
  const minutes = tasks.reduce((sum, t) => sum + t[1], 0);
  const target = a.due || now + 7 * day;
  const span = Math.max(minutes * 60, target - now - 1800);
  let used = 0;
  return {
    estimateMinutes: minutes,
    estimateOnly: true,
    criticalPath: tasks.map((_, i) => i + 1),
    risks: [
      ...(!a.due ? ["未設定期限，以七天安排"] : []),
      ...(target - now < minutes * 60 + 1800
        ? ["時間不足或已逾期，請先確認能否補交"]
        : []),
      ...(!r.deliverables.length ? ["交付項目須核對原題"] : []),
    ],
    steps: tasks.map(([task, estimateMinutes], i) => {
      used += estimateMinutes;
      return {
        id: i + 1,
        task,
        estimateMinutes,
        dependsOn: i ? [i] : [],
        milestone: now + Math.floor((span * used) / minutes),
      };
    }),
  };
}
const basic = (a) => ({
  id: a.id,
  name: a.name,
  courseId: a.courseId,
  courseName: a.courseName,
  due: a.due,
});
function context(call) {
  const now = Math.floor(Date.now() / 1000);
  let who, courses;
  const user = () =>
    (who ??= call("core_webservice_get_site_info").then((s) => s.userid));
  const enrolled = async () =>
    (courses ??= call("core_enrol_get_users_courses", {
      userid: await user(),
    }));
  async function select(ids) {
    const all = await enrolled();
    if (ids?.some((id) => !all.some((c) => c.id === id)))
      throw Error("Outside enrollment");
    return all.filter((c) => !ids || ids.includes(c.id));
  }
  async function contents(courseId) {
    await select([courseId]);
    return modules(
      await call("core_course_get_contents", { courseid: courseId }),
    );
  }
  async function fileList({ courseId }) {
    return (await contents(courseId)).flatMap((m) =>
      m.files.map((f) => ({
        moduleId: m.moduleId,
        module: m.name,
        section: m.section,
        ...f,
      })),
    );
  }
  async function fileLink(args) {
    const { courseId, moduleId, filename, filepath } = args;
    const list = (await fileList(args)).filter(
      (f) =>
        (!args.moduleIds || args.moduleIds.includes(f.moduleId)) &&
        (!moduleId || moduleId === f.moduleId) &&
        (!filename || filename === f.filename) &&
        (!filepath || filepath === f.filepath),
    );
    if (!list.length || (moduleId && list.length !== 1))
      return { matches: list, message: "請先核對模組、檔名和路徑。" };
    const p = new URLSearchParams({ course: courseId, action: "files" });
    if (args.moduleIds) {
      if (args.moduleIds.some(id => !list.some(f => f.moduleId === id)))
        throw Error("Check module selection");
      p.set("module", "selected"); // Older gateways must reject, not download the entire course.
      p.set("modules", [...new Set(args.moduleIds)].join(","));
    }
    if (moduleId) {
      const f = list[0];
      p.set("module", moduleId);
      p.set("name", f.filename);
      p.set("path", f.filepath);
    }
    return {
      count: list.length,
      url: personalGateway() + "/learning" + "?" + p,
      instructions:
        "本人在網頁驗證後下載，批次請使用桌面 Chrome 或 Edge 選擇資料夾。不要在聊天輸入配對碼。",
    };
  }
  async function methods({ courseId }) {
    return (
      await call("core_enrol_get_course_enrolment_methods", {
        courseid: courseId,
      })
    ).map(({ id, courseid, type, name, status }) => ({
      id,
      courseId: courseid,
      type,
      name,
      status,
    }));
  }
  async function instance({ instanceId }) {
    const { id, courseid, type, name, status, enrolpassword } = await call(
      "enrol_self_get_instance_info",
      { instanceid: instanceId },
    );
    return {
      id,
      courseId: courseid,
      type,
      name,
      status,
      requiresKey: [true, 1, "1"].includes(enrolpassword),
    };
  }
  async function join(args) {
    const choices = (await methods(args)).filter(
      (m) =>
        m.type === "self" && (!args.instanceId || args.instanceId === m.id),
    );
    if (choices.length !== 1)
      return { choices, message: "請選擇可用的自行加選方式。" };
    return {
      url:
        personalGateway() + "/learning" +
        "?" +
        new URLSearchParams({
          action: "enrol",
          course: args.courseId,
          instance: choices[0].id,
        }),
      message:
        "尚未加入。請在網頁確認課程與帳號，勿在聊天輸入配對碼或選課密鑰。",
    };
  }
  async function across(ids, fn) {
    const a = await pool(await select(ids), fn);
    return { items: a.results.flat(), unavailableCourseIds: a.errors };
  }
  async function materials({ query, courseId }) {
    const q = query.toLowerCase();
    return across(courseId ? [courseId] : null, async (c) =>
      (await contents(c.id))
        .filter((m) =>
          [m.section, m.name, m.description, ...m.files.map((f) => f.filename)]
            .join(" ")
            .toLowerCase()
            .includes(q),
        )
        .map((m) => ({ courseId: c.id, ...m })),
    );
  }
  async function announcements({ courseId }) {
    const a = await across(courseId ? [courseId] : null, async (c) => {
      const news = (
        await call("mod_forum_get_forums_by_courses", { "courseids[0]": c.id })
      ).filter((f) => f.type === "news");
      const out = [];
      for (const f of news) {
        const d = await call("mod_forum_get_forum_discussions", {
          forumid: f.id,
          page: 0,
          perpage: 20,
        });
        out.push(
          ...d.discussions.map((x) => ({
            courseId: c.id,
            forumId: f.id,
            id: x.discussion || x.id,
            title: plain(x.name || x.subject),
            message: plain(x.message).slice(0, 900),
            time: x.timemodified || x.created,
          })),
        );
      }
      return out;
    });
    a.items.sort((x, y) => y.time - x.time);
    return a;
  }
  async function recent({ since = now - 7 * day, courseId }) {
    return across(courseId ? [courseId] : null, async (c) => ({
      courseId: c.id,
      since,
      ...(await call("core_course_get_updates_since", {
        courseid: c.id,
        since,
      })),
    }));
  }
  async function progress({ courseId, courseIds }) {
    return across(courseId ? [courseId] : courseIds, async (c) => {
      const activities = await call(
        "core_completion_get_activities_completion_status",
        { courseid: c.id, userid: await user() },
      );
      const tracked = activities.statuses.filter(
        (x) => Number(x.tracking) !== 0,
      );
      const completed = tracked.filter((x) =>
        [1, 2, 3].includes(x.state),
      ).length;
      return {
        courseId: c.id,
        name: c.fullname,
        completed,
        tracked: tracked.length,
        percent: tracked.length
          ? Math.round((100 * completed) / tracked.length)
          : (c.progress ?? null),
      };
    });
  }
  async function grades({ courseId }) {
    if (courseId) {
      await select([courseId]);
      return call("gradereport_user_get_grade_items", {
        courseid: courseId,
        userid: await user(),
      });
    }
    return call("gradereport_overview_get_course_grades", {
      userid: await user(),
    });
  }

  async function assignments({ courseIds }) {
    const allowed = await select(courseIds);
    if (!allowed.length) return [];
    const raw = await call(
      "mod_assign_get_assignments",
      Object.fromEntries(
        (courseIds || []).map((id, i) => ["courseids[" + i + "]", id]),
      ),
    );
    if (raw.warnings?.length) throw Error("Partial result");
    return raw.courses
      .filter((c) => allowed.some((x) => x.id === c.id))
      .flatMap((c) =>
        c.assignments.map((a) => ({
          ...a,
          courseId: c.id,
          courseName: c.fullname || allowed.find((x) => x.id === c.id).fullname,
          due: a.duedate || null,
        })),
      );
  }

  async function state(a) {
    const s = await call("mod_assign_get_submission_status", {
      assignid: a.id,
    });
    const l = s.lastattempt;
    if (!l) throw Error("No attempt");
    const sub = a.teamsubmission ? l.teamsubmission : l.submission;
    const status =
      sub?.status ||
      (!a.teamsubmission && !sub && l.submissionsenabled === true
        ? "new"
        : "unknown");
    const done = status === "submitted" || !!l.graded;
    const due = l.extensionduedate || a.due;
    return {
      ...basic(a),
      due,
      status,
      done,
      submittedAt: status === "submitted" ? sub.timemodified : null,
      graded: !!l.graded,
      gradedAt:
        s.feedback?.grade?.timemodified || s.feedback?.gradeddate || null,
      grade: s.feedback?.gradefordisplay
        ? plain(s.feedback.gradefordisplay)
        : null,
      canEdit: l.canedit,
      overdue: !done && status !== "unknown" && !!due && due < now,
      needsAction:
        !done &&
        ["new", "draft", "reopened"].includes(status) &&
        !a.nosubmissions &&
        !l.locked &&
        l.submissionsenabled !== false &&
        (l.canedit !== false || l.cansubmit === true) &&
        (a.allowsubmissionsfromdate || 0) <= now,
    };
  }
  async function analysis({ assignmentId }, mode) {
    const a = (await assignments({})).find((x) => x.id === assignmentId);
    if (!a) throw Error("Assignment");
    const r = requirements(a),
      result = { ...basic(a), requirements: r };
    if (mode === "extract_assignment_requirements") return result;
    const status = await state(a).catch(() => ({
      status: "unknown",
      due: a.due,
      unavailable: true,
    }));
    result.status = status;
    result.due = status.due;
    if (mode !== "decompose_task") {
      const keys = keywords(a.name + " " + r.source);
      try {
        result.materials = (await contents(a.courseId))
          .filter((m) => m.moduleId !== a.cmid)
          .map((m) => {
            const title = [m.name, m.section, ...m.files.map((f) => f.filename)]
              .join(" ")
              .toLowerCase();
            const score = keys.reduce(
              (n, w) =>
                n +
                (title.includes(w)
                  ? 3
                  : m.description.toLowerCase().includes(w)
                    ? 1
                    : 0),
              0,
            );
            return { ...m, score };
          })
          .filter((m) => m.score)
          .sort((a, b) => b.score - a.score)
          .slice(0, 10);
      } catch {
        result.materials = null;
      }
    }
    if (mode === "analyze_assignment")
      result.progress = await progress({ courseId: a.courseId });
    if (mode === "decompose_task" || mode === "create_implementation_plan")
      result.plan = plan(result, r, now);
    return result;
  }
  async function overview(args, mode) {
    const { courseIds, courseId, offset = 0, limit = 40 } = args;
    const selected = courseId ? [courseId] : courseIds;
    const source = (await assignments({ courseIds: selected })).filter(
      (a) => !a.nosubmissions,
    );
    // Check nearby deadlines first on large accounts. Each returned page is sorted again after extensions.
    const distance = (a) => (a.due ? Math.abs(a.due - now) : Infinity);
    source.sort((a, b) => distance(a) - distance(b) || a.id - b.id);
    const { results, errors } = await pool(
      source.slice(offset, offset + limit),
      state,
    );
    const rows = results.sort(
      (a, b) => (a.due || Infinity) - (b.due || Infinity),
    );
    const nextOffset = offset + limit < source.length ? offset + limit : null;
    const meta = {
      asOf: now,
      timezone: "Asia/Taipei",
      nextOffset,
      unavailableAssignmentIds: errors,
      unknownStatus: rows
        .filter((a) => a.status === "unknown")
        .map((a) => a.id),
      partial: !!offset || !!nextOffset || !!errors.length,
      totalAssignments: source.length,
    };
    const overdue = rows.filter((a) => a.overdue);
    const deadlines = rows.filter((a) => !a.done && a.due && a.due >= now);
    const tasks = rows
      .filter((a) => a.needsAction)
      .map((a) => ({
        ...a,
        priority: a.overdue
          ? "逾期"
          : !a.due
            ? "無期限"
            : a.due - now <= day
              ? "今天內"
              : a.due - now <= 7 * day
                ? "七天內"
                : "稍後",
      }));
    if (mode === "get_actionable_tasks") return { ...meta, tasks };
    if (mode === "get_overdue_assignments") return { ...meta, overdue };
    if (mode === "get_upcoming_deadlines") return { ...meta, deadlines };
    if (mode === "get_study_load") {
      const weeks = {};
      for (const a of deadlines) {
        const k = iso(monday(a.due));
        (weeks[k] ??= []).push(a);
      }
      return {
        ...meta,
        weeks: Object.entries(weeks).map(([week, items]) => ({
          week,
          count: items.length,
          heavy: items.length >= 3,
          items,
        })),
        undated: rows.filter((a) => !a.done && !a.due),
      };
    }
    const safe = async (fn) => {
      try {
        return await fn();
      } catch {
        return null;
      }
    };
    if (mode === "daily_briefing") {
      const start = localDay(now);
      return {
        ...meta,
        overdueCount: overdue.length,
        today: rows.filter(
          (a) => !a.done && a.due >= start && a.due < start + day,
        ),
        recentGrades: rows.filter((a) => a.gradedAt >= now - 7 * day),
        events: await safe(() =>
          call("core_calendar_get_calendar_upcoming_view"),
        ),
        tasks,
      };
    }
    if (mode === "weekly_review") {
      const start = now - 7 * day;
      const submitted = rows.filter((a) => a.submittedAt >= start),
        graded = rows.filter((a) => a.gradedAt >= start);
      return {
        ...meta,
        start,
        submittedCount: submitted.length,
        gradedCount: graded.length,
        submitted,
        graded,
        overdueCount: overdue.length,
        deadlines: deadlines.filter((a) => a.due < now + 7 * day),
        progress: await safe(() => progress({ courseId, courseIds })),
      };
    }
    const g = await safe(() => grades({ courseId }));
    if (courseIds && Array.isArray(g?.grades))
      g.grades = g.grades.filter((x) => courseIds.includes(x.courseid));
    if (mode === "get_course_health")
      return {
        ...meta,
        courseId,
        grades: g,
        progress: await safe(() => progress({ courseId, courseIds })),
        unsubmitted: rows.filter((a) => !a.done && a.status !== "unknown")
          .length,
        overdueCount: overdue.length,
        deadlines,
      };
    return {
      ...meta,
      courses: (await select(selected)).map(({ id, fullname }) => ({
        id,
        fullname,
      })),
      grades: g,
      deadlines,
      overdue,
    };
  }
  async function ask({ question, ...args }) {
    const routes = [
      [/最近更新|近期活動|recent activity/i, "get_recent_activity", recent],
      [/公告|announcement/i, "get_course_announcements", announcements],
      [/進度|progress/i, "get_course_progress", progress],
      [/成績|分數|grade/i, "get_grades", grades],
      [/逾期|過期|overdue/i, "get_overdue_assignments"],
      [/週報|weekly/i, "weekly_review"],
      [/今天|今日|today/i, "daily_briefing"],
      [/負荷|工作量|workload/i, "get_study_load"],
      [/截止|期限|deadline/i, "get_upcoming_deadlines"],
      [/作業|待辦|task|assignment/i, "get_actionable_tasks"],
      [
        /行事曆|event/i,
        "upcoming",
        () => call("core_calendar_get_calendar_upcoming_view"),
      ],
      [
        /課程|course/i,
        "list_courses",
        async () =>
          (await enrolled()).map(({ id, fullname }) => ({ id, fullname })),
      ],
    ];
    const [, source, fn] = routes.find(([r]) => r.test(question)) || [
      null,
      "semester_dashboard",
    ];
    return { source, data: await (fn ? fn(args) : overview(args, source)) };
  }
  return {
    materials,
    announcements,
    recent,
    fileList,
    fileLink,
    methods,
    instance,
    join,
    assignments,
    grades,
    progress,
    analysis,
    overview,
    ask,
  };
}
export function registerStudy(tool, call) {
  const page = {
    offset: z.number().int().nonnegative().optional(),
    limit: id.max(80).optional(),
  };
  const add = (name, desc, schema, fn) =>
    tool(name, desc, schema, (args) => fn(context(call), args));
  add(
    "search_course_materials",
    "搜尋已選課程的單元、教材名稱、描述及檔名",
    { ...optional, query },
    (c, a) => c.materials(a),
  );
  add(
    "get_course_announcements",
    "依時間列出公告，每個新聞討論區最近 20 筆",
    optional,
    (c, a) => c.announcements(a),
  );
  add(
    "get_recent_activity",
    "課程更新，since 為 Unix 秒，預設近七天",
    { ...optional, since: id.optional() },
    (c, a) => c.recent(a),
  );
  add(
    "list_course_files",
    "列出課程教材檔案、模組、路徑與大小",
    course,
    (c, a) => c.fileList(a),
  );
  const delivery = z.enum(["direct","web"]).optional();
  add(
    "download_course_file",
    "雲端預設回傳下載頁。請本人在電腦選擇目的資料夾。delivery=direct 僅限可接收完整 Base64 的客戶端，勿顯示內容。",
    {
      ...course, delivery,
      moduleId: id,
      filename: z.string().max(255).optional(),
      filepath: z.string().max(1024).optional(),
    },
    (c, a) => (a.delivery === "web" || (!a.delivery && process.env.ISSUER)) ? c.fileLink(a) : exportMaterial(call,a),
  );
  add(
    "download_course_files",
    "雲端預設提供批次下載頁，moduleIds 可選 1–80 個模組的所有檔案，省略為整門課。請本人在 Chrome 或 Edge 選擇目的資料夾。direct 整課模式依 nextOffset 續取，勿顯示 Base64。",
    { ...course, delivery, offset: page.offset, moduleIds: z.array(id).min(1).max(80).optional() },
    (c, a) => {
      if (a.moduleIds && (a.delivery === "direct" || a.offset))
        throw Error("Selected modules require web delivery without an offset");
      if (a.delivery === "web" || a.moduleIds || (!a.delivery && !a.offset && process.env.ISSUER))
        return c.fileLink({courseId:a.courseId, moduleIds:a.moduleIds});
      return exportBatch(call,a);
    },
  );
  tool(
    "search_courses",
    "搜尋校方可見課程目錄，含尚未選修的課程",
    {
      query,
      page: z.number().int().min(0).optional(),
      perPage: id.max(50).optional(),
    },
    async ({ query, page = 0, perPage = 20 }) => {
      const r = await call("core_course_search_courses", {
        criterianame: "search",
        criteriavalue: query,
        page,
        perpage: perPage,
        limittoenrolled: 0,
      });
      return {
        total: r.total,
        page,
        perPage,
        courses: r.courses.map(
          ({ id, fullname, shortname, categoryname, enrollmentmethods }) => ({
            id,
            fullname,
            shortname,
            categoryname,
            enrollmentmethods,
          }),
        ),
      };
    },
  );
  add(
    "get_course_enrolment_methods",
    "查詢課程的選課方式與實例編號",
    course,
    (c, a) => c.methods(a),
  );
  add(
    "get_self_enrolment_info",
    "查詢自行加選資格及是否需選課密鑰",
    { instanceId: id },
    (c, a) => c.instance(a),
  );
  add(
    "self_enrol_course",
    "僅取得自行加選確認頁。須本人確認，禁止索取密鑰或配對碼",
    { ...course, instanceId: id.optional() },
    (c, a) => c.join(a),
  );
  add(
    "get_assignments",
    "跨課程查詢作業，可指定課程編號陣列",
    scope,
    async (c, a) =>
      (await c.assignments(a)).map((x) => ({
        ...basic(x),
        description: plain(x.intro).slice(0, 1500),
      })),
  );
  add("get_grades", "所有課程總成績或單門課明細", optional, (c, a) =>
    c.grades(a),
  );
  add("get_course_progress", "單門或所有課程的活動完成比例", optional, (c, a) =>
    c.progress(a),
  );
  for (const [name, desc] of Object.entries({
    get_upcoming_deadlines: "即將截止的未完成作業，含個人展期",
    get_overdue_assignments: "逾期未交作業，最早逾期優先",
    get_actionable_tasks: "依急迫程度整理待辦",
    get_course_health: "單門課成績、進度與未交統計",
    get_study_load: "每週負荷，三份以上標為繁重",
    semester_dashboard: "課程、成績、逾期和期限總覽",
    daily_briefing: "今日截止、活動、近期作業成績與待辦",
    weekly_review: "過去七天提交及評分、下週期限與進度",
  }))
    add(
      name,
      desc + "。若有 nextOffset 請續查，統計僅計本頁。時間為 Unix 秒。",
      { ...page, ...(name === "get_course_health" ? course : scope) },
      (c, a) => c.overview(a, name),
    );
  for (const [name, desc] of Object.entries({
    analyze_assignment: "分析作業說明、進度、繳交狀態與教材",
    extract_assignment_requirements: "從作業說明擷取交付項、限制與評分依據",
    find_relevant_materials: "根據作業關鍵字排序教材",
    decompose_task: "估計工時並列出子任務、依賴和關鍵路徑",
    create_implementation_plan: "建立含時間、教材、里程碑及風險的建議計畫",
  }))
    add(name, desc, assignment, (c, a) => c.analysis(a, name));
  add(
    "ask_moodle",
    "用中英文關鍵字選擇查詢來源，回傳資料供整理。若有 nextOffset 請續查",
    { question: query, ...optional, ...page },
    (c, a) => c.ask(a),
  );
}
