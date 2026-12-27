"""Fixed local Docker policy and least-scope GitHub API client (stdlib + openssl + gh)."""
import base64
import http.client
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

from concurrent.futures import ThreadPoolExecutor

from release import (SERVICES, REPOSITORY, WORKFLOW, Rejected, _SHA, canonical, describe, digest,
                     fingerprint, image_set, is_web, require, require_web_change, service_shas, validate,
                     verify_evidence, verify_run)


def command(args, *, env=None, input=None, timeout=180):
    result=subprocess.run(args,input=input,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    require(result.returncode==0,'external command failed')
    return result.stdout


def protected(path, directory=False):
    path=Path(path)
    info=path.lstat()
    require(not stat.S_ISLNK(info.st_mode) and info.st_uid==0 and not info.st_mode & 0o022,
            'operator files must be root owned, non-symlink and not group/world writable')
    require(info.st_mode & 0o077 == 0 if not directory else True,'configuration must be private')
    return path


def load_local_config(path):
    """Protected policy and journal location only: enough for local pause/status. No credential,
    token-expiry or disk-space preflight, so those controls work during an outage or low disk."""
    protected(path)
    config=json.loads(Path(path).read_text())
    require(isinstance(config,dict),'invalid configuration')
    for key in ('install_dir','state_dir','app_env','bootstrap_file','smoke_config','docker_config'):
        require(isinstance(config.get(key),str) and Path(config[key]).is_absolute(),'fixed absolute configuration paths required')
    protected(config['install_dir'],directory=True)
    if Path(config['state_dir']).exists(): protected(config['state_dir'],directory=True)
    require(config.get('project')=='moss','production Compose project must remain moss')
    require(config.get('repository')==REPOSITORY,'fixed repository')
    return config


def load_config(path):
    """Full external preflight for anything that reads GitHub, drives Docker or re-enables automation."""
    config=load_local_config(path)
    for key in ('app_env','bootstrap_file','smoke_config'):
        protected(config[key])
    require(config.get('auth_mode') in ('app','token'),'explicit GitHub auth mode required')
    if config['auth_mode']=='app': protected(config['app_private_key'])
    else:
        protected(config['token_file'])
        require(type(config.get('token_expires_at')) is int and config['token_expires_at']>time.time(),
                'scoped bearer token expiration absent or expired')
    fingerprint(config['public_config'])
    require(shutil.disk_usage(config['state_dir']).free >= config['minimum_free_bytes'],'insufficient free disk')
    # The service must be installed outside the application checkout; every executable is admin owned.
    for file in Path(config['install_dir']).rglob('*'):
        info=file.lstat()
        require(info.st_uid==0 and not info.st_mode & 0o022 and not file.is_symlink(),'untrusted installation file')
    return config


class GitHub:
    def __init__(self,config): self.config=config; self.token=None; self.expires=0
    def request(self,path,body=None,token=None):
        require(path.startswith('/') and not path.startswith('//'),'invalid API path')
        if token is None: token=self.credentials()
        req=urllib.request.Request('https://api.github.com'+path,
            data=None if body is None else canonical(body),
            headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.github+json',
                     'X-GitHub-Api-Version':'2022-11-28','User-Agent':'moss-deploy/1'},
            method='GET' if body is None else 'POST')
        with urllib.request.urlopen(req,timeout=30) as response:
            return json.load(response)
    def credentials(self):
        if self.config['auth_mode']=='token':
            require(self.config['token_expires_at']>time.time()+60,'scoped bearer token expired or expiring')
            token=Path(self.config['token_file']).read_text().strip()
            require(token and '\n' not in token,'invalid scoped bearer token file')
            return token  # reload protected file on every request to permit rotation without restart
        if self.token and time.time()<self.expires: return self.token
        def encoded(value): return base64.urlsafe_b64encode(canonical(value)).rstrip(b'=')
        now=int(time.time())
        payload=encoded({'alg':'RS256','typ':'JWT'})+b'.'+encoded({'iat':now-60,'exp':now+540,'iss':self.config['app_id']})
        signature=command(['openssl','dgst','-sha256','-sign',self.config['app_private_key']],input=payload)
        jwt=(payload+b'.'+base64.urlsafe_b64encode(signature).rstrip(b'=')).decode()
        response=self.request('/app/installations/'+str(int(self.config['installation_id']))+'/access_tokens',
                              {'repositories':['moss'],'permissions':{'contents':'read','actions':'read',
                               'deployments':'write','attestations':'read'}},token=jwt)
        self.token=response['token']; self.expires=now+3000
        return self.token
    def repo(self,path,body=None): return self.request('/repos/'+REPOSITORY+path,body)
    def pages(self,path,key=None):
        result=[]
        for page in range(1,101):
            data=self.repo(path+('&' if '?' in path else '?')+f'per_page=100&page={page}')
            values=data if key is None else data[key]; result.extend(values)
            if len(values)<100: return result
        raise Rejected('pagination limit exceeded')
    def main_sha(self): return self.repo('/git/ref/heads/main')['object']['sha']
    def latest(self,known=()):
        """Newest non-terminal deploy request. IDs already terminal in the local journal (`known`) need no
        status request, so a short poll interval stays within the API rate limit."""
        known={str(ident) for ident in known}
        deployments=self.repo('/deployments?environment=production&task=deploy&per_page=30')
        for deployment in deployments:
            # Never trust server-side filtering alone.
            if deployment.get('environment')!='production' or deployment.get('task')!='deploy': continue
            if str(deployment.get('id')) in known: continue
            statuses=self.repo(f"/deployments/{deployment['id']}/statuses?per_page=1")
            if statuses and statuses[0]['state'] in ('success','failure','error','inactive'): continue
            return deployment
        return None
    def report(self,value):
        self.repo(f"/deployments/{int(value['id'])}/statuses",{'state':value['state'],
            'environment':'production','auto_inactive':False,'description':describe(value)})
    def verify(self,manifest,directory):
        run=self.repo(f"/actions/runs/{manifest['run_id']}/attempts/{manifest['run_attempt']}")
        jobs=self.pages(f"/actions/runs/{manifest['run_id']}/attempts/{manifest['run_attempt']}/jobs",'jobs')
        verify_run(manifest,run,jobs)
        artifacts=self.pages(f"/actions/runs/{manifest['run_id']}/artifacts",'artifacts')
        matches=[a for a in artifacts if a['name']==f"release-evidence-{manifest['run_attempt']}" and not a['expired']]
        require(len(matches)==1,'missing unique release evidence')
        # GitHub archive redirect can point to object storage; urllib removes Authorization on cross-host redirects below.
        class Redirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,req,fp,code,msg,headers,newurl):
                redirected=super().redirect_request(req,fp,code,msg,headers,newurl)
                if redirected: redirected.remove_header('Authorization')
                return redirected
        url='https://api.github.com/repos/'+REPOSITORY+f"/actions/artifacts/{matches[0]['id']}/zip"
        req=urllib.request.Request(url,headers={'Authorization':'Bearer '+self.credentials(),'User-Agent':'moss-deploy/1'})
        archive=Path(directory)/'evidence.zip'
        with urllib.request.build_opener(Redirect()).open(req,timeout=60) as response:
            content=response.read(1048577)
        require(len(content)<=1048576,'oversized evidence archive'); archive.write_bytes(content)
        with zipfile.ZipFile(archive) as zipped:
            require(zipped.namelist()==['evidence.json'],'unexpected evidence archive content')
            info=zipped.getinfo('evidence.json'); require(info.file_size<131072,'oversized evidence')
            evidence_file=Path(directory)/'evidence.json'; evidence_file.write_bytes(zipped.read(info))
        self.attest(str(evidence_file),manifest['sha'])
        evidence=json.loads(evidence_file.read_text()); verify_evidence(manifest,evidence)
        return evidence
    def compare(self,base,head):
        require(_SHA.fullmatch(base or '') and _SHA.fullmatch(head or ''),'invalid compare SHAs')
        return self.repo(f'/compare/{base}...{head}?per_page=100')
    def verify_web(self,manifest):
        """Web-only request: the exact run passed every web gate, and GitHub's own compare (not the payload)
        proves that nothing outside web/ changed since the recorded baseline source."""
        run=self.repo(f"/actions/runs/{manifest['run_id']}/attempts/{manifest['run_attempt']}")
        jobs=self.pages(f"/actions/runs/{manifest['run_id']}/attempts/{manifest['run_attempt']}/jobs",'jobs')
        verify_run(manifest,run,jobs)
        require_web_change(self.compare(manifest['baseline_sha'],manifest['sha']),manifest['baseline_sha'])
    def attest(self,subject,sha):
        require(isinstance(sha,str) and _SHA.fullmatch(sha),'attestation needs the exact source SHA')
        env={'PATH':os.environ.get('PATH','/usr/bin:/bin'),'HOME':self.config['state_dir'],
             'GH_TOKEN':self.credentials(),'DOCKER_CONFIG':self.config['docker_config'],
             'GH_CONFIG_DIR':str(Path(self.config['state_dir'])/'gh'),
             'XDG_STATE_HOME':self.config['state_dir'],
             'XDG_CACHE_HOME':str(Path(self.config['state_dir'])/'cache'),
             'GH_PROMPT_DISABLED':'1','GH_NO_UPDATE_NOTIFIER':'1'}
        command([str(Path(self.config['install_dir'])/'bin/gh'),'attestation','verify',subject,'--repo',REPOSITORY,
                 '--signer-workflow',REPOSITORY+'/'+WORKFLOW,'--signer-digest',sha,
                 '--source-ref','refs/heads/main','--source-digest',sha,
                 '--deny-self-hosted-runners'],env=env,timeout=180)


# Fixed loopback routes (approved topology). Any HTTP answer below 500 proves the listener serves requests.
READINESS=(('server','http://127.0.0.1:8080/health'),('sync','http://127.0.0.1:1234/'),('web','http://127.0.0.1:3001/'))
# Server start includes Flyway. Beyond this budget the schema is UNKNOWN: writers stop, intervention.
SERVER_START_SECONDS=660
CLIENT_START_SECONDS=120
# The compose CLI needs time beyond its own --wait-timeout to create/start containers and report; the
# subprocess deadline must never cut the wait short.
COMPOSE_GRACE_SECONDS=90


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None


class Runtime:
    def __init__(self,config,github):
        self.config=config; self.github=github; self.evidence=None; self.before=None
        self.current=None; self.selected=None
        self.env={k:os.environ[k] for k in ('PATH','HOME') if k in os.environ}
        self.env['DOCKER_CONFIG']=config['docker_config']
        if config.get('install_dir'): self.env['PATH']=str(Path(config['install_dir'])/'bin')+':'+self.env.get('PATH','/usr/bin:/bin')
    def main_sha(self): return self.github.main_sha()
    def compose(self,*args,release=None,timeout=600):
        release=release or self.selected or self.current
        require(release is not None,'no fixed image selection')
        with tempfile.TemporaryDirectory(prefix='moss-compose-') as directory:
            env_file=Path(directory)/'release.env'
            # Each service runs with the SHA its image was built from (its healthcheck requires that);
            # a web release keeps the baseline server/sync images and therefore their SHAs.
            shas=service_shas(release)
            env_file.write_text('\n'.join([f'{s.upper()}_IMAGE={release["images"][s]}' for s in SERVICES]+
                                          [f'{s.upper()}_RELEASE_SHA={shas[s] or "unknown-bootstrap"}' for s in SERVICES])+'\n')
            return command(['docker','compose','--project-name',self.config['project'],
                            '--env-file',self.config['app_env'],'--env-file',str(env_file),
                            '-f',str(Path(self.config['install_dir'])/'deploy/compose.runtime.yml'),*args],
                           env=self.env,timeout=timeout)
    def container(self,service):
        raw=command(['docker','ps','-aq','--filter','label=com.docker.compose.project='+self.config['project'],
                     '--filter','label=com.docker.compose.service='+service],env=self.env).decode().split()
        require(len(raw)==1,'expected one existing container: '+service)
        return raw[0]
    def inspect(self,service):
        projection='{{json .State}}\n{{json .Mounts}}\n{{json .NetworkSettings.Networks}}\n{{json .Image}}\n{{json .HostConfig.PortBindings}}'
        values=command(['docker','inspect','--format',projection,self.container(service)],env=self.env).decode().splitlines()
        state,mounts,networks,image,ports=map(json.loads,values)
        return {'state':state,'mounts':mounts,'networks':networks,'image':image,'ports':ports}
    METADATA_SQL=(b"SELECT coalesce(json_agg(t), '[]'::json) FROM "
                  b"(SELECT version, checksum, success FROM flyway_schema_history ORDER BY installed_rank) t;\n")
    def metadata(self):
        # SQL travels on stdin; the fixed shell script only expands the container's own
        # credential variables, so no SQL quoting is nested inside shell or Python quoting.
        result=command(['docker','exec','-i',self.container('postgres'),'sh','-c',
                        'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                       input=self.METADATA_SQL,env=self.env)
        try: value=json.loads(result)
        except ValueError: raise Rejected('Flyway metadata unreadable') from None
        require(isinstance(value,list) and value,'Flyway state unknown or empty')
        for row in value:
            require(isinstance(row,dict) and set(row)=={'version','checksum','success'}
                    and isinstance(row['version'],str) and row['version']
                    and (row['checksum'] is None or type(row['checksum']) is int)
                    and row['success'] is True,'Flyway state unknown or failed')
        return value
    def topology(self):
        result={}
        for service in (*SERVICES,'postgres'):
            value=self.inspect(service)
            result[service]={'mounts':sorted([m['Type'],m.get('Name',''),m['Destination']] for m in value['mounts']),
                             'networks':sorted(value['networks']), 'ports':value['ports']}
            if service=='postgres': result[service]['image']=value['image']
        return result
    def bootstrap(self,baseline):
        require(set(baseline)=={'images','sha','bootstrap','config_sha256'},'invalid bootstrap contract')
        require(baseline['sha'] is None and baseline['bootstrap'] is True,'unknown baseline source must remain unknown')
        image_set(baseline['images'])
        require(baseline['config_sha256']==fingerprint(self.config['public_config']),'bootstrap config mismatch')
        require(self.topology()==self.config['topology'],'bootstrap topology mismatch')
        require(digest(self.metadata())==self.config['bootstrap_migrations_sha256'],'bootstrap migration mismatch')
        for service,image in baseline['images'].items():
            identity=command(['docker','image','inspect',image,'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'bootstrap registry mapping not current image ID')
    def smoke_credentials(self):
        value=json.loads(Path(self.config['smoke_config']).read_text())
        require(value.get('dedicated_account') is True,'dedicated smoke account acknowledgment required')
        require(all(isinstance(value.get(key),str) and value[key].strip() for key in ('email','password','board_id','web_url')),
                'dedicated smoke credentials/board missing')
        require(value.get('public_config')==self.config['public_config'],'smoke public config mismatch')
        return value
    def prepare(self,m,current,pull=True):
        validate(m); self.current=current
        self.smoke_credentials()
        self.verify_public_environment(json.loads(self.compose('config','--format','json',release=m)))
        require(m['config_sha256']==fingerprint(self.config['public_config'])==current['config_sha256'],'public config mismatch')
        require(self.topology()==self.config['topology'],'runtime topology differs from approved baseline')
        for service,image in current['images'].items():
            identity=command(['docker','image','inspect',image,'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'running baseline image mismatch')
        with tempfile.TemporaryDirectory(prefix='moss-evidence-') as directory:
            self.evidence=self.github.verify(m,directory)
        self.before=self.metadata()
        # EXACT rehearsed histories only: the baseline, or the candidate's own history (left applied by a
        # supported rollback of a release with the same migration set; previous->candidate->previous was
        # rehearsed on it). Never a prefix/subset, successful rows alone, or a checksum-drifted variant.
        require(self.before in (self.evidence['migrations']['baseline'],self.evidence['migrations']['candidate']),
                'live migration history is neither the rehearsed baseline nor candidate')
        if pull:
            # Prove dedicated login/board/public routes while the baseline is still serving.
            self.smoke(current)
            for service,image in m['images'].items(): self.pull_verified(image,m['sha'],m['platform'])
            # Verify rollback images remain available without a registry dependency during downtime.
            for image in current['images'].values(): command(['docker','image','inspect',image,'--format','{{.Id}}'],env=self.env)
            require(shutil.disk_usage(self.config['state_dir']).free>=self.config['minimum_free_bytes'],'disk insufficient after pulls')
    def pull_verified(self,image,sha,platform):
        """Signed provenance first, then the pull, then the OCI source/revision labels and platform."""
        self.github.attest('oci://'+image,sha)
        command(['docker','pull','--platform','linux/amd64',image],env=self.env,timeout=600)
        data=json.loads(command(['docker','image','inspect',image,'--format',
            '{{json .Architecture}}\n{{json .Os}}\n{{json .Config.Labels}}'],env=self.env).decode().splitlines()[2])
        require(data.get('org.opencontainers.image.revision')==sha
                and data.get('org.opencontainers.image.source')=='https://github.com/'+REPOSITORY,'image source label mismatch')
        platform_seen=command(['docker','image','inspect',image,'--format','{{.Os}}/{{.Architecture}}'],env=self.env).decode().strip()
        require(platform_seen==platform,'image platform mismatch')

    def prepare_web(self,m,current,pull=True):
        """Web-only preflight. Nothing here stops, starts or touches server, sync or the database."""
        validate(m); require(is_web(m),'not a web release'); self.current=current
        require(not current.get('bootstrap') and current.get('sha')==m['baseline_sha']
                and current['images']==m['baseline'],'web release baseline is not the recorded current release')
        require(all(service_shas(current)[s]==m['service_shas'][s] for s in SERVICES if s!='web'),
                'web release server/sync SHAs differ from the running release')
        self.smoke_credentials()
        self.verify_public_environment(json.loads(self.compose('config','--format','json',release=m)))
        require(m['config_sha256']==fingerprint(self.config['public_config'])==current['config_sha256'],'public config mismatch')
        require(self.topology()==self.config['topology'],'runtime topology differs from approved baseline')
        for service,image in current['images'].items():
            identity=command(['docker','image','inspect',image,'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'running baseline image mismatch')
        self.github.verify_web(m)
        if pull:
            # The baseline smoke (before any replacement) runs while the one new image downloads.
            with ThreadPoolExecutor(max_workers=1) as pool:
                baseline_smoke=pool.submit(self.smoke,current)
                try: self.pull_verified(m['images']['web'],m['sha'],m['platform'])
                finally: baseline_smoke.result()
            # The previous web image must stay local: it is the automatic rollback target.
            command(['docker','image','inspect',current['images']['web'],'--format','{{.Id}}'],env=self.env)
            require(shutil.disk_usage(self.config['state_dir']).free>=self.config['minimum_free_bytes'],'disk insufficient after pulls')
    def prepare_web_rollback(self,current,previous):
        """Operator restore of the previous web image for a web release; server/sync stay untouched."""
        validate(current); require(is_web(current),'not a web release'); self.current=current
        self.smoke_credentials()
        require(current['baseline']==previous['images'],'recorded rollback images differ from the web release baseline')
        require(all(service_shas(previous)[s]==service_shas(current)[s] for s in SERVICES if s!='web'),
                'web rollback would change server/sync')
        require(self.topology()==self.config['topology'],'runtime topology differs from baseline')
        require(current['config_sha256']==previous['config_sha256']==fingerprint(self.config['public_config']),
                'configuration rollback unsupported')
        for service in SERVICES:
            identity=command(['docker','image','inspect',current['images'][service],'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'running release differs from recorded current')
        command(['docker','image','inspect',previous['images']['web'],'--format','{{.Id}}'],env=self.env)
        if not previous.get('bootstrap'): self.github.attest('oci://'+previous['images']['web'],service_shas(previous)['web'])
    def start_web(self,m):
        """Replace only the web container (--no-deps): server and sync keep running untouched."""
        self.selected=m
        self.compose('up','-d','--no-build','--no-deps','--pull','never','--wait','--wait-timeout',
                     str(CLIENT_START_SECONDS),'web',release=m,timeout=CLIENT_START_SECONDS+COMPOSE_GRACE_SECONDS)

    def prepare_rollback(self,current,previous,evidence=None):
        validate(current); self.current=current
        self.smoke_credentials()
        require(current['baseline']==previous['images'],'recorded rollback images differ from rehearsal')
        require(self.topology()==self.config['topology'],'runtime topology differs from baseline')
        require(current['config_sha256']==previous['config_sha256']==fingerprint(self.config['public_config']),
                'configuration rollback unsupported')
        if evidence is not None:
            # Retained in the root journal after its attestation was verified at deployment; it must still
            # hash to the recorded release's signed evidence digest, so no new unsigned proof is accepted.
            verify_evidence(current,evidence); self.evidence=evidence
        else:
            with tempfile.TemporaryDirectory(prefix='moss-rollback-proof-') as directory:
                self.evidence=self.github.verify(current,directory)
        self.before=self.metadata()
        require(self.migration_compatible(current),'DB no longer matches rehearsed compatibility state')
        for service in SERVICES:
            identity=command(['docker','image','inspect',current['images'][service],'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'running release differs from recorded current')
            command(['docker','image','inspect',previous['images'][service],'--format','{{.Id}}'],env=self.env)
            if not previous.get('bootstrap'):
                self.github.attest('oci://'+previous['images'][service],service_shas(previous)[service])
    def _stop(self,strict):
        errors=[]
        for service in ('web','sync','server'):
            try:
                was_running=self.inspect(service)['state']['Running']
                started=int(time.time())
                command(['docker','stop','--time','90',self.container(service)],env=self.env,timeout=120)
                state=self.inspect(service)['state']
                require(not state['Running'],'writer is still running')
                if strict:
                    allowed=(0,) if service=='sync' else (0,143)
                    require(state['ExitCode'] in allowed and not state['OOMKilled'],'writer failed graceful stop')
                    if service=='sync' and was_running and self.current and not self.current.get('bootstrap'):
                        raw=command(['docker','logs','--since',str(started),self.container('sync')],env=self.env)
                        markers=[]
                        for line in raw.splitlines():
                            try: markers.append(json.loads(line))
                            except (ValueError,UnicodeError): pass
                        require(any(isinstance(mark,dict) and mark.get('event')=='moss_sync_shutdown_complete'
                                    and mark.get('sha')==service_shas(self.current)['sync'] for mark in markers),
                                'sync durable drain marker absent')
            except Exception:
                errors.append(service)  # still attempt to stop every writer
        require(not errors,'one or more writers failed to stop safely')
    def stop(self): self._stop(strict=True)
    def halt(self): self._stop(strict=False)
    def verify_public_environment(self,rendered):
        public=self.config['public_config']; server=rendered['services']['server']['environment']
        require(server['PUBLIC_BASE_URL']==public['api_url']
                and server['GOOGLE_CLIENT_ID']==public['google_client_id']
                and server['MOSS_TERMS_VERSION']==public['terms_version']
                and rendered['services']['sync']['environment']['PUBLIC_BASE_URL']==public['api_url'],
                'server/sync public configuration differs from immutable web build')
    def backup(self,attempt,online=False):
        if online: return self._backup_online(attempt)
        # Separate helper operates on stopped-app volumes; existing online cron remains separate.
        require(all(not self.inspect(s)['state']['Running'] for s in SERVICES),'writers must be stopped')
        backup_dir=Path(self.config['backup_dir'])/str(int(attempt)); backup_dir.mkdir(mode=0o700,parents=True,exist_ok=False)
        # Stream again directly to disk, not logs or memory. Backups contain credentials/personal content.
        release=self.current
        with tempfile.TemporaryDirectory(prefix='moss-backup-') as directory:
            # pg_dump is run via the known container, with no database credentials on argv.
            with (backup_dir/'database.dump').open('xb') as output:
                proc=subprocess.run(['docker','exec',self.container('postgres'),'sh','-c',
                     'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom'],
                     stdout=output,stderr=subprocess.PIPE,env=self.env,timeout=600)
                require(proc.returncode==0,'database backup failed')
            # Use preserved server image as helper, mount only the existing file volume READ ONLY.
            volume=self.config['file_volume']
            with (backup_dir/'files.tar.gz').open('xb') as output:
                proc=subprocess.run(['docker','run','--rm','--network','none','--read-only',
                    '--entrypoint','tar','--mount',f'type=volume,src={volume},dst=/source,readonly',
                    release['images']['server'],'-C','/source','-czf','-','.'],
                    stdout=output,stderr=subprocess.PIPE,env=self.env,timeout=600)
                require(proc.returncode==0,'attachment backup failed')
        require(all((backup_dir/name).stat().st_size>0 for name in ('database.dump','files.tar.gz')),'empty backup')
        (backup_dir/'metadata.json').write_bytes(canonical({'deployment_id':attempt,'baseline':release,
            'migrations':self.before,'created':int(time.time())}))
        for path in backup_dir.iterdir():
            path.chmod(0o600)
            with path.open('rb') as backup_file: os.fsync(backup_file.fileno())
        directory=os.open(backup_dir,os.O_DIRECTORY)
        try: os.fsync(directory)
        finally: os.close(directory)
    def _backup_online(self,attempt):
        # Writers stay running: dump the database first, then the files, and account for rows deleted meanwhile.
        backup_dir=Path(self.config['backup_dir'])/str(int(attempt)); backup_dir.mkdir(mode=0o700,parents=True,exist_ok=False)
        release=self.current
        with (backup_dir/'database.dump').open('xb') as output:
            proc=subprocess.run(['docker','exec',self.container('postgres'),'sh','-c',
                 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom'],
                 stdout=output,stderr=subprocess.PIPE,env=self.env,timeout=600)
            require(proc.returncode==0,'database backup failed')
        rows=self._dump_file_rows(backup_dir/'database.dump')
        volume=self.config['file_volume']
        with (backup_dir/'files.tar.gz').open('xb') as output:
            proc=subprocess.run(['docker','run','--rm','--network','none','--read-only',
                '--entrypoint','tar','--mount',f'type=volume,src={volume},dst=/source,readonly',
                release['images']['server'],'-C','/source','-czf','-',
                '--exclude=./upload-*.tmp','--ignore-failed-read','.'],
                stdout=output,stderr=subprocess.PIPE,env=self.env,timeout=600)
            require(proc.returncode in (0,1),'attachment backup failed')
            vanished={b'File removed before we read it',b'file changed as we read it',
                      b'Directory renamed before its status could be extracted',
                      b'Cannot stat: No such file or directory',b'Cannot open: No such file or directory'}
            saw_vanished=False
            for line in proc.stderr.splitlines():
                if not line.strip(): continue
                if not line.startswith(b'tar: '): raise Rejected('attachment backup failed')
                rest=line[5:].partition(b': ')[2]
                if rest.startswith(b'Warning: '): rest=rest[9:]
                require(rest in vanished,'attachment backup failed')
                saw_vanished=True
            require(proc.returncode==0 or saw_vanished,'attachment backup failed')
        import tarfile
        try:
            with tarfile.open(backup_dir/'files.tar.gz','r|gz') as archive:
                entries={member.name:(member.isfile(),member.size) for member in archive}
        except (tarfile.TarError,OSError): raise Rejected('attachment backup unreadable') from None
        missing=[]
        for row in rows:
            expected=f"./{row['board_id']}/{row['id']}"
            if expected in entries:
                regular,size=entries[expected]
                require(regular and size==row['size'],'backup attachment mismatch')
            elif expected+'/' in entries:
                raise Rejected('backup attachment mismatch')
            else: missing.append(row)
        deleted=[]
        if missing:
            pending=[row['id'] for row in missing]
            current=self._current_file_ids()
            deadline=time.monotonic()+10
            while any(ident in current for ident in pending):
                require(time.monotonic()<deadline,'backup attachment missing')
                time.sleep(1)
                current=self._current_file_ids()
            deleted=sorted(pending)
        require(all((backup_dir/name).stat().st_size>0 for name in ('database.dump','files.tar.gz')),'empty backup')
        (backup_dir/'metadata.json').write_bytes(canonical({'deployment_id':attempt,'baseline':release,
            'migrations':self.before,'created':int(time.time()),'deleted_during_backup':deleted}))
        for path in backup_dir.iterdir():
            path.chmod(0o600)
            with path.open('rb') as backup_file: os.fsync(backup_file.fileno())
        directory=os.open(backup_dir,os.O_DIRECTORY)
        try: os.fsync(directory)
        finally: os.close(directory)
    def _dump_file_rows(self,archive):
        def copy_text(raw):
            if raw==b'\\N': return None
            out=bytearray(); i=0
            simple={ord('b'):8,ord('f'):12,ord('n'):10,ord('r'):13,ord('t'):9,ord('v'):11}
            while i<len(raw):
                byte=raw[i]; i+=1
                if byte!=0x5c: out.append(byte); continue
                if i>=len(raw): out.append(0x5c); break
                escaped=raw[i]; i+=1
                if escaped in simple: out.append(simple[escaped])
                elif 0x30<=escaped<=0x37:
                    digits=bytes([escaped])
                    while i<len(raw) and len(digits)<3 and 0x30<=raw[i]<=0x37:
                        digits+=bytes([raw[i]]); i+=1
                    out.append(int(digits,8)&0xff)
                elif escaped==ord('x'):
                    digits=b''
                    while i<len(raw) and len(digits)<2 and chr(raw[i]) in '0123456789abcdefABCDEF':
                        digits+=bytes([raw[i]]); i+=1
                    out.append(int(digits,16)&0xff if digits else ord('x'))
                else: out.append(escaped)
            return out.decode('utf-8')
        with Path(archive).open('rb') as source:
            proc=subprocess.run(['docker','exec','-i',self.container('postgres'),'sh','-c',
                 'pg_restore -a -t files -f -'],stdin=source,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                 env=self.env,timeout=600)
        require(proc.returncode==0,'database dump unreadable')
        columns=None; rows=[]; blocks=0; inside=False
        for line in proc.stdout.split(b'\n'):
            if not inside:
                if line.startswith(b'COPY ') and b'files (' in line and line.endswith(b' FROM stdin;'):
                    opening=line.find(b'('); closing=line.rfind(b') FROM stdin;')
                    require(opening!=-1 and closing>opening,'attachment list unreadable')
                    columns=[name.strip() for name in line[opening+1:closing].split(b',')]
                    require(all(name in columns for name in (b'id',b'board_id',b'size')),'attachment list unreadable')
                    id_index=columns.index(b'id'); board_index=columns.index(b'board_id'); size_index=columns.index(b'size')
                    blocks+=1; inside=True
                continue
            if line==b'\\.': inside=False; continue
            fields=line.split(b'\t')
            require(len(fields)==len(columns),'attachment list unreadable')
            ident=copy_text(fields[id_index]); board=copy_text(fields[board_index]); size=copy_text(fields[size_index])
            require(ident is not None and board is not None and ident and board,'attachment list unreadable')
            require(size is not None and size.isdigit(),'attachment list unreadable')
            rows.append({'id':ident,'board_id':board,'size':int(size)})
        require(blocks==1 and not inside,'attachment list unreadable')
        return rows
    def _current_file_ids(self):
        result=command(['docker','exec','-i',self.container('postgres'),'sh','-c',
                        'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                       input=b"SELECT coalesce(json_agg(id), '[]'::json) FROM files;\n",env=self.env)
        try: value=json.loads(result)
        except ValueError: raise Rejected('current attachment rows unreadable') from None
        require(isinstance(value,list) and all(isinstance(item,str) for item in value),'current attachment rows unreadable')
        return set(value)
    def start_server(self,m):
        self.selected=m
        self.compose('up','-d','--no-build','--no-deps','--pull','never','--wait','--wait-timeout',
                     str(SERVER_START_SECONDS),'server',release=m,timeout=SERVER_START_SECONDS+COMPOSE_GRACE_SECONDS)
    def migration_compatible(self,m):
        try:
            actual=self.metadata()
            compatible=actual in (self.evidence['migrations']['baseline'],self.evidence['migrations']['candidate'])
            self.observed_migrations=actual if compatible else None
            return compatible
        except Exception:
            self.observed_migrations=None; return False
    def observe(self,release):
        """Read-only live verification used by operator reconciliation; never starts or stops anything."""
        self.current=release
        require(self.topology()==self.config['topology'],'runtime topology differs from approved baseline')
        for service in SERVICES:
            info=self.inspect(service)
            identity=command(['docker','image','inspect',release['images'][service],'--format','{{.Id}}'],env=self.env).decode().strip()
            require(info['state'].get('Running') is True and identity==info['image'],'running service differs from recorded current')
        migrations=self.metadata()
        self.smoke(release)
        return {'migrations_sha256':digest(migrations)}
    def start_clients(self,m):
        self.selected=m
        for service in ('sync','web'):
            self.compose('up','-d','--no-build','--no-deps','--pull','never','--wait','--wait-timeout',
                         str(CLIENT_START_SECONDS),service,release=m,timeout=CLIENT_START_SECONDS+COMPOSE_GRACE_SECONDS)
    def await_ready(self):
        """Bounded HTTP readiness before the mutation-producing smoke. Versioned images are already
        healthchecked by --wait; legacy images have no HEALTHCHECK and answer seconds after it returns.
        Only this read-only probe is retried, never the smoke itself."""
        end=time.monotonic()+self.config.get('readiness_timeout_seconds',120)
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),_NoRedirect())
        for service,url in self.config.get('readiness_urls') or READINESS:
            while True:
                try:
                    with opener.open(urllib.request.Request(url,headers={'User-Agent':'moss-deploy/1'}),timeout=3) as response:
                        ready=response.status<500
                except urllib.error.HTTPError as error: ready=error.code<500
                except (OSError,http.client.HTTPException): ready=False
                if ready: break
                require(time.monotonic()<end,'service did not become ready: '+service)
                time.sleep(1)
    def smoke(self,m):
        # The installed smoke performs normal auth and two authenticated Yjs clients. Missing inputs fail closed.
        self.await_ready()
        args=[str(Path(self.config['install_dir'])/'smoke'),
              '--config',self.config['smoke_config']]
        if m.get('bootstrap'): args.append('--legacy-baseline')
        else: args.extend(['--sha',m['sha']])
        smoke_config=self.smoke_credentials()
        require(smoke_config['public_config']==self.config['public_config'],'smoke public config differs from release')
        smoke_config['images']=m['images']
        smoke_config['containers']={service:self.container(service) for service in SERVICES}
        with tempfile.TemporaryDirectory(prefix='moss-smoke-') as directory:
            private=Path(directory)/'config.json'; private.write_bytes(canonical(smoke_config)); private.chmod(0o600)
            args[args.index('--config')+1]=str(private)
            output=command(args,env=self.env,timeout=180)
        proofs=[]
        for line in output.splitlines():
            try:
                proof=json.loads(line)
                if isinstance(proof,dict) and proof.get('kind')=='production-smoke': proofs.append(proof)
            except (ValueError,UnicodeError): pass
        require(len(proofs)==1,'smoke did not produce unique structured evidence')
        proof=proofs[0]
        require(proof.get('status')=='passed' and proof.get('sha')==m.get('sha')
                and proof.get('config_sha256')==m['config_sha256'],'smoke identity/config/result mismatch')
        report_dir=Path(self.config['state_dir'])/'reports'; report_dir.mkdir(mode=0o700,exist_ok=True)
        with tempfile.NamedTemporaryFile(prefix='smoke-',suffix='.json',dir=report_dir,delete=False) as report:
            report.write(canonical(proof)); report.flush(); os.fsync(report.fileno())
        for service,image in m['images'].items():
            identity=command(['docker','image','inspect',image,'--format','{{.Id}}'],env=self.env).decode().strip()
            require(identity==self.inspect(service)['image'],'post-smoke image drift')
