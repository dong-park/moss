"""Slot deployment journal, failure table and crash recovery with a fake runtime."""
import copy
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import release
from release import Rejected
from test_contract import manifest

spec = importlib.util.spec_from_file_location('slots_under_test', Path(__file__).resolve().parents[1] / 'slots.py')
slots = importlib.util.module_from_spec(spec)
spec.loader.exec_module(slots)
agent_spec = importlib.util.spec_from_file_location('agent_slots_test', Path(__file__).resolve().parents[1] / 'agent.py')
agent = importlib.util.module_from_spec(agent_spec)
agent_spec.loader.exec_module(agent)


class Crash(BaseException):
    pass


HEAD = [{'version': '1', 'checksum': 1, 'success': True}]
CANDIDATE = [{'version': '1', 'checksum': 1, 'success': True}, {'version': '2', 'checksum': 2, 'success': True}]


class FakeSlotRuntime:
    layout = 'slots'

    def __init__(self, baseline_rows=None, candidate_rows=None, mode='none'):
        self.config = {'sync_ready_timeout_seconds': 1, 'recovery_wait_seconds': 0}
        self.images = {}
        self.proxy = {'web': 'a', 'server': 'a', 'sync': 'a'}
        self.containers = {}
        self.leader = None
        self.baseline_rows = copy.deepcopy(baseline_rows or HEAD)
        self.candidate_rows = copy.deepcopy(candidate_rows or self.baseline_rows)
        self.db_history = copy.deepcopy(self.baseline_rows)
        self.mode = mode
        self.lock_present = True
        self.apply_migrations = False
        self.sync_exit = 0
        self.marker_ok = True
        self.repair_error = None
        self.drain_fail = {}
        self.box_options = {}
        self.fail_server_after_start = False
        self.fail_server_rows = None
        self.metadata_error = None
        self.current = None
        self.evidence = None
        self.observed_migrations = None
        self.hook = None
        self.calls = []
        self.main = None

    def install(self, old, new):
        self.old = old
        self.new = new
        self.main = new['sha']
        for service in release.SERVICES:
            for version in (old, new):
                self.images[version['images'][service]] = 'id:' + version['images'][service]
        for service in release.SERVICES:
            key = item(service, 'a')
            box = {'running': True, 'image': old['images'][service],
                   'slot': 'a', 'service': service, 'exit': 0, 'marker': True}
            box.update(self.box_options.get(key, {}))
            self.containers[key] = box
        self.leader = 'a'
        self.proxy = {'web': 'a', 'server': 'a', 'sync': 'a'}

    def fire(self, name, *args):
        self.calls.append((name,) + args)
        if self.hook:
            self.hook(name, *args)

    def main_sha(self):
        return self.main

    def prepare(self, m, current, pull=True):
        self.fire('prepare', m['sha'])
        self.current = current
        self.evidence = {'migrations': {'baseline': self.baseline_rows, 'candidate': self.candidate_rows},
                         'migration_mode': self.mode}

    def prepare_web(self, m, current, pull=True):
        self.fire('prepare', m['sha'])
        self.current = current
        self.evidence = {'migrations': {'baseline': self.baseline_rows, 'candidate': self.candidate_rows},
                         'migration_mode': self.mode}

    def sync_holds_lock(self):
        self.fire('sync_holds_lock')
        return self.lock_present

    def metadata(self):
        self.fire('metadata')
        if self.metadata_error is not None:
            raise self.metadata_error
        return copy.deepcopy(self.db_history)

    def migration_compatible(self, m):
        self.fire('migration_compatible')
        actual = self.metadata()
        good = actual in (self.evidence['migrations']['baseline'], self.evidence['migrations']['candidate'])
        self.observed_migrations = actual if good else None
        return good

    def backup(self, attempt, online=False):
        self.fire('backup', online)

    def active_slots(self):
        return dict(self.proxy)

    def observe_state(self, version):
        for service in release.SERVICES:
            key = item(service, self.proxy[service])
            box = self.containers.get(key)
            if not (box and box['running'] and box['image'] == version['images'][service]):
                return {'state': 'unverified', 'release': None}
        return agent.serving(version)

    def repair_proxy(self):
        self.fire('repair_proxy')
        if self.repair_error is not None:
            raise self.repair_error
        return dict(self.proxy)

    def slot_image_matches(self, service, slot, version):
        box = self.containers.get(item(service, slot))
        return bool(box and box['image'] == version['images'][service])

    def slot_running(self, service, slot):
        return bool(self.containers.get(item(service, slot), {}).get('running'))

    def slot_healthy(self, service, slot):
        box = self.containers.get(item(service, slot))
        return bool(box and box['running'] and box.get('healthy', True))

    def sync_slot_ready(self, slot):
        box = self.containers.get(item('sync', slot))
        return bool(box and box['running'] and self.leader == slot)

    def prepare_rollback(self, current, previous, evidence=None):
        self.fire('prepare_rollback')

    def observe(self, version):
        self.fire('observe')
        if self.observe_state(version)['state'] != 'serving':
            raise Rejected('running service differs from recorded current')
        self.metadata()
        self.smoke(version)
        return {'migrations_sha256': release.digest(self.db_history)}

    def clean_inactive(self, services):
        self.fire('clean_inactive')
        for service in services:
            slot = 'b' if self.proxy[service] == 'a' else 'a'
            for key in list(self.containers):
                if key == item(service, slot):
                    self.remove_container(key)

    def start_slot(self, service, slot, version, timeout):
        self.fire('start_slot', service, slot)
        key = item(service, slot)
        box = {'running': True, 'image': version['images'][service],
               'slot': slot, 'service': service, 'exit': 0, 'marker': True}
        box.update(self.box_options.get(key, {}))
        self.containers[key] = box
        if service == 'server' and self.apply_migrations:
            self.db_history = copy.deepcopy(self.candidate_rows)
        if service == 'server' and self.fail_server_after_start:
            if self.fail_server_rows is not None:
                self.db_history = copy.deepcopy(self.fail_server_rows)
            raise RuntimeError('candidate server failed')
        if service == 'sync' and self.leader is None:
            self.leader = slot

    def container_obj(self, cid):
        if cid not in self.containers:
            raise Rejected('no container')
        return self.containers[cid]

    def slot_container(self, service, slot):
        key = item(service, slot)
        if key not in self.containers:
            raise Rejected('no container')
        return key

    def slot_containers(self, service, slot):
        key = item(service, slot)
        return [key] if key in self.containers else []

    def container_running(self, cid):
        return cid in self.containers and self.containers[cid]['running']

    def container_state(self, cid):
        box = self.container_obj(cid)
        return {'Running': box['running'], 'ExitCode': box['exit'], 'OOMKilled': False}

    def stop_container(self, cid, grace=90):
        self.fire('stop_container', cid)
        box = self.container_obj(cid)
        if not box['running']:
            return
        box['running'] = False
        if box['service'] == 'sync':
            box['exit'] = box.get('exit_on_stop', 1 if box.get('savefail') else 0)
            box['marker'] = box.get('marker_ok', not box.get('savefail'))
        else:
            box['exit'] = 143
            box['marker'] = self.marker_ok
        if box['service'] == 'sync' and self.leader == box['slot']:
            self.leader = None
            self.promote()

    def promote(self):
        if self.leader is None:
            for key, box in self.containers.items():
                if box['service'] == 'sync' and box['running']:
                    self.leader = box['slot']
                    return

    def wait_sync_state(self, cid, version, want):
        self.fire('wait_sync_state', want)
        box = self.container_obj(cid)
        actual = 'ready' if self.leader == box['slot'] else 'standby'
        if not box['running'] or actual != want:
            raise Rejected('sync did not become ' + want)
        return True

    def stop_sync_verified(self, cid, release=None):
        self.fire('stop_sync_verified', cid)
        box = self.container_obj(cid)
        standby = self.leader != box['slot']
        force = self.drain_fail.get(box['slot']) or self.drain_fail.get(cid)
        self.stop_container(cid, 90)
        if force:
            return False, force
        if not standby:
            if box['exit'] != 0:
                return False, 'sync failed graceful stop'
            if box.get('marker') is not True:
                return False, 'sync durable drain marker absent'
        elif box.get('marker') is not True:
            return False, 'sync durable drain marker absent'
        return True, None

    def stop_old_sync(self, cid, version):
        self.fire('stop_old_sync')
        box = self.container_obj(cid)
        was = box['running']
        self.stop_container(cid, 90)
        box = self.container_obj(cid)
        require = release.require
        require(not box['running'], 'sync is still running')
        require(box['exit'] == 0, 'sync failed graceful stop')
        if was and version and not version.get('bootstrap'):
            require(box.get('marker') is True, 'sync durable drain marker absent')

    def start_existing_sync(self, cid, version):
        self.fire('start_existing_sync')
        box = self.container_obj(cid)
        if not box['running']:
            box['running'] = True
            box['exit'] = 0
            if self.leader is None:
                self.leader = box['slot']
        self.wait_sync_state(cid, version, 'ready')

    def remove_container(self, cid):
        self.fire('remove_container', cid)
        box = self.containers.pop(cid, None)
        if box and box['service'] == 'sync' and box['running'] and self.leader == box['slot']:
            self.leader = None
            self.promote()

    def switch_proxy(self, changes):
        self.fire('switch_proxy', dict(changes))
        self.proxy.update(changes)
        return dict(self.proxy)

    def smoke(self, version):
        self.fire('smoke', version['sha'])
        for service in release.SERVICES:
            key = item(service, self.proxy[service])
            box = self.containers.get(key)
            if not (box and box['running'] and box['image'] == version['images'][service]):
                raise RuntimeError('smoke running image mismatch')

    def stop(self):
        self.fire('stop')
        for service in ('web', 'sync', 'server'):
            key = item(service, self.proxy[service])
            if key in self.containers and self.containers[key]['running']:
                self.stop_container(key, 90)
        self.promote()

    def halt(self):
        self.fire('halt')
        for key, box in self.containers.items():
            if box['running']:
                box['running'] = False
                box['exit'] = 143
        self.leader = None

    def start_server(self, version):
        self.fire('start_server')
        self.start_slot('server', self.proxy['server'], version, 1)

    def start_web(self, version):
        self.fire('start_web')
        self.start_slot('web', self.proxy['web'], version, 1)

    def start_clients(self, version):
        self.fire('start_clients')
        for service in ('sync', 'web'):
            self.start_slot(service, self.proxy[service], version, 1)

    def accepting_syncs(self):
        return [key for key, box in self.containers.items()
                if box['service'] == 'sync' and box['running'] and self.leader == box['slot']]


def item(service, slot):
    return '%s-%s' % (service, slot)


def web_manifest(current, web_image):
    shas = {s: current['sha'] for s in release.SERVICES}
    shas['web'] = 'e' * 40
    return {'version': 1, 'repository': release.REPOSITORY, 'environment': 'production',
            'sha': 'e' * 40, 'platform': 'linux/amd64', 'runtime_contract': 1,
            'config_sha256': current['config_sha256'], 'run_id': 2, 'run_attempt': 1,
            'images': dict(current['images'], web=web_image), 'baseline': dict(current['images']),
            'kind': 'web', 'baseline_sha': current['sha'], 'service_shas': shas}


def variants():
    new = manifest()
    old = manifest()
    old['images'] = dict(new['baseline'])
    old['sha'] = 'd' * 40
    return old, new


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = agent.Store(Path(self.tmp.name))
        self.old, self.new = variants()
        self.rt = FakeSlotRuntime()
        self.rt.install(self.old, self.new)
        self.store.save({'current': self.old, 'previous': None, 'attempts': {}, 'reports': [], 'active': None,
                         'paused': False, 'current_migrations_sha256': release.digest(HEAD),
                         'current_evidence': {'kept': True}})

    def apply(self, ident=42):
        slots.apply_slots(self.store, self.rt, ident, self.new)

    def attempt(self, ident=42):
        return self.store.read()['attempts'][str(ident)]

    def report(self):
        return self.store.read()['reports'][-1]

    def assert_invariants(self, online=True, expected_outcome=None):
        state = self.store.read()
        attempt = state['attempts']['42']
        report = state['reports'][-1]
        # No two sync processes accept connections together.
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)
        # At least one of old/new is running for every service (offline may stop everything).
        if online:
            for service in release.SERVICES:
                key = item(service, self.rt.proxy[service])
                box = self.rt.containers.get(key)
                self.assertTrue(box and box['running'], service)
                allowed = (self.old['images'][service], self.new['images'][service])
                self.assertIn(box['image'], allowed, service)
        if expected_outcome:
            self.assertEqual(attempt['outcome'], expected_outcome)
        # The recorded running state matches what is actually running.
        running = report['running']
        if running['state'] == 'serving':
            self.assertEqual(running['release'], attempt['running']['release'])
            current = state['current'] if running['release'] != self.new['sha'] else self.new
            actual = self.rt.observe_state(current)
            self.assertEqual(actual['state'], 'serving')
            self.assertEqual(running['release'], actual['release'])
        if attempt['outcome'] == 'error':
            self.assertTrue(state.get('paused'))
        if attempt['outcome'] == 'success':
            self.assertEqual(state['current'], self.new)


class TableTest(Base):
    """Each phase gets an injected exception and a simulated process death."""
    def scenarios(self):
        def raise_hook(name, predicate=lambda *args: True):
            state = {'done': False}
            def hook(call, *args):
                if state['done'] or call != name or not predicate(*args):
                    return
                state['done'] = True
                raise RuntimeError('injected')
            return hook
        return [
            ('prepare', raise_hook('prepare'), 'failure'),
            ('backup', raise_hook('backup'), 'failure'),
            ('candidates-server', raise_hook('start_slot', lambda s, slot: s == 'server'), 'failure'),
            ('candidates-web', raise_hook('start_slot', lambda s, slot: s == 'web'), 'failure'),
            ('candidates-sync', raise_hook('start_slot', lambda s, slot: s == 'sync'), 'failure'),
            ('switch', raise_hook('switch_proxy'), 'failure'),
            ('sync-stop', raise_hook('stop_old_sync'), 'failure'),
            ('sync-ready', raise_hook('wait_sync_state', lambda want: want == 'ready'), 'failure'),
            ('smoke', raise_hook('smoke', lambda sha: sha == self.new['sha']), 'failure'),
            ('retire', raise_hook('stop_container', lambda cid: cid.startswith('web-')), 'success'),
        ]

    def test_exception_per_phase(self):
        for name, hook, outcome in self.scenarios():
            with self.subTest(phase=name):
                self.setUp()
                self.rt.mode = 'online'
                self.rt.hook = hook
                self.apply()
                self.assert_invariants(online=True, expected_outcome=outcome)

    def test_process_death_per_phase(self):
        def crash_hook(name, predicate=lambda *args: True, count=1):
            state = {'seen': 0}
            def hook(call, *args):
                if call != name or not predicate(*args):
                    return
                state['seen'] += 1
                if state['seen'] == count:
                    raise Crash('power loss')
            return hook
        deaths = [
            ('prepare', crash_hook('prepare'), 'failure', True),
            ('backup', crash_hook('backup'), 'failure', True),
            ('candidates', crash_hook('start_slot', lambda s, slot: s == 'web'), 'failure', True),
            ('switch', crash_hook('switch_proxy', count=2), 'error', False),
            ('sync', crash_hook('stop_old_sync'), 'error', False),
            ('smoke', crash_hook('smoke', lambda sha: sha == self.new['sha']), 'error', False),
            ('retire', crash_hook('stop_container', lambda cid: cid.startswith('web-')), 'error', False),
        ]
        for name, hook, outcome, before_switch in deaths:
            with self.subTest(phase=name):
                self.setUp()
                self.rt.mode = 'online'
                self.rt.hook = hook
                with self.assertRaises(Crash):
                    self.apply()
                self.rt.hook = None
                slots.recover_slots(self.store, self.rt)
                attempt = self.attempt()
                self.assertEqual(attempt['outcome'], outcome)
                self.assertEqual(attempt['failure']['code'], 'interrupted')
                self.assertLessEqual(len(self.rt.accepting_syncs()), 1)
                for service in release.SERVICES:
                    key = item(service, self.rt.proxy[service])
                    box = self.rt.containers.get(key)
                    self.assertTrue(box and box['running'], service)
                    self.assertIn(box['image'], (self.old['images'][service], self.new['images'][service]))
                if before_switch:
                    self.assertEqual(self.report()['running']['release'], self.old['sha'])
                else:
                    self.assertEqual(attempt['running']['state'], 'unverified')

    def test_process_death_during_rollback(self):
        self.rt.mode = 'online'
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('smoke failed')
            if call == 'switch_proxy' and args and 'a' in args[0].values():
                raise Crash('power loss')
        self.rt.hook = hook
        with self.assertRaises(Crash):
            self.apply()
        self.rt.hook = None
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('error', 'failed'))
        self.assertEqual(attempt['running']['state'], 'unverified')
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_smoke_failure_rolls_back_to_old_and_records_actual_history(self):
        self.rt.candidate_rows = CANDIDATE
        self.rt.apply_migrations = True
        self.rt.mode = 'online'
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('public smoke failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.store.read()['current'], self.old)
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(CANDIDATE))
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_failed_rollback_records_error(self):
        self.rt.mode = 'online'
        depth = {'smoke': 0}
        def hook(call, *args):
            if call == 'smoke':
                depth['smoke'] += 1
                if depth['smoke'] >= 1:
                    raise RuntimeError('rollback smoke failed')
        self.rt.hook = hook
        self.apply()
        self.assertEqual(self.attempt()['outcome'], 'error')
        self.assertEqual(self.attempt()['rollback'], 'failed')
        self.assertTrue(self.store.read()['paused'])

    def test_rollback_proxy_failure_records_error(self):
        self.rt.mode = 'online'
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('smoke failed')
            if call == 'switch_proxy' and args and 'a' in args[0].values():
                raise RuntimeError('proxy restore failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('error', 'failed'))
        self.assertTrue(self.store.read()['paused'])
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_retire_failure_is_success_with_new_version_serving(self):
        self.rt.mode = 'online'
        def hook(call, *args):
            if call == 'remove_container' and args and args[0].startswith('server-'):
                raise RuntimeError('remove failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'success')
        self.assertEqual(self.report()['state'], 'success')
        self.assertEqual(self.rt.observe_state(self.new)['state'], 'serving')

    def test_flyway_failure_same_history_is_failure_and_cleans_candidate(self):
        self.rt.mode = 'online'
        def hook(call, *args):
            if call == 'start_slot' and args[0] == 'server':
                raise RuntimeError('flyway failed')
        self.rt.hook = hook
        self.apply()
        self.assertEqual(self.attempt()['outcome'], 'failure')
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertNotIn('server-b', self.rt.containers)

    def test_flyway_failure_changed_history_is_error_old_still_serving(self):
        self.rt.mode = 'online'
        self.rt.db_history = copy.deepcopy(CANDIDATE)
        def hook(call, *args):
            if call == 'start_slot' and args[0] == 'server':
                raise RuntimeError('flyway failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertEqual(attempt['running']['state'], 'serving')
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertTrue(self.store.read()['paused'])

    def test_candidate_web_failure_after_migration_records_actual_history(self):
        self.rt.mode = 'online'
        self.rt.candidate_rows = CANDIDATE
        self.rt.apply_migrations = True
        def hook(call, *args):
            if call == 'start_slot' and args[0] == 'web':
                raise RuntimeError('web failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'failure')
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(CANDIDATE))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_sync_save_failure_restarts_old_sync_and_cleans_candidates(self):
        self.rt.mode = 'online'
        self.rt.containers['sync-a']['savefail'] = True
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'failure')
        self.assertEqual(attempt['rollback'], 'succeeded')
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertNotIn('sync-b', self.rt.containers)
        self.assertEqual(self.rt.leader, 'a')

    def test_leftover_inactive_container_is_removed_before_start(self):
        self.rt.mode = 'online'
        self.rt.containers['web-b'] = {'running': True, 'image': 'stale', 'slot': 'b',
                                       'service': 'web', 'exit': 0, 'marker': True}
        self.rt.containers['web-b']['image'] = self.new['images']['web']
        self.apply()
        names = [c for c in self.rt.calls if c[0] == 'remove_container']
        self.assertIn(('remove_container', 'web-b'), names)

    def test_absent_sync_lock_uses_offline_order(self):
        self.rt.mode = 'online'
        self.rt.lock_present = False
        self.apply()
        names = [c[0] for c in self.rt.calls]
        self.assertIn('stop', names)
        self.assertIn('backup', names)
        self.assertEqual(self.attempt()['outcome'], 'success')
        self.assertTrue(self.store.read()['active'] is None)
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_offline_mode_stops_writers_and_rotates_in_active_slots(self):
        self.rt.mode = 'offline'
        self.rt.apply_migrations = True
        self.rt.candidate_rows = CANDIDATE
        self.apply()
        self.assertEqual(self.attempt()['outcome'], 'success')
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(CANDIDATE))
        self.assertEqual(self.rt.observe_state(self.new)['state'], 'serving')
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_missing_migration_mode_is_offline(self):
        def prepare(m, current, pull=True):
            self.rt.fire('prepare', m['sha'])
            self.rt.current = current
            self.rt.evidence = {'migrations': {'baseline': HEAD, 'candidate': HEAD}}
        self.rt.prepare = prepare
        self.apply()
        names = [c[0] for c in self.rt.calls]
        self.assertIn('stop', names)
        self.assertEqual(self.attempt()['outcome'], 'success')

    def test_agent_dispatches_slots_layout(self):
        self.rt.mode = 'online'
        agent.apply(self.store, self.rt, 42, self.new)
        self.assertEqual(self.attempt()['outcome'], 'success')

    def test_install_ships_slot_files(self):
        text = (Path(__file__).resolve().parents[1] / 'install.sh').read_text()
        for needed in ('compose.slots.yml', 'slots.py', 'proxy.py', 'migrations.py'):
            self.assertIn(needed, text)

    def test_idempotent(self):
        self.rt.mode = 'online'
        self.apply()
        calls = list(self.rt.calls)
        self.apply()
        self.assertEqual(calls, self.rt.calls)


class TopologyTest(unittest.TestCase):
    def test_active_slot_letter_does_not_change_topology(self):
        rt = slots.SlotRuntime({'state_dir': '/tmp/no-such-dir-zd-n7', 'docker_config': '/tmp'}, None)
        rt.inspect = lambda service: {
            'mounts': [{'Type': 'volume', 'Name': 'filedata', 'Destination': '/data/files'}],
            'networks': {'moss_default': {}},
            'ports': {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '8080'}]},
            'image': 'sha256:abc'}
        active = {'web': 'a', 'server': 'a', 'sync': 'a'}
        rt.active_slots = lambda: dict(active)
        old = rt.topology()
        active.update(web='b', server='b', sync='b')
        new = rt.topology()
        self.assertEqual(old, new)
        self.assertIn('proxy', old)
        self.assertIn('postgres', old)


class WebAndOfflineTableTest(Base):
    def web_setup(self):
        rt = FakeSlotRuntime()
        web_only = web_manifest(self.old, self.new['images']['web'])
        rt.install(self.old, web_only)
        state = self.store.read()
        state['current'] = self.old
        self.store.save(state)
        return rt, web_only

    def test_web_only_keeps_server_and_sync_containers(self):
        rt, web_only = self.web_setup()
        old_server = dict(rt.containers['server-a'])
        old_sync = dict(rt.containers['sync-a'])
        slots.apply_slots(self.store, rt, 42, web_only)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'success')
        self.assertEqual(rt.containers['server-a'], old_server)
        self.assertEqual(rt.containers['sync-a'], old_sync)
        self.assertEqual(rt.proxy, {'web': 'b', 'server': 'a', 'sync': 'a'})
        self.assertEqual(self.store.read()['current'], web_only)

    def test_web_only_smoke_failure_restores_old_web(self):
        rt, web_only = self.web_setup()
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == web_only['sha']:
                raise RuntimeError('smoke failed')
        rt.hook = hook
        slots.apply_slots(self.store, rt, 42, web_only)
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(rt.proxy['web'], 'a')
        self.assertEqual(rt.observe_state(self.old)['state'], 'serving')

    def test_web_only_crash_after_switch_is_unverified(self):
        rt, web_only = self.web_setup()
        def hook(call, *args):
            if call == 'smoke':
                raise Crash('power loss')
        rt.hook = hook
        with self.assertRaises(Crash):
            slots.apply_slots(self.store, rt, 42, web_only)
        rt.hook = None
        slots.recover_slots(self.store, rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertEqual(attempt['running']['state'], 'unverified')
        self.assertTrue(rt.containers['server-a']['running'])
        self.assertTrue(rt.containers['sync-a']['running'])


if __name__ == '__main__':
    unittest.main()
