using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Web.Script.Serialization;
[assembly:AssemblyTitle("Moodle Private Cloud MCP")]
[assembly:AssemblyVersion("2.4.1.0")]

sealed partial class PairWindow : Form {
    const string School="https://moodle2.ntust.edu.tw";
    string Gateway;
    string owner;
    static readonly string Settings=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MoodlePrivateCloudMCP","origin.txt");
    static string Origin(string raw){
        var m=Regex.Match(raw.Trim(),@"\Ahttps://moodle-private-oauth-([1-9][0-9]{5,19})\.asia-east1\.run\.app(?:/mcp)?/?\z");
        return m.Success?"https://moodle-private-oauth-"+m.Groups[1].Value+".asia-east1.run.app":null;
    }
    bool Setup(){
        if(busy)return false;
        using(var f=new Form{Text="個人服務設定",StartPosition=FormStartPosition.CenterParent,ClientSize=new Size(615,225),Font=Font,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false}){
            f.Controls.Add(new Label{Left=18,Top=15,Width=574,Height=58,Text="只貼上自己部署後顯示的完整 MCP 網址。\n請核對專案編號。配對後，這個服務會收到你的 Moodle Token。"});
            var t=new TextBox{Left=18,Top=80,Width=574,Text=Gateway==null?"":Gateway+"/mcp",AccessibleName="個人 MCP 網址"};
            var ok=new Button{Left=375,Top=145,Width=96,Height=40,Text="儲存",DialogResult=DialogResult.OK};
            var cancel=new Button{Left=485,Top=145,Width=105,Height=40,Text="取消",DialogResult=DialogResult.Cancel};
            f.Controls.AddRange(new Control[]{t,ok,cancel});f.AcceptButton=ok;f.CancelButton=cancel;
            while(f.ShowDialog(this)==DialogResult.OK){
                var dest=Origin(t.Text);
                if(dest==null){MessageBox.Show("網址格式不符。請複製個人部署輸出的 https://moodle-private-oauth-專案編號.asia-east1.run.app/mcp");continue;}
                if(dest!=Gateway && unlink!=null&&!Confirm("更換服務會清除畫面上的配對及解除碼，已另存解除碼嗎？"))return false;
                if(dest!=Gateway){pair=unlink=null;undo.Clear();clock.Stop();countdown.Text="";}
                Gateway=dest;SetBusy(false);
                try{Directory.CreateDirectory(Path.GetDirectoryName(Settings));File.WriteAllText(Settings,dest);status.Text="已設定 "+dest;}
                catch{status.Text="本次已套用，無法保存網址。";}
                return true;
            }
        }
        return false;
    }
    void Deploy(){
        if(busy)return;
        if(owner==null){status.Text="請先登入台科大 Moodle，確認數字 ID 後再部署。";return;}
        using(var dialog=new SaveFileDialog{FileName="MoodleDeploy.sh",Filter="Cloud Shell 部署檔|*.sh",Title="儲存部署檔，請保留預設檔名"}){
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            if(Path.GetFileName(dialog.FileName)!="MoodleDeploy.sh"){status.Text="請使用檔名 MoodleDeploy.sh。";return;}
            try{
                byte[] bytes;
                using(var src=Resource("deploy"))using(var buf=new MemoryStream()){src.CopyTo(buf);bytes=buf.ToArray();}
                File.WriteAllBytes(dialog.FileName,bytes);
                string hash;
                using(var sha=SHA256.Create())hash=BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant();
                var command="cd ~ && echo '"+hash+"  MoodleDeploy.sh' | sha256sum -c - && MOODLE_SETUP_ID="+owner+" bash MoodleDeploy.sh";
                Clipboard.SetText(command);
                MessageBox.Show(this,"已儲存部署檔，並複製啟動指令（只含數字 ID，不含密碼或 Token）。\n\n1. 在 Cloud Shell 終端機選單選擇「上傳」，將剛儲存的 MoodleDeploy.sh 放到家目錄。\n2. 在終端機貼上指令並按 Enter，核對自己的專案 ID，輸入 YES。\n3. 完成後回到本工具按「設定網址」。雲端服務可能產生費用。","部署到自己的 Google Cloud");
                Open("https://shell.cloud.google.com/");
            }catch{status.Text="無法匯出或複製，請確認權限後再試。";}
        }
    }
    const string Digest="E3009A9B76009F5D288F68852875CF7B034436C984C650A4FF8ABA8660DD0B92";
    static readonly string FilePath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"moodle-mcp","credentials.json");
    static readonly Color Ink=Color.FromArgb(19,44,65), Teal=Color.FromArgb(0,102,98);
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static readonly HttpClient Http=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false}){Timeout=TimeSpan.FromSeconds(35)};
    readonly Timer clock=new Timer{Interval=500};
    readonly Stopwatch elapsed=new Stopwatch();
    Button login,existing,issue,copyPair,copyUndo,remove;
    Label identity,status,countdown;
    TextBox undo;
    string token,pair,unlink;
    bool busy;
    int seconds;

    Label TextAt(string text,int x,int y,int w,int h,float size,bool bold=false){
        var label=new Label{Text=text,Left=x,Top=y,Width=w,Height=h,UseMnemonic=false,
          Font=new Font(Font.FontFamily,size,bold?FontStyle.Bold:FontStyle.Regular)};
        Controls.Add(label);return label;
    }
    Button ActionAt(string title,int x,int y,int w,EventHandler handler,bool primary=false){
        var b=new Button{Text=title,Left=x,Top=y,Width=w,Height=39,FlatStyle=FlatStyle.Flat,
          BackColor=primary?Teal:Color.White,ForeColor=primary?Color.White:Ink,Cursor=Cursors.Hand};
        b.FlatAppearance.BorderColor=primary?Teal:Color.FromArgb(184,201,209);
        b.Click+=handler;Controls.Add(b);return b;
    }
    public PairWindow(){
        SuspendLayout();
        Text="Moodle Private Cloud MCP  |  個人配對";
        StartPosition=FormStartPosition.CenterScreen;
        Font=new Font("Microsoft JhengHei UI",10);
        AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
        BackColor=Color.FromArgb(245,249,250);ForeColor=Ink;
        ClientSize=new Size(602,696);AutoScroll=true;MaximizeBox=false;
        FormBorderStyle=FormBorderStyle.FixedSingle;
        TextAt("Moodle Private Cloud MCP",26,18,425,40,18,true);
        ActionAt("工具與授權",454,20,120,delegate{MessageBox.Show(ResourceText("license"),"moodle-mcp 0.3.1  |  Windows x64");});
        try{if(File.Exists(Settings))Gateway=Origin(File.ReadAllText(Settings));}catch{}
        ActionAt("雲端管理與自動部署",28,56,215,delegate{ManageCloud();},true);
        ActionAt("設定網址",253,56,140,delegate{Setup();});
        ActionAt("複製數字 ID",403,56,171,delegate{Copy(owner,"Moodle 數字 ID");});
        TextAt("01    確認自己的 Moodle 帳號",28,103,546,30,13,true).ForeColor=Teal;
        TextAt("請使用個人電腦。登入會開啟獨立視窗，請依提示輸入帳密。登入工具會在此 Windows 帳戶儲存 Moodle Token，並取代舊的登入。",28,137,545,50,10);
        login=ActionAt("登入台科大 Moodle",28,191,222,async delegate{await Identify(true);},true);
        existing=ActionAt("使用本機已有的登入",262,191,220,async delegate{await Identify(false);});
        identity=TextAt("尚未登入",28,241,546,27,10,true);
        TextAt("02    在平台新增 Moodle Private Cloud MCP",28,279,540,29,13,true).ForeColor=Teal;
        TextAt("複製 MCP 網址，在平台新增自訂連接器，選 OAuth 與自動註冊（DCR）。",28,314,550,28,10);
        ActionAt("複製 MCP 網址",28,346,178,delegate{if(Gateway==null&&!Setup())return; Copy(Gateway+"/mcp","MCP 網址");});
        ActionAt("開啟 ChatGPT",217,346,171,delegate{Open("https://chatgpt.com/plugins");});
        ActionAt("開啟 Claude",399,346,175,delegate{Open("https://claude.ai/settings/connectors");});
        TextAt("03    取得一次性配對碼",28,406,325,30,13,true).ForeColor=Teal;
        countdown=TextAt("",355,409,220,28,10,true);
        TextAt("每個平台各用一組。只貼到你發起的授權頁，請勿傳給他人或貼入聊天。",28,441,552,27,10);
        issue=ActionAt("取得配對碼",28,474,178,async delegate{await Issue();},true);
        copyPair=ActionAt("複製配對碼",217,474,171,delegate{Copy(pair,"配對碼");});
        copyUndo=ActionAt("複製解除碼",399,474,175,delegate{Copy(unlink,"解除碼，請另存於安全位置");});
        status=TextAt("先登入以取得數字 ID，再部署或設定個人服務網址。",28,526,547,49,10,true);
        TextAt("解除既有連線   /   貼上先前保存的解除碼",28,582,545,30,10,true);
        undo=new TextBox{Left=28,Top=620,Width=356,UseSystemPasswordChar=true,MaxLength=100,AccessibleName="解除碼"};
        Controls.Add(undo);
        remove=ActionAt("解除配對",399,613,175,async delegate{await Unlink();});
        clock.Tick+=delegate{TickClock();};
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(busy){e.Cancel=true;status.Text="請先完成或關閉登入視窗，或等待連線結束。";}};
        FormClosed+=delegate{clock.Dispose();};
        SetBusy(false);ResumeLayout(true);
    }
    void SetBusy(bool value){
        busy=value;login.Enabled=remove.Enabled=!busy;existing.Enabled=!busy&&File.Exists(FilePath);
        issue.Enabled=!busy&&token!=null;copyUndo.Enabled=unlink!=null;copyPair.Enabled=pair!=null;
    }
    void TickClock(){
        int left=seconds-(int)elapsed.Elapsed.TotalSeconds;
        if(left<=0){clock.Stop();pair=null;copyPair.Enabled=false;countdown.Text="已過期，請重新取得";return;}
        countdown.Text=String.Format("剩餘有效期   {0}:{1:00}",left/60,left%60);
    }
    void Copy(string value,string name){
        if(String.IsNullOrEmpty(value))return;
        try{Clipboard.SetText(value);status.Text="已複製"+name+"。使用後請清除剪貼簿。";}catch{status.Text="剪貼簿忙碌，請再按一次。";}
    }
    void Open(string url){
        try{Process.Start(new ProcessStartInfo(url){UseShellExecute=true});}catch{status.Text="無法開啟瀏覽器，請自行前往 "+url;}
    }
    static Stream Resource(string name){return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);}
    static string ResourceText(string name){using(var r=new StreamReader(Resource(name)))return r.ReadToEnd();}
    static bool Login(){
        string dir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MoodleCloudMCP",Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string exe=Path.Combine(dir,"moodle-mcp.exe");
        try{
            using(var src=Resource("login"))using(var output=new FileStream(exe,FileMode.CreateNew,FileAccess.Write)){src.CopyTo(output);}
            using(var sha=SHA256.Create())using(var stream=File.OpenRead(exe)){
                if(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","")!=Digest)throw new InvalidDataException();
                var info=new ProcessStartInfo(exe,"auth login --url "+School){UseShellExecute=true,WorkingDirectory=dir};
                using(var child=Process.Start(info)){child.WaitForExit();return child.ExitCode==0;}
            }
        }finally{try{File.Delete(exe);Directory.Delete(dir);}catch(IOException){}catch(UnauthorizedAccessException){}}
    }
    static bool Code(string s){return s!=null&&Regex.IsMatch(s,@"\A[A-Za-z0-9_-]{43}\z");}
    static string Field(Dictionary<string,object> data,string key){return data.ContainsKey(key)?data[key] as string:null;}
    static async Task<Dictionary<string,object>> Post(string url,HttpContent body){
        using(body)using(var response=await Http.PostAsync(url,body)){
            response.EnsureSuccessStatusCode();
            return Json.Deserialize<Dictionary<string,object>>(await response.Content.ReadAsStringAsync());
        }
    }
    static HttpContent Body(object input){return new StringContent(Json.Serialize(input),Encoding.UTF8,"application/json");}
    bool Confirm(string text){return MessageBox.Show(this,text,Text,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes;}
    async Task Identify(bool fresh){
        if(unlink!=null&&!Confirm("切換帳號前，請先保存解除碼。繼續清除本畫面的配對資訊？"))return;
        if(fresh&&File.Exists(FilePath)&&!Confirm("登入工具會覆蓋此電腦原有的 Moodle 登入。確定繼續？"))return;
        owner=token=pair=unlink=null;clock.Stop();countdown.Text="";identity.Text="正在確認帳號…";SetBusy(true);
        status.Text=fresh?"請在登入視窗輸入學校帳號與密碼，無須輸入指令。":"正在向台科大確認登入…";
        try{
            if(fresh&&!await Task.Run((Func<bool>)Login)){status.Text="登入未完成。請檢查學校帳密及網路，再試一次。";return;}
            var local=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(FilePath));
            string t=Field(local,"token");
            if((Field(local,"url")??"").TrimEnd('/')!=School||t==null||!Regex.IsMatch(t,@"\A[a-zA-Z0-9]{32}\z"))throw new InvalidDataException();
            var account=await Post(School+"/webservice/rest/server.php",new FormUrlEncodedContent(new Dictionary<string,string>{{"wstoken",t},{"wsfunction","core_webservice_get_site_info"},{"moodlewsrestformat","json"}}));
            string name=Field(account,"username");
            if(String.IsNullOrEmpty(name)||name=="guest"||!account.ContainsKey("userid")||Convert.ToInt64(account["userid"])<=0||(Field(account,"siteurl")??"").TrimEnd('/')!=School)throw new InvalidDataException();
            owner=Convert.ToInt64(account["userid"]).ToString(System.Globalization.CultureInfo.InvariantCulture);identity.Text="Moodle ID  "+owner+"   |   "+name;token=t;
            status.Text=Gateway==null?"首次使用請按「雲端管理與自動部署」，已有服務請按「設定網址」。":"請核對帳號及網址 "+Gateway;
        }catch{status.Text="無法確認台科大登入。請檢查網路、登入視窗或重新登入。";}
        finally{if(token==null)identity.Text="尚未登入";SetBusy(false);}
    }
    async Task Issue(){
        if(token==null || (Gateway==null&&!Setup()))return;
        if(!Confirm(identity.Text+"\n\n同意傳送個人 Moodle Token 至以下專題服務嗎？\n"+Gateway+"\n\n服務以加密方式保存憑證，管理者可管理執行環境。僅指定的本人帳號可長期配對。學校密碼不會傳到專題服務。\n\n"+(unlink==null?"請確認這是本人帳號，且你信任服務管理者。":"新配對碼會取代目前畫面，請先保存上一組解除碼。")))return;
        SetBusy(true);status.Text="正在產生配對碼…";
        try{
            var watch=Stopwatch.StartNew();
            var data=await Post(Gateway+"/pair",Body(new{token=token}));
            string p=Field(data,"pair"),u=Field(data,"unlink");
            int ttl=Convert.ToInt32(data["expires_in"]);
            if(!Code(p)||!Code(u)||ttl<1||ttl>300)throw new InvalidDataException();
            pair=p;unlink=u;seconds=ttl-(int)watch.Elapsed.TotalSeconds-1;
            elapsed.Restart();TickClock();clock.Start();
            status.Text=(Object.Equals(data["persistent"],true)?"長期配對":"30 天配對")+"。請先複製配對碼完成授權，再複製並保存解除碼。";
        }catch{status.Text="取得配對碼失敗。請確認服務網址、部署時的數字 ID 與校方登入。";}
        finally{SetBusy(false);}
    }
    async Task Unlink(){
        if(Gateway==null&&!Setup())return;
        string s=undo.Text.Trim();
        if(!Code(s)){status.Text="請輸入 43 字元的解除碼。";return;}
        if(!Confirm("確定要撤銷此解除碼對應的平台連線？\n"+Gateway))return;
        SetBusy(true);
        try{
            using(var body=Body(new{unlink=s}))using(var response=await Http.PostAsync(Gateway+"/unlink",body)){
                if(response.StatusCode==HttpStatusCode.NoContent){
                    undo.Clear();status.Text="已解除此連線。其他連線不受影響。";
                    if(unlink==s){unlink=pair=null;clock.Stop();countdown.Text="";}
                }else status.Text="尚未解除。請確認解除碼及配對是否已完成。";
            }
        }catch{status.Text="連線失敗，請稍後重新確認。";}
        finally{SetBusy(false);}
    }
    [STAThread] static int Main(string[] args){
        ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        if(args.Length==1&&args[0]=="--self-test"){
            if(Resource("cloud")==null||!ResourceText("cloud").Contains("VERSION = '2.4.1'")||!ProjectValid("moodle-demo-123")||ProjectValid("bad;id")||SdkHash.Length!=64)return 6;
            using(var sha=SHA256.Create())using(var stream=Resource("login")){
                if(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","")!=Digest||!ResourceText("license").Contains("Copyright"))return 1;
            }
            if(Origin("https://moodle-private-oauth-123456789012.asia-east1.run.app/mcp")!="https://moodle-private-oauth-123456789012.asia-east1.run.app"||Origin("https://example.com/mcp")!=null||Origin("https://moodle-private-oauth-123456789012.asia-east1.run.app.evil.example")!=null||Resource("deploy").Length<10000)return 5;
            using(var f=new PairWindow()){
                if(f.issue.Enabled||f.copyPair.Enabled||f.copyUndo.Enabled)return 2;
                f.pair=new string('X',43);f.unlink=new string('Y',43);f.seconds=299;f.SetBusy(false);f.TickClock();
                if(!f.copyPair.Enabled||!f.copyUndo.Enabled||!Code(f.pair))return 3;
                f.seconds=0;f.TickClock();if(f.copyPair.Enabled||!f.copyUndo.Enabled)return 4;
            }
            return 0;
        }
        Application.Run(new PairWindow());return 0;
    }
}
