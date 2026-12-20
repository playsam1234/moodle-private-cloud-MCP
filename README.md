# Moodle Private Cloud MCP

在自己的 Google Cloud 專案部署台科大 Moodle MCP。每個專案只接受一個指定的 Moodle 帳號，可分別連接 ChatGPT 和 Claude。45 個工具涵蓋課程、作業、成績、公告、教材和學習規劃。[完整功能對照](FEATURES.md)

**[下載 Windows x64 配對工具](https://github.com/playsam1234/moodle-private-cloud-MCP/releases/latest/download/MoodleCloudMCP.exe)** · [部署檔](https://github.com/playsam1234/moodle-private-cloud-MCP/releases/latest/download/MoodleDeploy.sh) · [SHA-256](https://github.com/playsam1234/moodle-private-cloud-MCP/releases/latest/download/SHA256SUMS.txt)

## 開始前

- 使用自己的 Google 帳號[建立獨立專案](https://console.cloud.google.com/projectcreate)，連結計費帳戶，記下專案 ID。請使用自己管理的專案。啟用 API、建立服務帳戶、管理 IAM 和部署 Cloud Run 均需要權限。
- 服務部署至台灣 asia-east1。Cloud Run、Artifact Registry、Secret Manager、Cloud Storage 等可能產生費用。建議先[設定預算通知](https://console.cloud.google.com/billing)。預算通知不會自動停止計費。
- 私有專案的 Release 下載需要 GitHub 讀取權限。若只取得組長提供的正式 EXE，也可以用內附部署檔，無須登入 GitHub。EXE 未簽章，請先核對來源及 SHA-256。
- 本版與共用版使用不同的服務網址及授權。不需要提供帳密、權杖、配對碼或 Google Cloud 權限給組長。

## Windows 快速部署（建議）

1. 在個人電腦啟動 **MoodleCloudMCP.exe**。選「登入台科大 Moodle」或「使用本機已有的登入」，核對畫面顯示的姓名或帳號及 **Moodle 數字 ID**。此 ID 與學號不同。
2. 按「部署到 Cloud Shell」，保留預設檔名 **MoodleDeploy.sh**。程式會匯出內附的部署套件、複製啟動指令，並開啟 [Google Cloud Shell](https://shell.cloud.google.com/)。指令含你的 Moodle 數字 ID 和部署檔校驗碼，不含密碼或 Token。
3. 在 Cloud Shell 終端機的「⋮」選單選 **Upload**，將剛才的檔案上傳到家目錄。請確認檔名沒有多出 (1) 或 .txt。回到終端機，貼上指令，按 Enter。若剪貼簿被覆蓋，可直接執行下方指令，手動輸入數字 ID。
4. 完成 Google 授權，輸入或核對自己專案的 **Project ID**，確認專案、Moodle ID 與費用提示，輸入 **YES**。等待六個階段完成。若看到錯誤，不要複製任何秘密值，先查看下方排錯。
5. 複製最後一行以 /mcp 結尾的網址。回到 EXE 按「設定網址」，貼上並儲存。核對網址中的專案編號與 Google Cloud 主控台一致。

```bash
cd ~ && bash MoodleDeploy.sh
```

## 從原始碼啟動

[![Open in Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https%3A%2F%2Fgithub.com%2Fplaysam1234%2Fmoodle-private-cloud-MCP.git&cloudshell_git_branch=main&cloudshell_tutorial=TUTORIAL.md)

按鈕會開啟 Google 的 Cloud Shell 與操作指引，仍需本人啟動腳本、授權及確認計費。私有 GitHub 專案無法匿名複製。如果 Cloud Shell 未取得 GitHub 讀取權限，請改用上面的 EXE，或手動下載 Release 的 MoodleDeploy.sh 後上傳。無須在 Cloud Shell 提供學校憑證。

已取得程式碼時，在專案根目錄執行以下指令。

```bash
bash deploy.sh
```

Moodle 數字 ID 也可從登入後的本人 Moodle 個人資料頁確認，查看 /user/profile.php?id= 後的數字。請勿使用課程 ID。

## 連接 ChatGPT 和 Claude

1. 在支援自訂連接器的帳號新增 **Moodle Private Cloud MCP**，使用本次輸出的完整網址。選 OAuth 及動態用戶端註冊（DCR）。
2. 在平台發起授權後回到 EXE，按「取得配對碼」。同意前再次核對目的網址。配對碼只貼在剛開啟的個人授權頁，五分鐘內有效，請勿貼進聊天。
3. 完成授權後把解除碼保存在密碼管理器。另一個平台要重新取得一組。配對可長期續期，校方憑證失效、撤銷或平台政策仍可能中止授權。
4. 詢問「請用 Moodle Private Cloud MCP 列出我的課程」。若先前連接共用版，請依名稱區分，確認新版可用後再自行決定是否撤銷舊連線。新部署不會自動撤銷舊授權。

## 更新、故障與停用

- 更新時用新版部署套件，在相同專案輸入相同的 Moodle 數字 ID。更新會沿用金鑰和儲存桶。EXE 內附固定版本，請用最新 Release 的 EXE 或部署檔。
- 若同名服務不屬於本工具、擁有者 ID 不符，腳本會停止。若組織禁止公開 OAuth 入口，請使用允許該設定的個人專案。不可將私有後端設成公開。
- 首次啟用 API 或 IAM 設定可能需要時間。部分完成的部署仍會留下資源，請在原專案重跑或檢查帳務。若校方撤銷 Token，請在 EXE 重新登入及配對。
- 解除碼只撤銷單一平台授權。要完全停止，請撤銷 Moodle 憑證、移除平台連線，並在自己的 Cloud Console 檢查 Cloud Run、映像、儲存桶、密鑰和服務帳戶。若只為此工具建立獨立專案，確認沒有其他需要的資料後可由本人關閉該專案。

## v2.2.0 直接繳交個人及團體作業

每個平台第一次使用時重新授權一次，勾選「允許 AI 上傳、正式繳交及覆蓋個人與團體作業」。既有唯讀授權不會自動升級。若沒有勾選框，請重新整理連接器並確認它要求 `moodle.submit`。之後沿用長期授權。這項授權允許平台直接寫入 Moodle，請只授權你信任的帳號。

在對話附上要交的完整檔案，指定課程、作業，明確要求正式繳交。若要重交，請說明同意取代哪些舊檔。AI 先查 `submission_status`，團體作業要用 `lastattempt.submissiongroup` 的數字 ID。接著以 `upload_assignment_files` 上傳到同一暫存區，再以 `submit_assignment` 送出並核對。兩步可在同一次指令完成，平台仍可能要求批准。票證綁定連線，限 15 分鐘內使用一次。重交會整批取代原附件。若顯示 `waiting_for_teammates`，仍需其他組員自行確認。

支援有檔名、可直接下載且有 Content-Length 的平台 HTTPS 附件（oaiusercontent.com 及其子網域、files.openai.com、files.anthropic.com），或由客戶端直接傳入 inlineFiles 陣列，每項含 file_name 和 base64。內嵌請求含編碼合計上限 16 MiB。平台須能傳送實際檔案，僅提供檔名、本機路徑或 Google Drive 分享連結無法上傳。校方檔案數、大小、可編輯狀態及逾時限制仍適用。本人聲明、限時作業及已有線上文字的作業請到 Moodle 操作。

## 備用網頁模式（單檔個人作業）

在 ChatGPT 或 Claude 取得 `assignment_submission_link` 連結。開啟網頁後，在 MoodleCloudMCP.exe 取得新配對碼，只貼到驗證頁。核對帳號、作業和原檔後，選一個檔案並按「上傳並正式繳交」。若 Moodle 需要先存草稿，系統會自動送評並核對正式繳交狀態。若中斷或結果不明，先到 Moodle 核對再決定是否重送。

每次重交都需重新驗證。只有 Moodle 仍允許編輯或已重新開放的個人作業才能重交，會取代該次作業的單一原檔。團體作業、限時作業、需本人聲明、已有多個附件或線上文字的作業請直接使用 Moodle。

程式不設單檔總大小上限。瀏覽器每次傳送 2 MiB，最後由服務串流送往 Moodle。仍受校方大小及格式限制、網路與服務逾時影響。分段資料加密暫存於專案儲存桶，完成後嘗試刪除，中斷殘留的分段在 24 小時後無法由應用程式讀取，實體清理由儲存桶生命週期處理。儲存及傳輸可能產生費用。

## 開發與驗證

- [部署腳本](deploy.sh) 使用 Cloud Shell 內的 Docker 建置。配對工具不需要組員自行安裝 Docker、Node.js 或 gcloud。
- [授權與資料邊界](oauth-gateway/README.md)。登入助手會在 Windows 的 %APPDATA%\moodle-mcp\credentials.json 儲存 Moodle Token，可能取代舊登入。配對工具另外在 %LOCALAPPDATA%\MoodlePrivateCloudMCP\origin.txt 保存服務網址。
- 建置套件使用 Python 3.10 以上執行 `python deploy/package.py`。Windows 使用 .NET Framework 4.8 及 PowerShell 執行 `.\windows\build.ps1 -HelperDir <登入工具資料夾>`。該資料夾需包含 [moodle-mcp 0.3.1](https://github.com/G36maid/moodle-mcp/releases) 的 x86_64-pc-windows-msvc 執行檔及原 LICENSE。建置會比對執行檔雜湊，EXE 的「工具與授權」可查閱原授權。
- Node.js 24 下分別在 service 和 oauth-gateway 執行 `npm ci --ignore-scripts`、`npm test`。執行 `bash deploy/smoke.sh` 可在 Linux 模擬安裝和更新。Windows 以 `MoodleCloudMCP.exe --self-test` 測試內嵌資源及網址格式。
- 本次發布完成離線模擬與服務測試，尚未在新的計費專案完成實際部署。每次部署最後會檢查 OAuth、私有後端與 45 個工具，登入後再核對個人課程。
