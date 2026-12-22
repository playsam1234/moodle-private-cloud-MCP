# Moodle Cloud MCP 功能對照

對照 [loyaniu/moodle-mcp 的工具定義](https://github.com/loyaniu/moodle-mcp/blob/1b5c3b21beccf5383ec8c9d806584f2f6c9b37a5/src/moodle_mcp/server.py)。該提交沒有明確的授權檔。本專案以 JavaScript 獨立實作，沒有引入對方的 Python 程式或依賴。

原有 16 個工具全部保留。對方的 31 個工具中，4 個沿用原功能，3 個擴充跨課查詢，24 個補上新能力。新版本共 47 個工具。工具參數沿用 Cloud MCP 的 courseId、assignmentId、moduleId 等命名，並非相容所有舊呼叫格式。

| 參考工具 | 本專案工具 | 狀態 | 使用範圍 |
| --- | --- | --- | --- |
| `get_my_courses` | `list_courses` | 沿用 | 我的課程 |
| `get_course_content` | `course_sections` | 沿用 | 課程章節和活動 |
| `search_course_materials` | `search_course_materials` | 新增 | 搜尋標題、章節、說明和檔名，未擷取附件內文 |
| `get_course_announcements` | `get_course_announcements` | 新增 | 彙整新聞討論區，每區最近 20 筆 |
| `get_recent_activity` | `get_recent_activity` | 新增 | 單門或全部課程的更新，預設七天 |
| `list_course_files` | `list_course_files` | 新增 | 列出模組、檔名、大小、路徑和修改時間 |
| `download_course_file` | `download_course_file` | 新增 | 由使用者在瀏覽器下載單一檔案，計算 SHA-256 |
| `download_course_files` | `download_course_files` | 新增 | 使用者挑選本機目錄，逐檔續傳、核對摘要 |
| `search_courses` | `search_courses` | 新增 | 搜尋可見課程目錄，含未選課程 |
| `get_course_enrolment_methods` | `get_course_enrolment_methods` | 新增 | 課程可用的選課方式 |
| `get_self_enrolment_info` | `get_self_enrolment_info` | 新增 | 自行選課資格與密鑰要求，不回傳密鑰 |
| `self_enrol_course` | `self_enrol_course` | 新增 | 只提供加選頁連結，由本人操作 |
| `get_assignments` | `get_assignments` | 擴充 | 可指定多門課或查詢全部，另保留 assignments |
| `get_assignment_status` | `submission_status` | 沿用 | 單份作業的原始狀態 |
| `get_upcoming_deadlines` | `get_upcoming_deadlines` | 新增 | 未完成的未來期限，考慮個人展期 |
| `get_overdue_assignments` | `get_overdue_assignments` | 新增 | 逾期未交，排除狀態未知項目 |
| `get_actionable_tasks` | `get_actionable_tasks` | 新增 | 依截止時間列出可處理項目 |
| `analyze_assignment` | `analyze_assignment` | 新增 | 合併作業要求、進度、繳交狀態與教材 |
| `extract_assignment_requirements` | `extract_assignment_requirements` | 新增 | 從題目擷取交付項、限制與評分依據 |
| `find_relevant_materials` | `find_relevant_materials` | 新增 | 按中英文關鍵字比對教材和作業 |
| `decompose_task` | `decompose_task` | 新增 | 順序式拆解、預估工時與依賴關係 |
| `create_implementation_plan` | `create_implementation_plan` | 新增 | 建議時程、資源、風險與里程碑 |
| `get_grades` | `get_grades` | 擴充 | 跨課總成績或單課明細，保留 course_grades |
| `get_course_progress` | `get_course_progress` | 擴充 | 依活動追蹤彙整進度，保留單課 course_progress |
| `get_course_health` | `get_course_health` | 新增 | 單課進度、成績、未繳交與逾期數 |
| `get_study_load` | `get_study_load` | 新增 | 依台灣時間週一分組，每週至少三項標為繁重 |
| `get_upcoming_events` | `upcoming` | 沿用 | 校方近期行事曆 |
| `semester_dashboard` | `semester_dashboard` | 新增 | 課程、期限、逾期與成績 |
| `daily_briefing` | `daily_briefing` | 新增 | 今日期限、近期作業成績、待辦與活動 |
| `weekly_review` | `weekly_review` | 新增 | 過去七天提交與評分、逾期、下週期限及進度 |
| `ask_moodle` | `ask_moodle` | 新增 | 中英文關鍵字選擇一個查詢來源，交由 AI 解讀 |

## 如何使用

- 「列出這週未交的作業，另外列出無法核對的項目。」跨課彙整預設每頁核對 40 份，最多 80 份，優先檢查日期接近的作業。以 nextOffset 作下一次的 offset，直到沒有下一頁。每頁的數字只代表當頁，請合併後再依個人期限排序。partial、unavailableAssignmentIds、unavailableCourseIds 及 unknownStatus 表示資料可能不完整。時間戳以 Unix 秒表示。
- 「根據這份作業的說明，列出交付項目、相關教材和時程。」分析只使用 Moodle 可見文字與設定，無法推斷未列出的要求。工時為估計，請核對教師公告。
- 「幫我下載這門課全部教材。」瀏覽器需使用一組新的個人配對碼。下載只處理台科大 Moodle 本站檔案，不跟隨外部連結。批次下載需桌面 Chrome 或 Edge，授權有效 30 分鐘。瀏覽器在本機保存雜湊，重跑時核對檔名、模組、版本資訊與已存檔案的 SHA-256。無法核對時保留既有檔案。續傳以整個檔案為單位，沒有續接部分位元組。單一檔案受瀏覽器記憶體與平台傳輸限制。
- 「搜尋這門課，確認是否能自行加選。」先使用 search_courses 和 get_course_enrolment_methods，若有多個 self 方式需指定 instanceId。自行加選頁須用新配對碼，在五分鐘內確認課程和帳號，若需要密鑰，僅在確認頁輸入。密鑰經專案入口送往校方，勿貼進聊天。Moodle 的自行加入不等於校務系統正式選課。

## 部署與測試

在自己的專案重跑 deploy.sh 更新兩個服務。請使用本專案的新版配對工具。下載與加選網頁使用新配對身分，AI 連線本身不能憑既有讀取權杖直接加選。連結從部署時設定的 ISSUER 產生，不會指向原共用專案。分別在兩個服務目錄執行 npm test。

## v2.2.0 作業寫入工具

- `upload_assignment_files` 將個人或團體作業多個附件上傳至 Moodle 暫存區。
- `submit_assignment` 核對原有狀態、正式繳交或重交並回報結果。兩項工具皆須授予 `moodle.submit`。

## 教材下載

- 雲端的 read_course_file 讀取 PDF 文字（每次最多五頁）或 TXT、CSV、MD。掃描圖檔沒有 OCR。本機讀 PDF 需要 pdftotext。
- export_course_file 每次回傳一份完整教材，需提供 courseId 和 moduleId。模組有多份教材時加 filename 和 filepath。伺服器原檔上限 32 MiB，客戶端仍可能有更小的回應限制。
- 支援本機執行的客戶端可將 result.content[0].text 的 JSON 直接經標準輸入傳給 python windows/receive.py。請勿在聊天中顯示或記錄 Base64。接收程式驗證大小與 SHA-256 後存至目前目錄的 MoodleDownloads/課程編號，不覆寫同名檔案。純網頁用戶端無法自行寫入電腦。
- 本機 stdio 模式另提供 save_course_files。僅在確定要下載整門課時省略 moduleId。雲端 download_course_file 與 download_course_files 預設回傳網頁。批次可傳 moduleIds（1–80 個模組，包含模組內全部附件）。請在電腦 Chrome 或 Edge 驗證後按「選擇儲存位置並下載」，選取目標資料夾。大檔經 HTTPS 下載，不經 MCP 傳輸 Base64。失敗最多重試兩次。瀏覽器可能記住上次位置，每次仍需確認。
- 支援原始 JSON 的本機客戶端可指定 delivery=direct，整課批次請依 nextOffset 續取至 null。將回應透過標準輸入交給 `python windows/receive.py --dest "D:\課本\資料結構"` 直接存入該資料夾。省略 --dest 保留舊目錄結構。目的地只由本機指定。
- 更新時請同步重新部署 service 和 oauth-gateway 並重新整理 MCP 工具清單。
