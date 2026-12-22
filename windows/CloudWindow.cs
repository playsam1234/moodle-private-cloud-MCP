using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Net.Http;
using System.Drawing;

sealed partial class PairWindow {
    const string SdkUrl="https://dl.google.com/dl/cloudsdk/channels/rapid/downloads/google-cloud-sdk-596.0.1-windows-x86_64-bundled-python.zip";
    const string SdkHash="8BE90BD934A9B0F896F18AC287BDDBBD57FF67BA8A0017BA851968D09AAC027F";
    static readonly string Root=Path.GetDirectoryName(Settings);
    static readonly string ProjectFile=Path.Combine(Root,"project.txt");
    static bool ProjectValid(string id){return Regex.IsMatch(id,@"\A[a-z][a-z0-9-]{4,28}[a-z0-9]\z");}

    static async Task<string> PortableSdk(Action<string> log){
        string sdk=Path.Combine(Root,"sdk596"), rel=@"google-cloud-sdk\platform\bundledpython\python.exe";
        string exe=Path.Combine(sdk,rel);
        if(File.Exists(exe)&&File.Exists(Path.Combine(sdk,"verified")))return exe;
        log("下載 Google Cloud CLI 596.0.1 並核對 SHA-256（約 108 MB）");
        string temp=Path.Combine(Root,Guid.NewGuid().ToString("N").Substring(0,12));
        Directory.CreateDirectory(temp);
        try{
            string zip=Path.Combine(temp,"sdk.zip");
            using(var http=new HttpClient{Timeout=TimeSpan.FromMinutes(12)})
            using(var stream=await http.GetStreamAsync(SdkUrl))
            using(var dest=File.Create(zip)){await stream.CopyToAsync(dest);}
            using(var sha=SHA256.Create())using(var file=File.OpenRead(zip)){
                if(BitConverter.ToString(sha.ComputeHash(file)).Replace("-","")!=SdkHash)
                    throw new InvalidDataException("SHA-256");
            }
            log("正在解壓縮可攜版工具，首次啟動需數分鐘…");
            await Task.Run(delegate{
                ZipFile.ExtractToDirectory(zip,temp);
                File.Delete(zip);
                if(!File.Exists(Path.Combine(temp,rel)))throw new InvalidDataException();
                File.WriteAllText(Path.Combine(temp,"verified"),SdkHash);
                Directory.Move(temp,sdk);
            });
            return exe;
        }finally{if(Directory.Exists(temp))Directory.Delete(temp,true);}
    }
    void ManageCloud(){
        if(busy)return;
        if(owner==null){MessageBox.Show(this,"請先登入 Moodle，核對數字 ID。","雲端管理");return;}
        using(var f=new Form{Text="雲端管理  |  v2.4.0",Font=Font,StartPosition=FormStartPosition.CenterParent,
            ClientSize=new Size(640,545),AutoScroll=true,BackColor=BackColor,ForeColor=Ink,MaximizeBox=false}){
            var project=new TextBox{Left=22,Top=60,Width=344,MaxLength=30,AccessibleName="Google Cloud 專案 ID"};
            try{if(File.Exists(ProjectFile))project.Text=File.ReadAllText(ProjectFile);}catch{}
            var create=new CheckBox{Left=380,Top=57,Width=250,Height=32,Text="建立新專案（僅自動部署）"};
            var log=new TextBox{Left=22,Top=222,Width=594,Height=293,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,
                BackColor=Color.White,AccessibleName="進度"};
            var bar=new ProgressBar{Left=22,Top=196,Height=12,Width=594,Maximum=6};
            f.Controls.AddRange(new Control[]{project,create,log,bar,
                new Label{Left=22,Top=20,Width=590,Height=32,Text="Google Cloud 專案 ID     |     台灣 asia-east1     |     Moodle ID "+owner}});
            Action<string> report=delegate(string line){
                log.AppendText(line+Environment.NewLine);
                if(Regex.IsMatch(line,@"^[1-6]/6"))bar.Value=line[0]-'0';
            };
            report("輸入專案 ID。新專案可自行命名，需全球唯一，長度 6–30 字元。");
            report("首次使用會下載 Google 官方 CLI 並開啟登入。Google 授權會保存在此 Windows 帳戶的專用設定目錄。");
            report("部署可能產生費用。更新採用此 EXE 內附版本。解除部署只移除兩個 Cloud Run 服務，其他資源仍可能計費。");
            bool working=false;
            f.FormClosing+=delegate(object sender,FormClosingEventArgs e){e.Cancel=working;};
            string[] names={"自動部署","更新服務","健康檢查","解除部署","切換 Google 帳號","開啟計費設定","Cloud Shell 備用"};
            string[] modes={"deploy","update","health","remove","login","billing","manual"};
            for(int i=0;i<names.Length;i++){
                string title=names[i],mode=modes[i];
                var button=new Button{Left=i<4?22+150*i:22+200*(i-4),Top=i<4?99:146,
                    Width=i<4?144:194,Height=39,Text=title,FlatStyle=FlatStyle.Flat,
                    BackColor=i==0?Teal:Color.White,ForeColor=i==0?Color.White:i==3?Color.DarkRed:Ink};
                f.Controls.Add(button);
                button.Click+=async delegate{
                    if(working)return;
                    if(mode=="manual"){f.Close();Deploy();return;}
                    string id=project.Text.Trim();
                    if(!ProjectValid(id)){report("請填寫有效專案 ID，使用小寫英文字母開頭，只含小寫、數字或中線，結尾不可為中線。");return;}
                    if(mode=="billing"){Open("https://console.cloud.google.com/billing/linkedaccount?project="+id);return;}
                    string action=mode=="deploy"&&create.Checked?"create":mode;
                    if(mode!="deploy"&&mode!="login"&&create.Checked){report("請先取消「建立新專案」再執行此操作。");return;}
                    working=true;bar.Value=0;log.Clear();
                    foreach(Control ctrl in f.Controls)if(ctrl!=log&&ctrl!=bar)ctrl.Enabled=false;
                    try{
                        Directory.CreateDirectory(Root);
                        using(var guard=new FileStream(Path.Combine(Root,"cloud.lock"),FileMode.OpenOrCreate,FileAccess.Write,FileShare.None)){
                            string python=await PortableSdk(report);
                            string dir=Path.Combine(Root,Guid.NewGuid().ToString("N"));
                            Directory.CreateDirectory(dir);
                            try{
                                foreach(string name in new[]{"cloud","deploy"})
                                using(var stream=Resource(name))
                                using(var dest=File.Create(Path.Combine(dir,name=="cloud"?"cloud.py":"MoodleDeploy.sh")))stream.CopyTo(dest);
                                var start=new ProcessStartInfo(python,"-I -X utf8 -u cloud.py "+action+" "+id+" "+owner){
                                    WorkingDirectory=dir,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,
                                    RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8,RedirectStandardError=true};
                                start.EnvironmentVariables["CLOUDSDK_CONFIG"]=Path.Combine(Root,"gcloud");
                                start.EnvironmentVariables["CLOUDSDK_CORE_DISABLE_PROMPTS"]="1";
                                start.EnvironmentVariables["CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK"]="1";
                                start.EnvironmentVariables["CLOUDSDK_PYTHON"]=python;
                                start.EnvironmentVariables["PYTHONUTF8"]="1";
                                using(var proc=Process.Start(start)){
                                    proc.BeginErrorReadLine();
                                    string line;
                                    while((line=await proc.StandardOutput.ReadLineAsync())!=null){
                                        if(line.StartsWith("ACCOUNT ")){
                                            report("Google 帳號："+line.Substring(8));
                                            if(mode=="login")continue;
                                            string detail=mode=="remove"?"將刪除 moodle-private-oauth 和 moodle-private-mcp（含歷史版本），所有連線將停止。保留專案、儲存桶、金鑰、映像與服務帳戶，仍可能計費。":
                                                mode=="health"?"僅檢查服務和工具，無須上傳作業。":
                                                (action=="create"?"將建立新專案。":"")+"將啟用 API、建立或更新資源及公開 OAuth 入口。可能產生費用。請先保存解除碼。";
                                            bool ok=MessageBox.Show(f,line.Substring(8)+"\n專案："+id+"\nMoodle ID："+owner+"\n\n"+detail+"\n\n確定繼續？",title,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
                                            proc.StandardInput.WriteLine(ok?"YES":"NO");
                                            if(!ok)report("已取消。");
                                        }else if(line=="BILLING"){
                                            create.Checked=false;File.WriteAllText(ProjectFile,id);
                                            Open("https://console.cloud.google.com/billing/linkedaccount?project="+id);
                                        }else if(line.StartsWith("URL ")){
                                            string url=Origin(line.Substring(4));
                                            if(url==null)throw new InvalidDataException();
                                            if(Gateway!=url){clock.Stop();pair=unlink=null;undo.Clear();countdown.Text="";SetBusy(false);}
                                            Gateway=url;File.WriteAllText(Settings,url);File.WriteAllText(ProjectFile,id);
                                            create.Checked=false;
                                            status.Text="部署完成，請複製 MCP 網址並配對。";
                                            report("已儲存服務網址："+url+"/mcp");
                                        }else if(line.StartsWith("REMOVED ")){
                                            if(Gateway==Origin(line.Substring(8))&&Gateway!=null){
                                                Gateway=pair=unlink=null;clock.Stop();undo.Clear();countdown.Text="";SetBusy(false);
                                                File.Delete(Settings);status.Text="已清除個人服務網址。";
                                            }
                                            report("此專案已無兩個 Cloud Run 服務。其餘資源仍保留，請檢查費用。");
                                        }else report(line);
                                    }
                                    await Task.Run((Action)proc.WaitForExit);
                                    if(proc.ExitCode!=0)report("操作未完成。若有部分資源已建立，請在原專案核對後重試。");
                                }
                            }finally{Directory.Delete(dir,true);}
                        }
                    }catch(Exception ex){report("無法完成："+ex.GetType().Name+"。請檢查下載、磁碟空間及是否重複執行。");}
                    finally{working=false;foreach(Control ctrl in f.Controls)ctrl.Enabled=true;}
                };
            }
            f.ShowDialog(this);
        }
    }
}
