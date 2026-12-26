"""두 번째 리뷰의 지적: 복구가 DB 기록과 저장 증거를 사실대로 남긴다."""
import copy
from pathlib import Path
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import proxy
import release
from release import Rejected
from test_slots import CANDIDATE, Crash, HEAD, agent, item, slots
from test_slots_fixes import BaseFixes

DIGESTS = {'baseline': release.digest(HEAD), 'candidate': release.digest(CANDIDATE)}
A = {'web': 'a', 'server': 'a', 'sync': 'a'}


class Review2Test(BaseFixes):
    def candidates_up(self):
        for service in release.SERVICES:
            self.rt.containers[item(service, 'b')] = {
                'running': True, 'image': self.new['images'][service],
                'slot': 'b', 'service': service, 'exit': 0, 'marker': True}

    def interrupted(self, phase, **extra):
        state = self.store.read()
        state['active'] = dict({'id': 42, 'phase': phase, 'kind': 'full', 'manifest': self.new,
                                'requested': self.new['sha'], 'phases': {}, 'slots': dict(A),
                                'evidence_migrations': dict(DIGESTS)}, **extra)
        self.store.save(state)

    def proof_value(self):
        return {'sha256': DIGESTS['candidate'], 'kind': 'candidate', 'requested': self.new['sha'],
                'evidence_sha256': 'e' * 64, 'baseline_images': self.old['images']}

    def test_history_committed_while_the_candidate_stops_is_recorded(self):
        self.candidates_up()
        self.interrupted('candidates')

        def hook(call, *args):
            if call == 'stop_container' and args[0] == item('server', 'b'):
                self.rt.db_history = copy.deepcopy(CANDIDATE)
        self.rt.hook = hook
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.attempt()['outcome'], 'failure')
        self.assertEqual(self.store.read()['current_migrations_sha256'], DIGESTS['candidate'])

    def test_unknown_history_after_stopping_is_an_error(self):
        self.candidates_up()
        self.interrupted('candidates')

        def hook(call, *args):
            if call == 'stop_container' and args[0] == item('server', 'b'):
                self.rt.db_history = copy.deepcopy(CANDIDATE) + [{'version': '99', 'checksum': 1, 'success': True}]
        self.rt.hook = hook
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.attempt()['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])

    def test_history_is_read_again_while_the_database_starts(self):
        self.rt.config['recovery_wait_seconds'] = 5
        self.candidates_up()
        self.rt.db_history = copy.deepcopy(CANDIDATE)
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'b'}
        self.rt.containers[item('sync', 'a')]['running'] = False
        self.rt.leader = 'b'
        self.interrupted('sync', proven_history=self.proof_value())
        real, asked = self.rt.metadata, []

        def starting():
            asked.append(1)
            if len(asked) < 3:
                raise RuntimeError('the database system is starting up')
            return real()
        self.rt.metadata = starting
        slots.recover_slots(self.store, self.rt)
        self.assertEqual(self.store.read()['current_migrations_sha256'], DIGESTS['candidate'])
        self.assertNotIn('migration_history', self.attempt()['failure'])

    def test_proof_of_every_slot_phase_lets_reconcile_finish(self):
        for phase in ('candidates', 'switch', 'sync', 'smoke', 'retire', 'rollback'):
            state = self.store.read()
            attempt = {'requested': self.new['sha'], 'failure': {'phase': phase},
                       'proven_history': self.proof_value()}
            self.assertIsNotNone(agent.proof_for(state, attempt), phase)

    def test_offline_crash_after_the_migration_keeps_its_proof(self):
        self.rt.mode = 'offline'
        self.rt.candidate_rows = copy.deepcopy(CANDIDATE)
        self.rt.apply_migrations = True

        def hook(call, *args):
            if call == 'smoke' and args and args[0] == self.new['sha']:
                raise Crash()
        self.rt.hook = hook
        with self.assertRaises(Crash):
            self.apply()
        self.rt.hook = None
        slots.recover_slots(self.store, self.rt)
        attempt = self.attempt()
        self.assertEqual(attempt['outcome'], 'error')
        self.assertEqual(attempt['proven_history']['sha256'], DIGESTS['candidate'])
        self.assertIsNotNone(agent.proof_for(self.store.read(), attempt))

    def ready_to_roll_back(self):
        state = self.store.read()
        state['previous'], state['current'] = self.old, self.new
        self.store.save(state)
        for service in release.SERVICES:
            self.rt.containers[item(service, 'a')]['image'] = self.new['images'][service]

        def prepare(current, previous, evidence=None):
            self.rt.evidence = {'migrations': {'baseline': copy.deepcopy(HEAD), 'candidate': copy.deepcopy(HEAD)}}
        self.rt.prepare_rollback = prepare
        github = mock.Mock()
        github.repo.return_value = {'id': 77}
        return github

    def test_operator_rollback_that_fails_before_the_new_sync_exists_cleans_up(self):
        github = self.ready_to_roll_back()

        def hook(call, *args):
            if call == 'start_slot' and args[0] == 'web':
                raise RuntimeError('web did not start')
        self.rt.hook = hook
        with self.assertRaises(RuntimeError):
            slots.rollback_slots(self.store, self.rt, github)
        attempt = self.attempt(77)
        self.assertEqual(attempt['running']['state'], 'serving')
        self.assertNotIn('rollback', attempt['failure'])
        self.assertNotIn(item('server', 'b'), self.rt.containers)
        self.assertEqual(self.rt.leader, 'a')

    def test_operator_rollback_keeps_every_container_when_the_proxy_is_unverified(self):
        github = self.ready_to_roll_back()

        def broken(changes):
            raise proxy.ProxyUnverified('nginx rollback not verified')
        self.rt.switch_proxy = broken
        with self.assertRaises(proxy.ProxyUnverified):
            slots.rollback_slots(self.store, self.rt, github)
        self.assertEqual(self.attempt(77)['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        for service in release.SERVICES:
            for slot in proxy.SLOTS:
                self.assertTrue(self.rt.containers[item(service, slot)]['running'], (service, slot))

    def test_restore_current_restores_service_but_reports_an_unproven_save(self):
        state = self.store.read()
        state['paused'] = True
        self.store.save(state)
        self.candidates_up()
        for service in release.SERVICES:
            self.rt.containers[item(service, 'a')]['running'] = False
        self.rt.proxy = {'web': 'b', 'server': 'b', 'sync': 'b'}
        self.rt.leader = 'b'
        self.rt.containers[item('sync', 'b')]['savefail'] = True
        self.rt.containers[item('sync', 'b')]['marker'] = False
        with self.assertRaisesRegex(Rejected, 'final save'):
            slots.restore_current(self.store, self.rt)
        self.assertEqual(self.rt.observe_state(self.old)['state'], 'serving')
        self.assertIn(item('sync', 'b'), self.rt.containers)

    def test_a_slot_is_not_stopped_until_the_proxy_has_drained(self):
        runtime = slots.SlotRuntime({'state_dir': '/nonexistent', 'docker_config': '/nonexistent'}, None)
        clock, order = [100.0], []

        def sleep(seconds):
            order.append(('sleep', seconds))
            clock[0] += seconds
        with mock.patch.object(slots.time, 'monotonic', lambda: clock[0]), \
                mock.patch.object(slots.time, 'sleep', sleep), \
                mock.patch.object(slots.proxy, 'switch', lambda *args: None), \
                mock.patch.object(runtime, 'proxy_run', lambda: None), \
                mock.patch.object(slots, 'command', lambda args, **kwargs: order.append(args[1])):
            runtime.stop_container('never-switched')
            runtime.switch_proxy({'web': 'b'})
            clock[0] += 2
            runtime.stop_container('old')
            runtime.stop_container('second')
        self.assertEqual(order, [('sleep', 0), 'stop', ('sleep', 3.0), 'stop', ('sleep', 0), 'stop'])


if __name__ == '__main__':
    unittest.main()
