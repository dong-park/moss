package com.moss.server.boards

import com.moss.server.FolderDto
import com.moss.server.FolderShareRequest
import com.moss.server.ForbiddenException
import com.moss.server.InvalidRequestException
import com.moss.server.InviteResponse
import com.moss.server.MemberDto
import com.moss.server.MossServer
import com.moss.server.NotFoundException
import com.moss.server.parseFolderId
import com.moss.server.parseUuid
import com.moss.server.requireUserId
import com.moss.server.toDto
import io.ktor.http.HttpStatusCode
import io.ktor.server.request.receive
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post

private const val FOLDER_NAME_MAX = 80
const val UNNAMED_FOLDER = "이름 없는 폴더"

/**
 * 공유 폴더 (spec/finder-folders.md). 폴더를 공유하면 안의 폴더와 캔버스가 같은 멤버에게 열린다.
 * 권한은 폴더 줄로 판정한다: 자기 멤버 행 → 없으면 부모 폴더 줄 (깊이 상한 32).
 */
fun Route.folderRoutes(server: MossServer) {

    // 폴더 공유·옮기기. parentId 가 없으면 내 폴더를 공유 꼭대기로 연다(소유자 멤버 행을 만든다).
    // parentId 가 있으면 그 공유 폴더 안에 넣거나 옮긴다. 폴더 줄의 멤버면 편집자도 한다.
    post("/folders/{id}/share") {
        val folderId = parseFolderId(call.parameters["id"])
        val userId = call.requireUserId(server)
        val request = call.receive<FolderShareRequest>()
        val name = request.name.trim().ifEmpty { UNNAMED_FOLDER }
        if (name.length > FOLDER_NAME_MAX) throw InvalidRequestException("폴더 이름은 ${FOLDER_NAME_MAX}자까지예요")

        val existing = server.repo.folder(folderId)
        val parentId = request.parentId?.let { parseFolderId(it) }
        if (parentId != null) {
            if (parentId == folderId) throw InvalidRequestException("폴더를 자기 안에 둘 수 없어요")
            if (server.repo.folderRoleOf(parentId, userId) == null) throw ForbiddenException("이 폴더의 멤버가 아니에요")
            val oldParent = existing?.parentId
            when {
                existing == null -> server.repo.shareFolderIn(folderId, parentId, name)
                // 따로 공유 중인 폴더는 다른 공유 폴더에 넣지 못한다.
                oldParent == null || server.repo.folderHasOwnMembers(folderId) ->
                    throw ForbiddenException("이미 따로 공유 중인 폴더예요")
                oldParent != parentId -> {
                    if (server.repo.folderRoleOf(oldParent, userId) == null) {
                        throw ForbiddenException("이 폴더의 멤버가 아니에요")
                    }
                    // 새 부모가 이 폴더의 자손이면 폴더 줄에 사이클이 생긴다.
                    if (parentId in server.repo.folderDescendants(folderId)) {
                        throw InvalidRequestException("폴더를 자기 안에 둘 수 없어요")
                    }
                    val oldRoot = server.repo.shareRootOfFolder(oldParent)
                    server.repo.moveFolder(folderId, parentId)
                    if (name != existing.name) server.repo.renameFolder(folderId, name)
                    closeLeavers(
                        server,
                        oldRoot,
                        server.repo.shareRootOfFolder(parentId),
                        server.repo.boardsInFolderTree(folderId),
                    )
                }
                else -> if (name != existing.name) server.repo.renameFolder(folderId, name)
            }
            val view = server.repo.folderForUser(folderId, userId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
            call.respond(HttpStatusCode.OK, view.toDto())
            return@post
        }

        if (existing != null && existing.ownerId != userId) throw ForbiddenException("이미 다른 사람이 공유한 폴더예요")
        if (existing?.parentId != null) throw ForbiddenException("이미 다른 곳에 공유된 폴더예요")
        server.repo.shareFolder(folderId, userId, name)
        val folder = server.repo.folder(folderId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
        if (folder.ownerId != userId || folder.parentId != null) throw ForbiddenException("이미 다른 사람이 공유한 폴더예요")
        if (folder.name != name) server.repo.renameFolder(folderId, name)
        val view = server.repo.folderForUser(folderId, userId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
        call.respond(HttpStatusCode.OK, view.toDto())
    }

    // 공유 해제. 공유 꼭대기는 소유자만, 공유 폴더 안 폴더는 폴더 줄 멤버 누구나.
    // 서버의 폴더·아래 폴더·안 캔버스 행과 파일, sync 연결을 정리한다.
    delete("/folders/{id}/share") {
        val folderId = parseFolderId(call.parameters["id"])
        val userId = call.requireUserId(server)
        val folder = server.repo.folder(folderId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
        if (folder.parentId != null && !server.repo.folderHasOwnMembers(folderId)) {
            if (server.repo.folderRoleOf(folder.parentId, userId) == null) {
                throw ForbiddenException("이 폴더의 멤버가 아니에요")
            }
        } else if (folder.ownerId != userId) {
            throw ForbiddenException("소유자만 공유를 해제할 수 있어요")
        }
        // D12: 파일을 먼저 지운다. 실패하면 행이 남아 같은 호출로 재시도할 수 있다.
        val boards = server.repo.boardsInFolderTree(folderId)
        boards.forEach { server.fileStore.deleteBoard(it) }
        server.repo.deleteFolder(folderId)
        boards.forEach { server.syncClose.closeBoard(it) }
        call.respond(HttpStatusCode.NoContent)
    }

    // 소유자가 초대 링크를 (다시) 만든다. 안쪽 폴더에서 불러도 공유 꼭대기의 링크를 준다.
    post("/folders/{id}/invites") {
        val folderId = parseFolderId(call.parameters["id"])
        val userId = call.requireUserId(server)
        val root = server.repo.shareRootOfFolder(folderId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
        call.respond(HttpStatusCode.OK, InviteResponse(reissueRootInvite(server, root, userId)))
    }

    get("/folders/{id}/members") {
        val folderId = parseFolderId(call.parameters["id"])
        val userId = call.requireUserId(server)
        if (server.repo.folderRoleOf(folderId, userId) == null) throw ForbiddenException("이 폴더의 멤버가 아니에요")
        val members: List<MemberDto> = membersOfRoot(server, server.repo.shareRootOfFolder(folderId)).map { it.toDto() }
        call.respond(HttpStatusCode.OK, members)
    }

    delete("/folders/{id}/members/{userId}") {
        val folderId = parseFolderId(call.parameters["id"])
        val actor = call.requireUserId(server)
        val target = parseUuid(call.parameters["userId"], "사용자 id")
        val root = server.repo.shareRootOfFolder(folderId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
        removeRootMember(server, root, actor, target)
        call.respond(HttpStatusCode.NoContent)
    }

    // 이 계정이 볼 수 있는 공유 폴더 전부. 앱과 Finder 를 열 때 다시 받는다(실시간 반영 없음).
    get("/me/folders") {
        val userId = call.requireUserId(server)
        val folders: List<FolderDto> = server.repo.foldersForUser(userId).map { it.toDto() }
        call.respond(HttpStatusCode.OK, folders)
    }
}
