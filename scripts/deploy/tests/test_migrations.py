import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import migrations
from release import Rejected

REPO_MIGRATIONS = Path(__file__).resolve().parents[3] / 'server/src/main/resources/db/migration'


class MigrationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def write(self, version, body, name='m'):
        (self.dir / f'V{version}__{name}.sql').write_text(body, encoding='utf-8')

    def online(self, version, sql, name='m'):
        self.write(version, '-- moss:online\n' + sql, name)

    def offline(self, version, sql, name='m'):
        self.write(version, '-- moss:offline\n' + sql, name)

    def test_a_new_table_does_not_vouch_for_a_similarly_named_one(self):
        for sql in ('create table tmp.users (id int); alter table public.users add constraint c unique (name);',
                    'create table "Users" (id int); alter table users add constraint c unique (name);'):
            self.online(15, sql)
            with self.assertRaises(Rejected):
                migrations.classify(self.dir, 14)

    def test_none_when_nothing_pending(self):
        self.write(14, "create table a (id int);\n-- no marker needed\n", 'old')
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'none', 'versions': []})

    def test_current_repository_is_clean(self):
        result = migrations.classify(REPO_MIGRATIONS, 14)
        self.assertEqual(result, {'mode': 'none', 'versions': []})

    def test_legacy_unmarked_is_accepted(self):
        self.write(14, "create table a (id int);\ncreate index a_id_idx on a (id);\n")
        self.assertEqual(migrations.classify(self.dir, 13), {'mode': 'online', 'versions': [14]})

    def test_legacy_unmarked_offline_content_is_offline_not_rejected(self):
        self.write(14, "alter table a drop column b;\n")
        self.assertEqual(migrations.classify(self.dir, 13), {'mode': 'offline', 'versions': [14]})

    def test_online_shapes(self):
        self.online(15, """
            create table new_table (
                id uuid primary key,
                owner uuid not null references users (id) on delete cascade,
                state text not null default 'x' check (state in ('x')),
                unique (owner, state)
            );
            create unique index new_table_owner_idx on new_table (owner);
            create index new_table_state_idx on new_table (state) where state = 'x';
            alter table new_table add constraint new_table_owner_fk foreign key (owner) references users (id);
        """)
        self.online(16, """
            alter table boards add column note text;
            alter table boards add column counter bigint default 0;
            alter table boards add column flag boolean default false not null;
            alter table boards add column label text not null default 'none';
            alter table boards add column amount numeric(10, 2) not null default -1;
            alter table boards add column empty text not null default '';
            alter table boards add column enabled boolean not null default true;
            create index boards_note_idx on boards (note);
        """, 'two')
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'online', 'versions': [15, 16]})

    def test_standard_string_backslash_does_not_hide_following_drop(self):
        self.online(15, "create table x (note text default '\\'); drop table boards; --');\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_escape_string_backslash_hides_semicolon_and_drop(self):
        self.online(15, "create table x (note text default E'\\'; drop table boards; --');\n")
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'online', 'versions': [15]})

    def test_unicode_bit_hex_and_line_continued_strings(self):
        self.online(15, r"""
            create table u (note text default U&'\0027; drop table boards; --');
            create table b (bits bit(4) default B'0101');
            create table h (bits bit(4) default X'F');
            create table c (note text default 'a'
                '; drop table boards; --');
        """)
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'online', 'versions': [15]})

    def test_offline_after_unicode_bit_and_line_continued_strings(self):
        for label, sql in {
            'unicode': "create table u (note text default U&'a'); drop table boards;",
            'bit': "create table b (bits bit(4) default B'0101'); drop table boards;",
            'hex': "create table h (bits bit(4) default X'F'); drop table boards;",
            'continued': "create table c (note text default 'a'\n'b'); drop table boards;",
        }.items():
            with self.subTest(label=label):
                path = self.dir / 'V15__strings.sql'
                path.write_text('-- moss:online\n' + sql + '\n', encoding='utf-8')
                with self.assertRaises(Rejected):
                    migrations.classify(self.dir, 14)
                path.unlink()

    def test_unterminated_string_is_offline(self):
        self.online(15, "create table x (note text default 'unterminated\n); drop table boards;\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_unique_index_on_existing_table_is_offline(self):
        self.online(15, "create unique index boards_name_uidx on boards (name);\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_non_constant_defaults_and_unknown_types_on_add_column_are_offline(self):
        for label, sql in {
            'now': 'alter table boards add column x timestamptz default now();',
            'random': 'alter table boards add column x uuid default gen_random_uuid();',
            'nextval': "alter table boards add column x bigint default nextval('seq');",
            'serial': 'alter table boards add column x serial;',
            'bigserial': 'alter table boards add column x bigserial;',
            'smallserial': 'alter table boards add column x smallserial;',
            'domain': 'alter table boards add column x my_domain;',
            'unknown': 'alter table boards add column x citext;',
        }.items():
            with self.subTest(label=label):
                path = self.dir / 'V15__types.sql'
                path.write_text('-- moss:online\n' + sql + '\n', encoding='utf-8')
                with self.assertRaises(Rejected):
                    migrations.classify(self.dir, 14)
                path.unlink()

    def test_add_column_allowed_types_are_online(self):
        self.online(15, """
            alter table boards add column a uuid;
            alter table boards add column b varchar(20);
            alter table boards add column c timestamp with time zone;
            alter table boards add column d jsonb;
            alter table boards add column e double precision;
            alter table boards add column f integer[];
            alter table boards add column g character varying(10);
        """)
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'online', 'versions': [15]})

    def test_create_table_if_not_exists_is_not_treated_as_new(self):
        self.online(15, """
            create table if not exists maybe_exists (id int);
            alter table maybe_exists add constraint maybe_exists_check check (id > 0);
        """)
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_create_unique_index_on_if_not_exists_table_is_offline(self):
        self.online(15, """
            create table if not exists maybe_exists (id int, name text);
            create unique index maybe_exists_name_idx on maybe_exists (name);
        """)
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_online_with_comments_and_strings_containing_traps(self):
        self.online(15, """
            -- drop table users;
            /* alter table boards rename column name to n; */
            create table trap (
                id int, -- update users set name = 'x';
                note text default '; drop table boards; -- rename column',
                body text default E'it\\'s; delete from users;'
            );
            alter table trap add constraint trap_note_check check (note <> 'drop table');
        """)
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'online', 'versions': [15]})

    def test_offline_marker_with_online_content_is_accepted_as_offline(self):
        self.offline(15, "create table a (id int);\n")
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'offline', 'versions': [15]})

    def test_offline_marker_keeps_batch_offline_even_with_online_content(self):
        self.online(15, "create table a (id int);\n")
        self.offline(16, "create table b (id int);\n", 'b')
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'offline', 'versions': [15, 16]})

    def test_offline_marker_with_mixed_content_is_offline(self):
        self.offline(15, """
            create table a (id int);
            update boards set name = 'x' where id = '1';
        """)
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'offline', 'versions': [15]})

    def test_one_offline_among_online_makes_batch_offline(self):
        self.online(15, "create table a (id int);\n")
        self.offline(16, "delete from boards where id = 'x';\n")
        self.online(17, "create index a_id_idx on a (id);\n", 'third')
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'offline', 'versions': [15, 16, 17]})

    def test_missing_marker_from_v15_is_rejected(self):
        self.write(15, "create table a (id int);\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_marker_must_be_first_line(self):
        self.write(15, "\n-- moss:online\ncreate table a (id int);\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_unknown_marker_is_rejected(self):
        self.write(15, "-- moss:maybe\ncreate table a (id int);\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_marker_with_extra_text_is_rejected(self):
        self.write(15, "-- moss:online extra\ncreate table a (id int);\n")
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_online_marker_rejects_offline_or_unknown_statements(self):
        bad = {
            'drop table': 'drop table boards;',
            'drop column': 'alter table boards drop column state;',
            'drop constraint': 'alter table boards drop constraint boards_state_check;',
            'rename table': 'alter table boards rename to boards2;',
            'rename column': 'alter table boards rename column name to title;',
            'alter type': 'alter table boards alter column id type text using id::text;',
            'set not null': 'alter table boards alter column folder_id set not null;',
            'drop not null': 'alter table boards alter column folder_id drop not null;',
            'update': "update boards set name = 'x' where id = '1';",
            'delete': "delete from boards where id = '1';",
            'insert': "insert into boards (id) values ('x');",
            'do block': "do $$ begin update boards set name = 'x'; end $$;",
            'concurrently': 'create index concurrently boards_name_idx on boards (name);',
            'truncate': 'truncate boards;',
            'create type': "create type mood as enum ('a');",
            'create function': 'create function f() returns int as $$ select 1 $$ language sql;',
            'create view': 'create view v as select 1;',
            'add existing constraint': "alter table boards add constraint boards_name_check check (name <> '');",
            'add not null no default': 'alter table boards add column x int not null;',
            'add not null default null': 'alter table boards add column x int not null default null;',
            'add not null volatile default': 'alter table boards add column x bigint not null default now();',
            'add column unique': 'alter table boards add column x int unique;',
            'add column references': 'alter table boards add column x uuid references users (id);',
            'add column check': 'alter table boards add column x int check (x > 0);',
            'add column primary key': 'alter table boards add column x int primary key;',
            'multiple actions one offline': (
                'alter table boards add column x int, drop column y;'
            ),
            'create table as': 'create table copy (id) as select id from boards;',
            'grant': 'grant select on boards to public;',
            'vacuum': 'vacuum boards;',
            'offline after comment semicolon': "-- ;\ncreate table x (id int);\n/* ; */ drop table boards;",
            'offline after string semicolon': (
                "create table x (note text default '; drop table boards;'); delete from boards;"
            ),
            'offline inside dollar body after semicolon': (
                "do $body$ begin; update boards set name = 'x'; end $body$;"
            ),
        }
        self.assertGreaterEqual(len(bad), 15)
        for label, sql in bad.items():
            with self.subTest(label=label):
                path = self.dir / 'V15__bad.sql'
                path.write_text('-- moss:online\n' + sql + '\n', encoding='utf-8')
                with self.assertRaises(Rejected):
                    migrations.classify(self.dir, 14)

    def test_offline_shapes_are_never_online_even_without_marker(self):
        for sql in ("drop table a;", "update a set x = 1;", "do $$ begin end $$;",
                    "create index concurrently a_x_idx on a (x);"):
            with self.subTest(sql=sql):
                self.write(13, sql + '\n')
                self.assertEqual(migrations.classify(self.dir, 12), {'mode': 'offline', 'versions': [13]})
                (self.dir / 'V13__m.sql').unlink()

    def test_dollar_quoted_body_and_nested_comments(self):
        self.offline(15, """
            /* outer /* nested ; drop table a; */ still comment */
            do $tag$ begin
                perform '; update boards set name = ''x'';';
            end $tag$;
        """)
        self.assertEqual(migrations.classify(self.dir, 14), {'mode': 'offline', 'versions': [15]})

    def test_versions_sort_numerically(self):
        self.online(9, "create table a (id int);\n")
        self.online(10, "create table b (id int);\n", 'b')
        self.online(100, "create table c (id int);\n", 'c')
        self.assertEqual(migrations.classify(self.dir, 8), {'mode': 'online', 'versions': [9, 10, 100]})

    def test_duplicate_version_is_rejected(self):
        self.online(15, "create table a (id int);\n", 'one')
        self.online(15, "create table b (id int);\n", 'two')
        with self.assertRaises(Rejected):
            migrations.classify(self.dir, 14)

    def test_cli_prints_result_and_fails_closed(self):
        self.online(15, "create table a (id int);\n")
        command = [sys.executable, str(Path(__file__).resolve().parents[1] / 'migrations.py'),
                   '--directory', str(self.dir), '--after', '14']
        ok = subprocess.run(command, text=True, capture_output=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(json.loads(ok.stdout), {'mode': 'online', 'versions': [15]})
        (self.dir / 'V16__bad.sql').write_text('-- moss:online\ndrop table a;\n', encoding='utf-8')
        bad = subprocess.run(command, text=True, capture_output=True)
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn('Rejected', bad.stderr)

    def test_cli_passes_current_repository(self):
        command = [sys.executable, str(Path(__file__).resolve().parents[1] / 'migrations.py'), '--after', '14']
        result = subprocess.run(command, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {'mode': 'none', 'versions': []})


if __name__ == '__main__':
    unittest.main()
