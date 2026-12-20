# 個人授權與資料邊界

此版本使用獨立 Google Cloud 專案。請以根目錄的 [deploy.sh](../deploy.sh) 部署。入口設定 ISSUER、UPSTREAM、BUCKET、MOODLE_OWNER_ID，以及 Secret Manager 的 SIGNING_KEY 和 VAULT_KEY。禁止掛載共用 Moodle Token。私有後端使用 MCP_CLOUD_HOST 及相同的 ISSUER。

- 入口必須公開供 ChatGPT 及 Claude 的 OAuth 回呼和連接器使用。入口會以台科大回傳的使用者數字 ID 核對專案擁有者，不接受客戶端自報的身分。MCP 請求另須有效的 OAuth 授權。
- 只有入口執行身分需要讀取兩把密鑰、存取專用儲存桶物件及呼叫私有後端。具備高權限的專案管理者仍能管理執行環境，請勿與其他人共用管理權。
- OAuth 使用 PKCE。配對碼五分鐘有效。應用透過個人端點取得短期存取權杖。長期更新權杖會輪替，撤銷碼可移除指定連線。即使沒在聊天中輸入憑證，查詢結果仍會傳至選用的平台。
- Moodle Token 會由入口及後端在記憶體中使用，儲存時採 AES-256-GCM。一般物件於 32 天後符合生命週期清理條件，persistent- 前綴的長期授權另行保留。勿將表單內容、授權標頭或憑證寫入日誌。
- 新的下載、加選及作業頁均須重新驗證。配對碼只在自己的授權頁輸入，不可交給 AI。校方權限和服務限制仍適用。
