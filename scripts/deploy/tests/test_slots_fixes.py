"""Regression tests from the N7 review fixes (rollback order, proxy repair, recovery, offline)."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import proxy
import release
from release import Rejected
from test_slots import (Base, CANDIDATE, Crash, FakeSlotRuntime, HEAD, agent, item,
                        slots, variants)


class BaseFixes(Base):
    def setUp(self):
        super().setUp()
        self.rt.mode = 'online'

    def calls(self, name):
        return [call for call in self.rt.calls if call[0] == name]

    def index(self, name, predicate=lambda call: True):
        for index, call in enumerate(self.rt.calls):
            if call[0] == name and predicate(call):
                return index
        return None


class RollbackOrderTest(BaseFixes):
    def test_rollback_order_and_cleanup_failure_does_not_block(self):
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('smoke failed')
            if call == 'remove_container' and args and args[0] == 'web-b':
                raise RuntimeError('remove failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertEqual(self.rt.leader, 'a')
        self.assertIn('web-b', self.rt.containers)
        self.assertNotIn('sync-b', self.rt.containers)
        self.assertNotIn('server-b', self.rt.containers)
        smoke_index = self.index('smoke', lambda c: c[1] == self.new['sha'])
        switch_web_server = self.index('switch_proxy', lambda c: any(k in c[1] for k in ('web', 'server'))
                                       and all(v == 'a' for v in c[1].values()))
        stop_new_sync = self.index('stop_sync_verified')
        start_old_sync = self.index('start_existing_sync')
        switch_sync = self.index('switch_proxy', lambda c: c[1].get('sync') == 'a')
        cleanup = self.index('remove_container', lambda c: c[1] in ('web-b', 'server-b', 'sync-b'))
        self.assertLess(smoke_index, switch_web_server)
        self.assertLess(switch_web_server, stop_new_sync)
        self.assertLess(stop_new_sync, start_old_sync)
        self.assertLess(start_old_sync, switch_sync)
        self.assertLess(switch_sync, cleanup)

    def test_new_sync_drain_unverified_ends_error_and_keeps_container(self):
        self.rt.drain_fail = {'b': 'sync durable drain marker absent'}
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('smoke failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertEqual(attempt['running']['state'], 'serving')
        self.assertIn('sync-b', self.rt.containers)
        self.assertFalse(self.rt.containers['sync-b']['running'])
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertIn('sync_rollback', attempt['failure'])
        self.assertLessEqual(len(self.rt.accepting_syncs()), 1)

    def test_old_sync_save_failure_uses_same_rollback_order(self):
        self.rt.containers['sync-a']['savefail'] = True
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.rt.leader, 'a')
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertNotIn('sync-b', self.rt.containers)
        stop_new_sync = self.index('stop_sync_verified')
        start_old_sync = self.index('start_existing_sync')
        switch_sync = self.index('switch_proxy', lambda c: c[1].get('sync') == 'a')
        cleanup = self.index('remove_container', lambda c: c[1] == 'web-b')
        self.assertIsNotNone(stop_new_sync)
        self.assertIsNotNone(start_old_sync)
        self.assertLess(stop_new_sync, start_old_sync)
        if switch_sync is not None:
            self.assertLess(start_old_sync, switch_sync)
            self.assertLess(switch_sync, cleanup)
        else:
            self.assertLess(start_old_sync, cleanup)

    def test_standby_sync_rollback_only_requires_marker(self):
        self.rt.box_options['sync-b'] = {'exit_on_stop': 1, 'marker_ok': True}
        state = {'switch': 0}
        def hook(call, *args):
            if call == 'switch_proxy':
                state['switch'] += 1
                if state['switch'] == 2:
                    raise RuntimeError('web switch failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertTrue(self.calls('stop_sync_verified'))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')


class ProxyFixTest(unittest.TestCase):
    OLD = {'web': 'a', 'server': 'a', 'sync': 'a'}
    NEW = {'web': 'b', 'server': 'b', 'sync': 'b'}

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix='zd-n7-proxyfix-'))
        self.addCleanup(lambda: __import__('shutil').rmtree(self.dir, True))
        proxy.initialize(self.dir, self.OLD)

    def make_run(self, loaded=None):
        old_value = self.OLD
        class Run:
            def __init__(self, directory, loaded):
                self.directory = directory
                self.loaded = proxy._fingerprint(old_value if loaded is None else loaded)
                self.reload_fail = False
                self.poison = None
                self.reloads = 0
            def __call__(self, args):
                if args[0] == 'sh':
                    expected = args[2].rstrip().split()[-1]
                    return 0 if self.loaded == expected else 1
                if '-t' in args:
                    return 0
                if 'reload' in args:
                    self.reloads += 1
                    if self.reload_fail:
                        if self.poison:
                            self.loaded = self.poison
                        return 1
                    text = (self.directory / proxy.CONFIG_NAME).read_text()
                    match = __import__('re').search(r'return 200 "([0-9a-f]+)";', text)
                    self.loaded = match.group(1)
                    return 0
                raise AssertionError(args)
        return Run(self.dir, loaded)

    def test_rollback_reload_unverified_raises_proxy_unverified(self):
        run = self.make_run()
        proxy.switch(self.dir, {'web': 'b'}, run)
        run.reload_fail = True
        run.poison = 'deadbeef'
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.1):
            with self.assertRaises(proxy.ProxyUnverified):
                proxy.switch(self.dir, {'web': 'a'}, run)
        self.assertEqual(proxy.read_active(self.dir), {'web': 'b', 'server': 'a', 'sync': 'a'})

    def test_repair_restores_files_and_live_to_active_json(self):
        (self.dir / proxy.CONFIG_NAME).write_text(proxy.render(self.NEW))
        run = self.make_run(loaded=self.OLD)
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.2):
            active = proxy.repair(self.dir, run)
        self.assertEqual(active, self.OLD)
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual((self.dir / proxy.CONFIG_NAME).read_text(), proxy.render(self.OLD))
        self.assertEqual(run.loaded, proxy._fingerprint(self.OLD))

    def test_repair_reloads_stale_live_fingerprint(self):
        run = self.make_run(loaded=self.NEW)
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.2):
            self.assertEqual(proxy.repair(self.dir, run), self.OLD)
        self.assertEqual(run.loaded, proxy._fingerprint(self.OLD))
        self.assertGreaterEqual(run.reloads, 1)

    def test_repair_unverified_raises(self):
        (self.dir / proxy.CONFIG_NAME).write_text(proxy.render(self.NEW))
        run = self.make_run(loaded=self.OLD)
        run.reload_fail = True
        run.poison = 'deadbeef'
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.1):
            with self.assertRaises(proxy.ProxyUnverified):
                proxy.repair(self.dir, run)


class ProxyCallerTest(BaseFixes):
    def test_initial_switch_proxy_unverified_touches_no_slots(self):
        def hook(call, *args):
            if call == 'switch_proxy':
                raise proxy.ProxyUnverified('nginx rollback not verified')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertFalse(self.calls('remove_container'))
        self.assertFalse(self.calls('stop_sync_verified'))
        self.assertFalse(self.calls('start_existing_sync'))
        self.assertTrue(self.rt.containers['web-b']['running'])
        self.assertTrue(self.rt.containers['sync-b']['running'])
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_apply_repairs_proxy_before_any_side_effect(self):
        self.rt.repair_error = proxy.ProxyUnverified('nginx repair not verified')
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertTrue(self.calls('repair_proxy'))
        self.assertFalse(self.calls('backup'))
        self.assertFalse(self.calls('start_slot'))
        self.assertFalse(self.calls('remove_container'))
        self.assertFalse(self.calls('stop_sync_verified'))

    def test_recover_repairs_proxy_before_deleting_candidates(self):
        self.rt.containers[item('web', 'b')] = {
            'running': True, 'image': self.new['images']['web'], 'slot': 'b',
            'service': 'web', 'exit': 0, 'marker': True}
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        self.rt.repair_error = proxy.ProxyUnverified('nginx repair not verified')
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertTrue(self.calls('repair_proxy'))
        self.assertFalse(self.calls('remove_container'))
        self.assertIn('web-b', self.rt.containers)


class RecoverPointerAndHistoryTest(BaseFixes):
    def proof(self):
        return {'sha256': release.digest(HEAD), 'kind': 'baseline', 'requested': self.new['sha'],
                'evidence_sha256': self.new['evidence_sha256'], 'baseline_images': self.old['images']}

    def test_recover_switches_dead_sync_pointer_to_ready_slot(self):
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'a'}
        self.rt.containers[item('web', 'b')] = {'running': True, 'image': self.new['images']['web'],
                                               'slot': 'b', 'service': 'web', 'exit': 0, 'marker': True}
        self.rt.containers[item('server', 'b')] = {'running': True, 'image': self.new['images']['server'],
                                                  'slot': 'b', 'service': 'server', 'exit': 0, 'marker': True}
        self.rt.containers[item('sync', 'a')]['running'] = False
        self.rt.containers[item('sync', 'b')] = {'running': True, 'image': self.new['images']['sync'],
                                                'slot': 'b', 'service': 'sync', 'exit': 0, 'marker': True}
        self.rt.leader = 'b'
        proof = self.proof()
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'sync', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'proven_history': proof,
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertEqual(self.rt.proxy['sync'], 'b')
        self.assertEqual(attempt['proven_history'], proof)
        self.assertFalse(self.calls('remove_container'))
        self.assertFalse(self.calls('stop_sync_verified'))

    def test_recover_waits_for_containers_still_starting_after_a_reboot(self):
        self.rt.config['recovery_wait_seconds'] = 5
        self.rt.containers[item('sync', 'a')]['running'] = False
        self.rt.containers[item('sync', 'b')] = {'running': True, 'image': self.new['images']['sync'],
                                                'slot': 'b', 'service': 'sync', 'exit': 0, 'marker': True}
        self.rt.leader = 'b'
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'sync', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        ready, repair, asked = self.rt.sync_slot_ready, self.rt.repair_proxy, {'sync': 0, 'repair': 0}

        def slow_ready(slot):
            asked['sync'] += 1
            return asked['sync'] > 4 and ready(slot)

        def slow_repair():
            asked['repair'] += 1
            if asked['repair'] < 3:
                raise proxy.ProxyUnverified('starting')
            return repair()
        self.rt.sync_slot_ready, self.rt.repair_proxy = slow_ready, slow_repair
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.rt.proxy['sync'], 'b')
        self.assertEqual(self.attempt()['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])

    def test_recover_switches_dead_web_and_server_to_healthy_old(self):
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'b'}
        for service in ('web', 'server', 'sync'):
            self.rt.containers[item(service, 'b')] = {
                'running': service == 'sync', 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}
        self.rt.leader = 'b'
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'smoke', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.rt.proxy['web'], 'a')
        self.assertEqual(self.rt.proxy['server'], 'a')
        self.assertEqual(self.rt.proxy['sync'], 'b')
        self.assertEqual(self.attempt()['outcome'], 'error')

    def test_recover_candidates_applied_candidate_history_records_it(self):
        self.rt.db_history = copy.deepcopy(CANDIDATE)
        for service in ('web', 'server', 'sync'):
            self.rt.containers[item(service, 'b')] = {
                'running': True, 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(CANDIDATE)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'failure')
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(CANDIDATE))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertNotIn('web-b', self.rt.containers)

    def test_recover_candidates_old_history_is_failure(self):
        for service in ('web',):
            self.rt.containers[item(service, 'b')] = {
                'running': True, 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(CANDIDATE)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.attempt()['outcome'], 'failure')
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(HEAD))
        self.assertNotIn('web-b', self.rt.containers)

    def test_recover_candidates_unknown_history_is_error_without_cleanup(self):
        self.rt.db_history = [{'version': '99', 'checksum': 9, 'success': True}]
        self.rt.containers[item('web', 'b')] = {
            'running': True, 'image': self.new['images']['web'], 'slot': 'b',
            'service': 'web', 'exit': 0, 'marker': True}
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(CANDIDATE)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertFalse(self.calls('remove_container'))
        self.assertIn('web-b', self.rt.containers)
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_recover_candidates_unreadable_history_is_error_without_cleanup(self):
        self.rt.metadata_error = RuntimeError('db unreadable')
        self.rt.containers[item('web', 'b')] = {
            'running': True, 'image': self.new['images']['web'], 'slot': 'b',
            'service': 'web', 'exit': 0, 'marker': True}
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(CANDIDATE)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.attempt()['outcome'], 'error')
        self.assertFalse(self.calls('remove_container'))
        self.assertIn('web-b', self.rt.containers)

    def test_recover_after_switch_records_candidate_history_and_proof(self):
        self.rt.db_history = copy.deepcopy(CANDIDATE)
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'b'}
        for service in ('web', 'server', 'sync'):
            self.rt.containers[item(service, 'b')] = {
                'running': True, 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}
        self.rt.leader = 'b'
        proof = self.proof()
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'smoke', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'proven_history': proof,
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(CANDIDATE)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertEqual(self.store.read()['current_migrations_sha256'], release.digest(CANDIDATE))
        self.assertEqual(attempt['proven_history'], proof)
        self.assertFalse(self.calls('remove_container'))

    def test_evidence_migration_digests_journaled_before_candidates(self):
        self.rt.candidate_rows = copy.deepcopy(CANDIDATE)
        def hook(call, *args):
            if call == 'start_slot':
                raise Crash('power loss')
        self.rt.hook = hook
        with self.assertRaises(Crash):
            self.apply()
        active = self.store.read()['active']
        self.assertIn('evidence_migrations', active)
        self.assertEqual(active['evidence_migrations']['baseline'], release.digest(HEAD))
        self.assertEqual(active['evidence_migrations']['candidate'], release.digest(CANDIDATE))


class CandidateFailureTest(BaseFixes):
    def test_changed_history_server_failure_stops_candidate_without_deleting(self):
        self.rt.fail_server_after_start = True
        self.rt.fail_server_rows = copy.deepcopy(CANDIDATE)
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertIn('server-b', self.rt.containers)
        self.assertFalse(self.rt.containers['server-b']['running'])
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')


class OfflineFailureTest(BaseFixes):
    def offline(self):
        self.rt.mode = 'offline'
        self.rt.candidate_rows = copy.deepcopy(CANDIDATE)
        self.rt.apply_migrations = True

    def test_backup_failure_restarts_old_because_halt_returns_none(self):
        self.offline()
        def hook(call, *args):
            if call == 'backup':
                raise RuntimeError('backup failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_smoke_failure_restarts_old(self):
        self.offline()
        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise RuntimeError('smoke failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_server_failure_stops_writers(self):
        self.offline()
        self.rt.fail_server_after_start = True
        self.rt.fail_server_rows = copy.deepcopy(CANDIDATE)
        self.apply()
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertEqual(attempt['running']['state'], 'stopped')
        self.assertFalse(any(box['running'] for box in self.rt.containers.values()))

    def test_clients_failure_restarts_old(self):
        self.offline()
        seen = {'web': 0}
        def hook(call, *args):
            if call == 'start_slot' and args and args[0] == 'web':
                seen['web'] += 1
                if seen['web'] == 1:
                    raise RuntimeError('web failed')
        self.rt.hook = hook
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')

    def test_fake_runtime_returns_match_real(self):
        self.rt.prepare(self.new, self.old)
        self.assertIsNone(self.rt.backup(1))
        self.assertIsNone(self.rt.clean_inactive(('web',)))
        self.assertIsInstance(self.rt.switch_proxy({}), dict)
        self.assertIsInstance(self.rt.active_slots(), dict)
        self.assertIsInstance(self.rt.observe_state(self.old), dict)
        self.assertIsInstance(self.rt.metadata(), list)
        self.assertIsInstance(self.rt.sync_holds_lock(), bool)
        self.assertIsInstance(self.rt.migration_compatible(self.new), bool)
        self.assertIsInstance(self.rt.repair_proxy(), dict)
        self.assertIsNone(self.rt.prepare_rollback(self.old, self.new))
        self.assertIsInstance(self.rt.observe(self.old), dict)
        self.assertIsInstance(self.rt.slot_healthy('web', 'a'), bool)
        self.assertIsInstance(self.rt.sync_slot_ready('a'), bool)
        self.assertIsInstance(self.rt.slot_image_matches('web', 'a', self.old), bool)
        self.assertIs(self.rt.wait_sync_state('sync-a', self.old, 'ready'), True)
        self.assertIsInstance(self.rt.stop_sync_verified('sync-a', self.old), tuple)
        self.assertIsNone(self.rt.halt())
        self.assertIsNone(self.rt.stop())


class RestoreCurrentTest(BaseFixes):
    def add_error_attempt(self):
        state = self.store.read()
        state['paused'] = True
        state['attempts']['7'] = {'outcome': 'error', 'sha': None, 'requested': self.new['sha'],
                                  'running': {'state': 'unverified', 'release': None},
                                  'rollback': 'not_attempted', 'baseline': self.old['sha'],
                                  'time': 1, 'phases': {}, 'failure': {'phase': 'smoke'}}
        state['reports'] = [{'id': 7, 'state': 'error', 'sha': None, 'requested': self.new['sha'],
                             'baseline': self.old['sha'], 'running': {'state': 'unverified', 'release': None},
                             'rollback': 'not_attempted'}]
        self.store.save(state)

    def test_restore_current_returns_switched_dead_slots_and_reconcile_passes(self):
        self.add_error_attempt()
        for service in ('web', 'server', 'sync'):
            self.rt.containers[item(service, 'b')] = {
                'running': True, 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}
            self.rt.containers[item(service, 'a')]['running'] = False
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'b'}
        self.rt.leader = 'b'
        slots.restore_current(self.store, self.rt)
        self.assertEqual(self.rt.proxy, {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertEqual(self.rt.leader, 'a')
        state = self.store.read()
        self.assertTrue(state['paused'])
        self.assertIsNone(state['active'])
        self.assertEqual(state['current'], self.old)
        agent.reconcile(self.store, self.rt, 7)
        self.assertIn('reconciled', self.attempt(7))

    def test_restore_current_when_already_serving_only_verifies(self):
        self.add_error_attempt()
        slots.restore_current(self.store, self.rt)
        self.assertTrue(self.calls('smoke'))
        self.assertFalse(self.calls('start_slot'))
        self.assertFalse(self.calls('stop_sync_verified'))
        self.assertFalse(self.calls('switch_proxy'))
        self.assertTrue(self.store.read()['paused'])

    def test_restore_current_requires_paused_and_idle(self):
        state = self.store.read()
        with self.assertRaises(Rejected):
            slots.restore_current(self.store, self.rt)
        state['paused'] = True
        state['active'] = {'id': 1, 'phase': 'smoke', 'manifest': self.new, 'slots': self.rt.active_slots()}
        self.store.save(state)
        with self.assertRaises(Rejected):
            slots.restore_current(self.store, self.rt)


class OperatorAdoptAndRollbackTest(BaseFixes):
    def test_control_parses_restore_current(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            'control_fixes', Path(__file__).resolve().parents[1] / 'control.py')
        control = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(control)
        args = control.parse(['--config', '/no/config', 'restore-current'])
        self.assertEqual(args.command, 'restore-current')

    def test_adopt_requires_paused(self):
        state = self.store.read()
        state['paused'] = False
        self.store.save(state)
        with self.assertRaises(Rejected):
            slots.adopt(self.store, object(), '/no/config')

    def test_rollback_slots_requires_sync_lock(self):
        state = self.store.read()
        state['previous'] = self.old
        state['current'] = self.new
        self.store.save(state)
        self.rt.lock_present = False
        class API:
            def repo(self, path, body=None):
                raise AssertionError('github called before lock check')
        with self.assertRaises(Rejected):
            slots.rollback_slots(self.store, self.rt, API())
        self.assertTrue(self.calls('sync_holds_lock'))
        self.assertFalse(self.calls('backup'))

    def test_legacy_recover_of_adopt_interruption_does_not_stop_services(self):
        class Spy:
            def __init__(self): self.calls = []
            def stop(self): self.calls.append('stop')
            def halt(self): self.calls.append('halt')
        spy = Spy()
        state = self.store.read()
        state['active'] = {'id': 99, 'kind': 'adopt', 'phase': 'smoke', 'manifest': self.old,
                           'requested': self.old['sha'], 'phases': {}}
        self.store.save(state)
        agent.recover(self.store, spy)
        self.assertEqual(spy.calls, [])
        state = self.store.read()
        self.assertIsNone(state['active'])
        self.assertTrue(state['paused'])
        attempt = state['attempts']['99']
        self.assertEqual(attempt['outcome'], 'error')
        self.assertEqual(attempt['failure']['code'], 'interrupted')
        self.assertEqual(attempt['running']['state'], 'unverified')


if __name__ == '__main__':
    unittest.main()
