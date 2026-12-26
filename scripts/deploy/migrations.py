#!/usr/bin/env python3
"""Classify Flyway migrations as online or offline for zero-downtime deploys."""
import argparse
import json
from pathlib import Path
import re
import sys

try:
    from release import Rejected
except ImportError:
    from .release import Rejected

ONLINE_MARKER = '-- moss:online'
OFFLINE_MARKER = '-- moss:offline'
MARKER_VERSION = 15
DEFAULT_DIRECTORY = Path(__file__).resolve().parents[2] / 'server/src/main/resources/db/migration'
_NAME = re.compile(r'^V([0-9]+)__.+\.sql$')
_DOLLAR = re.compile(r'\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$')
_CONSTRAINT_WORDS = {
    'NOT', 'NULL', 'DEFAULT', 'UNIQUE', 'REFERENCES', 'CHECK', 'PRIMARY',
    'CONSTRAINT', 'GENERATED', 'COLLATE', 'DEFERRABLE',
}
_FORBIDDEN_COLUMN_WORDS = {
    'UNIQUE', 'REFERENCES', 'CHECK', 'PRIMARY', 'CONSTRAINT', 'GENERATED',
    'FOREIGN', 'EXCLUDE', 'IDENTITY',
}


class _BadSql(Exception):
    pass


def _scan(text):
    tokens = []
    statements = []
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c.isspace():
            i += 1
            continue
        if text.startswith('--', i):
            j = text.find('\n', i + 2)
            i = n if j < 0 else j + 1
            continue
        if text.startswith('/*', i):
            depth = 1
            i += 2
            while i < n and depth:
                if text.startswith('/*', i):
                    depth += 1
                    i += 2
                elif text.startswith('*/', i):
                    depth -= 1
                    i += 2
                else:
                    i += 1
            if depth:
                raise _BadSql('unterminated block comment')
            continue
        if c == ';':
            if tokens:
                statements.append(tokens)
                tokens = []
            i += 1
            continue
        if c == "'" or (c in 'eE' and i + 1 < n and text[i + 1] == "'"):
            if c != "'":
                i += 1
            i += 1
            value = []
            closed = False
            while i < n:
                ch = text[i]
                if ch == '\\' and i + 1 < n:
                    value.append(text[i + 1])
                    i += 2
                    continue
                if ch == "'":
                    if i + 1 < n and text[i + 1] == "'":
                        value.append("'")
                        i += 2
                        continue
                    i += 1
                    closed = True
                    break
                value.append(ch)
                i += 1
            if not closed:
                raise _BadSql('unterminated string')
            tokens.append(('string', ''.join(value)))
            continue
        if c == '"':
            i += 1
            value = []
            closed = False
            while i < n:
                if text[i] == '"':
                    if i + 1 < n and text[i + 1] == '"':
                        value.append('"')
                        i += 2
                        continue
                    i += 1
                    closed = True
                    break
                value.append(text[i])
                i += 1
            if not closed:
                raise _BadSql('unterminated identifier')
            tokens.append(('qident', ''.join(value)))
            continue
        if c == '$':
            match = _DOLLAR.match(text, i)
            if match:
                delimiter = match.group(0)
                start = match.end()
                end = text.find(delimiter, start)
                if end < 0:
                    raise _BadSql('unterminated dollar quote')
                tokens.append(('dollar', text[start:end]))
                i = end + len(delimiter)
                continue
        if c.isalpha() or c == '_':
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in '_$'):
                j += 1
            tokens.append(('word', text[i:j].upper()))
            i = j
            continue
        if c.isdigit():
            j = i + 1
            while j < n and (text[j].isdigit() or text[j] == '.'):
                j += 1
            tokens.append(('number', text[i:j]))
            i = j
            continue
        if c == ':' and i + 1 < n and text[i + 1] == ':':
            tokens.append(('punct', '::'))
            i += 2
            continue
        tokens.append(('punct', c))
        i += 1
    if tokens:
        statements.append(tokens)
    return statements


def _word(token, value):
    return token[0] == 'word' and token[1] == value


def _punct(token, value):
    return token[0] == 'punct' and token[1] == value


def _ident(token):
    return token[0] in ('word', 'qident')


def _read_name(tokens, i):
    if i >= len(tokens) or not _ident(tokens[i]):
        return None, i
    name = tokens[i][1]
    i += 1
    while i + 1 < len(tokens) and _punct(tokens[i], '.') and _ident(tokens[i + 1]):
        name = tokens[i + 1][1]
        i += 2
    return name.lower(), i


def _split_actions(tokens):
    actions = []
    current = []
    depth = 0
    for token in tokens:
        if _punct(token, '('):
            depth += 1
        elif _punct(token, ')'):
            depth -= 1
            if depth < 0:
                return None
        if _punct(token, ',') and depth == 0:
            if not current:
                return None
            actions.append(current)
            current = []
        else:
            current.append(token)
    if depth != 0 or not current:
        return None
    actions.append(current)
    return actions


def _constant_default(tokens):
    if not tokens:
        return False
    if len(tokens) == 1:
        kind, value = tokens[0]
        if kind in ('string', 'number'):
            return True
        return kind == 'word' and value in ('TRUE', 'FALSE')
    if len(tokens) == 2 and (_punct(tokens[0], '-') or _punct(tokens[0], '+')):
        return tokens[1][0] == 'number'
    return False


def _column_def_online(tokens):
    if not tokens:
        return False
    forbidden = False
    has_not_null = False
    default_expr = None
    type_tokens = []
    i = 0
    depth = 0
    first_constraint = None
    while i < len(tokens):
        kind, value = tokens[i]
        if _punct(tokens[i], '('):
            depth += 1
        elif _punct(tokens[i], ')'):
            depth -= 1
            if depth < 0:
                return False
        if depth == 0 and kind == 'word':
            if value in _FORBIDDEN_COLUMN_WORDS:
                forbidden = True
            if value == 'NOT' and i + 1 < len(tokens) and _word(tokens[i + 1], 'NULL'):
                has_not_null = True
                if first_constraint is None:
                    first_constraint = i
                i += 2
                continue
            if value == 'NULL':
                if first_constraint is None:
                    first_constraint = i
                i += 1
                continue
            if value == 'DEFAULT':
                if first_constraint is None:
                    first_constraint = i
                j = i + 1
                inner = 0
                expr = []
                while j < len(tokens):
                    k2, v2 = tokens[j]
                    if _punct(tokens[j], '('):
                        inner += 1
                    elif _punct(tokens[j], ')'):
                        inner -= 1
                        if inner < 0:
                            return False
                    if inner == 0 and k2 == 'word' and v2 in _CONSTRAINT_WORDS:
                        break
                    expr.append(tokens[j])
                    j += 1
                if inner != 0:
                    return False
                default_expr = expr
                i = j
                continue
            if value in ('COLLATE',):
                if first_constraint is None:
                    first_constraint = i
                i += 1
                continue
        if first_constraint is None:
            type_tokens.append(tokens[i])
        i += 1
    if forbidden or not type_tokens:
        return False
    if has_not_null and not _constant_default(default_expr):
        return False
    return True


def _alter_action_online(action, created):
    if not action or not _word(action[0], 'ADD'):
        return False
    i = 1
    if i < len(action) and _word(action[i], 'COLUMN'):
        i += 1
    if i >= len(action):
        return False
    if action[i][0] == 'word' and action[i][1] in (
            'CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN', 'EXCLUDE'):
        return created
    if i + 2 < len(action) and _word(action[i], 'IF') and _word(action[i + 1], 'NOT') and _word(action[i + 2], 'EXISTS'):
        i += 3
    name, i = _read_name(action, i)
    if name is None:
        return False
    if created:
        return True
    return _column_def_online(action[i:])


def _statement_online(tokens, created):
    if not tokens:
        return True
    head = tokens[0]
    if _word(head, 'CREATE'):
        if len(tokens) >= 2 and _word(tokens[1], 'TABLE'):
            i = 2
            if i + 2 < len(tokens) and _word(tokens[i], 'IF') and _word(tokens[i + 1], 'NOT') and _word(tokens[i + 2], 'EXISTS'):
                i += 3
            name, i = _read_name(tokens, i)
            if name is None or i >= len(tokens) or not _punct(tokens[i], '('):
                return False
            depth = 0
            close = None
            for j in range(i, len(tokens)):
                if _punct(tokens[j], '('):
                    depth += 1
                elif _punct(tokens[j], ')'):
                    depth -= 1
                    if depth == 0:
                        close = j
                        break
                    if depth < 0:
                        return False
            if close is None or close != len(tokens) - 1:
                return False
            created.add(name)
            return True
        i = 1
        if i < len(tokens) and _word(tokens[i], 'UNIQUE'):
            i += 1
        if i >= len(tokens) or not _word(tokens[i], 'INDEX'):
            return False
        i += 1
        if any(_word(token, 'CONCURRENTLY') for token in tokens):
            return False
        if i + 2 < len(tokens) and _word(tokens[i], 'IF') and _word(tokens[i + 1], 'NOT') and _word(tokens[i + 2], 'EXISTS'):
            i += 3
        name, i = _read_name(tokens, i)
        if name is None or i >= len(tokens) or not _word(tokens[i], 'ON'):
            return False
        i += 1
        if i < len(tokens) and _word(tokens[i], 'ONLY'):
            i += 1
        table, i = _read_name(tokens, i)
        if table is None or i >= len(tokens):
            return False
        return True
    if _word(head, 'ALTER'):
        if len(tokens) < 2 or not _word(tokens[1], 'TABLE'):
            return False
        i = 2
        if i + 1 < len(tokens) and _word(tokens[i], 'IF') and _word(tokens[i + 1], 'EXISTS'):
            i += 2
        if i < len(tokens) and _word(tokens[i], 'ONLY'):
            i += 1
        table, i = _read_name(tokens, i)
        if table is None or i >= len(tokens):
            return False
        actions = _split_actions(tokens[i:])
        if not actions:
            return False
        return all(_alter_action_online(action, table in created) for action in actions)
    return False


def _content_online(text):
    try:
        statements = _scan(text)
    except _BadSql:
        return False
    created = set()
    return all(_statement_online(statement, created) for statement in statements)


def _files(directory):
    path = Path(directory)
    if not path.is_dir():
        raise Rejected('migration directory missing')
    found = []
    seen = set()
    for item in path.iterdir():
        if item.suffix != '.sql' or not item.is_file():
            continue
        match = _NAME.match(item.name)
        if not match:
            raise Rejected('invalid migration file name')
        version = int(match.group(1))
        if version in seen:
            raise Rejected('duplicate migration version')
        seen.add(version)
        found.append((version, item))
    found.sort(key=lambda pair: pair[0])
    return found


def classify(directory, after):
    if not isinstance(after, int) or isinstance(after, bool) or after < 0:
        raise Rejected('after version must be a non-negative integer')
    files = _files(directory)
    classified = []
    for version, path in files:
        text = path.read_text(encoding='utf-8').lstrip('\ufeff')
        first = text.splitlines()[0].strip() if text.splitlines() else ''
        marker = 'online' if first == ONLINE_MARKER else 'offline' if first == OFFLINE_MARKER else None
        if version >= MARKER_VERSION and marker is None:
            raise Rejected('migration needs a moss online or offline marker on line 1')
        online = _content_online(text)
        if version >= MARKER_VERSION:
            if marker == 'online' and not online:
                raise Rejected('migration is marked online but contains offline statements')
            if marker == 'offline' and online:
                raise Rejected('migration is marked offline but contains only online statements')
        classified.append((version, online))
    pending = [(version, online) for version, online in classified if version > after]
    if not pending:
        return {'mode': 'none', 'versions': []}
    mode = 'offline' if any(not online for _, online in pending) else 'online'
    return {'mode': mode, 'versions': [version for version, _ in pending]}


def main(argv=None):
    parser = argparse.ArgumentParser(description='Classify pending Flyway migrations.')
    parser.add_argument('path', nargs='?')
    parser.add_argument('after_version', nargs='?', type=int)
    parser.add_argument('--directory')
    parser.add_argument('--after', type=int)
    args = parser.parse_args(argv)
    directory = args.directory or args.path or str(DEFAULT_DIRECTORY)
    after = args.after if args.after is not None else args.after_version
    if after is None:
        parser.error('--after is required')
    try:
        result = classify(directory, after)
    except Rejected as error:
        print(f'Rejected: {error}', file=sys.stderr)
        return 2
    print(json.dumps(result, separators=(',', ':')))
    return 0


if __name__ == '__main__':
    sys.exit(main())
