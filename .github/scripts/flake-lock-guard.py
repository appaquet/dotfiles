#!/usr/bin/env python3
"""Update selected flake inputs or check an existing pair of locks.

    flake-lock-guard.py --update 'input ...'
    flake-lock-guard.py input ... old.lock new.lock

The report on stdout is used in the update PR. Nix diagnostics go to stderr.
"""

import json
import re
import subprocess
import sys


def main(args):
    if len(args) == 2 and args[0] == '--update':
        names = args[1].split()
        old = load_lock('flake.lock')
        validate(old, names)
        subprocess.run(['nix', 'flake', 'update', *names], check=True, stdout=sys.stderr)
        new = load_lock('flake.lock')
    elif len(args) >= 3:
        names = args[:-2]
        old, new = map(load_lock, args[-2:])
    else:
        die(__doc__)

    check(old, new, names)


def check(old, new, names):
    """Reject changes outside selected roots and report changes by input path."""
    validate(old, names)
    validate(new, names)
    before, after = graph(old), graph(new)
    changed = sorted(path for path in before.keys() | after.keys() if before.get(path) != after.get(path))
    leaks = [path for path in changed if path.split('/')[0] not in names]
    if leaks:
        die('unexpected changes outside the bump set: ' + ', '.join(leaks))

    print('bump inputs:')
    for name in names:
        print(f'  {name}: {describe(before.get(name), after.get(name))}')

    print('moved nodes:')
    for path in changed:
        print(f'  {path}: {describe(before.get(path), after.get(path))}')
    if not changed:
        print('  (none)')


def validate(lock, names):
    """Require explicit root names so Nix cannot interpret flags or update everything."""
    if not names:
        die('no bump inputs given')
    roots = root_inputs(lock)
    for name in names:
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]*', name) or name not in roots:
            die(f'invalid bump input {name!r}; expected one of: {", ".join(sorted(roots))}')


def graph(lock):
    """Index dependencies by logical path, independent of Nix's generated node IDs."""
    paths = {}

    def visit(path, target):
        # A follows edge belongs to this path, but its destination is checked at its owner.
        if isinstance(target, list):
            paths[path] = {'follows': target}
            return
        node = lock['nodes'].get(target)
        if node is None:
            die(f'missing node {target!r} at {path}')
        paths[path] = {key: value for key, value in node.items() if key != 'inputs'}
        for name, child in node.get('inputs', {}).items():
            visit(f'{path}/{name}', child)

    for name, target in root_inputs(lock).items():
        visit(name, target)
    return paths


def describe(old, new):
    if old == new:
        return 'unchanged'
    before, after = identifier(old), identifier(new)
    if before == after:
        return f'{before} (metadata changed)'
    return f'{before} -> {after}'


def identifier(node):
    if node is None:
        return '(absent)'
    if 'follows' in node:
        return 'follows ' + '/'.join(node['follows'])
    locked = node.get('locked', {})
    for key in ('rev', 'narHash', 'lastModified'):
        if key in locked:
            return str(locked[key])
    return '(no locked attrs)'


def root_inputs(lock):
    root = lock.get('root')
    if isinstance(root, str):
        root = lock['nodes'].get(root)
    if not isinstance(root, dict) or not isinstance(root.get('inputs'), dict):
        die('lock has no root inputs mapping')
    return root['inputs']


def load_lock(path):
    try:
        with open(path, encoding='utf-8') as handle:
            lock = json.load(handle)
    except (OSError, json.JSONDecodeError) as error:
        die(f'cannot read lock {path!r}: {error}')
    if not isinstance(lock, dict) or not isinstance(lock.get('nodes'), dict):
        die(f'lock {path!r} has no nodes map')
    return lock


def die(message):
    sys.exit(f'flake-lock-guard: {message}')


if __name__ == '__main__':
    main(sys.argv[1:])
