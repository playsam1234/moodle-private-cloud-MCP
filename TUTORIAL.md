# 部署 Moodle Private Cloud MCP

## 準備個人專案

先建立已連結計費帳戶的個人 Google Cloud 專案。開啟 Windows 配對工具，核對登入後的 Moodle 數字 ID。請勿在終端機輸入 Moodle Token 或學校密碼。

## 開始部署

在專案根目錄執行下方命令。授權 Google Cloud Shell，輸入專案 ID、Moodle 數字 ID，核對後以 YES 啟動。可能產生雲端費用。

```bash
bash deploy.sh
```

## 完成連線

將最後輸出的 /mcp 網址貼入新版 MoodleCloudMCP.exe 的「設定網址」。在 ChatGPT 和 Claude 分別新增 OAuth 連接器，每一個平台各用一組新的配對碼。
