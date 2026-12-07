#!/usr/bin/env python3
"""Versioned data-only release contract and trusted GitHub run policy. No dependencies."""
import hashlib
import json
import re
from urllib.parse import urlsplit

SERVICES = ('web', 'server', 'sync')
REPOSITORY = 'dong-park/moss'
# The ONLY accepted image repositories: pre-provisioned PRIVATE user packages linked to REPOSITORY (by numeric id).
# The retired moss-{web,server,sync} packages became public (GITHUB_TOKEN-created packages inherit the public
# repository's visibility; a public package cannot become private again) and are rejected everywhere.
PACKAGE_OWNER = 'dong-park'
REPOSITORY_ID = 1383130341
PACKAGE_NAMES = {service: 'moss-deploy-' + service for service in SERVICES}
IMAGE_REPOSITORIES = {service: 'ghcr.io/' + PACKAGE_OWNER + '/' + name for service, name in PACKAGE_NAMES.items()}
RETIRED_IMAGE_REPOSITORIES = tuple('ghcr.io/dong-park/moss-' + service for service in SERVICES)
WORKFLOW = '.github/workflows/release.yml'
GATES = ('contract', 'ci / web-checks', 'ci / sync-checks', 'ci / mcp-checks', 'ci / deploy-checks', 'ci / server-checks',
         'audit / web', 'audit / server', 'build (web)', 'build (server)', 'build (sync)', 'rehearsal')
PUBLIC_KEYS = {'api_url', 'sync_url', 'google_client_id', 'terms_version'}
# Web-only fast path (release.yml `changes` -> web-* jobs). The full GATES above stay the only gates of every
# release that can touch server, sync, the database or deployment policy.
WEB_SHARDS = 4
WEB_GATES = ('changes', *(f'web-test ({n})' for n in range(1, WEB_SHARDS + 1)), 'web-static', 'web-build')
FULL_FIELDS = {'version','repository','environment','sha','platform','runtime_contract',
               'config_sha256','run_id','run_attempt','images','baseline','evidence_sha256'}
# A web release reuses the running server/sync digests, so it has no rehearsal evidence; it names the
# baseline source it was diffed against and the source SHA each image was built from.
WEB_FIELDS = (FULL_FIELDS - {'evidence_sha256'}) | {'kind', 'baseline_sha', 'service_shas'}
# Paths that never reach a production image or the deployer. Everything outside web/ and these is "full".
NEUTRAL_PREFIXES = ('docs/', 'analysis/', 'lessons/', 'mockup/', 'spec/')
COMPARE_FILE_LIMIT = 300  # GitHub compare lists at most 300 files; a longer list cannot prove web-only
_SHA = re.compile(r'[0-9a-f]{40}')

class Rejected(Exception):
    """Untrusted or incompatible input; never log its contents."""


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def require(condition, message):
    if not condition: raise Rejected(message)


def image_set(images):
    require(isinstance(images, dict) and set(images) == set(SERVICES), 'three fixed images required')
    for service, image in images.items():
        require(isinstance(image, str) and re.fullmatch(
            re.escape(IMAGE_REPOSITORIES[service]) + r'@sha256:[0-9a-f]{64}', image)
            and image.split('@', 1)[0] not in RETIRED_IMAGE_REPOSITORIES, 'untrusted image')


def private_package(service, value):
    """GitHub package metadata must prove the fixed package is PRIVATE and linked to exactly REPOSITORY."""
    require(service in PACKAGE_NAMES, 'unknown service package')
    require(isinstance(value, dict) and value.get('name') == PACKAGE_NAMES[service]
            and value.get('package_type') == 'container', 'package identity mismatch: ' + service)
    require(value.get('visibility') == 'private', 'package is not private: ' + service)
    owner, repository = value.get('owner'), value.get('repository')
    require(isinstance(owner, dict) and owner.get('login') == PACKAGE_OWNER, 'package owner mismatch: ' + service)
    require(isinstance(repository, dict) and type(repository.get('id')) is int
            and repository['id'] == REPOSITORY_ID and repository.get('full_name') == REPOSITORY,
            'package is not linked to dong-park/moss: ' + service)
    return value


def is_web(m):
    return isinstance(m, dict) and m.get('kind') == 'web'


def service_shas(release):
    """Source SHA each running image was built from. Full releases build all three from one SHA; a web release
    keeps the baseline's server/sync images and their SHAs. None only for the unnamed legacy bootstrap."""
    value = release.get('service_shas')
    if value is None: return {s: release.get('sha') for s in SERVICES}
    return {s: value[s] for s in SERVICES}


def path_kind(path):
    require(isinstance(path, str) and path and not path.startswith('/'), 'invalid changed path')
    if path.startswith('web/'): return 'web'
    if path.startswith(NEUTRAL_PREFIXES) or ('/' not in path and path.endswith('.md')): return 'neutral'
    return 'full'


def classify(paths):
    """'web' only when web/ changed and nothing that can reach server, sync, shared code, the database,
    workflows or deployment policy did. Anything else, including an empty change, is 'full'."""
    kinds = {path_kind(p) for p in paths}
    return 'web' if 'web' in kinds and 'full' not in kinds else 'full'


def compare_paths(compare, base):
    """Changed paths (old and new names) from a GitHub compare of base...head, only when it proves base is
    an ancestor and the file list is complete."""
    require(isinstance(compare, dict) and compare.get('status') == 'ahead', 'baseline is not an ancestor of the release')
    require((compare.get('merge_base_commit') or {}).get('sha') == base, 'compare base mismatch')
    files = compare.get('files')
    require(isinstance(files, list) and len(files) < COMPARE_FILE_LIMIT, 'change list missing or truncated')
    paths = []
    for item in files:
        require(isinstance(item, dict), 'invalid compare file')
        paths.append(item.get('filename'))
        if item.get('previous_filename') is not None: paths.append(item['previous_filename'])
    return paths


def require_web_change(compare, base):
    require(classify(compare_paths(compare, base)) == 'web', 'not a web-only change')


def validate(m):
    require(isinstance(m, dict) and len(canonical(m)) <= 16384, 'invalid payload size')
    web = 'kind' in m
    require(set(m) == (WEB_FIELDS if web else FULL_FIELDS) and (not web or m['kind'] == 'web'),
            'unknown or missing fields')
    require(type(m['version']) is int and m['version'] == 1 and type(m['runtime_contract']) is int
            and m['runtime_contract'] == 1, 'unsupported contract')
    require(m['repository'] == REPOSITORY and m['environment'] == 'production', 'untrusted target')
    require(m['platform'] == 'linux/amd64', 'wrong platform')
    digests = [('sha',40),('config_sha256',64)] + ([('baseline_sha',40)] if web else [('evidence_sha256',64)])
    for field, length in digests:
        require(isinstance(m[field],str) and re.fullmatch(r'[0-9a-f]{'+str(length)+'}',m[field]), 'invalid digest')
    for field in ('run_id','run_attempt'):
        require(type(m[field]) is int and m[field] > 0, 'invalid run identity')
    image_set(m['images']); image_set(m['baseline'])
    if web:
        shas = m['service_shas']
        require(isinstance(shas, dict) and set(shas) == set(SERVICES)
                and all(isinstance(v, str) and _SHA.fullmatch(v) for v in shas.values()), 'invalid service SHAs')
        require(shas['web'] == m['sha'] and m['baseline_sha'] != m['sha'], 'web release identity mismatch')
        require(m['images']['web'] != m['baseline']['web']
                and all(m['images'][s] == m['baseline'][s] for s in SERVICES if s != 'web'),
                'web release must keep the baseline server/sync images')
    return m


def fingerprint(values):
    require(isinstance(values,dict) and set(values) == PUBLIC_KEYS, 'public config keys mismatch')
    require(all(isinstance(v,str) and v and len(v) < 2048 and '\n' not in v for v in values.values()), 'missing public config')
    for key,scheme in (('api_url','https'),('sync_url','wss')):
        url=urlsplit(values[key])
        require(url.scheme==scheme and url.hostname and not url.username and not url.password
                and not url.query and not url.fragment,'credential-free TLS public URLs required')
    return digest(values)


def verify_run(m, run, jobs):
    validate(m)
    require(run.get('id') == m['run_id'] and run.get('run_attempt') == m['run_attempt'], 'run attempt mismatch')
    require(run.get('event') == 'push' and run.get('head_sha') == m['sha'] and run.get('head_branch') == 'main', 'untrusted run source')
    require(run.get('path') == WORKFLOW and run.get('repository',{}).get('full_name') == REPOSITORY, 'untrusted workflow')
    for gate in (WEB_GATES if is_web(m) else GATES):
        matches = [j for j in jobs if j.get('name') == gate]
        require(len(matches) == 1 and matches[0].get('status') == 'completed'
                and matches[0].get('conclusion') == 'success', 'required gate not successful: '+gate)


def verify_evidence(m, evidence):
    require(digest(evidence) == m['evidence_sha256'], 'evidence digest mismatch')
    require(evidence.get('status')=='passed' and not evidence.get('local_only',False), 'non-promotable rehearsal evidence')
    require(evidence.get('sha') == m['sha'] and evidence.get('images') == m['images']
            and evidence.get('baseline') == m['baseline']
            and evidence.get('config_sha256') == m['config_sha256'], 'evidence identity mismatch')
    checks = ('normal_auth','two_clients','graceful_persistence','reconnect','offline_edits',
              'backup_restore','previous_new_previous','old_client','failed_rollout','migration_failure')
    require(set(evidence.get('checks',{})) == set(checks)
            and all(evidence['checks'][key] is True for key in checks), 'incomplete image rehearsal')
    migrations=evidence.get('migrations')
    require(isinstance(migrations,dict) and set(migrations)=={'baseline','candidate'},'migration evidence required')
    for history in migrations.values():
        require(isinstance(history,list) and 0<len(history)<10000,'nonempty migration history required')
        versions=set()
        for row in history:
            require(isinstance(row,dict) and set(row)=={'version','checksum','success'},'migration metadata fields invalid')
            require(isinstance(row['version'],str) and row['version'] and row['version'] not in versions
                    and type(row['checksum']) is int and row['success'] is True,'migration metadata invalid')
            versions.add(row['version'])
    require(migrations['candidate'][:len(migrations['baseline'])]==migrations['baseline'],
            'previous migration history changed')


ROLLBACK_RESULTS = ('not_attempted', 'succeeded', 'failed')
RUNNING_STATES = ('serving', 'stopped', 'unverified')


def release_label(release):
    """Running identity for reports. A bootstrap baseline has no source SHA and stays unnamed."""
    return release.get('sha') or 'legacy-bootstrap'


def describe(report):
    """GitHub status text (<=140 chars) from observed running state, never from the requested SHA."""
    running = report.get('running') if isinstance(report, dict) else None
    require(isinstance(running, dict) and running.get('state') in RUNNING_STATES
            and report.get('rollback') in ROLLBACK_RESULTS, 'unsupported report record')
    rollback = report['rollback']
    baseline = report.get('baseline') or 'unknown'
    if running['state'] == 'serving':
        require(isinstance(running.get('release'), str) and running['release'], 'serving report needs identity')
        text = f"running {running['release']}; rollback={rollback}"
    elif running['state'] == 'stopped':
        text = f'writers stopped; intervention required; baseline {baseline}; rollback={rollback}'
    else:
        text = f'writer stop unverified; intervention required; baseline {baseline}; rollback={rollback}'
    require(len(text) <= 140, 'status description too long')
    return text


# Rejected messages are authored in this code base; still only journal/print ones made of plain characters.
_SAFE_REASON = re.compile(r"[A-Za-z0-9 .,:;/()_'+-]{1,160}")
# Exception classes whose NAME (never message) is a useful, data-free category.
_KNOWN_CLASSES = {'RuntimeError', 'OSError', 'TimeoutError', 'ConnectionError', 'ConnectionRefusedError',
                  'ConnectionResetError', 'FileNotFoundError', 'FileExistsError', 'PermissionError', 'BlockingIOError',
                  'TimeoutExpired', 'CalledProcessError', 'HTTPError', 'URLError', 'JSONDecodeError', 'ValueError',
                  'KeyError', 'TypeError', 'IndexError', 'AttributeError', 'UnicodeError', 'BadZipFile'}


def diagnose(error):
    """Data-free failure record: a code-authored rejection reason, or only the exception class.
    Child-process output, exception messages, argv, paths and secrets never pass through."""
    if isinstance(error, Rejected):
        text = str(error)
        return {'code': 'rejected', 'reason': text if _SAFE_REASON.fullmatch(text) else 'unprintable rejection'}
    name = type(error).__name__
    return {'code': 'error', 'class': name if name in _KNOWN_CLASSES else 'Exception'}


def explain(failure):
    """One operator-facing line for a diagnose() record."""
    return failure.get('reason') or 'unexpected ' + failure.get('class', 'Exception')
