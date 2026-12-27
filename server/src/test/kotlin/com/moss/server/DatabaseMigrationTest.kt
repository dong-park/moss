package com.moss.server

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres
import java.nio.file.Files
import java.nio.file.Path
import javax.sql.DataSource
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class DatabaseMigrationTest {

    private fun count(dataSource: DataSource, sql: String): Int =
        dataSource.connection.use { connection ->
            connection.createStatement().use { statement ->
                statement.executeQuery(sql).use { rows ->
                    rows.next()
                    rows.getInt(1)
                }
            }
        }

    @Test
    fun onlineMigrationTimesOutOnLockedTableAndRetriesAfterUnlock() {
        val postgres = EmbeddedPostgres.builder().start()
        val directory = Files.createTempDirectory("moss-migration-lock")
        try {
            val dataSource = postgres.postgresDatabase
            DatabaseFactory.migrate(dataSource)
            Files.writeString(
                directory.resolve("V15__add_note.sql"),
                "-- moss:online\nalter table boards add column note text;\n",
            )
            val locations = arrayOf("classpath:db/migration", "filesystem:$directory")
            val locker = dataSource.connection
            try {
                locker.autoCommit = false
                locker.createStatement().use { it.execute("LOCK TABLE boards IN ACCESS EXCLUSIVE MODE") }
                val started = System.nanoTime()
                assertFailsWith<Exception> { DatabaseFactory.migrate(dataSource, locations) }
                val elapsedMs = (System.nanoTime() - started) / 1_000_000
                assertTrue(elapsedMs < 5000, "online migration took ${elapsedMs}ms while locked")
                assertEquals(
                    0,
                    count(
                        dataSource,
                        "select count(*) from information_schema.columns " +
                            "where table_name = 'boards' and column_name = 'note'",
                    ),
                )
                assertEquals(
                    0,
                    count(dataSource, "select count(*) from flyway_schema_history where version = '15'"),
                )
            } finally {
                runCatching { locker.rollback() }
                locker.close()
            }
            DatabaseFactory.migrate(dataSource, locations)
            assertEquals(
                1,
                count(
                    dataSource,
                    "select count(*) from information_schema.columns " +
                        "where table_name = 'boards' and column_name = 'note'",
                ),
            )
            assertEquals(
                1,
                count(dataSource, "select count(*) from flyway_schema_history where version = '15'"),
            )
        } finally {
            directory.toFile().deleteRecursively()
            postgres.close()
        }
    }

    @Test
    fun onlineMigrationsInOneGroupRollBackEarlierPendingMigrationWhenLaterFailsOnLock() {
        val postgres = EmbeddedPostgres.builder().start()
        val directory = Files.createTempDirectory("moss-migration-group")
        try {
            val dataSource = postgres.postgresDatabase
            DatabaseFactory.migrate(dataSource)
            Files.writeString(
                directory.resolve("V15__create_probe.sql"),
                "-- moss:online\ncreate table v15_probe (id int);\n",
            )
            Files.writeString(
                directory.resolve("V16__add_col.sql"),
                "-- moss:online\nalter table boards add column v16_col text;\n",
            )
            val locations = arrayOf("classpath:db/migration", "filesystem:$directory")
            val locker = dataSource.connection
            try {
                locker.autoCommit = false
                locker.createStatement().use { it.execute("LOCK TABLE boards IN ACCESS EXCLUSIVE MODE") }
                assertFailsWith<Exception> { DatabaseFactory.migrate(dataSource, locations) }
                assertEquals(
                    0,
                    count(
                        dataSource,
                        "select count(*) from information_schema.tables " +
                            "where table_schema = 'public' and table_name = 'v15_probe'",
                    ),
                )
                assertEquals(
                    0,
                    count(
                        dataSource,
                        "select count(*) from flyway_schema_history where version in ('15', '16')",
                    ),
                )
            } finally {
                runCatching { locker.rollback() }
                locker.close()
            }
            DatabaseFactory.migrate(dataSource, locations)
            assertEquals(
                1,
                count(
                    dataSource,
                    "select count(*) from information_schema.tables " +
                        "where table_schema = 'public' and table_name = 'v15_probe'",
                ),
            )
            assertEquals(
                1,
                count(
                    dataSource,
                    "select count(*) from information_schema.columns " +
                        "where table_name = 'boards' and column_name = 'v16_col'",
                ),
            )
            assertEquals(
                2,
                count(
                    dataSource,
                    "select count(*) from flyway_schema_history where version in ('15', '16')",
                ),
            )
        } finally {
            directory.toFile().deleteRecursively()
            postgres.close()
        }
    }

    @Test
    fun onlineMigrationDoesNotLeaveTimeoutsOnPooledConnections() {
        val postgres = EmbeddedPostgres.builder().start()
        val directory = Files.createTempDirectory("moss-migration-pool")
        val pool = HikariDataSource(
            HikariConfig().apply {
                jdbcUrl = postgres.getJdbcUrl("postgres", "postgres")
                maximumPoolSize = 2
            },
        )
        try {
            DatabaseFactory.migrate(pool)
            Files.writeString(
                directory.resolve("V15__add_note.sql"),
                "-- moss:online\nalter table boards add column note text;\n",
            )
            DatabaseFactory.migrate(pool, arrayOf("classpath:db/migration", "filesystem:$directory"))
            pool.connection.use { first ->
                pool.connection.use { second ->
                    for (connection in listOf(first, second)) {
                        connection.createStatement().use { statement ->
                            statement.executeQuery("SHOW lock_timeout").use { rows ->
                                rows.next()
                                assertEquals("0", rows.getString(1))
                            }
                            statement.executeQuery("SHOW statement_timeout").use { rows ->
                                rows.next()
                                assertEquals("0", rows.getString(1))
                            }
                        }
                    }
                }
            }
        } finally {
            pool.close()
            directory.toFile().deleteRecursively()
            postgres.close()
        }
    }

    @Test
    fun offlineMigrationRunsWithoutTimeLimits() {
        val postgres = EmbeddedPostgres.builder().start()
        val directory = Files.createTempDirectory("moss-migration-offline")
        try {
            val dataSource = postgres.postgresDatabase
            DatabaseFactory.migrate(dataSource)
            Files.writeString(
                directory.resolve("V15__probe.sql"),
                "-- moss:offline\n" +
                    "create table timeout_probe (lock_timeout text not null, statement_timeout text not null);\n" +
                    "insert into timeout_probe values " +
                    "(current_setting('lock_timeout'), current_setting('statement_timeout'));\n",
            )
            DatabaseFactory.migrate(dataSource, arrayOf("classpath:db/migration", "filesystem:$directory"))
            dataSource.connection.use { connection ->
                connection.createStatement().use { statement ->
                    statement.executeQuery("select lock_timeout, statement_timeout from timeout_probe").use { rows ->
                        assertTrue(rows.next())
                        assertEquals("0", rows.getString(1))
                        assertEquals("0", rows.getString(2))
                    }
                }
            }
        } finally {
            directory.toFile().deleteRecursively()
            postgres.close()
        }
    }

    @Test
    fun missingMarkerForNewMigrationIsRejectedBeforeRunning() {
        val postgres = EmbeddedPostgres.builder().start()
        val directory: Path = Files.createTempDirectory("moss-migration-marker")
        try {
            val dataSource = postgres.postgresDatabase
            DatabaseFactory.migrate(dataSource)
            Files.writeString(directory.resolve("V15__missing.sql"), "alter table boards add column note text;\n")
            assertFailsWith<IllegalStateException> {
                DatabaseFactory.migrate(dataSource, arrayOf("classpath:db/migration", "filesystem:$directory"))
            }
            assertEquals(
                0,
                count(
                    dataSource,
                    "select count(*) from information_schema.columns " +
                        "where table_name = 'boards' and column_name = 'note'",
                ),
            )
        } finally {
            directory.toFile().deleteRecursively()
            postgres.close()
        }
    }
}
