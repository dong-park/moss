package com.moss.server

import com.moss.server.admin.AccountDeletions
import com.moss.server.admin.AdminActions
import com.moss.server.admin.CandidateDto
import com.moss.server.admin.DecisionDto
import com.moss.server.admin.DeletionDto
import com.moss.server.admin.DeletionPreviewDto
import com.moss.server.admin.DeletionRequestDto
import com.moss.server.admin.Documents
import com.moss.server.admin.ErrorsDto
import com.moss.server.admin.MemberDetailDto
import com.moss.server.admin.MemberPageDto
import com.moss.server.admin.OverviewDto
import com.moss.server.admin.StatusDto
import com.moss.server.admin.SuspendResultDto
import com.moss.server.oauth.CodeRecord
import com.moss.server.oauth.OAuthStore
import com.moss.server.oauth.RefreshResult
import com.sun.net.httpserver.HttpServer
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.deleteAll
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.slf4j.LoggerFactory
import java.net.InetSocketAddress
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 운영자 어드민 API. sync는 가짜 서버가 대신한다. 보드 전체를 끊으면 진짜 sync처럼 본문을 지운다. */
class AdminTest : ApiTest() {

    private val secret = "admin-secret-at-least-32-bytes-long"
    private val smoke = UUID.fromString("99999999-9999-4999-8999-999999999999")
    private val syncCalls = CopyOnWriteArrayList<String>()
    @Volatile private var syncStatus = 204
    private val sync = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            val uri = exchange.requestURI.toString()
            val (code, body) = when {
                exchange.requestHeaders.getFirst("X-Moss-Internal") != "internal" -> 401 to ""
                uri == "/deployment" -> 200 to """{"status":"unversioned"}"""
                uri == "/errors" -> 200 to """[{"at":1,"level":"WARN","source":"sync","what":"x"}]"""
                else -> {
                    syncCalls += uri
                    if (syncStatus == 204 && "?" !in uri) {
                        val board = uri.substringAfterLast('/')
                        transaction { Documents.deleteWhere { name eq board } }
                    }
                    exchange.responseHeaders.add("x-closed-connections", "1")
                    syncStatus to ""
                }
            }
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(code, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        start()
    }

    override val config = super.config.copy(
        adminSecret = secret,
        protectedAccounts = setOf(smoke),
        syncInternalUrl = "http://127.0.0.1:${sync.address.port}",
        syncInternalSecret = "internal",
    )

    @BeforeEach
    fun resetAdmin() {
        transaction {
            AccountDeletions.deleteAll()
            AdminActions.deleteAll()
            Documents.deleteAll()
        }
    }

    @AfterEach
    fun stopSync() = sync.stop(0)

    private suspend fun HttpClient.admin(path: String, key: String? = secret): HttpResponse =
        get("/internal/admin$path") { key?.let { header("X-Moss-Admin", it) } }

    private suspend fun HttpClient.adminPost(path: String, body: Any? = null, actor: String? = "owner@example.com"): HttpResponse =
        post("/internal/admin$path") {
            header("X-Moss-Admin", secret)
            actor?.let { header("X-Moss-Admin-Actor", it) }
            if (body != null) {
                contentType(ContentType.Application.Json)
                setBody(body)
            }
        }

    private suspend fun HttpClient.signup(name: String): AuthResponse = post("/auth/signup") {
        contentType(ContentType.Application.Json)
        setBody(EmailSignupRequest("$name@example.com", "password-1234", name, true, TERMS_V))
    }.body()

    private suspend fun HttpClient.board(user: AuthResponse, folder: String? = null, bytes: Int = 0): String {
        val id = newBoardId()
        assertEquals(HttpStatusCode.OK, authed("/boards/$id/share", user.accessToken, ShareRequest("보드 $id", folder)).status)
        if (bytes > 0) uploadFile("/boards/$id/files", user.accessToken, "a.png", ByteArray(bytes), "image/png")
        document(id)
        return id
    }

    private fun document(id: String) = transaction {
        exec("insert into documents (name, data, updated_at) values ('$id', '\\x01', 1) on conflict do nothing")
    }

    private suspend fun HttpClient.folder(user: AuthResponse, parent: String? = null): String {
        val id = "f-" + UUID.randomUUID().toString().take(8)
        assertEquals(HttpStatusCode.OK, authed("/folders/$id/share", user.accessToken, FolderShareRequest("폴더", parent)).status)
        return id
    }

    private suspend fun HttpClient.invite(path: String, owner: AuthResponse, guest: AuthResponse) {
        val token = authed("$path/invites", owner.accessToken).body<InviteResponse>().inviteToken
        assertEquals(HttpStatusCode.OK, authed("/invites/accept", guest.accessToken, AcceptInviteRequest(token)).status)
    }

    private suspend fun HttpClient.preview(user: AuthResponse): DeletionPreviewDto = admin("/members/${user.user.id}/deletion").body()

    private fun hasDocument(id: String) = transaction { !Documents.select(Documents.name).where { Documents.name eq id }.empty() }
    private fun ownerOf(id: String) = transaction { Boards.selectAll().where { Boards.id eq id }.singleOrNull()?.get(Boards.ownerId)?.toString() }

    /** 이 계정 id가 든 모든 표를 훑는다. 새 표가 생겨도 놓치지 않게 정보 스키마에서 찾는다. */
    private fun rowsAbout(user: String): Map<String, Long> = transaction {
        val columns = mutableListOf<Pair<String, String>>()
        exec("select table_name, column_name from information_schema.columns where table_schema = 'public' and data_type = 'uuid'") { rs ->
            while (rs.next()) columns += rs.getString(1) to rs.getString(2)
        }
        columns.filter { it.first !in setOf("account_deletions", "admin_actions") }.associate { (table, column) ->
            "$table.$column" to exec("select count(*) from $table where $column = '$user'") { rs -> rs.next(); rs.getLong(1) }!!
        }.filterValues { it > 0 }
    }

    // ---- 접근 ----

    @Test
    fun everyAdminRouteNeedsTheAdminSecret() = app {
        val client = client()
        for (path in listOf("/overview", "/members", "/members/$smoke", "/members/$smoke/deletion", "/deletions/$smoke", "/actions", "/status", "/errors")) {
            for (key in listOf(null, "", "wrong", "internal")) assertEquals(HttpStatusCode.Unauthorized, client.admin(path, key).status, "$path $key")
        }
        for (path in listOf("/members/$smoke/suspend", "/members/$smoke/unsuspend", "/members/$smoke/deletion", "/deletions/$smoke/retry")) {
            assertEquals(HttpStatusCode.Unauthorized, client.post("/internal/admin$path").status, path)
        }
    }

    @Test
    fun withoutAConfiguredSecretEverythingIsClosed() = io.ktor.server.testing.testApplication {
        application { mossModule(config.copy(adminSecret = null), google, TestDb.dataSource) }
        assertEquals(HttpStatusCode.Unauthorized, client().admin("/overview", "").status)
        assertEquals(HttpStatusCode.Unauthorized, client().admin("/overview").status)
    }

    // ---- 읽기 ----

    @Test
    fun numbersMatchTheDatabase() = app {
        val client = client()
        val minji = client.signup("minji")
        google.register("g", "sub-g", "구글 회원")
        val googler = login("g")
        client.board(minji, bytes = 100)
        client.board(minji, bytes = 23)
        client.board(googler)

        val overview = client.admin("/overview").body<OverviewDto>()
        transaction {
            assertEquals(Users.selectAll().count(), overview.accounts)
            assertEquals(Boards.selectAll().count(), overview.boards)
            assertEquals(Files.selectAll().sumOf { it[Files.size] }, overview.fileBytes)
        }
        assertEquals(2L, overview.signups7d)
        assertEquals(setOf(minji.user.id, googler.user.id), overview.recent.map { it.id }.toSet())

        val byMail = client.admin("/members?q=MINJI@exam").body<MemberPageDto>().members.single()
        assertEquals(listOf<Any?>("minji", "minji@example.com", "email", 2L, 123L), listOf(byMail.name, byMail.email, byMail.provider, byMail.boards, byMail.fileBytes))
        val byName = client.admin("/members?q=%EA%B5%AC%EA%B8%80").body<MemberPageDto>().members.single()
        assertEquals("google", byName.provider)
        assertNull(byName.email)
        // 검색어의 %와 _는 글자로 본다.
        assertEquals(0L, client.admin("/members?q=%25").body<MemberPageDto>().total)
        assertEquals(0L, client.admin("/members?q=m_nji").body<MemberPageDto>().total)
        assertEquals(2L, client.admin("/members/${minji.user.id}").body<MemberDetailDto>().files)
    }

    @Test
    fun statusShowsSyncDownAndErrorsHideMessages() = app {
        val client = client()
        assertEquals("unversioned", client.admin("/status").body<StatusDto>().sync.status)
        assertEquals("x", client.admin("/errors").body<ErrorsDto>().sync!!.single().what)

        RecentErrors.clear()
        LoggerFactory.getLogger("com.moss.server.Test").error("저장 실패 {}", "minji@example.com", IllegalStateException("minji@example.com 의 비밀 메모"))
        val text = client.admin("/errors").bodyAsText()
        assertFalse("minji" in text || "비밀" in text, text)
        assertTrue("java.lang.IllegalStateException" in text && "AdminTest.kt:" in text, text)

        sync.stop(0)
        assertEquals("unreachable", client.admin("/status").body<StatusDto>().sync.status)
        assertNull(client.admin("/errors").body<ErrorsDto>().sync)
    }

    // ---- 정지 ----

    @Test
    fun suspensionBlocksEveryDoorAndRestoringOpensThemAgain() = app {
        val client = client()
        val user = client.signup("minji")
        google.register("g", "sub-g", "구글 회원")
        val googler = login("g")
        val board = client.board(user)
        val store = OAuthStore(config)
        val rec = CodeRecord(UUID.fromString(user.user.id), "c", "Claude", "http://localhost/cb", "x", config.mcpResourceUrl, System.currentTimeMillis())
        val mcp = store.createGrant(rec)!!
        val grant = store.grantsOf(rec.userId).single().id

        suspend fun login() = client.post("/auth/login") {
            contentType(ContentType.Application.Json); setBody(EmailLoginRequest("minji@example.com", "password-1234"))
        }
        suspend fun refresh() = client.post("/auth/refresh") { contentType(ContentType.Application.Json); setBody(RefreshRequest(user.refreshToken)) }

        val result = client.adminPost("/members/${user.user.id}/suspend")
        assertEquals(SuspendResultDto(true, 1, 0), result.body())
        assertEquals(listOf("/internal/close/$board?userId=${user.user.id}&reason=suspended"), syncCalls.toList())
        client.adminPost("/members/${googler.user.id}/suspend")

        assertEquals("account_suspended", login().body<ErrorResponse>().error)
        assertEquals(HttpStatusCode.Forbidden, login().status)
        assertEquals(HttpStatusCode.Forbidden, refresh().status)
        assertEquals(HttpStatusCode.Forbidden, client.post("/auth/google") { contentType(ContentType.Application.Json); setBody(GoogleLoginRequest("g")) }.status)
        assertEquals(HttpStatusCode.Unauthorized, client.authed("/boards/$board/token", user.accessToken).status)
        assertEquals(HttpStatusCode.Unauthorized, client.authedGet("/me/boards", user.accessToken).status)
        assertNull(store.introspect(mcp.accessToken))
        assertNull(store.activeGrant(grant, rec.userId))
        assertNull(store.createGrant(rec))
        assertEquals(RefreshResult.Invalid, store.refresh(mcp.refreshToken, "c"))
        // 데이터는 그대로다.
        assertTrue(hasDocument(board))
        assertEquals(user.user.id, ownerOf(board))

        assertEquals(HttpStatusCode.OK, client.adminPost("/members/${user.user.id}/unsuspend").status)
        assertEquals(HttpStatusCode.OK, login().status)
        assertEquals(HttpStatusCode.OK, refresh().status)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$board/token", user.accessToken).status)
        assertNotNull(store.introspect(mcp.accessToken))
        assertTrue(store.refresh(mcp.refreshToken, "c") is RefreshResult.Ok)

        val log = transaction { AdminActions.selectAll().map { Triple(it[AdminActions.actor], it[AdminActions.action], it[AdminActions.targetId].toString()) } }
        assertTrue(Triple("owner@example.com", "suspend", user.user.id) in log && Triple("owner@example.com", "unsuspend", user.user.id) in log)
    }

    @Test
    fun suspensionStaysAndSaysSoWhenSyncCannotCloseConnections() = app {
        val client = client()
        val user = client.signup("minji")
        client.board(user)
        syncStatus = 500
        assertEquals(SuspendResultDto(true, 0, 1), client.adminPost("/members/${user.user.id}/suspend").body())
        assertEquals(HttpStatusCode.Unauthorized, client.authedGet("/me", user.accessToken).status)
    }

    @Test
    fun changesNeedAnActorAndNeverTouchTheProtectedAccount() = app {
        val client = client()
        val user = client.signup("minji")
        assertEquals(HttpStatusCode.BadRequest, client.adminPost("/members/${user.user.id}/suspend", actor = null).status)
        assertEquals(HttpStatusCode.Conflict, client.adminPost("/members/$smoke/suspend").status)
        assertEquals(HttpStatusCode.Conflict, client.admin("/members/$smoke/deletion").status)
        assertEquals(HttpStatusCode.OK, client.authedGet("/me", user.accessToken).status)
    }

    @Test
    fun changesAreLockedUntilAProtectedAccountIsConfigured() = io.ktor.server.testing.testApplication {
        application { mossModule(config.copy(protectedAccounts = emptySet()), google, TestDb.dataSource) }
        val client = client()
        val user = client.signup("minji")
        assertEquals(HttpStatusCode.Conflict, client.adminPost("/members/${user.user.id}/suspend").status)
        assertEquals(HttpStatusCode.Conflict, client.admin("/members/${user.user.id}/deletion").status)
        assertTrue(client.admin("/members/${user.user.id}").body<MemberDetailDto>().locked)
    }

    // ---- 탈퇴 ----

    @Test
    fun deletionLeavesNothingBehindAndKeepsOtherPeoplesData() = app {
        val client = client()
        val leaver = client.signup("minji")
        val friend = client.signup("friend")
        val solo = client.board(leaver, bytes = 10)
        val given = client.board(leaver, bytes = 20)
        client.invite("/boards/$given", leaver, friend)
        val dropped = client.board(leaver, bytes = 30)
        client.invite("/boards/$dropped", leaver, friend)
        val friends = client.board(friend, bytes = 40)
        client.invite("/boards/$friends", friend, leaver)
        // 공유 폴더: 탈퇴 회원의 보드와 친구가 옮겨 넣은 보드가 함께 있다.
        val folder = client.folder(leaver)
        val nested = client.folder(leaver, folder)
        client.invite("/folders/$folder", leaver, friend)
        val inFolder = client.board(leaver, folder = nested, bytes = 50)
        val guest = client.board(friend, bytes = 60)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$guest/share", friend.accessToken, ShareRequest("손님", nested)).status)
        // 친구의 공유 폴더 안에 만든 폴더는 친구 것이고 그대로 남는다.
        val friendFolder = client.folder(friend)
        client.invite("/folders/$friendFolder", friend, leaver)
        val inFriendFolder = client.board(leaver, folder = friendFolder, bytes = 70)
        OAuthStore(config).createGrant(CodeRecord(UUID.fromString(leaver.user.id), "c", "Claude", "http://localhost/cb", "x", "r", System.currentTimeMillis()))
        client.post("/auth/logout") { contentType(ContentType.Application.Json); setBody(LogoutRequest(leaver.refreshToken)) }
        client.post("/auth/password/reset-request") { contentType(ContentType.Application.Json); setBody(PasswordResetRequestBody("minji@example.com")) }

        val preview = client.preview(leaver)
        assertEquals(4, preview.boards)
        assertEquals(4L, preview.files)
        assertEquals(110L, preview.fileBytes)
        assertEquals(1, preview.people)
        assertEquals(setOf(given, dropped, folder), preview.units.map { it.id }.toSet())
        assertEquals(1, preview.units.single { it.id == folder }.foreignBoards)
        assertEquals(listOf(CandidateDto(friend.user.id, "friend")), preview.units.single { it.id == given }.candidates)

        val decisions = listOf(
            DecisionDto("board", given, "transfer", friend.user.id),
            DecisionDto("board", dropped, "delete"),
            DecisionDto("folder", folder, "delete"),
        )
        val path = "/members/${leaver.user.id}/deletion"
        assertEquals(HttpStatusCode.BadRequest, client.adminPost(path, DeletionRequestDto("minji", preview.fingerprint, decisions)).status)
        assertEquals(HttpStatusCode.BadRequest, client.adminPost(path, DeletionRequestDto(preview.confirmPhrase, preview.fingerprint, decisions.drop(1))).status)
        assertEquals(HttpStatusCode.Conflict, client.adminPost(path, DeletionRequestDto(preview.confirmPhrase, "old", decisions)).status)
        assertEquals(leaver.user.id, ownerOf(solo))

        val done = client.adminPost(path, DeletionRequestDto(preview.confirmPhrase, preview.fingerprint, decisions)).body<DeletionDto>()
        assertEquals("done" to null, done.state to done.failure)

        assertEquals(emptyMap(), rowsAbout(leaver.user.id))
        for (gone in listOf(solo, dropped, inFolder)) {
            assertNull(ownerOf(gone))
            assertFalse(hasDocument(gone))
            assertFalse(java.nio.file.Files.exists(filesDir.resolve(gone)))
        }
        for (kept in listOf(given, friends, guest, inFriendFolder)) {
            assertEquals(friend.user.id, ownerOf(kept), kept)
            assertTrue(hasDocument(kept))
            assertTrue(java.nio.file.Files.exists(filesDir.resolve(kept)))
            assertEquals(HttpStatusCode.OK, client.authed("/boards/$kept/token", friend.accessToken).status)
        }
        transaction {
            assertEquals(4L, Files.selectAll().count())
            assertEquals("owner", Members.selectAll().where { Members.boardId eq given }.single()[Members.role])
            val job = AccountDeletions.selectAll().single()
            assertEquals("[]" to "[]", job[AccountDeletions.boardIds] to job[AccountDeletions.kicks])
        }
        // 남의 보드 본문을 지우는 전체 끊기를 부르지 않았다.
        assertTrue(syncCalls.none { it.endsWith(guest) || it.endsWith(given) || it.endsWith(friends) })
        val log = client.admin("/actions").bodyAsText()
        assertTrue("delete_done" in log && "minji" !in log, log)
    }

    @Test
    fun givingAFolderAwayMovesItsBoardsAndNestedFolders() = app {
        val client = client()
        val leaver = client.signup("minji")
        val friend = client.signup("friend")
        val folder = client.folder(leaver)
        val nested = client.folder(leaver, folder)
        client.invite("/folders/$folder", leaver, friend)
        val board = client.board(leaver, folder = nested, bytes = 5)
        val preview = client.preview(leaver)
        val body = DeletionRequestDto(preview.confirmPhrase, preview.fingerprint, listOf(DecisionDto("folder", folder, "transfer", friend.user.id)))
        assertEquals("done", client.adminPost("/members/${leaver.user.id}/deletion", body).body<DeletionDto>().state)
        assertEquals(emptyMap(), rowsAbout(leaver.user.id))
        assertEquals(friend.user.id, ownerOf(board))
        assertTrue(hasDocument(board))
        val folders = client.authedGet("/me/folders", friend.accessToken).body<List<FolderDto>>()
        assertEquals(mapOf(folder to "owner", nested to "owner"), folders.associate { it.id to it.role })
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$board/token", friend.accessToken).status)
    }

    @Test
    fun aFailedDeletionIsVisibleAndCanBeFinishedLater() = app {
        val client = client()
        val leaver = client.signup("minji")
        val boards = List(3) { client.board(leaver, bytes = 10) }
        val preview = client.preview(leaver)
        syncStatus = 500
        val failed = client.adminPost("/members/${leaver.user.id}/deletion", DeletionRequestDto(preview.confirmPhrase, preview.fingerprint)).body<DeletionDto>()
        assertEquals("failed", failed.state)
        assertNotNull(failed.failure)
        assertEquals("failed", client.admin("/overview").body<OverviewDto>().deletions.single().state)
        assertTrue(hasDocument(boards[0]))
        // 실패한 동안에도 회원은 들어올 수 없고 정지를 풀 수 없다.
        assertEquals(HttpStatusCode.Unauthorized, client.authedGet("/me", leaver.accessToken).status)
        assertEquals(HttpStatusCode.Conflict, client.adminPost("/members/${leaver.user.id}/unsuspend").status)

        syncStatus = 204
        val done = client.adminPost("/deletions/${leaver.user.id}/retry").body<DeletionDto>()
        assertEquals("done", done.state)
        assertEquals(done, client.admin("/deletions/${leaver.user.id}").body<DeletionDto>())
        assertEquals(emptyMap(), rowsAbout(leaver.user.id))
        assertTrue(boards.none { hasDocument(it) || java.nio.file.Files.exists(filesDir.resolve(it)) })
        assertEquals(HttpStatusCode.Conflict, client.adminPost("/deletions/${leaver.user.id}/retry").status)
        assertEquals(0, client.admin("/overview").body<OverviewDto>().deletions.size)
    }

    @Test
    fun aSyncThatClaimsSuccessButKeepsTheTextIsReportedAsFailure() = app {
        val client = client()
        val leaver = client.signup("minji")
        val board = client.board(leaver)
        val preview = client.preview(leaver)
        syncStatus = 200
        val result = client.adminPost("/members/${leaver.user.id}/deletion", DeletionRequestDto(preview.confirmPhrase, preview.fingerprint)).body<DeletionDto>()
        assertEquals("failed" to "보드 본문이 아직 남아 있어요", result.state to result.failure)
        syncStatus = 204
        assertEquals("done", client.adminPost("/deletions/${leaver.user.id}/retry").body<DeletionDto>().state)
        assertFalse(hasDocument(board))
    }
}
