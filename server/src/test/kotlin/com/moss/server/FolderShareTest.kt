package com.moss.server

import io.ktor.client.call.body
import io.ktor.http.HttpStatusCode
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** 폴더를 공유하면 안의 폴더와 캔버스가 같은 멤버에게 열린다 (spec/finder-folders.md N3). */
class FolderShareTest : ApiTest() {

    private fun newFolderId(): String = "f-" + java.util.UUID.randomUUID().toString().take(8)

    @Test
    fun folderMemberGetsTokenForCanvasInGrandchildFolder() = app {
        google.register("owner", "fo-owner", "Owner")
        google.register("editor", "fo-editor", "Editor")
        google.register("stranger", "fo-stranger", "Stranger")
        val owner = login("owner")
        val editor = login("editor")
        val stranger = login("stranger")
        val client = client()
        val top = newFolderId()
        val child = newFolderId()
        val grand = newFolderId()
        val canvas = newBoardId()

        val shared = client.authed("/folders/$top/share", owner.accessToken, FolderShareRequest("웨딩"))
        assertEquals(HttpStatusCode.OK, shared.status)
        assertEquals("owner", shared.body<FolderDto>().role)
        val invite = client.authed("/folders/$top/invites", owner.accessToken).body<InviteResponse>()
        val preview = client.authed("/invites/preview", stranger.accessToken, InvitePreviewRequest(invite.inviteToken))
            .body<InvitePreviewResponse>()
        assertEquals(InvitePreviewResponse("웨딩", "Owner", "folder"), preview)
        val accepted = client.authed("/invites/accept", editor.accessToken, AcceptInviteRequest(invite.inviteToken))
        assertEquals(HttpStatusCode.OK, accepted.status)
        assertEquals(FolderDto(top, "웨딩", "editor", "Owner", null), accepted.body<FolderDto>())

        // 편집자도 공유 폴더 안에 폴더와 캔버스를 넣는다. 소유자는 공유 꼭대기 소유자다.
        assertEquals(
            HttpStatusCode.OK,
            client.authed("/folders/$child/share", editor.accessToken, FolderShareRequest("자식", top)).status,
        )
        client.authed("/folders/$grand/share", owner.accessToken, FolderShareRequest("손자", child))
        val made = client.authed("/boards/$canvas/share", editor.accessToken, ShareRequest("청첩장", folderId = grand))
        assertEquals(HttpStatusCode.OK, made.status)
        assertEquals(BoardDto(canvas, "청첩장", "editor", "Owner", grand), made.body<BoardDto>())

        // 폴더 멤버는 손자 폴더 안 캔버스 토큰을 받는다.
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$canvas/token", editor.accessToken).status)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$canvas/token", owner.accessToken).status)

        // /me/folders 와 /me/boards 가 폴더 줄을 싣는다.
        val folders = client.authedGet("/me/folders", editor.accessToken).body<List<FolderDto>>()
        assertEquals(mapOf(top to null, child to top, grand to child), folders.associate { it.id to it.parentId })
        assertEquals(setOf("editor"), folders.map { it.role }.toSet())
        val boards = client.authedGet("/me/boards", editor.accessToken).body<List<BoardDto>>()
        assertEquals(mapOf(canvas to grand), boards.associate { it.id to it.folderId })

        // 캔버스에서 본 멤버 목록과 초대 링크는 공유 꼭대기 폴더의 것이다.
        val members = client.authedGet("/boards/$canvas/members", editor.accessToken).body<List<MemberDto>>()
        assertEquals(listOf("owner", "editor"), members.map { it.role })
        val again = client.authed("/boards/$canvas/invites", owner.accessToken).body<InviteResponse>()
        val previewAgain = client.authed("/invites/preview", stranger.accessToken, InvitePreviewRequest(again.inviteToken))
            .body<InvitePreviewResponse>()
        assertEquals("folder", previewAgain.kind)
        assertEquals("웨딩", previewAgain.boardName)
    }

    @Test
    fun nonMemberGets403() = app {
        google.register("owner", "nm-owner", "Owner")
        google.register("stranger", "nm-stranger", "Stranger")
        val owner = login("owner")
        val stranger = login("stranger")
        val client = client()
        val top = newFolderId()
        val child = newFolderId()
        val canvas = newBoardId()
        client.authed("/folders/$top/share", owner.accessToken, FolderShareRequest("Top"))
        client.authed("/folders/$child/share", owner.accessToken, FolderShareRequest("Child", top))
        client.authed("/boards/$canvas/share", owner.accessToken, ShareRequest("Canvas", folderId = child))

        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$canvas/token", stranger.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authedGet("/boards/$canvas/members", stranger.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authedGet("/folders/$child/members", stranger.accessToken).status)
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/boards/${newBoardId()}/share", stranger.accessToken, ShareRequest("X", folderId = child)).status,
        )
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/folders/${newFolderId()}/share", stranger.accessToken, FolderShareRequest("X", top)).status,
        )
        assertEquals(HttpStatusCode.Forbidden, client.authed("/folders/$top/invites", stranger.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authedDelete("/folders/$child/share", stranger.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authedDelete("/boards/$canvas/share", stranger.accessToken).status)
        // 남의 공유 폴더를 내 것으로 공유하지 못한다.
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/folders/$top/share", stranger.accessToken, FolderShareRequest("Top")).status,
        )
        assertEquals(emptyList(), client.authedGet("/me/folders", stranger.accessToken).body<List<FolderDto>>())
        assertEquals(emptyList(), client.authedGet("/me/boards", stranger.accessToken).body<List<BoardDto>>())
    }

    @Test
    fun moveFollowsFolderAndRejectsCyclesAndSeparateShares() = app {
        google.register("owner", "mv-owner", "Owner")
        google.register("ed", "mv-ed", "Ed")
        google.register("f", "mv-f", "F")
        google.register("g", "mv-g", "G")
        val owner = login("owner")
        val ed = login("ed")
        val f = login("f")
        val g = login("g")
        val client = client()
        val top1 = newFolderId()
        val top2 = newFolderId()
        val child = newFolderId()
        val grand = newFolderId()
        val canvas = newBoardId()
        val alone = newBoardId()

        client.authed("/folders/$top1/share", owner.accessToken, FolderShareRequest("T1"))
        client.authed("/folders/$top2/share", owner.accessToken, FolderShareRequest("T2"))
        // ed는 양쪽, f는 top1만, g는 top2만 멤버다.
        for ((top, token) in listOf(top1 to ed.accessToken, top1 to f.accessToken, top2 to ed.accessToken, top2 to g.accessToken)) {
            val invite = client.authed("/folders/$top/invites", owner.accessToken).body<InviteResponse>()
            client.authed("/invites/accept", token, AcceptInviteRequest(invite.inviteToken))
        }
        client.authed("/folders/$child/share", owner.accessToken, FolderShareRequest("Child", top1))
        client.authed("/folders/$grand/share", owner.accessToken, FolderShareRequest("Grand", child))
        client.authed("/boards/$canvas/share", owner.accessToken, ShareRequest("Canvas", folderId = grand))

        // 출발 쪽 멤버가 아니면(g) 옮기지 못한다.
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/folders/$child/share", g.accessToken, FolderShareRequest("Child", top2)).status,
        )
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$canvas/token", f.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$canvas/token", g.accessToken).status)

        // ed(양쪽 멤버)가 child 를 top2 아래로 옮긴다. 권한이 따라간다.
        val moved = client.authed("/folders/$child/share", ed.accessToken, FolderShareRequest("Child", top2))
        assertEquals(HttpStatusCode.OK, moved.status)
        assertEquals(top2, moved.body<FolderDto>().parentId)
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$canvas/token", f.accessToken).status)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$canvas/token", g.accessToken).status)
        assertTrue(client.authedGet("/me/folders", f.accessToken).body<List<FolderDto>>().none { it.id == child })

        // 폴더를 자기 아래로 옮기면 사이클 — 막는다.
        assertEquals(
            HttpStatusCode.BadRequest,
            client.authed("/folders/$child/share", ed.accessToken, FolderShareRequest("Child", grand)).status,
        )

        // 캔버스를 다른 폴더로 옮긴다.
        val canvasMoved = client.authed("/boards/$canvas/share", ed.accessToken, ShareRequest("Canvas", folderId = top1))
        assertEquals(top1, canvasMoved.body<BoardDto>().folderId)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$canvas/token", f.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$canvas/token", g.accessToken).status)

        // 따로 공유 중인(초대 링크가 살아 있는) 캔버스·폴더는 다른 공유 폴더에 넣지 못한다.
        client.authed("/boards/$alone/share", owner.accessToken, ShareRequest("Alone"))
        client.authed("/boards/$alone/invites", owner.accessToken)
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/boards/$alone/share", owner.accessToken, ShareRequest("Alone", folderId = top1)).status,
        )
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/folders/$top2/share", owner.accessToken, FolderShareRequest("T2", top1)).status,
        )
        // 공유 폴더 안 캔버스를 따로 공유하지 못한다. 옛 파일함 공유(parentId)는 받지 않는다.
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/boards/$canvas/share", owner.accessToken, ShareRequest("Canvas")).status,
        )
        assertEquals(
            HttpStatusCode.BadRequest,
            client.authed("/boards/${newBoardId()}/share", owner.accessToken, ShareRequest("X", parentId = alone)).status,
        )
    }

    @Test
    fun unshareRemovesFolderTreeAndMemberRemovalCloses() = app {
        google.register("owner", "un-owner", "Owner")
        google.register("editor", "un-editor", "Editor")
        val owner = login("owner")
        val editor = login("editor")
        val client = client()
        val top = newFolderId()
        val child = newFolderId()
        val canvas = newBoardId()
        val inner = newBoardId()
        client.authed("/folders/$top/share", owner.accessToken, FolderShareRequest("Top"))
        val invite = client.authed("/folders/$top/invites", owner.accessToken).body<InviteResponse>()
        client.authed("/invites/accept", editor.accessToken, AcceptInviteRequest(invite.inviteToken))
        client.authed("/folders/$child/share", owner.accessToken, FolderShareRequest("Child", top))
        client.authed("/boards/$canvas/share", owner.accessToken, ShareRequest("Canvas", folderId = top))
        client.authed("/boards/$inner/share", owner.accessToken, ShareRequest("Inner", folderId = child))
        val uploaded = client.uploadFile("/boards/$inner/files", editor.accessToken, "a.txt", byteArrayOf(1, 2, 3))
        assertEquals(HttpStatusCode.Created, uploaded.status)
        assertTrue(java.nio.file.Files.exists(filesDir.resolve(inner)))

        // 편집자는 공유 꼭대기를 해제하지 못하고, 안쪽 폴더는 지운다.
        assertEquals(HttpStatusCode.Forbidden, client.authedDelete("/folders/$top/share", editor.accessToken).status)
        assertEquals(HttpStatusCode.NoContent, client.authedDelete("/folders/$child/share", editor.accessToken).status)
        assertTrue(transaction { Boards.selectAll().where { Boards.id eq inner }.empty() })
        assertFalse(java.nio.file.Files.exists(filesDir.resolve(inner)))
        assertFalse(transaction { Boards.selectAll().where { Boards.id eq canvas }.empty() })

        // 소유자가 멤버를 내보내면 폴더 안 캔버스도 닫힌다.
        val editorId = client.authedGet("/folders/$top/members", owner.accessToken).body<List<MemberDto>>()
            .single { it.role == "editor" }.id
        assertEquals(HttpStatusCode.NoContent, client.authedDelete("/folders/$top/members/$editorId", owner.accessToken).status)
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$canvas/token", editor.accessToken).status)

        // 소유자의 해제는 안의 캔버스까지 지운다.
        assertEquals(HttpStatusCode.NoContent, client.authedDelete("/folders/$top/share", owner.accessToken).status)
        assertTrue(transaction { Boards.selectAll().where { Boards.id eq canvas }.empty() })
        assertEquals(emptyList(), client.authedGet("/me/folders", owner.accessToken).body<List<FolderDto>>())
    }

    /** 소유자 행만 있는 서버 캔버스는 「따로 공유」가 아니다. 공유 폴더 안으로 넣으면 폴더 멤버에게 열린다. */
    @Test
    fun ownerOnlyCanvasMovesIntoSharedFolder() = app {
        google.register("owner", "so-owner", "Owner")
        google.register("editor", "so-editor", "Editor")
        val owner = login("owner")
        val editor = login("editor")
        val client = client()
        val top = newFolderId()
        val solo = newBoardId()
        val mine = newBoardId()
        client.authed("/folders/$top/share", owner.accessToken, FolderShareRequest("Top"))
        val invite = client.authed("/folders/$top/invites", owner.accessToken).body<InviteResponse>()
        client.authed("/invites/accept", editor.accessToken, AcceptInviteRequest(invite.inviteToken))
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$solo/share", owner.accessToken, ShareRequest("Solo")).status)
        val uploaded = client.uploadFile("/boards/$solo/files", owner.accessToken, "a.txt", byteArrayOf(1, 2, 3))
        assertEquals(HttpStatusCode.Created, uploaded.status)
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$solo/token", editor.accessToken).status)

        // 소유자가 아닌 폴더 멤버는 남의 단독 캔버스를 폴더로 끌어넣지 못한다.
        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/boards/$solo/share", editor.accessToken, ShareRequest("Solo", folderId = top)).status,
        )
        assertEquals(HttpStatusCode.Forbidden, client.authed("/boards/$solo/token", editor.accessToken).status)

        val moved = client.authed("/boards/$solo/share", owner.accessToken, ShareRequest("Solo", folderId = top))
        assertEquals(HttpStatusCode.OK, moved.status)
        assertEquals(BoardDto(solo, "Solo", "owner", "Owner", top), moved.body<BoardDto>())
        // 폴더 멤버가 캔버스 토큰을 받는다. 소유자 행은 지워지고 권한은 폴더 줄에서 온다. 첨부는 그대로다.
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$solo/token", editor.accessToken).status)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$solo/token", owner.accessToken).status)
        assertTrue(transaction { Members.selectAll().where { Members.boardId eq solo }.empty() })
        assertEquals(1, transaction { Files.selectAll().where { Files.boardId eq solo }.count() }.toInt())
        val members = client.authedGet("/boards/$solo/members", editor.accessToken).body<List<MemberDto>>()
        assertEquals(listOf("owner", "editor"), members.map { it.role })
        // 다시 보내도 멱등이다.
        assertEquals(
            HttpStatusCode.OK,
            client.authed("/boards/$solo/share", owner.accessToken, ShareRequest("Solo", folderId = top)).status,
        )

        // 편집자도 자기 단독 캔버스를 남의 공유 폴더에 넣는다. 보드 소유자는 그대로 편집자다.
        client.authed("/boards/$mine/share", editor.accessToken, ShareRequest("Mine"))
        val mineMoved = client.authed("/boards/$mine/share", editor.accessToken, ShareRequest("Mine", folderId = top))
        assertEquals(HttpStatusCode.OK, mineMoved.status)
        assertEquals(top, mineMoved.body<BoardDto>().folderId)
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$mine/token", owner.accessToken).status)
    }

    /** 다른 멤버가 있는 캔버스는 여전히 따로 공유 중이다 — 공유 폴더에 넣지 못한다. */
    @Test
    fun canvasWithOtherMembersStaysSeparate() = app {
        google.register("owner", "sm-owner", "Owner")
        google.register("friend", "sm-friend", "Friend")
        val owner = login("owner")
        val friend = login("friend")
        val client = client()
        val top = newFolderId()
        val shared = newBoardId()
        client.authed("/folders/$top/share", owner.accessToken, FolderShareRequest("Top"))
        client.authed("/boards/$shared/share", owner.accessToken, ShareRequest("Shared"))
        val invite = client.authed("/boards/$shared/invites", owner.accessToken).body<InviteResponse>()
        assertEquals(
            HttpStatusCode.OK,
            client.authed("/invites/accept", friend.accessToken, AcceptInviteRequest(invite.inviteToken)).status,
        )

        assertEquals(
            HttpStatusCode.Forbidden,
            client.authed("/boards/$shared/share", owner.accessToken, ShareRequest("Shared", folderId = top)).status,
        )
        assertEquals(2, transaction { Members.selectAll().where { Members.boardId eq shared }.count() }.toInt())
        assertEquals(null, transaction { Boards.selectAll().where { Boards.id eq shared }.single()[Boards.folderId] })
        assertEquals(HttpStatusCode.OK, client.authed("/boards/$shared/token", friend.accessToken).status)
    }
}
