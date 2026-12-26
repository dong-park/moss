#!/usr/bin/env python3
"""Slot-based zero-downtime deployment over compose.slots.yml."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import proxy
from release import (SERVICES, Rejected, diagnose, digest, is_web, release_label, require,
                     service_shas, validate)
from runtime import CLIENT_START_SECONDS, COMPOSE_GRACE_SECONDS, SERVER_START_SECONDS, Runtime, command

LOCK_CLASSID = 0x6d6f7373
LOCK_OBJID = 1
SLOTS_COMPOSE = 'compose.slots.yml'
RUNTIME_COMPOSE = 'compose.runtime.yml'
PROXY_DRAIN_SECONDS = 5


class SlotRuntime(Runtime):
    layout = 'slots'

    def __init__(self, config, github):
        super().__init__(config, github)
        self.legacy_mode = False
        self.observed_migrations = None
        self.switched_at = float('-inf')

    @property
    def slots_dir(self):
        return Path(self.config['state_dir']) / 'proxy'

    def active_slots(self):
        return proxy.read_active(self.slots_dir)

    def container(self, service):
        if not self.legacy_mode and service in proxy.SLOTTED:
            active = self.active_slots()
            service = '%s-%s' % (service, active[service])
        return super().container(service)

    def slot_containers(self, service, slot):
        raw = command(['docker', 'ps', '-aq', '--filter',
                       'label=com.docker.compose.project=' + self.config['project'],
                       '--filter', 'label=com.docker.compose.service=%s-%s' % (service, slot)],
                      env=self.env).decode().split()
        return raw

    def slot_container(self, service, slot):
        return super().container('%s-%s' % (service, slot))

    def container_state(self, cid):
        raw = command(['docker', 'inspect', '--format', '{{json .State}}', cid], env=self.env)
        return json.loads(raw)

    def container_running(self, cid):
        raw = command(['docker', 'inspect', '--format', '{{.State.Running}}', cid], env=self.env)
        return raw.decode().strip() == 'true'

    def image_id(self, reference):
        return command(['docker', 'image', 'inspect', reference, '--format', '{{.Id}}'],
                       env=self.env).decode().strip()

    def compose_file(self):
        name = RUNTIME_COMPOSE if self.legacy_mode else SLOTS_COMPOSE
        return str(Path(self.config['install_dir']) / 'deploy' / name)

    def compose(self, *args, release=None, timeout=600):
        release = release or self.selected or self.current
        require(release is not None, 'no fixed image selection')
        with tempfile.TemporaryDirectory(prefix='moss-compose-') as directory:
            env_file = Path(directory) / 'release.env'
            shas = service_shas(release)
            lines = []
            if self.legacy_mode:
                lines += ['%s_IMAGE=%s' % (s.upper(), release['images'][s]) for s in SERVICES]
                lines += ['%s_RELEASE_SHA=%s' % (s.upper(), shas[s] or 'unknown-bootstrap') for s in SERVICES]
            else:
                for service in SERVICES:
                    for slot in proxy.SLOTS:
                        prefix = '%s_%s' % (service.upper(), slot.upper())
                        lines.append('%s_IMAGE=%s' % (prefix, release['images'][service]))
                        lines.append('%s_RELEASE_SHA=%s' % (prefix, shas[service] or 'unknown-bootstrap'))
                lines.append('MOSS_PROXY_DIR=' + str(self.slots_dir))
            env_file.write_text('\n'.join(lines) + '\n')
            return command(['docker', 'compose', '--project-name', self.config['project'],
                            '--env-file', self.config['app_env'], '--env-file', str(env_file),
                            '-f', self.compose_file(), *args], env=self.env, timeout=timeout)

    def verify_public_environment(self, rendered):
        if self.legacy_mode:
            return super().verify_public_environment(rendered)
        public = self.config['public_config']
        services = rendered['services']
        server = services['server-a']['environment']
        sync = services['sync-a']['environment']
        require(server['PUBLIC_BASE_URL'] == public['api_url']
                and server['GOOGLE_CLIENT_ID'] == public['google_client_id']
                and server['MOSS_TERMS_VERSION'] == public['terms_version']
                and sync['PUBLIC_BASE_URL'] == public['api_url'],
                'server/sync public configuration differs from immutable web build')

    def topology(self):
        if self.legacy_mode:
            return super().topology()
        result = {}
        active = self.active_slots()
        for service in SERVICES:
            value = self.inspect('%s-%s' % (service, active[service]))
            result[service] = {'mounts': sorted([m['Type'], m.get('Name', ''), m['Destination']]
                                               for m in value['mounts']),
                               'networks': sorted(value['networks']), 'ports': value['ports']}
        postgres = self.inspect('postgres')
        result['postgres'] = {'mounts': sorted([m['Type'], m.get('Name', ''), m['Destination']]
                                               for m in postgres['mounts']),
                              'networks': sorted(postgres['networks']),
                              'ports': postgres['ports'], 'image': postgres['image']}
        proxy_value = self.inspect('proxy')
        result['proxy'] = {'mounts': sorted([m['Type'], m.get('Name', ''), m['Destination']]
                                            for m in proxy_value['mounts']),
                           'networks': sorted(proxy_value['networks']), 'ports': proxy_value['ports']}
        return result

    def start_slot(self, service, slot, release, timeout):
        self.selected = release
        self.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', '--wait',
                     '--wait-timeout', str(timeout), '%s-%s' % (service, slot),
                     release=release, timeout=timeout + COMPOSE_GRACE_SECONDS)

    def start_server(self, release):
        active = self.active_slots()
        self.start_slot('server', active['server'], release, SERVER_START_SECONDS)

    def start_web(self, release):
        active = self.active_slots()
        self.start_slot('web', active['web'], release, CLIENT_START_SECONDS)

    def start_clients(self, release):
        active = self.active_slots()
        for service in ('sync', 'web'):
            self.start_slot(service, active[service], release, CLIENT_START_SECONDS)

    def proxy_container_id(self):
        return Runtime.container(self, 'proxy')

    def stop_container(self, cid, grace=90):
        # 전환 직전에 옛 nginx worker가 받은 연결은 아직 옛 자리로 간다. 그 요청이 닿을 시간을 준다.
        drained = self.switched_at + self.config.get('proxy_drain_seconds', PROXY_DRAIN_SECONDS)
        time.sleep(max(0, drained - time.monotonic()))
        command(['docker', 'stop', '--time', str(grace), cid], env=self.env, timeout=grace + 60)

    def remove_container(self, cid):
        command(['docker', 'rm', '-f', cid], env=self.env, timeout=120)

    def clean_inactive(self, services):
        active = self.active_slots()
        for service in services:
            slot = proxy.other(active[service])
            active_ids = set(self.slot_containers(service, active[service]))
            for cid in self.slot_containers(service, slot):
                require(cid not in active_ids, 'active slot container mismatch')
                self.remove_container(cid)

    def deployment_probe(self, cid):
        script = ("printf 'GET /deployment HTTP/1.0\\r\\nHost: 127.0.0.1\\r\\n"
                  "x-moss-internal: %s\\r\\nConnection: close\\r\\n\\r\\n' \"$SYNC_INTERNAL_SECRET\" "
                  "| nc -w 5 127.0.0.1 \"${INTERNAL_PORT:-1235}\"")
        try:
            raw = command(['docker', 'exec', cid, 'sh', '-c', script], env=self.env, timeout=30)
        except Exception:
            return None
        text = raw.decode('utf-8', 'replace')
        head, marker, body = text.partition('\r\n\r\n')
        if not marker:
            head, marker, body = text.partition('\n\n')
        lines = head.splitlines()
        if not lines:
            return None
        parts = lines[0].split()
        if len(parts) < 2 or not parts[1].isdigit():
            return None
        try:
            data = json.loads(body)
        except ValueError:
            return None
        if not isinstance(data, dict):
            return None
        return {'status': int(parts[1]), 'body': data}

    def wait_sync_state(self, cid, release, want, timeout=None):
        sha = service_shas(release)['sync']
        deadline = time.monotonic() + (timeout or self.config.get('sync_ready_timeout_seconds', 120))
        while True:
            probe = self.deployment_probe(cid)
            if probe is not None:
                body = probe['body']
                if want == 'standby':
                    ok = probe['status'] == 503 and body.get('status') == 'standby' and body.get('sha') == sha
                else:
                    ok = probe['status'] == 200 and body.get('status') == 'ready' and body.get('sha') == sha
                if ok:
                    return True
            if want == 'standby':
                require(time.monotonic() < deadline, 'sync did not become standby')
            else:
                require(time.monotonic() < deadline, 'sync did not become ready')
            time.sleep(0.25)

    def stop_old_sync(self, cid, release):
        was_running = self.container_running(cid)
        started = int(time.time())
        command(['docker', 'stop', '--time', '90', cid], env=self.env, timeout=150)
        state = self.container_state(cid)
        require(not state.get('Running'), 'sync is still running')
        require(state.get('ExitCode') == 0 and not state.get('OOMKilled'), 'sync failed graceful stop')
        if was_running and release and not release.get('bootstrap'):
            raw = command(['docker', 'logs', '--since', str(started), cid], env=self.env)
            markers = []
            for line in raw.splitlines():
                try:
                    markers.append(json.loads(line))
                except (ValueError, UnicodeError):
                    pass
            require(any(isinstance(mark, dict) and mark.get('event') == 'moss_sync_shutdown_complete'
                        and mark.get('sha') == service_shas(release)['sync'] for mark in markers),
                    'sync durable drain marker absent')

    def start_existing_sync(self, cid, release):
        if not self.container_running(cid):
            command(['docker', 'start', cid], env=self.env, timeout=60)
        self.wait_sync_state(cid, release, 'ready')

    def sync_holds_lock(self):
        sql = ("SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted "
               "AND classid = %d AND objid = %d AND objsubid = 2);\n" % (LOCK_CLASSID, LOCK_OBJID)).encode()
        try:
            output = command(['docker', 'exec', '-i', self.container('postgres'), 'sh', '-c',
                              'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                             input=sql, env=self.env)
            return output.strip() == b't'
        except Exception:
            return False

    def stop_sync_verified(self, cid, release=None):
        try:
            probe = self.deployment_probe(cid)
            standby = (probe is not None and probe['status'] == 503
                       and probe['body'].get('status') == 'standby')
            was_running = self.container_running(cid)
            started = int(time.time())
            command(['docker', 'stop', '--time', '90', cid], env=self.env, timeout=150)
            state = self.container_state(cid)
            if state.get('Running'):
                return False, 'sync is still running'
            if was_running and not standby and (state.get('ExitCode') != 0 or state.get('OOMKilled')):
                return False, 'sync failed graceful stop'
            if was_running:
                raw = command(['docker', 'logs', '--since', str(started), cid], env=self.env)
                markers = []
                for line in raw.splitlines():
                    try:
                        markers.append(json.loads(line))
                    except (ValueError, UnicodeError):
                        pass
                complete = [mark for mark in markers if isinstance(mark, dict)
                            and mark.get('event') == 'moss_sync_shutdown_complete']
                if release and not release.get('bootstrap'):
                    complete = [mark for mark in complete
                                if mark.get('sha') == service_shas(release)['sync']]
                if not complete:
                    return False, 'sync durable drain marker absent'
            return True, None
        except Exception:
            return False, 'sync drain unverified'

    def slot_image_matches(self, service, slot, release):
        try:
            info = self.inspect('%s-%s' % (service, slot))
            return info['image'] == self.image_id(release['images'][service])
        except Exception:
            return False

    def slot_running(self, service, slot):
        try:
            return self.container_state(self.slot_container(service, slot)).get('Running') is True
        except Exception:
            return False

    def slot_healthy(self, service, slot):
        try:
            cid = self.slot_container(service, slot)
            state = self.container_state(cid)
            if not state.get('Running'):
                return False
            health = (state.get('Health') or {}).get('Status')
            return health is None or health == 'healthy'
        except Exception:
            return False

    def sync_slot_ready(self, slot):
        try:
            cid = self.slot_container('sync', slot)
            probe = self.deployment_probe(cid)
            return (probe is not None and probe['status'] == 200
                    and probe['body'].get('status') == 'ready')
        except Exception:
            return False

    def repair_proxy(self):
        return proxy.repair(self.slots_dir, self.proxy_run())

    def proxy_run(self):
        cid = self.container('proxy')

        def run(args):
            result = subprocess.run(['docker', 'exec', cid, *args], env=self.env,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
            return result.returncode
        return run

    def switch_proxy(self, changes):
        try:
            return proxy.switch(self.slots_dir, changes, self.proxy_run())
        finally:
            self.switched_at = time.monotonic()

    def observe_state(self, release):
        try:
            active = self.active_slots()
            for service in SERVICES:
                cid = self.slot_container(service, active[service])
                info = self.inspect('%s-%s' % (service, active[service]))
                require(info['state'].get('Running') is True, 'service not running')
                require(info['image'] == self.image_id(release['images'][service]), 'running image differs')
            return {'state': 'serving', 'release': release_label(release),
                    'sha': release.get('sha'), 'images': release['images']}
        except Exception:
            return {'state': 'unverified', 'release': None}


def _observe(runtime, release):
    import agent
    state = getattr(runtime, 'observe_state', None)
    if state is not None:
        return state(release)
    return agent.serving(release)


def _remove_slot(runtime, service, slot, grace=90):
    for cid in runtime.slot_containers(service, slot):
        if runtime.container_running(cid):
            runtime.stop_container(cid, grace)
        runtime.remove_container(cid)


def _remove_slots(runtime, slots, services):
    for service in ('web', 'sync', 'server'):
        if service in services:
            _remove_slot(runtime, service, slots[service])


def _restore_old(runtime, current, old_slots, new_slots, services, new_release):
    result = {'sync_verified': True, 'sync_failure': None, 'cleanup_failures': []}
    live = runtime.active_slots()
    changes = {s: old_slots[s] for s in ('server', 'web')
               if s in services and live.get(s) != old_slots[s]}
    if changes:
        runtime.switch_proxy(changes)
    if 'sync' in services:
        # 새 sync를 띄우기 전에 실패했으면 멈출 것이 없다.
        for new_cid in runtime.slot_containers('sync', new_slots['sync']):
            verified, reason = runtime.stop_sync_verified(new_cid, new_release)
            result['sync_verified'] = result['sync_verified'] and verified
            result['sync_failure'] = result['sync_failure'] or reason
        old_cid = runtime.slot_container('sync', old_slots['sync'])
        runtime.start_existing_sync(old_cid, current)
        live = runtime.active_slots()
        if live.get('sync') != old_slots['sync']:
            runtime.switch_proxy({'sync': old_slots['sync']})
    for service in ('sync', 'web', 'server'):
        if service not in services:
            continue
        if service == 'sync' and not result['sync_verified']:
            continue
        try:
            _remove_slot(runtime, service, new_slots[service])
        except Exception as error:
            result['cleanup_failures'].append((service, diagnose(error)))
    return result


def _apply_failure_cleanup(runtime, manifest, new_slots, services):
    try:
        _remove_slots(runtime, new_slots, services)
    except Exception:
        pass
    observed = None
    try:
        if runtime.migration_compatible(manifest):
            observed = getattr(runtime, 'observed_migrations', None)
    except Exception:
        pass
    return observed


def _record_commit(observed):
    return {'current_migrations_sha256': digest(observed)} if observed else None


def apply_slots(store, runtime, ident, manifest):
    import agent
    validate(manifest)
    state = store.read()
    if str(ident) in state['attempts']:
        return
    require(not state.get('paused') and not state.get('active'), 'operator intervention or active release')
    current = state['current']
    requested = manifest['sha']
    require(current['images'] == manifest['baseline'], 'baseline changed; new rehearsal required')
    web_only = is_web(manifest)
    old_slots = runtime.active_slots()
    state['active'] = {'id': ident, 'manifest': manifest, 'requested': requested, 'phase': 'prepare',
                       'phases': {'prepare': time.time()},
                       'kind': 'web' if web_only else 'full', 'slots': old_slots}
    store.save(state)
    phase = 'prepare'
    failure = None
    proof = None

    def journal(next_phase, add=None):
        nonlocal phase
        phase = next_phase
        value = store.read()
        value['active']['phase'] = phase
        value['active']['phases'][phase] = time.time()
        if add:
            value['active'].update(add)
        store.save(value)

    def end(outcome, running, rollback='not_attempted', commit=None, fail=None):
        agent.finish(store, ident, outcome, running=running, rollback=rollback, requested=requested,
                     failure=fail if fail is not None else failure, commit=commit,
                     proof=proof if outcome == 'error' else None)

    try:
        runtime.repair_proxy()
    except Exception as error:
        failure = dict(diagnose(error), phase='prepare')
        end('error', {'state': 'unverified', 'release': None})
        return
    try:
        if web_only:
            runtime.prepare_web(manifest, current)
        else:
            runtime.prepare(manifest, current)
        if runtime.main_sha() != manifest['sha']:
            end('inactive', _observe(runtime, current))
            return
    except Exception as error:
        failure = dict(diagnose(error), phase='prepare')
        end('failure', _observe(runtime, current))
        return

    if web_only:
        _apply_web_slots(store, runtime, ident, manifest, current, old_slots, journal, end)
        return

    evidence = getattr(runtime, 'evidence', None) or {}
    declared = evidence.get('migration_mode')
    mode = 'offline'
    if declared in ('none', 'online') and runtime.sync_holds_lock():
        mode = declared
    if mode == 'offline':
        _apply_offline_slots(store, runtime, ident, manifest, current, old_slots, journal, end)
        return

    new_slots = {s: proxy.other(old_slots[s]) for s in proxy.SLOTTED}
    services = ('web', 'server', 'sync')
    migrations = evidence.get('migrations') or {}
    history_digests = {}
    for key in ('baseline', 'candidate'):
        if isinstance(migrations.get(key), list):
            history_digests[key] = digest(migrations[key])

    def rollback_after_failure():
        nonlocal failure, proof
        journal('rollback')
        try:
            result = _restore_old(runtime, current, old_slots, new_slots, services, manifest)
            runtime.smoke(current)
            require(runtime.migration_compatible(manifest), 'post-rollback migration history not rehearsed')
            observed = getattr(runtime, 'observed_migrations', None)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            end('error', {'state': 'unverified', 'release': None}, 'failed')
            return
        if not result['sync_verified']:
            failure['sync_rollback'] = result['sync_failure']
            end('error', _observe(runtime, current), 'succeeded', commit=_record_commit(observed))
            return
        proof = None
        end('failure', _observe(runtime, current), 'succeeded', commit=_record_commit(observed))

    try:
        journal('backup', {'evidence_migrations': history_digests} if history_digests else None)
        runtime.backup(ident, online=True)
    except Exception as error:
        failure = dict(diagnose(error), phase='backup')
        end('failure', _observe(runtime, current))
        return

    step = 'cleanup'
    try:
        journal('candidates')
        runtime.clean_inactive(services)
        step = 'server'
        runtime.start_slot('server', new_slots['server'], manifest, SERVER_START_SECONDS)
        step = 'migrations'
        require(runtime.migration_compatible(manifest), 'unknown or incompatible migration state')
        proof = agent.proven_history(runtime, manifest, current)
        step = 'web'
        runtime.start_slot('web', new_slots['web'], manifest, CLIENT_START_SECONDS)
        step = 'sync'
        runtime.start_slot('sync', new_slots['sync'], manifest, CLIENT_START_SECONDS)
        cid = runtime.slot_container('sync', new_slots['sync'])
        runtime.wait_sync_state(cid, manifest, 'standby')
    except Exception as error:
        failure = dict(diagnose(error), phase='candidates')
        if step == 'server':
            same = False
            try:
                baseline = (getattr(runtime, 'evidence', None) or {}).get('migrations', {}).get('baseline')
                same = runtime.metadata() == baseline
            except Exception:
                same = False
            if not same:
                try:
                    for cid in runtime.slot_containers('server', new_slots['server']):
                        if runtime.container_running(cid):
                            runtime.stop_container(cid, 90)
                except Exception:
                    pass
                end('error', _observe(runtime, current))
                return
            observed = _apply_failure_cleanup(runtime, manifest, new_slots, services)
            end('failure', _observe(runtime, current), commit=_record_commit(observed))
            return
        if step == 'migrations':
            end('error', _observe(runtime, current))
            return
        observed = _apply_failure_cleanup(runtime, manifest, new_slots, services)
        end('failure', _observe(runtime, current), commit=_record_commit(observed))
        return

    try:
        journal('switch', {'proven_history': proof} if proof else None)
        runtime.switch_proxy({'server': new_slots['server']})
        runtime.switch_proxy({'web': new_slots['web']})
    except Exception as error:
        failure = dict(diagnose(error), phase='switch')
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None})
            return
        rollback_after_failure()
        return

    try:
        journal('sync')
        old_cid = runtime.slot_container('sync', old_slots['sync'])
        runtime.stop_old_sync(old_cid, current)
        new_cid = runtime.slot_container('sync', new_slots['sync'])
        runtime.wait_sync_state(new_cid, manifest, 'ready')
        runtime.switch_proxy({'sync': new_slots['sync']})
    except Exception as error:
        failure = dict(diagnose(error), phase='sync')
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None})
            return
        rollback_after_failure()
        return

    try:
        journal('smoke')
        runtime.smoke(manifest)
    except Exception as error:
        failure = dict(diagnose(error), phase='smoke')
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None})
            return
        rollback_after_failure()
        return

    journal('retire')
    retire_failure = None
    for service in ('web', 'server', 'sync'):
        try:
            for cid in runtime.slot_containers(service, old_slots[service]):
                if runtime.container_running(cid):
                    runtime.stop_container(cid, 90)
                runtime.remove_container(cid)
        except Exception as retire_error:
            if retire_failure is None:
                retire_failure = dict(diagnose(retire_error), phase='retire')
    observed = getattr(runtime, 'observed_migrations', None)
    end('success', _observe(runtime, manifest), fail=retire_failure,
        commit={'previous': current, 'current': manifest,
                'current_evidence': getattr(runtime, 'evidence', None),
                'current_migrations_sha256': digest(observed) if observed else None})


def _apply_web_slots(store, runtime, ident, manifest, current, old_slots, journal, end, _unused=None):
    new_slot = proxy.other(old_slots['web'])
    try:
        journal('candidates')
        runtime.clean_inactive(('web',))
        runtime.start_slot('web', new_slot, manifest, CLIENT_START_SECONDS)
    except Exception as error:
        failure = dict(diagnose(error), phase='candidates')
        try:
            _remove_slot(runtime, 'web', new_slot)
        except Exception:
            end('error', {'state': 'unverified', 'release': None}, fail=failure)
            return
        end('failure', _observe(runtime, current), fail=failure)
        return
    try:
        journal('switch')
        runtime.switch_proxy({'web': new_slot})
    except Exception as error:
        failure = dict(diagnose(error), phase='switch')
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None}, fail=failure)
            return
        journal('rollback')
        try:
            live = runtime.active_slots()
            if live.get('web') != old_slots['web']:
                runtime.switch_proxy({'web': old_slots['web']})
            runtime.smoke(current)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            end('error', {'state': 'unverified', 'release': None}, 'failed', fail=failure)
            return
        try:
            _remove_slot(runtime, 'web', new_slot)
        except Exception:
            pass
        end('failure', _observe(runtime, current), 'succeeded', fail=failure)
        return
    try:
        journal('smoke')
        runtime.smoke(manifest)
    except Exception as error:
        failure = dict(diagnose(error), phase='smoke')
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None}, fail=failure)
            return
        journal('rollback')
        try:
            runtime.switch_proxy({'web': old_slots['web']})
            runtime.smoke(current)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            end('error', {'state': 'unverified', 'release': None}, 'failed', fail=failure)
            return
        try:
            _remove_slot(runtime, 'web', new_slot)
        except Exception:
            pass
        end('failure', _observe(runtime, current), 'succeeded', fail=failure)
        return
    journal('retire')
    retire_failure = None
    try:
        for cid in runtime.slot_containers('web', old_slots['web']):
            if runtime.container_running(cid):
                runtime.stop_container(cid, 90)
            runtime.remove_container(cid)
    except Exception as error:
        retire_failure = dict(diagnose(error), phase='retire')
    end('success', _observe(runtime, manifest), commit={'previous': current, 'current': manifest},
        fail=retire_failure)


def _apply_offline_slots(store, runtime, ident, manifest, current, old_slots, journal, end):
    import agent
    failure = None
    proof = None

    def finish(outcome, running, rollback='not_attempted', commit=None):
        agent.finish(store, ident, outcome, running=running, rollback=rollback, requested=manifest['sha'],
                     failure=failure, commit=commit, proof=proof if outcome == 'error' else None)

    journal('backup', {'offline': True})
    step = 'stop'
    try:
        runtime.stop()
        step = 'backup'
        runtime.backup(ident, online=False)
    except Exception as error:
        failure = dict(diagnose(error), phase='backup')
        if step == 'stop':
            finish('error', agent.stopped(runtime))
            return
        if not agent.halt(runtime):
            failure['recovery'] = 'writer stop unverified'
            finish('error', {'state': 'unverified', 'release': None})
            return
        journal('rollback')
        try:
            runtime.start_server(current)
            runtime.start_clients(current)
            runtime.smoke(current)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            finish('error', agent.stopped(runtime), 'failed')
            return
        finish('failure', _observe(runtime, current), 'succeeded')
        return

    step = 'server'
    try:
        journal('candidates')
        runtime.start_server(manifest)
        require(runtime.migration_compatible(manifest), 'unknown or incompatible migration state')
        proof = agent.proven_history(runtime, manifest, current)
        journal('candidates', {'proven_history': proof} if proof else None)
        step = 'clients'
        runtime.start_clients(manifest)
        cid = runtime.slot_container('sync', old_slots['sync'])
        runtime.wait_sync_state(cid, manifest, 'ready')
        step = 'smoke'
        journal('smoke')
        runtime.smoke(manifest)
    except Exception as error:
        failure = dict(diagnose(error), phase='candidates' if step != 'smoke' else 'smoke')
        if step == 'server':
            finish('error', agent.stopped(runtime))
            return
        if not agent.halt(runtime):
            failure['recovery'] = 'writer stop unverified'
            finish('error', {'state': 'unverified', 'release': None})
            return
        if not runtime.migration_compatible(manifest):
            proof = None
            failure['recovery'] = 'migration history not rehearsed'
            finish('error', {'state': 'stopped', 'release': None})
            return
        journal('rollback')
        try:
            runtime.start_server(current)
            runtime.start_clients(current)
            runtime.smoke(current)
            require(runtime.migration_compatible(manifest), 'post-rollback migration history not rehearsed')
            observed = getattr(runtime, 'observed_migrations', None)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            finish('error', agent.stopped(runtime), 'failed')
            return
        proof = None
        finish('failure', _observe(runtime, current), 'succeeded', commit=_record_commit(observed))
        return

    observed = getattr(runtime, 'observed_migrations', None)
    finish('success', _observe(runtime, manifest),
           commit={'previous': current, 'current': manifest,
                   'current_evidence': getattr(runtime, 'evidence', None),
                   'current_migrations_sha256': digest(observed) if observed else None})


def _history_status(runtime, state, active):
    try:
        actual_digest = digest(runtime.metadata())
    except Exception:
        return 'unknown', None
    recorded = active.get('evidence_migrations') or {}
    old = state.get('current_migrations_sha256') or recorded.get('baseline')
    if old and actual_digest == old:
        return 'old', actual_digest
    if recorded.get('candidate') and actual_digest == recorded.get('candidate'):
        return 'candidate', actual_digest
    return 'unknown', actual_digest


RECOVERY_WAIT_SECONDS = 90


def _eventually(runtime, attempt):
    """재부팅 직후에는 컨테이너가 아직 뜨는 중이다. attempt가 참을 줄 때까지 정한 시간만 다시 본다."""
    deadline = time.monotonic() + runtime.config.get('recovery_wait_seconds', RECOVERY_WAIT_SECONDS)
    while True:
        try:
            if attempt():
                return
            error = None
        except Exception as caught:
            error = caught
        if time.monotonic() >= deadline:
            if error is not None:
                raise error
            return
        time.sleep(1)


def _pointers_serving(runtime):
    active = runtime.active_slots()
    return runtime.sync_slot_ready(active['sync']) and all(
        runtime.slot_healthy(service, active[service]) for service in ('web', 'server'))


def _fix_proxy_pointers(runtime):
    try:
        active = runtime.active_slots()
    except Exception:
        return False
    changes = {}
    for service in SERVICES:
        pointed = active.get(service)
        if pointed not in proxy.SLOTS:
            continue
        alternate = proxy.other(pointed)
        if service == 'sync':
            if not runtime.sync_slot_ready(pointed) and runtime.sync_slot_ready(alternate):
                changes[service] = alternate
        else:
            # 아직 뜨는 중인 자리는 기다린다. 멈춘 자리만 바꾼다.
            if not runtime.slot_running(service, pointed) and runtime.slot_healthy(service, alternate):
                changes[service] = alternate
    if not changes:
        return False
    try:
        runtime.switch_proxy(changes)
        return True
    except Exception:
        return False


def recover_slots(store, runtime):
    import agent
    state = store.read()
    active = state.get('active')
    if not active:
        return
    current = state['current']
    requested = active.get('requested', (active.get('manifest') or {}).get('sha'))
    phase = active['phase']
    failure = {'phase': phase, 'code': 'interrupted'}
    kind = active.get('kind')
    if kind == 'adopt':
        state['attempts'][str(active['id'])] = {
            'outcome': 'error', 'sha': None, 'requested': requested,
            'running': {'state': 'unverified', 'release': None},
            'rollback': 'failed' if phase == 'rollback' else 'not_attempted',
            'baseline': release_label(current), 'time': int(time.time()),
            'phases': active.get('phases', {}), 'failure': failure}
        state['active'] = None
        state['paused'] = True
        store.save(state)
        return
    try:
        _eventually(runtime, lambda: runtime.repair_proxy() or True)
    except Exception as error:
        failure['recovery'] = 'proxy repair unverified'
        failure['proxy'] = dict(diagnose(error), phase='repair')
        agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                     requested=requested, failure=failure,
                     rollback='failed' if phase == 'rollback' else 'not_attempted')
        return
    if active.get('offline'):
        if phase == 'prepare':
            agent.finish(store, active['id'], 'failure', running=agent.serving(current),
                         requested=requested, failure=failure)
        else:
            agent.finish(store, active['id'], 'error', running=agent.stopped(runtime), requested=requested,
                         failure=failure, rollback='failed' if phase == 'rollback' else 'not_attempted',
                         proof=active.get('proven_history'))
        return
    old_slots = active.get('slots') or {}
    services = ('web',) if kind == 'web' else ('web', 'server', 'sync')
    switched = phase in ('sync', 'smoke', 'retire', 'rollback')
    if phase == 'switch':
        try:
            switched = runtime.active_slots() != old_slots
        except Exception:
            switched = True
    proof = active.get('proven_history')
    history_phase = kind == 'full' and phase in ('candidates', 'switch', 'sync', 'smoke', 'retire', 'rollback')
    history_status, actual_digest = ('skip', None)

    def read_history():
        nonlocal history_status, actual_digest
        history_status, actual_digest = _history_status(runtime, state, active)
        return actual_digest is not None

    if history_phase:
        # 재부팅 직후에는 DB도 뜨는 중이다.
        _eventually(runtime, read_history)
    if not switched and phase in ('prepare', 'backup', 'candidates', 'switch'):
        try:
            live = runtime.active_slots()
        except Exception:
            live = None
        if not old_slots or live != old_slots:
            agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                         requested=requested, failure=failure)
            return
        if phase in ('prepare', 'backup'):
            try:
                _remove_slots(runtime, {s: proxy.other(old_slots[s]) for s in services}, services)
            except Exception:
                agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                             requested=requested, failure=failure)
                return
            agent.finish(store, active['id'], 'failure', running=agent.serving(current),
                         requested=requested, failure=failure)
            return
        if history_status == 'unknown':
            failure['migration_history'] = 'unknown'
            agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                         requested=requested, failure=failure,
                         rollback='failed' if phase == 'rollback' else 'not_attempted')
            return
        try:
            _remove_slots(runtime, {s: proxy.other(old_slots[s]) for s in services}, services)
        except Exception:
            agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                         requested=requested, failure=failure)
            return
        # 새 server가 멈추는 동안 마이그레이션이 커밋됐을 수 있다. 멈춘 뒤의 기록만 믿는다.
        read_history()
        if history_status == 'unknown':
            failure['migration_history'] = 'unknown'
            agent.finish(store, active['id'], 'error', running=_observe(runtime, current),
                         requested=requested, failure=failure)
            return
        commit = {'current_migrations_sha256': actual_digest} if history_status == 'candidate' else None
        agent.finish(store, active['id'], 'failure', running=agent.serving(current),
                     requested=requested, failure=failure, commit=commit)
        return
    if switched and history_phase and history_status == 'unknown':
        failure['migration_history'] = 'unknown'
    try:
        _eventually(runtime, lambda: _pointers_serving(runtime) or (_fix_proxy_pointers(runtime) and _pointers_serving(runtime)))
    except Exception:
        pass
    commit = None
    if switched and history_phase and history_status == 'candidate':
        commit = {'current_migrations_sha256': actual_digest}
    agent.finish(store, active['id'], 'error', running={'state': 'unverified', 'release': None},
                 requested=requested, failure=failure,
                 rollback='failed' if phase == 'rollback' else 'not_attempted',
                 proof=proof if proof else None, commit=commit)


def rollback_slots(store, runtime, github):
    import agent
    state = store.read()
    current = validate(state['current'])
    previous = state.get('previous')
    require(previous is not None and not state.get('active'), 'no recorded previous release or replacement active')
    if is_web(current):
        return _rollback_web_slots(store, runtime, github, current, previous)
    runtime.prepare_rollback(current, previous, evidence=state.get('current_evidence'))
    require(runtime.sync_holds_lock(), 'running sync does not hold the leader advisory lock')
    deployment = github.repo('/deployments', {'ref': current['sha'], 'task': 'rollback',
        'environment': 'production', 'auto_merge': False, 'required_contexts': [],
        'production_environment': True, 'payload': dict(previous, rollback_proof=current),
        'description': 'Operator restore of recorded previous image set'})
    ident = deployment['id']
    requested = release_label(previous)
    old_slots = runtime.active_slots()
    state['active'] = {'id': ident, 'manifest': previous, 'requested': requested, 'phase': 'prepare',
                       'phases': {'prepare': time.time()}, 'kind': 'full', 'slots': old_slots}
    store.save(state)
    phase = 'prepare'

    def journal(next_phase):
        nonlocal phase
        phase = next_phase
        value = store.read()
        value['active']['phase'] = phase
        value['active']['phases'][phase] = time.time()
        store.save(value)

    failure = None

    def end(outcome, running, rollback='not_attempted', commit=None, fail=None):
        agent.finish(store, ident, outcome, running=running, rollback=rollback, requested=requested,
                     failure=fail if fail is not None else failure, commit=commit)

    services = ('web', 'server', 'sync')
    new_slots = {s: proxy.other(old_slots[s]) for s in proxy.SLOTTED}
    try:
        journal('backup')
        runtime.backup(ident, online=True)
        journal('candidates')
        runtime.clean_inactive(services)
        runtime.start_slot('server', new_slots['server'], previous, SERVER_START_SECONDS)
        require(runtime.migration_compatible(current), 'unknown or incompatible migration state')
        runtime.start_slot('web', new_slots['web'], previous, CLIENT_START_SECONDS)
        runtime.start_slot('sync', new_slots['sync'], previous, CLIENT_START_SECONDS)
        runtime.wait_sync_state(runtime.slot_container('sync', new_slots['sync']), previous, 'standby')
        journal('switch')
        runtime.switch_proxy({'server': new_slots['server']})
        runtime.switch_proxy({'web': new_slots['web']})
        journal('sync')
        runtime.stop_old_sync(runtime.slot_container('sync', old_slots['sync']), current)
        runtime.wait_sync_state(runtime.slot_container('sync', new_slots['sync']), previous, 'ready')
        runtime.switch_proxy({'sync': new_slots['sync']})
        journal('smoke')
        runtime.smoke(previous)
    except Exception as error:
        failure = dict(diagnose(error), phase=phase)
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None})
            raise
        journal('rollback')
        try:
            result = _restore_old(runtime, current, old_slots, new_slots, services, previous)
            runtime.smoke(current)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            end('error', {'state': 'unverified', 'release': None}, 'failed')
            raise
        if not result['sync_verified']:
            failure['sync_rollback'] = result['sync_failure']
        end('error', _observe(runtime, current), 'failed')
        raise
    journal('retire')
    retire_failure = None
    for service in ('web', 'server', 'sync'):
        try:
            for cid in runtime.slot_containers(service, old_slots[service]):
                if runtime.container_running(cid):
                    runtime.stop_container(cid, 90)
                runtime.remove_container(cid)
        except Exception as retire_error:
            if retire_failure is None:
                retire_failure = dict(diagnose(retire_error), phase='retire')
    require(runtime.migration_compatible(current), 'post-rollback migration history not rehearsed')
    observed = getattr(runtime, 'observed_migrations', None)
    end('success', _observe(runtime, previous), 'succeeded', fail=retire_failure,
        commit={'current': previous, 'previous': None, 'paused': True, 'current_evidence': None,
                'current_migrations_sha256': digest(observed) if observed else None})
    return ident


def _rollback_web_slots(store, runtime, github, current, previous):
    import agent
    runtime.prepare_web_rollback(current, previous)
    deployment = github.repo('/deployments', {'ref': current['sha'], 'task': 'rollback',
        'environment': 'production', 'auto_merge': False, 'required_contexts': [],
        'production_environment': True, 'payload': dict(previous, rollback_proof=current),
        'description': 'Operator restore of recorded previous web image'})
    ident = deployment['id']
    requested = release_label(previous)
    old_slots = runtime.active_slots()
    new_slot = proxy.other(old_slots['web'])
    state = store.read()
    state['active'] = {'id': ident, 'manifest': previous, 'requested': requested, 'phase': 'candidates',
                       'phases': {}, 'kind': 'web', 'slots': old_slots}
    store.save(state)
    phase = 'candidates'

    def journal(next_phase):
        nonlocal phase
        phase = next_phase
        value = store.read()
        value['active']['phase'] = phase
        value['active']['phases'][phase] = time.time()
        store.save(value)

    failure = None

    def end(outcome, running, rollback='not_attempted', commit=None, fail=None):
        agent.finish(store, ident, outcome, running=running, rollback=rollback, requested=requested,
                     failure=fail if fail is not None else failure, commit=commit)

    try:
        runtime.clean_inactive(('web',))
        runtime.start_slot('web', new_slot, previous, CLIENT_START_SECONDS)
        journal('switch')
        runtime.switch_proxy({'web': new_slot})
        journal('smoke')
        runtime.smoke(previous)
    except Exception as error:
        failure = dict(diagnose(error), phase=phase)
        if isinstance(error, proxy.ProxyUnverified):
            end('error', {'state': 'unverified', 'release': None})
            raise
        journal('rollback')
        try:
            live = runtime.active_slots()
            if live.get('web') != old_slots['web']:
                runtime.switch_proxy({'web': old_slots['web']})
            _remove_slot(runtime, 'web', new_slot)
            runtime.smoke(current)
        except Exception as rollback_error:
            failure['rollback'] = dict(diagnose(rollback_error), phase='rollback')
            end('error', {'state': 'unverified', 'release': None}, 'failed')
            raise
        end('error', _observe(runtime, current), 'failed')
        raise
    journal('retire')
    retire_failure = None
    try:
        for cid in runtime.slot_containers('web', old_slots['web']):
            if runtime.container_running(cid):
                runtime.stop_container(cid, 90)
            runtime.remove_container(cid)
    except Exception as retire_error:
        retire_failure = dict(diagnose(retire_error), phase='retire')
    end('success', _observe(runtime, previous), 'succeeded', fail=retire_failure,
        commit={'current': previous, 'previous': None, 'paused': True})
    return ident


def restore_current(store, runtime, github=None):
    import agent
    state = store.read()
    require(state.get('paused') and not state.get('active'),
            'restore-current requires paused automation and no replacement')
    current = validate(state['current'])
    runtime.repair_proxy()
    if runtime.observe_state(current)['state'] == 'serving':
        runtime.smoke(current)
        return runtime.active_slots()
    active = runtime.active_slots()
    target = {}
    for service in SERVICES:
        pointed = active[service]
        alternate = proxy.other(pointed)
        if runtime.slot_image_matches(service, pointed, current):
            target[service] = pointed
        elif runtime.slot_image_matches(service, alternate, current):
            target[service] = alternate
        else:
            target[service] = alternate
    for service, timeout in (('server', SERVER_START_SECONDS), ('web', CLIENT_START_SECONDS)):
        slot = target[service]
        if not (runtime.slot_image_matches(service, slot, current)
                and runtime.slot_healthy(service, slot)):
            runtime.start_slot(service, slot, current, timeout)
        require(runtime.slot_image_matches(service, slot, current), 'current image not running')
    live = runtime.active_slots()
    if live.get('server') != target['server']:
        runtime.switch_proxy({'server': target['server']})
    live = runtime.active_slots()
    if live.get('web') != target['web']:
        runtime.switch_proxy({'web': target['web']})
    sync_target = target['sync']
    unverified_syncs = set()
    for slot in proxy.SLOTS:
        if slot == sync_target:
            continue
        for cid in runtime.slot_containers('sync', slot):
            if runtime.container_running(cid):
                release_hint = current if runtime.slot_image_matches('sync', slot, current) else None
                verified, _reason = runtime.stop_sync_verified(cid, release_hint)
                if not verified:
                    unverified_syncs.add(slot)
    if not runtime.sync_slot_ready(sync_target):
        if not (runtime.slot_image_matches('sync', sync_target, current)
                and runtime.slot_healthy('sync', sync_target)):
            runtime.start_slot('sync', sync_target, current, CLIENT_START_SECONDS)
        runtime.wait_sync_state(runtime.slot_container('sync', sync_target), current, 'ready')
    live = runtime.active_slots()
    if live.get('sync') != sync_target:
        runtime.switch_proxy({'sync': sync_target})
    for service in SERVICES:
        for slot in proxy.SLOTS:
            if slot == target[service]:
                continue
            if service == 'sync' and slot in unverified_syncs:
                continue
            try:
                _remove_slot(runtime, service, slot)
            except Exception:
                pass
    runtime.smoke(current)
    require(not unverified_syncs, 'service restored but the replaced sync did not prove its final save; container kept')
    return runtime.active_slots()


def _update_config(config_path, topology):
    path = Path(config_path)
    config = json.loads(path.read_text())
    config['layout'] = 'slots'
    config['topology'] = topology
    mode = path.stat().st_mode & 0o7777
    fd, name = tempfile.mkstemp(prefix='.config-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as output:
            json.dump(config, output, sort_keys=True, indent=2)
            output.write('\n')
            output.flush()
            os.fsync(output.fileno())
        os.chmod(name, mode)
        os.replace(name, path)
        directory = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def _legacy_container_ids(runtime, service):
    raw = command(['docker', 'ps', '-aq', '--filter',
                   'label=com.docker.compose.project=' + runtime.config['project'],
                   '--filter', 'label=com.docker.compose.service=' + service], env=runtime.env).decode().split()
    return raw


def _remove_legacy_containers(runtime):
    for service in SERVICES:
        try:
            ids = _legacy_container_ids(runtime, service)
        except Exception:
            ids = []
        for cid in ids:
            try:
                if runtime.container_running(cid):
                    runtime.stop_container(cid, 90)
                runtime.remove_container(cid)
            except Exception:
                pass


def adopt(store, runtime, config_path):
    import agent
    state = store.read()
    require(state.get('paused') and not state.get('active'),
            'adopt-slots requires paused automation and no active replacement')
    current = validate(state['current'])
    proxy_dir = runtime.slots_dir
    active_file = proxy_dir / proxy.ACTIVE_NAME
    config_file = proxy_dir / proxy.CONFIG_NAME
    proxy_present = active_file.exists() or config_file.exists()
    if proxy_present:
        require(active_file.exists() and config_file.exists(), 'incomplete proxy state')
        active = proxy.read_active(proxy_dir)
        require(active == {'web': 'a', 'server': 'a', 'sync': 'a'},
                'proxy state is not the adopted layout')
        runtime.legacy_mode = False
        runtime.current = current
        runtime.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', 'proxy',
                        release=current)
        runtime.repair_proxy()
        for service, timeout in (('server', SERVER_START_SECONDS), ('web', CLIENT_START_SECONDS),
                                 ('sync', CLIENT_START_SECONDS)):
            require(runtime.slot_image_matches(service, 'a', current), 'adopted slot image mismatch')
            if not runtime.slot_healthy(service, 'a'):
                runtime.start_slot(service, 'a', current, timeout)
        runtime.wait_sync_state(runtime.slot_container('sync', 'a'), current, 'ready')
        require(runtime.observe_state(current)['state'] == 'serving', 'adopted slots are not serving')
        runtime.smoke(current)
        _remove_legacy_containers(runtime)
        topology = runtime.topology()
        _update_config(config_path, topology)
        state = store.read()
        state['active'] = None
        state['previous'] = None
        state['paused'] = True
        store.save(state)
        return int(time.time())
    runtime.legacy_mode = True
    runtime.current = current
    try:
        runtime.smoke_credentials()
        require(Runtime.topology(runtime) == runtime.config['topology'], 'runtime topology differs from approved baseline')
        for service, image in current['images'].items():
            require(runtime.image_id(image) == runtime.inspect(service)['image'], 'running baseline image mismatch')
        require(runtime.sync_holds_lock(), 'running sync does not hold the leader advisory lock')
    except Exception:
        runtime.legacy_mode = False
        raise
    identity = int(time.time())
    legacy_ids = {}
    for service in SERVICES:
        try:
            legacy_ids[service] = Runtime.container(runtime, service)
        except Exception:
            legacy_ids[service] = None
    state['active'] = {'id': identity, 'manifest': current, 'requested': release_label(current),
                       'phase': 'backup', 'phases': {'backup': time.time()}, 'kind': 'adopt',
                       'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
    store.save(state)

    def set_phase(name):
        value = store.read()
        value['active']['phase'] = name
        value['active']['phases'][name] = time.time()
        store.save(value)

    def stop_slots():
        for service in ('web', 'sync', 'server'):
            try:
                _remove_slot(runtime, service, 'a', grace=30)
            except Exception:
                pass
        try:
            runtime.remove_container(runtime.proxy_container_id())
        except Exception:
            pass

    def restart_legacy():
        runtime.legacy_mode = True
        for service, timeout in (('server', SERVER_START_SECONDS), ('sync', CLIENT_START_SECONDS),
                                 ('web', CLIENT_START_SECONDS)):
            runtime.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', '--wait',
                            '--wait-timeout', str(timeout), service, release=current,
                            timeout=timeout + COMPOSE_GRACE_SECONDS)

    try:
        runtime.stop()
        runtime.backup(identity, online=False)
        proxy.initialize(runtime.slots_dir, {'web': 'a', 'server': 'a', 'sync': 'a'})
        runtime.legacy_mode = False
        set_phase('candidates')
        runtime.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', 'proxy',
                        release=current)
        runtime.start_slot('server', 'a', current, SERVER_START_SECONDS)
        require(digest(runtime.metadata()) == state.get('current_migrations_sha256'),
                'migration history changed during adoption')
        runtime.start_slot('web', 'a', current, CLIENT_START_SECONDS)
        runtime.start_slot('sync', 'a', current, CLIENT_START_SECONDS)
        runtime.wait_sync_state(runtime.slot_container('sync', 'a'), current, 'ready')
        set_phase('smoke')
        runtime.smoke(current)
    except Exception as error:
        try:
            runtime.legacy_mode = False
            stop_slots()
            for name in (proxy.CONFIG_NAME, proxy.ACTIVE_NAME, proxy.SIDE_NAME, proxy.ACTIVE_SIDE_NAME):
                try:
                    (runtime.slots_dir / name).unlink()
                except OSError:
                    pass
            restart_legacy()
        except Exception as rollback_error:
            state = store.read()
            state['paused'] = True
            state['active']['phase'] = 'rollback'
            store.save(state)
            raise rollback_error from error
        state = store.read()
        state['active'] = None
        store.save(state)
        raise

    for service, cid in legacy_ids.items():
        if cid:
            try:
                if runtime.container_running(cid):
                    runtime.stop_container(cid, 90)
                runtime.remove_container(cid)
            except Exception:
                pass
    topology = runtime.topology()
    _update_config(config_path, topology)
    state = store.read()
    state['active'] = None
    state['previous'] = None
    state['paused'] = True
    store.save(state)
    return identity
