"""Offline tests. Never contact Google or Moodle."""
from pathlib import Path
from unittest import TestCase, main, mock
import json
import tarfile
import cloud


class DesktopTests(TestCase):
    def setUp(self):
        self.worker = cloud.Cloud('demo-123','451')
        self.services = {}
        self.commands = []
        self.objects = {}
        self.checked = []
        self.billing = 'True'
        for key, value in [('cli',self.cli), ('http',self.http), ('progress',self.checked.append),
                           ('__file__',str(Path(__file__).resolve().parents[1]/'dist/cloud.py'))]:
            patch = mock.patch.object(cloud,key,value)
            patch.start()
            self.addCleanup(patch.stop)

    def http(self,url,status,payload=None,jwt=None):
        if '.well-known' in url:
            return {'issuer':self.worker.issuer,'scopes_supported':['moodle.submit']}
        if not jwt:
            self.assertEqual(status,401 if 'oauth' in url else 403)
            return
        self.assertEqual(jwt,'test-only')
        self.assertEqual(status,200)
        if json.loads(payload)['method']=='initialize':
            return {'result':{'serverInfo':{'version':cloud.VERSION}}}
        return {'result':{'tools':[{'name':n} for n in ['submit_assignment','upload_assignment_files','read_course_file','export_course_file',*range(43)]]}}

    def cli(self,*args,**kwargs):
        self.commands.append(args)
        cmd = ' '.join(args[:2])
        if cmd=='projects describe':return '123456789012'
        if cmd=='billing projects':return self.billing
        if cmd=='run services':
            if args[2]=='list': return '\n'.join(self.services)
            if args[2]=='describe':return json.dumps(self.services[args[3]])
            if args[2]=='delete': del self.services[args[3]]
        if cmd=='run deploy':
            name=args[2]
            self.assertIn('--no-allow-unauthenticated' if name==cloud.BACK else '--allow-unauthenticated',args)
            self.services[name]={'metadata':{'labels':{'managed-by':cloud.LABEL}},
              'spec':{'template':{'spec':{'serviceAccountName':self.worker.account(name),
              'containers':[{'env':[{'name':'ISSUER','value':self.worker.issuer},
              {'name':'MOODLE_OWNER_ID','value':self.worker.owner}]}]}}}}
        if cmd=='storage cp':
            with tarfile.open(args[2]) as tar:
                names=tar.getnames()
                self.assertIn('oauth-gateway/direct.js',names)
                self.assertIn('service/files.js',names)
                self.assertEqual(len(names),19)
                self.assertFalse(any('credentials' in n for n in names))
        if cmd=='builds submit':
            cfg=json.loads(Path(next(s.split('=',1)[1] for s in args if s.startswith('--config='))).read_text())
            self.assertEqual(len(cfg['images']),2)
            self.assertIn('-build/',args[2])
            self.assertIn('moodle-private-build@',cfg['serviceAccount'])
            return 'SUCCESS'
        if cmd=='auth print-identity-token':return 'test-only'
        if 'describe' in args and args[0] in ('iam','storage','secrets','artifacts'):
            key=args[args.index('describe')+1]
            return json.dumps(self.objects[key]) if key in self.objects else None
        if 'create' in args and args[0] in ('iam','storage','secrets','artifacts'):
            key=args[args.index('create')+1]
            if args[0]=='iam':
                self.objects[self.worker.account(key)]={'displayName':cloud.LABEL+'-'+key}
            else:
                self.objects[key]={'labels':{'managed_by':cloud.LABEL},'description':cloud.LABEL,'projectNumber':'123456789012'}
            if args[0]=='secrets':self.assertEqual(len(kwargs['data']),43)
        return ''

    def test_lifecycle(self):
        self.worker.run('deploy')
        self.assertIn('URL https://moodle-private-oauth-123456789012.asia-east1.run.app',self.checked)
        self.commands.clear()
        self.worker.run('health')
        self.assertFalse(any(set(a)&{'deploy','create','delete','update','enable'} for a in self.commands))
        self.worker.run('update')
        self.assertFalse(any('create' in a for a in self.commands))
        self.worker.run('remove')
        self.assertFalse(self.services)
        self.assertEqual([a[3] for a in self.commands if 'delete' in a],[cloud.FRONT,cloud.BACK])
        self.worker.run('remove')

    def test_project_and_billing(self):
        self.billing='False'
        with self.assertRaises(cloud.Stop):self.worker.run('create')
        self.assertEqual(self.commands[0][:2],('projects','create'))
        self.assertIn('BILLING',self.checked)
        self.assertFalse(self.services)
        with self.assertRaises(cloud.Stop):self.worker.run('deploy')
        self.assertFalse(self.services)

    def test_wrong_owner_or_unmanaged(self):
        self.worker.run('deploy')
        self.commands.clear()
        with self.assertRaises(cloud.Stop):cloud.Cloud('demo-123','452').run('remove')
        self.services[cloud.BACK]['metadata']['labels']={}
        for mode in ('update','remove'):
            with self.assertRaises(cloud.Stop):self.worker.run(mode)
        self.assertFalse(any('delete' in a or 'deploy' in a for a in self.commands))

    def test_missing_key(self):
        self.worker.run('deploy')
        del self.objects['moodle-private-vault']
        self.commands.clear()
        with self.assertRaises(cloud.Stop):self.worker.run('update')
        self.assertFalse(any('create' in a or 'deploy' in a for a in self.commands))

    def test_reject_invalid_inputs(self):
        for project in ('A','bad;id','--help','demo-123\n'):
            with self.assertRaises(cloud.Stop):cloud.Cloud(project,'451')
        with self.assertRaises(cloud.Stop):cloud.Cloud('demo-123','0')
        with self.assertRaises(cloud.Stop):self.worker.run('destroy')
        self.assertFalse(self.commands)


if __name__ == '__main__':
    main()
