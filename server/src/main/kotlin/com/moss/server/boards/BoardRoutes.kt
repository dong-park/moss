package com.moss.server.boards

import com.moss.server.AttachmentTypes
import com.moss.server.InvalidRequestException
import com.moss.server.AcceptInviteRequest
import com.moss.server.BoardDto
import com.moss.server.BoardTokenResponse
import com.moss.server.ConflictException
import com.moss.server.FileDto
import com.moss.server.ForbiddenException
import com.moss.server.GoneException
import com.moss.server.InvitePreviewRequest
import com.moss.server.InvitePreviewResponse
import com.moss.server.InviteResponse
import com.moss.server.MeDto
import com.moss.server.MemberDto
import com.moss.server.MossServer
import com.moss.server.NotFoundException
import com.moss.server.PayloadTooLargeException
import com.moss.server.QuotaExceededException
import com.moss.server.ShareRequest
import com.moss.server.UsageDto
import com.moss.server.newId
import com.moss.server.parseBoardId
import com.moss.server.parseFolderId
import com.moss.server.parseUuid
import com.moss.server.requireUserId
import com.moss.server.toDto
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.PartData
import io.ktor.http.content.forEachPart
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.receive
import io.ktor.server.request.receiveMultipart
import io.ktor.server.response.respond
import io.ktor.server.response.respondOutputStream
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.utils.io.readRemaining
import kotlinx.io.readByteArray
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption

private const val BOARD_NAME_MAX = 80
const val UNNAMED_BOARD = "이름 없는 보드"

private const val STREAM_CHUNK_BYTES = 64L * 1024

/**
 * Streams a multipart file part to [tmp], counting bytes, and aborts (deleting the
 * temp file) as soon as it passes [maxBytes]. The whole body never lands in heap.
 */
private suspend fun streamToTemp(part: PartData.FileItem, tmp: Path, maxBytes: Long): Long {
    var total = 0L
    try {
        Files.newOutputStream(tmp, StandardOpenOption.TRUNCATE_EXISTING).use { out ->
            val channel = part.provider()
            while (true) {
                val chunk = channel.readRemaining(STREAM_CHUNK_BYTES).readByteArray()
                if (chunk.isEmpty()) break
                total += chunk.size
                if (total > maxBytes) throw PayloadTooLargeException("파일은 20MB까지 올릴 수 있어요")
                out.write(chunk)
            }
        }
    } catch (e: Exception) {
        Files.deleteIfExists(tmp)
        throw e
    }
    return total
}

/**
 * Reads the one multipart file part named "file" and stores it on [boardId] under a server-owned fileId,
 * within the per-file, per-board and per-user quotas. The caller checks who may upload before calling.
 * A failure leaves neither temp nor promoted bytes, nor a row without bytes.
 */
internal suspend fun ApplicationCall.receiveBoardFile(server: MossServer, boardId: String): FileDto {
    val tmp = server.fileStore.tempFile()
    var stored: Path? = null
    try {
        var name: String? = null
        var rawType: String? = null
        var size = -1L
        var hasFile = false
        receiveMultipart().forEachPart { part ->
            try {
                if (part is PartData.FileItem) {
                    if (hasFile) throw InvalidRequestException("파일은 하나만 올릴 수 있어요")
                    hasFile = true
                    name = part.originalFileName
                    rawType = part.headers[HttpHeaders.ContentType]
                    size = streamToTemp(part, tmp, server.config.maxFileBytes)
                }
            } finally {
                part.dispose()
            }
        }
        if (!hasFile) throw InvalidRequestException("파일이 필요해요")
        val fileName = name?.takeIf { it.isNotBlank() } ?: "file"
        // Never echo the attacker's type: only the allowlist survives.
        val contentType = AttachmentTypes.sanitize(rawType)

        val fileId = newId()
        when (server.repo.saveFile(boardId, fileId, fileName, size, contentType)) {
            SaveFileResult.QUOTA_EXCEEDED -> {
                Files.deleteIfExists(tmp)
                throw PayloadTooLargeException("보드 용량(500MB)을 넘었어요")
            }
            SaveFileResult.USER_QUOTA_EXCEEDED -> {
                Files.deleteIfExists(tmp)
                throw QuotaExceededException(
                    "저장 용량(${BoardRepository.formatBytes(server.repo.fileBytesLimit)})을 다 썼어요",
                )
            }
            SaveFileResult.BOARD_MISSING -> {
                Files.deleteIfExists(tmp)
                throw NotFoundException("보드를 찾을 수 없어요")
            }
            SaveFileResult.ACCEPTED -> {
                try {
                    server.fileStore.moveInto(boardId, fileId, tmp)
                } catch (e: Exception) {
                    // 행은 이미 커밋됐다 — 바이트 없이 쿼터만 먹는 행을 남기지 않는다.
                    server.repo.deleteFile(boardId, fileId)
                    throw e
                }
                stored = server.fileStore.uploadPath(boardId, fileId)
            }
        }
        return FileDto(fileId.toString(), fileName, size, contentType)
    } catch (e: Exception) {
        // A failed upload leaves neither temp nor promoted bytes behind.
        Files.deleteIfExists(tmp)
        stored?.let { Files.deleteIfExists(it) }
        throw e
    }
}

/**
 * 공유 캔버스 하나를 지운다.
 * D12: 파일을 먼저 지운다. 실패하면 행이 남아 같은 호출로 재시도할 수 있다.
 * 행을 먼저 지우면 재시도에서 권한을 확인할 수 없어 누구나 남은 디렉터리를 지울 수 있게 된다(리뷰 P0).
 */
private suspend fun deleteSharedBoard(server: MossServer, boardId: String) {
    server.fileStore.deleteBoard(boardId)
    server.repo.deleteBoard(boardId)
    server.syncClose.closeBoard(boardId)
}

/**
 * 옛 공유 꼭대기에만 있던 멤버는 옮긴 항목에서 밀려난다. 그 캔버스들의 sync 연결을 끊는다.
 */
internal suspend fun closeLeavers(server: MossServer, oldRoot: ShareRoot?, newRoot: ShareRoot?, boards: List<String>) {
    if (oldRoot == null || boards.isEmpty()) return
    val stayed = membersOfRoot(server, newRoot).map { it.id }.toSet()
    for (member in membersOfRoot(server, oldRoot)) {
        if (member.id in stayed) continue
        boards.forEach { server.syncClose.closeBoard(it, member.id) }
    }
}

internal suspend fun membersOfRoot(server: MossServer, root: ShareRoot?): List<MemberUser> = when {
    root == null -> emptyList()
    root.isFolder -> server.repo.membersOfFolder(root.id)
    else -> server.repo.membersOf(root.id)
}

/** 공유 꼭대기의 초대 링크를 새로 만든다. 소유자만. */
internal suspend fun reissueRootInvite(server: MossServer, root: ShareRoot, userId: java.util.UUID): String {
    if (root.ownerId != userId) throw ForbiddenException("소유자만 링크를 만들 수 있어요")
    return if (root.isFolder) server.repo.reissueFolderInvite(root.id) else server.repo.reissueInvite(root.id)
}

/** 공유 꼭대기에서 멤버를 내보낸다. 소유자만. 그 아래 캔버스 전부의 sync 연결을 끊는다. */
internal suspend fun removeRootMember(server: MossServer, root: ShareRoot, actor: java.util.UUID, target: java.util.UUID) {
    if (root.ownerId != actor) throw ForbiddenException("소유자만 내보낼 수 있어요")
    if (target == root.ownerId) throw InvalidRequestException("소유자는 내보낼 수 없어요")
    val removed = if (root.isFolder) server.repo.removeFolderMember(root.id, target) else server.repo.removeMember(root.id, target)
    if (!removed) throw NotFoundException("그 사람은 이 보드의 멤버가 아니에요")
    val boards = if (root.isFolder) server.repo.boardsInFolderTree(root.id) else listOf(root.id)
    boards.forEach { server.syncClose.closeBoard(it, target) }
}

/**
 * moss/160: 남의 계정 기본 캔버스 자리에 보드를 만들지 못하게 한다. 그 자리의 주인 계정이 있고
 * 요청자가 아니면 거절한다 — 먼저 차지해 그 계정의 기본 캔버스 동기화를 막는 일을 막는다.
 */
internal suspend fun requireHomeSlot(server: MossServer, boardId: String, userId: java.util.UUID) {
    val owner = AccountHome.ownerCandidate(boardId) ?: return
    if (owner == userId) return
    if (server.repo.userById(owner) != null) throw ForbiddenException("다른 사람의 기본 캔버스 자리예요")
}

fun Route.boardRoutes(server: MossServer) {

    // Owner adds the board to the server (AC-4). Idempotent for the same owner.
    // folderId 가 있으면 공유 폴더 안 캔버스로 넣거나 옮긴다. 폴더 줄의 멤버면 편집자도 한다.
    post("/boards/{id}/share") {
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        // 앱에 보드 이름 UI가 없어 빈 이름이 온다 — 기본값으로 받는다.
        val request = call.receive<ShareRequest>()
        if (request.parentId != null) throw InvalidRequestException("캔버스 밑에 캔버스를 둘 수 없어요. 폴더로 공유해 주세요")
        val name = request.name.trim().ifEmpty { UNNAMED_BOARD }
        if (name.length > BOARD_NAME_MAX) throw InvalidRequestException("보드 이름은 ${BOARD_NAME_MAX}자까지예요")

        val existing = server.repo.board(boardId)
        val folderId = request.folderId?.let { parseFolderId(it) }
        if (folderId != null) {
            if (server.repo.folderRoleOf(folderId, userId) == null) throw ForbiddenException("이 폴더의 멤버가 아니에요")
            val oldFolder = existing?.folderId
            when {
                existing == null -> {
                    requireHomeSlot(server, boardId, userId)
                    server.repo.shareBoardInFolder(boardId, folderId, name)
                }
                // 폴더 밖 캔버스: 소유자 혼자 쓰던 것만 넣는다. 다른 멤버·초대가 있으면 따로 공유 중이다.
                oldFolder == null -> {
                    when (server.repo.moveSoloBoardIntoFolder(boardId, userId, folderId)) {
                        SoloMoveResult.MOVED -> if (name != existing.name) server.repo.renameBoard(boardId, name)
                        SoloMoveResult.NOT_OWNER -> throw ForbiddenException("소유자만 공유 폴더에 넣을 수 있어요")
                        SoloMoveResult.SEPARATE -> throw ForbiddenException("이미 따로 공유 중인 보드예요")
                        SoloMoveResult.MISSING -> throw NotFoundException("보드를 찾을 수 없어요")
                    }
                }
                // 따로 공유 중인 캔버스는 다른 공유 폴더에 넣지 못한다.
                server.repo.boardHasOwnMembers(boardId) -> throw ForbiddenException("이미 따로 공유 중인 보드예요")
                oldFolder != folderId -> {
                    // 다른 폴더로 옮긴다 — 요청자가 출발·도착 양쪽 폴더 줄의 멤버여야 한다.
                    if (server.repo.folderRoleOf(oldFolder, userId) == null) {
                        throw ForbiddenException("이 폴더의 멤버가 아니에요")
                    }
                    val oldRoot = server.repo.shareRootOfFolder(oldFolder)
                    server.repo.moveBoardToFolder(boardId, folderId)
                    if (name != existing.name) server.repo.renameBoard(boardId, name)
                    closeLeavers(server, oldRoot, server.repo.shareRootOfFolder(folderId), listOf(boardId))
                }
                else -> if (name != existing.name) server.repo.renameBoard(boardId, name)
            }
            val view = server.repo.boardForUser(boardId, userId) ?: throw NotFoundException("보드를 찾을 수 없어요")
            call.respond(HttpStatusCode.OK, view.toDto())
            return@post
        }

        if (existing != null && existing.ownerId != userId) throw ForbiddenException("이미 다른 사람이 공유한 보드예요")
        // 공유 폴더 안 캔버스를 따로 공유하지 않는다. 폴더 밖으로 빼면 공유가 닫힌다.
        if (existing?.folderId != null) throw ForbiddenException("이미 다른 곳에 공유된 보드예요")
        if (existing == null) requireHomeSlot(server, boardId, userId)
        // Idempotent insert; a concurrent share keeps the first row.
        server.repo.shareBoard(boardId, userId, name)
        val board = server.repo.board(boardId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        if (board.ownerId != userId) throw ForbiddenException("이미 다른 사람이 공유한 보드예요")
        if (board.name != name) server.repo.renameBoard(boardId, name)
        val view = server.repo.boardForUser(boardId, userId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        call.respond(HttpStatusCode.OK, view.toDto())
    }

    // Owner revokes a separate share (AC-13); a canvas in a shared folder is removed by any folder-chain member.
    // Server rows are deleted; n9 clears the clients.
    delete("/boards/{id}/share") {
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        val board = server.repo.board(boardId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        if (board.folderId != null && !server.repo.boardHasOwnMembers(boardId)) {
            if (server.repo.folderRoleOf(board.folderId, userId) == null) {
                throw ForbiddenException("이 폴더의 멤버가 아니에요")
            }
        } else if (board.ownerId != userId) {
            throw ForbiddenException("소유자만 공유를 해제할 수 있어요")
        }
        deleteSharedBoard(server, boardId)
        call.respond(HttpStatusCode.NoContent)
    }

    // Members upload an attachment (task 1). Multipart part named "file"; the
    // server owns the fileId and the on-disk path stays {boardId}/{fileId}.
    post("/boards/{id}/files") {
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        if (server.repo.roleOf(boardId, userId) == null) throw ForbiddenException("이 보드의 멤버가 아니에요")
        val result = call.receiveBoardFile(server, boardId)
        // 응답 실패(클라이언트 끊김)로 이미 저장된 파일을 지우지 않게 try 밖에서 보낸다.
        call.respond(HttpStatusCode.Created, result)
    }

    // Members download an attachment (task 1). The stored name is a UUID; the
    // original name rides along in Content-Disposition only.
    get("/boards/{id}/files/{fileId}") {
        val boardId = parseBoardId(call.parameters["id"])
        val fileId = parseUuid(call.parameters["fileId"], "파일 id")
        val userId = call.requireUserId(server)
        if (server.repo.roleOf(boardId, userId) == null) throw ForbiddenException("이 보드의 멤버가 아니에요")
        val meta = server.repo.file(boardId, fileId) ?: throw NotFoundException("파일을 찾을 수 없어요")
        // Sanitize again at read time: rows written before the allowlist existed may
        // still carry a dangerous type.
        val type = runCatching { ContentType.parse(AttachmentTypes.sanitize(meta.contentType)) }.getOrNull()
            ?: ContentType.Application.OctetStream
        val path = server.fileStore.uploadPath(boardId, fileId)
        val stream = try {
            Files.newInputStream(path)
        } catch (e: java.io.IOException) {
            throw NotFoundException("파일을 찾을 수 없어요")
        }
        val encoded = URLEncoder.encode(meta.name, Charsets.UTF_8).replace("+", "%20")
        // Never let a browser render an attachment inline.
        call.response.headers.append(HttpHeaders.ContentDisposition, "attachment; filename*=UTF-8''$encoded")
        call.response.headers.append("X-Content-Type-Options", "nosniff")
        call.response.headers.append("Content-Security-Policy", "default-src 'none'; sandbox")
        call.respondOutputStream(type, HttpStatusCode.OK) {
            stream.use { it.copyTo(this) }
        }
    }

    // Owner (re)issues the invite link. Old links stop working (AC-6), members stay.
    post("/boards/{id}/invites") {
        // 공유 폴더 안 캔버스에서 불러도 공유 꼭대기 폴더의 링크를 준다 — 멤버 행은 거기에만 있다.
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        val root = server.repo.shareRootOfBoard(boardId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        call.respond(HttpStatusCode.OK, InviteResponse(reissueRootInvite(server, root, userId)))
    }

    // Unauthenticated card preview: names only, never the token owner's identity claims (AC-5).
    // Expired link -> 410. The token travels in the body so it never lands in request logs.
    post("/invites/preview") {
        val raw = call.receive<InvitePreviewRequest>().token
        if (raw.isBlank()) throw InvalidRequestException("초대 토큰이 필요해요")
        val preview = server.repo.previewInvite(raw) ?: throw GoneException("만료된 초대예요")
        call.respond(HttpStatusCode.OK, InvitePreviewResponse(preview.boardName, preview.ownerName, preview.kind))
    }

    // Invited user accepts and joins as editor (AC-5). Expired link -> 410.
    // The token travels in the JSON body (not the path) so it never lands in request logs.
    post("/invites/accept") {
        // 인증을 먼저 — 무인증 요청의 본문은 파싱하지 않는다.
        val userId = call.requireUserId(server)
        val raw = call.receive<AcceptInviteRequest>().token
        if (raw.isBlank()) throw InvalidRequestException("초대 토큰이 필요해요")
        val target = server.repo.activeInvite(raw) ?: throw GoneException("만료된 초대예요")
        if (target.isFolder) {
            when (server.repo.joinFolder(target.id, userId)) {
                JoinResult.FULL -> throw ConflictException("이 폴더는 자리가 다 찼어요")
                JoinResult.MISSING -> throw GoneException("폴더를 찾을 수 없어요")
                JoinResult.JOINED, JoinResult.ALREADY_MEMBER -> Unit
            }
            val folder = server.repo.folderForUser(target.id, userId) ?: throw NotFoundException("폴더를 찾을 수 없어요")
            call.respond(HttpStatusCode.OK, folder.toDto())
            return@post
        }
        val boardId = target.id
        when (server.repo.joinBoard(boardId, userId)) {
            JoinResult.FULL -> throw ConflictException("이 보드는 자리가 다 찼어요")
            JoinResult.MISSING -> throw GoneException("보드를 찾을 수 없어요")
            JoinResult.JOINED, JoinResult.ALREADY_MEMBER -> Unit
        }
        val board = server.repo.boardForUser(boardId, userId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        call.respond(HttpStatusCode.OK, board.toDto())
    }

    // Owner removes a member (AC-14). Removing the owner is impossible.
    delete("/boards/{id}/members/{userId}") {
        val boardId = parseBoardId(call.parameters["id"])
        val actor = call.requireUserId(server)
        val target = parseUuid(call.parameters["userId"], "사용자 id")
        val root = server.repo.shareRootOfBoard(boardId) ?: throw NotFoundException("보드를 찾을 수 없어요")
        removeRootMember(server, root, actor, target)
        call.respond(HttpStatusCode.NoContent)
    }

    // n9: 팝오버 멤버 목록. 멤버만 볼 수 있다 (AC-5·AC-9).
    get("/boards/{id}/members") {
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        if (server.repo.roleOf(boardId, userId) == null) throw ForbiddenException("이 보드의 멤버가 아니에요")
        val members: List<MemberDto> = membersOfRoot(server, server.repo.shareRootOfBoard(boardId)).map { it.toDto() }
        call.respond(HttpStatusCode.OK, members)
    }

    // Shared boards across the account's devices (AC-17 / D13).
    get("/me/boards") {
        val userId = call.requireUserId(server)
        val boards: List<BoardDto> = server.repo.boardsForUser(userId).map { it.toDto() }
        call.respond(HttpStatusCode.OK, boards)
    }

    // 검증된 access 토큰의 사용자 id. 토큰 문자열이 아니라 서명 검증을 거친 sub를 돌려준다.
    get("/me") {
        val userId = call.requireUserId(server)
        call.respond(HttpStatusCode.OK, MeDto(userId.toString()))
    }

    // 서버에 저장된 내 보드 수와 첨부 합계, 그 상한. 상한에 닿으면 웹이 새 보드 만들기를 막는다.
    get("/me/usage") {
        val userId = call.requireUserId(server)
        val usage = server.repo.usageOf(userId)
        call.respond(
            HttpStatusCode.OK,
            UsageDto(usage.boards, server.repo.boardLimit, usage.fileBytes, server.repo.fileBytesLimit),
        )
    }

    // Short-lived board token for Hocuspocus (AC-11). Members only.
    post("/boards/{id}/token") {
        val boardId = parseBoardId(call.parameters["id"])
        val userId = call.requireUserId(server)
        server.repo.roleOf(boardId, userId) ?: throw ForbiddenException("이 보드의 멤버가 아니에요")
        call.respond(
            HttpStatusCode.OK,
            BoardTokenResponse(
                boardToken = server.tokens.boardToken(userId, boardId),
                expiresInSeconds = server.config.boardTokenTtlSeconds,
            ),
        )
    }
}
