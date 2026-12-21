package com.moss.server

import com.moss.server.boards.AccountHome
import io.ktor.client.call.body
import io.ktor.http.HttpStatusCode
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** moss/160: 계정 기본 캔버스 자리는 그 계정만 만든다. 남이 먼저 만들려 하면 거절한다. */
class AccountHomeTest : ApiTest() {

    @Test
    fun boardIdRoundTripsToItsOwnerAndMatchesTheWebFormula() {
        val user = UUID.fromString("5f9e0de3-54d7-4386-b8cc-ea70035bf029")
        val home = AccountHome.boardIdFor(user)
        // web/src/state/share/__tests__/accountHome.test.ts 와 같은 값이다.
        assertEquals("32f17e90-3cb8-4ee3-98ad-89136c2e9e5d", home)
        assertEquals(user, AccountHome.ownerCandidate(home))
        assertNull(AccountHome.ownerCandidate("b-abc123"))
    }

    @Test
    fun onlyTheOwnerCanCreateTheirHomeBoard() = app {
        google.register("owner", "sub-owner", "Owner")
        google.register("other", "sub-other", "Other")
        val owner = login("owner")
        val other = login("other")
        val client = client()
        val home = AccountHome.boardIdFor(UUID.fromString(owner.user.id))

        // 남이 먼저 차지하려 하면 거절한다 — 폴더 밖·폴더 안 모두.
        val stolen = client.authed("/boards/$home/share", other.accessToken, ShareRequest("내 거"))
        assertEquals(HttpStatusCode.Forbidden, stolen.status)
        val folder = client.authed("/folders/f-q160/share", other.accessToken, FolderShareRequest("폴더"))
        assertEquals(HttpStatusCode.OK, folder.status)
        val intoFolder = client.authed("/boards/$home/share", other.accessToken, ShareRequest("내 거", folderId = "f-q160"))
        assertEquals(HttpStatusCode.Forbidden, intoFolder.status)

        // 주인은 그대로 만든다.
        val mine = client.authed("/boards/$home/share", owner.accessToken, ShareRequest("Owner"))
        assertEquals(HttpStatusCode.OK, mine.status)
        assertEquals(home, mine.body<BoardDto>().id)

        // 없는 계정 자리(우연히 같은 꼴의 보드 id)는 막지 않는다.
        val nobody = AccountHome.boardIdFor(UUID.randomUUID())
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$nobody/share", other.accessToken, ShareRequest("B")).status)
    }
}
