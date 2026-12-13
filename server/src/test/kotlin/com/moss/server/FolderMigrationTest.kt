package com.moss.server

import com.moss.server.boards.BoardRepository
import com.moss.server.boards.InviteTarget
import com.moss.server.boards.InviteTokens
import kotlinx.coroutines.runBlocking
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.transactions.TransactionManager
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * V13(설계의 "V10"): 공유 보드 밑에 파일함이 있던 DB가 폴더로 바뀌어도 같은 멤버가 같은 캔버스를 연다.
 *
 * 지금                         바뀐 뒤
 * R(공유: owner, editor)       📁 f-R (멤버: owner, editor, 초대)
 *  ├ C                           ├ 🖼 R
 *  │  └ G                        ├ 📁 f-C
 *  └ L                           │   ├ 🖼 C
 *                                │   └ 🖼 G
 * S(공유, 하위 없음)             └ 🖼 L
 *                              🖼 S (그대로)
 */
class FolderMigrationTest {

    @Test
    fun sharedBoardWithCabinetsBecomesFolderAndMembersKeepAccess() {
        TestDb.dataSource
        val schema = "folders_${System.nanoTime()}"
        TestDb.postgres.postgresDatabase.connection.use { it.createStatement().execute("create schema \"$schema\"") }
        val dataSource = TestDb.postgres.getPostgresDatabase(mapOf("currentSchema" to schema))
        try {
            Flyway.configure().dataSource(dataSource).schemas(schema).defaultSchema(schema)
                .target("12").load().migrate()

            val owner = UUID.randomUUID()
            val editor = UUID.randomUUID()
            val stranger = UUID.randomUUID()
            dataSource.connection.use { c ->
                val st = c.createStatement()
                for ((id, name) in listOf(owner to "Owner", editor to "Editor", stranger to "Stranger")) {
                    st.execute("insert into users (id, google_sub, name, created_at) values ('$id', 'sub-$id', '$name', 1)")
                }
                st.execute("insert into boards (id, owner_id, name, created_at, parent_id) values ('R', '$owner', '웨딩', 1, null)")
                st.execute("insert into boards (id, owner_id, name, created_at, parent_id) values ('C', '$owner', '청첩장', 2, 'R')")
                st.execute("insert into boards (id, owner_id, name, created_at, parent_id) values ('G', '$owner', '손자', 3, 'C')")
                st.execute("insert into boards (id, owner_id, name, created_at, parent_id) values ('L', '$owner', '식순', 4, 'R')")
                st.execute("insert into boards (id, owner_id, name, created_at, parent_id) values ('S', '$owner', '혼자', 5, null)")
                st.execute("insert into members values ('R', '$owner', 'owner', 1), ('R', '$editor', 'editor', 2)")
                st.execute("insert into members values ('S', '$owner', 'owner', 1), ('S', '$editor', 'editor', 2)")
                st.execute("insert into invites (token, board_id, created_at) values ('${InviteTokens.hash("raw-r")}', 'R', 1)")
            }

            Flyway.configure().dataSource(dataSource).schemas(schema).defaultSchema(schema).load().migrate()

            // 구조: 폴더 id 는 'f-' || 감싼 캔버스 id.
            assertEquals(folderIdForCanvas("R"), "f-R")
            assertEquals(
                listOf("f-C|f-R|청첩장", "f-R||웨딩"),
                rows(dataSource, "select id || '|' || coalesce(parent_id, '') || '|' || name from folders order by id"),
            )
            assertEquals(
                listOf("C|f-C", "G|f-C", "L|f-R", "R|f-R", "S|"),
                rows(dataSource, "select id || '|' || coalesce(folder_id, '') from boards order by id"),
            )
            assertEquals(
                listOf("f-R|editor", "f-R|owner"),
                rows(dataSource, "select folder_id || '|' || role from folder_members order by role"),
            )
            assertEquals(listOf("S", "S"), rows(dataSource, "select board_id from members"))
            // 옛 서버로 되돌려도 /me/boards 가 읽는 칸이다. 지우는 일은 다음 릴리스가 한다.
            assertEquals(
                1,
                rows(dataSource, "select column_name from information_schema.columns where table_schema = '$schema' and table_name = 'boards' and column_name = 'parent_id'").size,
            )

            // 같은 멤버가 같은 캔버스를 연다. roleOf 는 /boards/{id}/token 이 보는 판정이다.
            val previous = TransactionManager.defaultDatabase
            TransactionManager.defaultDatabase = Database.connect(dataSource)
            try {
                val repo = BoardRepository(maxMembersPerBoard = 10)
                runBlocking {
                    for (canvas in listOf("R", "C", "G", "L")) {
                        assertEquals("owner", repo.roleOf(canvas, owner), canvas)
                        assertEquals("editor", repo.roleOf(canvas, editor), canvas)
                        assertNull(repo.roleOf(canvas, stranger), canvas)
                    }
                    assertEquals("editor", repo.roleOf("S", editor))
                    // 옛 초대 링크는 새 폴더로 이어진다.
                    assertEquals(InviteTarget(true, "f-R"), repo.activeInvite("raw-r"))
                    assertEquals(
                        mapOf("R" to "f-R", "C" to "f-C", "G" to "f-C", "L" to "f-R", "S" to null),
                        repo.boardsForUser(editor).associate { it.id to it.folderId },
                    )
                }
            } finally {
                TransactionManager.defaultDatabase = previous
            }
        } finally {
            TestDb.postgres.postgresDatabase.connection.use {
                it.createStatement().execute("drop schema if exists \"$schema\" cascade")
            }
        }
    }

    private fun rows(dataSource: javax.sql.DataSource, sql: String): List<String> =
        dataSource.connection.use { c ->
            c.createStatement().executeQuery(sql).use { rs ->
                buildList { while (rs.next()) add(rs.getString(1)) }
            }
        }
}
