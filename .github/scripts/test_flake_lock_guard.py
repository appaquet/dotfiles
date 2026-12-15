"""Regression tests for the flake bumper's input boundary."""

import copy
import io
import runpy
import unittest
from contextlib import redirect_stdout
from pathlib import Path


guard = runpy.run_path(str(Path(__file__).with_name('flake-lock-guard.py')))


class LockGuardTests(unittest.TestCase):
    def setUp(self):
        self.old = {
            'root': 'root',
            'nodes': {
                'root': {'inputs': {'fast': 'pkg', 'stable': 'pkg_2'}},
                'pkg': {'locked': {'rev': 'a'}},
                'pkg_2': {
                    'locked': {'rev': 'b'},
                    'inputs': {'child': 'dep', 'shared': ['fast']},
                },
                'dep': {'locked': {'rev': 'c'}},
            },
        }
        self.new = copy.deepcopy(self.old)

    def test_renumbering_and_selected_update(self):
        nodes = self.new['nodes']
        nodes['pkg'], nodes['pkg_2'] = nodes['pkg_2'], nodes['pkg']
        nodes['root']['inputs'] = {'fast': 'pkg_2', 'stable': 'pkg'}
        nodes['pkg_2']['locked']['rev'] = 'd'
        with redirect_stdout(io.StringIO()) as output:
            guard['check'](self.old, self.new, ['fast'])
        self.assertIn('fast: a -> d', output.getvalue())
        self.assertNotIn('stable', output.getvalue())

    def test_protected_graph_changes(self):
        for node, field, replacement, path in [
            ('root', 'stable', 'pkg', 'stable'),
            ('pkg_2', 'child', 'pkg', 'stable/child'),
            ('pkg_2', 'shared', ['stable', 'child'], 'stable/shared'),
        ]:
            with self.subTest(path=path):
                new = copy.deepcopy(self.old)
                new['nodes'][node]['inputs'][field] = replacement
                with self.assertRaisesRegex(SystemExit, path):
                    guard['check'](self.old, new, ['fast'])

    def test_nested_revision_change(self):
        self.new['nodes']['dep']['locked']['rev'] = 'd'
        with self.assertRaisesRegex(SystemExit, 'stable/child'):
            guard['check'](self.old, self.new, ['fast'])

    def test_invalid_selection(self):
        for names in ([], ['fast', 'typo'], ['--help'], ['fast;']):
            with self.subTest(names=names), self.assertRaises(SystemExit):
                guard['validate'](self.old, names)
