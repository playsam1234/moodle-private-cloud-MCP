"""Private Cloud desktop worker. stdout is a small, non-secret UI protocol."""
import base64
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

REGION = 'asia-east1'
LABEL = 'moodle-private-v1'
BACK, FRONT = 'moodle-private-mcp', 'moodle-private-oauth'
REPO = 'moodle-private'
VERSION = '2.4.1'


class Stop(Exception):
    pass


def need(ok, message):
    if not ok:
        raise Stop(message)


def progress(message):
    print(message, flush=True)


def cli(*args, data=None, missing=False):
    path = Path(sys.executable).resolve().parents[2] / 'lib' / 'gcloud.py'
    result = subprocess.run([sys.executable, '-E', '-s', '-X', 'utf8', str(path), *args, '--quiet'],
                            input=data or b'', capture_output=True, timeout=2100)
    if result.returncode:
        error = result.stderr.decode('utf8', 'replace')
        if missing and re.search(r'NOT_FOUND|not found|does not exist|No URLs matched|404\b|not exist', error, re.I):
            return None
        code = re.search(r'PERMISSION_DENIED|UNAUTHENTICATED|INVALID_ARGUMENT|ALREADY_EXISTS|NOT_FOUND|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|BILLING_DISABLED', error)
        raise Stop('Google 操作失敗：' + ' '.join(args[:2]) + ' (' +
                   (code[0] if code else str(result.returncode)) + ')。請核對帳號、權限及 Cloud Build 紀錄。')
    return result.stdout.decode('utf8').strip()


def retry(fn):
    for delay in (2, 4, 8, 16, 30, None):
        try:
            return fn()
        except (Stop, OSError):
            if delay is None:
                raise
            time.sleep(delay)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def http(url, expected, payload=None, jwt=None):
    headers = {}
    if jwt:
        headers = {'Authorization': 'Bearer ' + jwt, 'x-moodle-subject': '1',
                   'x-moodle-credential': '0'*32, 'Accept': 'application/json, text/event-stream',
                   'Content-Type': 'application/json'}
    req = urllib.request.Request(url, payload, headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=30) as response:
            need(response.status == expected, '服務回應狀態異常')
            return json.load(response)
    except urllib.error.HTTPError as exc:
        need(exc.code == expected, '服務回應 HTTP ' + str(exc.code))


class Cloud:
    def __init__(self, project, owner):
        need(re.fullmatch('[a-z][a-z0-9-]{4,28}[a-z0-9]', project), '專案 ID 格式錯誤')
        need(re.fullmatch('[1-9][0-9]{0,15}', owner), 'Moodle ID 格式錯誤')
        self.project, self.owner = project, owner
        self.region = '--region=' + REGION
        self.location = '--location=' + REGION

    def gc(self, *args, **kw):
        return cli(*args, '--project=' + self.project, **kw)

    def obj(self, *args):
        value = self.gc(*args, '--format=json', missing=True)
        return None if value is None else json.loads(value)

    def account(self, name):
        return name + '@' + self.project + '.iam.gserviceaccount.com'

    def check_services(self, mode):
        names = set(self.gc('run', 'services', 'list', self.region,
                            '--format=value(metadata.name)').splitlines())
        found = []
        for name in (FRONT, BACK):
            if name not in names:
                continue
            svc = self.obj('run', 'services', 'describe', name, self.region)
            need(svc and svc['metadata'].get('labels', {}).get('managed-by') == LABEL,
                 '同名服務不屬於本工具，已停止')
            spec = svc['spec']['template']['spec']
            env = {item['name']: item.get('value') for item in spec['containers'][0]['env']}
            need(env.get('MOODLE_OWNER_ID') == self.owner and env.get('ISSUER') == self.issuer
                 and spec.get('serviceAccountName') == self.account(name),
                 '服務擁有者、網址或服務帳戶不符，已停止')
            found.append(name)
        if mode in ('update', 'health'):
            need(len(found) == 2, '找不到完整部署，請核對專案或選擇自動部署修復')
        return found

    def provision(self, update):
        gc = self.gc
        builder = 'moodle-private-build'
        for name in (BACK, FRONT, builder):
            acc = self.obj('iam', 'service-accounts', 'describe', self.account(name))
            if acc is None:
                need(not update or name == builder, '缺少原服務帳戶')
                gc('iam', 'service-accounts', 'create', name, '--display-name='+LABEL+'-'+name)
            else:
                need(acc.get('displayName') == LABEL+'-'+name, '服務帳戶名稱衝突')
        repo = self.obj('artifacts', 'repositories', 'describe', REPO, self.location)
        if repo is None:
            gc('artifacts', 'repositories', 'create', REPO, self.location,
               '--repository-format=docker', '--description='+LABEL)
        else:
            need(repo.get('description') == LABEL, '映像庫名稱衝突')
        member = '--member=serviceAccount:' + self.account(builder)
        retry(lambda: gc('artifacts', 'repositories', 'add-iam-policy-binding', REPO,
                         self.location, member, '--role=roles/artifactregistry.writer'))
        with tempfile.TemporaryDirectory() as tmp:
            for staging in (True, False):
                uri = 'gs://' + self.bucket + ('-build' if staging else '')
                obj = self.obj('storage', 'buckets', 'describe', uri, '--raw')
                if obj is None:
                    need(staging or not update, '找不到原配對儲存桶，停止更新')
                    gc('storage', 'buckets', 'create', uri, self.location, '--uniform-bucket-level-access',
                       '--public-access-prevention', '--labels=managed_by='+LABEL)
                    obj = self.obj('storage', 'buckets', 'describe', uri, '--raw')
                need(obj and obj.get('labels', {}).get('managed_by') == LABEL and
                     str(obj.get('projectNumber', obj.get('project_number'))) == self.number,
                     '儲存桶標記或專案編號不符')
                condition = {'age': 1} if staging else {'age': 32, 'matchesPrefix': list('0123456789abcdef')}
                rule = Path(tmp)/'lifecycle.json'
                rule.write_text(json.dumps({'rule':[{'action':{'type':'Delete'}, 'condition':condition}]}))
                gc('storage', 'buckets', 'update', uri, '--public-access-prevention', '--lifecycle-file='+str(rule))
                retry(lambda: gc('storage', 'buckets', 'add-iam-policy-binding', uri,
                      member if staging else '--member=serviceAccount:'+self.account(FRONT),
                      '--role=roles/storage.objectViewer' if staging else '--role=roles/storage.objectUser'))
        for name in ('moodle-private-vault', 'moodle-private-signing'):
            obj = self.obj('secrets', 'describe', name)
            if obj is None:
                need(not update, '找不到原金鑰，停止更新')
                gc('secrets', 'create', name, '--replication-policy=automatic',
                   '--labels=managed_by='+LABEL, '--data-file=-', data=secrets.token_urlsafe(32).encode())
            else:
                need(obj.get('labels', {}).get('managed_by') == LABEL, '金鑰名稱衝突')
            retry(lambda: gc('secrets', 'add-iam-policy-binding', name,
                             '--member=serviceAccount:'+self.account(FRONT), '--role=roles/secretmanager.secretAccessor'))

    def build(self):
        tag = 'v' + VERSION + '-' + secrets.token_hex(6)
        images = [f'{REGION}-docker.pkg.dev/{self.project}/{REPO}/{part}:{tag}'
                  for part in ('service', 'oauth-gateway')]
        config = {'steps': [{'name': 'gcr.io/cloud-builders/docker',
                             'args': ['build', '-t', image, part], 'waitFor':['-']}
                            for image, part in zip(images, ('service', 'oauth-gateway'))],
                  'images': images, 'options': {'logging': 'NONE'},
                  'serviceAccount': 'projects/'+self.project+'/serviceAccounts/'+self.account('moodle-private-build')}
        uri = 'gs://' + self.bucket + '-build/' + tag + '.tar.gz'
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)/'build.json'
            cfg.write_text(json.dumps(config))
            archive = Path(tmp)/'source.tar.gz'
            package = Path(__file__).with_name('MoodleDeploy.sh').read_bytes()
            archive.write_bytes(base64.b64decode(package.split(b"'MOODLE_PAYLOAD'\n",1)[1].split(b'\nMOODLE_PAYLOAD\n',1)[0]))
            self.gc('storage','cp',str(archive),uri)
            try:
                status = self.gc('builds','submit',uri,self.region,'--config='+str(cfg),
                                 '--suppress-logs','--format=value(status)')
                need(status == 'SUCCESS', '映像建置未成功，請檢查 Cloud Build')
            finally:
                try:
                    self.gc('storage','rm',uri)
                except Stop:
                    progress('建置來源將由儲存桶生命週期清除')
        return images

    def deploy(self, images):
        common = [self.region, '--platform=managed', '--update-labels=managed-by='+LABEL,
                  '--min-instances=0','--max-instances=3','--memory=512Mi','--timeout=300',
                  '--concurrency=8','--port=8080']
        env = '--set-env-vars=ISSUER='+self.issuer+',MOODLE_OWNER_ID='+self.owner
        progress('4/6  部署私有後端')
        self.gc('run','deploy',BACK,*common,'--image='+images[0],'--service-account='+self.account(BACK),
                '--no-allow-unauthenticated',env+',MCP_CLOUD_HOST='+self.host)
        self.gc('run','services','add-iam-policy-binding',BACK,self.region,
                '--member=serviceAccount:'+self.account(FRONT),'--role=roles/run.invoker')
        progress('5/6  部署 OAuth 入口')
        self.gc('run','deploy',FRONT,*common,'--image='+images[1],'--service-account='+self.account(FRONT),
                '--allow-unauthenticated',env+',UPSTREAM=https://'+self.host+',BUCKET='+self.bucket,
                '--set-secrets=VAULT_KEY=moodle-private-vault:latest,SIGNING_KEY=moodle-private-signing:latest')

    def health(self):
        meta = http(self.issuer+'/.well-known/oauth-authorization-server',200)
        need(meta['issuer'] == self.issuer and 'moodle.submit' in meta.get('scopes_supported',[]), 'OAuth 權限異常')
        http(self.issuer+'/mcp',401,b'')
        endpoint = 'https://'+self.host+'/mcp'
        http(endpoint,403,b'')
        jwt = self.gc('auth','print-identity-token')
        def rpc(method, params):
            payload = json.dumps({'jsonrpc':'2.0','id':1,'method':method,'params':params}).encode()
            return http(endpoint,200,payload,jwt)['result']
        version = rpc('initialize',{'protocolVersion':'2025-03-26','clientInfo':{'name':'check','version':'1'},'capabilities':{}})['serverInfo']['version']
        tools = {v['name'] for v in rpc('tools/list',{})['tools']}
        need(len(tools)==47 and {'read_course_file','export_course_file','submit_assignment','upload_assignment_files'} <= tools, '工具清單不符')
        need(re.fullmatch(r'\d+\.\d+\.\d+',version), '版本格式錯誤')
        progress('OAuth、401/403 防護及 47 個工具正常，後端版本 '+version)
        return version

    def run(self, mode):
        need(mode in ('create','deploy','update','health','remove'), '未知操作')
        if mode == 'create':
            progress('建立 Google Cloud 專案')
            cli('projects','create',self.project,'--name=Moodle Private Cloud')
        self.number = self.gc('projects','describe',self.project,'--format=value(projectNumber)')
        need(re.fullmatch('[1-9][0-9]{5,19}',self.number), '無法確認專案編號')
        suffix = '-'+self.number+'.'+REGION+'.run.app'
        self.host = BACK + suffix
        self.issuer = 'https://'+FRONT+suffix
        self.bucket = REPO+'-'+self.number+'-'+REGION
        if mode in ('create','deploy','update'):
            if mode == 'create' or self.gc('billing','projects','describe',self.project,'--format=value(billingEnabled)').lower()!='true':
                progress('BILLING')
                raise Stop('請連結計費帳戶，再以相同 ID 按「自動部署」。')
            progress('1/6  啟用所需 API')
            self.gc('services','enable',*[s+'.googleapis.com' for s in
                    ('run','cloudbuild','artifactregistry','secretmanager','iam','storage','cloudresourcemanager')])
        found = self.check_services(mode)
        if mode == 'remove':
            for name in found:
                progress('解除 '+name)
                self.gc('run','services','delete',name,self.region)
            need(not self.check_services(mode), '仍有服務未解除，請重新檢查')
            progress('REMOVED '+self.issuer)
            return
        if mode != 'health':
            progress('2/6  檢查服務帳戶、私有儲存桶及金鑰')
            self.provision(mode=='update' or bool(found))
            progress('3/6  Cloud Build 建置中，這可能需要數分鐘')
            self.deploy(self.build())
            progress('6/6  驗證服務與工具')
            need(retry(self.health)==VERSION, '服務版本不符，請核對流量分配')
            progress('URL '+self.issuer)
        else:
            self.health()


if __name__ == '__main__':
    try:
        mode, project, owner = sys.argv[1:]
        cloud = Cloud(project, owner)
        progress('正在確認 Google 帳號，必要時請在瀏覽器完成登入')
        account = cli('auth','list','--filter=status:ACTIVE','--format=value(account)')
        if not account or mode == 'login':
            cli('auth','login','--launch-browser')
            account = cli('auth','list','--filter=status:ACTIVE','--format=value(account)')
        need(re.fullmatch(r'[^\s]+@[^\s]+',account),'沒有有效 Google 帳號')
        progress('ACCOUNT '+account)
        if mode != 'login' and input() == 'YES':
            cloud.run(mode)
    except Stop as exc:
        progress(str(exc))
        sys.exit(1)
    except Exception as exc:
        progress('操作未完成，請檢查網路、CLI 及專案權限。'+type(exc).__name__)
        sys.exit(1)
