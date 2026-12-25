package com.moss.server.admin

import com.moss.server.Boards
import com.moss.server.ConflictException
import com.moss.server.Files
import com.moss.server.FolderMembers
import com.moss.server.Folders
import com.moss.server.InvalidRequestException
import com.moss.server.Invites
import com.moss.server.Members
import com.moss.server.MossServer
import com.moss.server.NotFoundException
import com.moss.server.PasswordResets
import com.moss.server.RefreshInvalidations
import com.moss.server.RevokedRefreshTokens
import com.moss.server.UserSuspensions
import com.moss.server.Users
import com.moss.server.dbQuery
import com.moss.server.isSuspendedInTx
import com.moss.server.oauth.OAuthCodes
import com.moss.server.oauth.OAuthGrants
import com.moss.server.parseUuid
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.jetbrains.exposed.sql.JoinType
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.SqlExpressionBuilder.inList
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.insertIgnore
import org.jetbrains.exposed.sql.select
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.sum
import org.jetbrains.exposed.sql.update
import org.jetbrains.exposed.sql.upsert
import org.slf4j.LoggerFactory
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** 끊을 연결 하나. 보드는 남고 그 사람만 끊는다. */
@Serializable
private data class Kick(val board: String, val user: String)

/** 탈퇴 처리가 도중에 멈춘 이유. 문구만 저장하고 원래 예외는 로그로 보낸다. */
private class StepFailed(val reason: String, cause: Throwable? = null) : RuntimeException(reason, cause)

/**
 * 탈퇴 처리. 처음 트랜잭션에서 정지하고, 공유물을 정한 대로 나누고, 지울 보드 목록을 적어 둔다.
 * 그 뒤 파일, 보드, 본문, 계정 순서로 지우고 세 곳에 남은 것이 없는지 센다. 모든 단계는 다시 실행해도 된다.
 */
class AccountDeletion(private val server: MossServer, private val admin: AdminRepository) {

    private val running = ConcurrentHashMap.newKeySet<UUID>()

    suspend fun preview(id: UUID): DeletionPreviewDto = dbQuery {
        val user = Users.selectAll().where { Users.id eq id }.singleOrNull() ?: throw NotFoundException("회원을 찾을 수 없어요")
        requireNoJob(id)
        planIn(id).toDto(user[Users.name])
    }

    suspend fun find(id: UUID): DeletionDto = dbQuery { jobOf(id)?.let(::deletionOf) ?: throw NotFoundException("탈퇴 처리 기록이 없어요") }

    suspend fun start(id: UUID, actor: String, request: DeletionRequestDto): DeletionDto {
        dbQuery {
            val user = lockUser(id)
            requireNoJob(id)
            if (request.confirm.trim() != phraseFor(user[Users.name])) throw InvalidRequestException("확인 문구가 달라요")
            lockFolderTrees(id)
            val plan = planIn(id)
            if (plan.fingerprint() != request.fingerprint) {
                throw ConflictException("그사이 보드나 멤버가 바뀌었어요. 내용을 다시 확인해 주세요")
            }
            val decisions = checkDecisions(plan, request.decisions)
            UserSuspensions.insertIgnore {
                it[userId] = id
                it[suspendedAt] = System.currentTimeMillis()
            }
            val kicks = mutableListOf<Kick>()
            accessibleBoards(id).forEach { kicks += Kick(it, id.toString()) }
            for ((unit, to) in decisions) if (to != null) transfer(id, unit, to)
            val doomed = clearOwned(id, kicks)
            AccountDeletions.insert {
                it[userId] = id
                it[state] = RUNNING
                it[boardIds] = Json.encodeToString(doomed)
                it[AccountDeletions.kicks] = Json.encodeToString(kicks.filter { k -> k.board !in doomed })
                it[startedAt] = System.currentTimeMillis()
            }
            logAction(actor, "delete_start", id)
        }
        return run(id, actor)
    }

    /** 실패했거나 서버가 꺼져 멈춘 처리를 이어서 끝낸다. */
    suspend fun retry(id: UUID, actor: String): DeletionDto {
        dbQuery {
            val job = jobOf(id) ?: throw NotFoundException("탈퇴 처리 기록이 없어요")
            if (job[AccountDeletions.state] == AdminRepository.DONE) throw ConflictException("이미 끝난 탈퇴 처리예요")
            logAction(actor, "delete_retry", id)
        }
        return run(id, actor)
    }

    private suspend fun run(id: UUID, actor: String): DeletionDto {
        if (!running.add(id)) throw ConflictException("지금 탈퇴 처리를 하고 있어요")
        // 브라우저가 끊겨도 하던 단계는 끝낸다.
        return withContext(NonCancellable) {
            try {
                erase(id)
                finish(id, actor, null)
            } catch (e: Exception) {
                log.error("account deletion stopped for {}", id, e)
                finish(id, actor, (e as? StepFailed)?.reason ?: "예상하지 못한 오류로 멈췄어요")
            } finally {
                running.remove(id)
            }
        }
    }

    private suspend fun finish(id: UUID, actor: String, reason: String?): DeletionDto = dbQuery {
        AccountDeletions.update({ AccountDeletions.userId eq id }) {
            it[state] = if (reason == null) AdminRepository.DONE else FAILED
            it[failure] = reason
            it[finishedAt] = System.currentTimeMillis()
            if (reason == null) {
                it[boardIds] = "[]"
                it[kicks] = "[]"
            }
        }
        logAction(actor, if (reason == null) "delete_done" else "delete_failed", id)
        deletionOf(jobOf(id)!!)
    }

    private suspend fun erase(id: UUID) {
        // 처음 트랜잭션과 엇갈려 늦게 저장된 보드까지 모은다.
        val (doomed, kicks) = dbQuery {
            val job = jobOf(id)!!
            val kicks = Json.decodeFromString<List<Kick>>(job[AccountDeletions.kicks]).toMutableList()
            val boards = Json.decodeFromString<List<String>>(job[AccountDeletions.boardIds])
            val late = if (Users.selectAll().where { Users.id eq id }.forUpdate().empty()) emptyList() else {
                lockFolderTrees(id)
                clearOwned(id, kicks)
            }
            val all = (boards + late).distinct()
            AccountDeletions.update({ AccountDeletions.userId eq id }) {
                it[state] = RUNNING
                it[failure] = null
                it[boardIds] = Json.encodeToString(all)
                it[AccountDeletions.kicks] = Json.encodeToString(kicks.toList())
            }
            all to kicks.toList()
        }

        for (board in doomed) {
            removeFiles(board)
            server.repo.deleteBoard(board)
            // 줄이 있을 때 받아들인 업로드가 파일을 늦게 옮겼을 수 있다. 줄이 없어진 뒤 한 번 더 지운다.
            removeFiles(board)
            step("동기화 서버가 보드 본문을 지우지 못했어요") { server.syncClose.closeStrict(board) }
        }
        for (kick in kicks) {
            step("열려 있는 연결을 끊지 못했어요") { server.syncClose.closeStrict(kick.board, UUID.fromString(kick.user)) }
        }

        dbQuery {
            // 자식 줄 중 cascade가 없는 것을 먼저 지운다. 나머지는 users 줄과 함께 지워진다.
            Users.selectAll().where { Users.id eq id }.forUpdate().singleOrNull() ?: return@dbQuery
            if (!Boards.selectAll().where { Boards.ownerId eq id }.empty() || !Folders.selectAll().where { Folders.ownerId eq id }.empty()) {
                throw StepFailed("처리하는 동안 새 보드가 저장됐어요. 다시 실행해 주세요")
            }
            PasswordResets.deleteWhere { userId eq id }
            RevokedRefreshTokens.deleteWhere { userId eq id }
            RefreshInvalidations.deleteWhere { userId eq id }
            Users.deleteWhere { Users.id eq id }
        }
        verify(id, doomed)
    }

    private fun removeFiles(board: String) {
        server.fileStore.deleteBoard(board)
        if (server.fileStore.hasBoard(board)) throw StepFailed("첨부 파일을 지우지 못했어요")
    }

    private suspend fun <T> step(reason: String, block: suspend () -> T): T =
        try {
            block()
        } catch (e: Exception) {
            throw StepFailed(reason, e)
        }

    /** DB 줄, 보드 본문, 첨부 파일이 정말 남지 않았는지 센다. */
    private suspend fun verify(id: UUID, doomed: List<String>) {
        val (rows, documents) = dbQuery {
            val rows = Users.selectAll().where { Users.id eq id }.count() +
                Boards.selectAll().where { Boards.ownerId eq id }.count() +
                Boards.selectAll().where { Boards.id inList doomed }.count() +
                Folders.selectAll().where { Folders.ownerId eq id }.count() +
                Members.selectAll().where { Members.userId eq id }.count() +
                FolderMembers.selectAll().where { FolderMembers.userId eq id }.count() +
                Files.selectAll().where { Files.boardId inList doomed }.count() +
                PasswordResets.selectAll().where { PasswordResets.userId eq id }.count() +
                RevokedRefreshTokens.selectAll().where { RevokedRefreshTokens.userId eq id }.count() +
                RefreshInvalidations.selectAll().where { RefreshInvalidations.userId eq id }.count() +
                OAuthGrants.selectAll().where { OAuthGrants.userId eq id }.count() +
                OAuthCodes.selectAll().where { OAuthCodes.userId eq id }.count()
            rows to Documents.select(Documents.name).where { Documents.name inList doomed }.count()
        }
        if (rows > 0) throw StepFailed("계정 정보가 아직 남아 있어요")
        if (documents > 0) throw StepFailed("보드 본문이 아직 남아 있어요")
        if (doomed.any(server.fileStore::hasBoard)) throw StepFailed("첨부 파일이 아직 남아 있어요")
    }

    // ---- 무엇을 지우고 누가 함께 쓰는지 (모두 트랜잭션 안에서 부른다) ----

    private class SharedUnit(
        val kind: String,
        val id: String,
        val name: String,
        /** 이 묶음에 든 탈퇴 회원 소유 보드. */
        val boards: List<String>,
        val foreignBoards: List<String>,
        /** 탈퇴 회원 말고 볼 수 있는 사람. */
        val people: Set<UUID>,
        val candidates: List<CandidateDto>,
        val files: Long,
        val fileBytes: Long,
    )

    private inner class Plan(val id: UUID, val units: List<SharedUnit>, val boards: List<String>, val joinedBoards: List<String>) {
        fun fingerprint(): String {
            val text = buildString {
                append(boards.sorted()).append('|').append(filesOf(boards))
                units.sortedBy { it.id }.forEach {
                    append('|').append(it.kind).append(it.id).append(it.boards.sorted()).append(it.foreignBoards.sorted())
                        .append(it.people.map(UUID::toString).sorted())
                }
            }
            return MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
        }

        fun toDto(name: String): DeletionPreviewDto {
            val (files, bytes) = filesOf(boards)
            return DeletionPreviewDto(
                boards.size, files, bytes, units.flatMap { it.people }.toSet().size, joinedBoards.size,
                units.map {
                    SharedUnitDto(it.kind, it.id, it.name, it.boards.size, it.files, it.foreignBoards.size, it.people.size, it.candidates)
                },
                phraseFor(name), fingerprint(),
            )
        }
    }

    private fun filesOf(boards: List<String>): Pair<Long, Long> {
        val sum = Files.size.sum()
        return Files.selectAll().where { Files.boardId inList boards }.count() to
            (Files.select(sum).where { Files.boardId inList boards }.single()[sum] ?: 0L)
    }

    private fun planIn(id: UUID): Plan {
        val owned = Boards.selectAll().where { Boards.ownerId eq id }.toList()
        val units = mutableListOf<SharedUnit>()
        val covered = mutableSetOf<String>()

        for (root in ownRoots(id)) {
            val tree = treeOf(root)
            val people = FolderMembers.selectAll().where { FolderMembers.folderId inList tree }
                .map { it[FolderMembers.userId] }.filter { it != id }.toSet()
            if (people.isEmpty()) continue
            val inside = Boards.selectAll().where { Boards.folderId inList tree }.toList()
            // 따로도 공유한 보드는 보는 사람이 달라 폴더와 묶지 않고 하나씩 정한다.
            val mine = inside.filter { it[Boards.ownerId] == id && ownPeople(it[Boards.id], id).isEmpty() }.map { it[Boards.id] }
            covered += mine
            val direct = FolderMembers.selectAll().where { FolderMembers.folderId eq root }
                .map { it[FolderMembers.userId] }.filter { it != id }
            units += unit("folder", root, folderName(root), mine, inside.filter { it[Boards.ownerId] != id }.map { it[Boards.id] }, people, direct)
        }
        for (board in owned) {
            val boardId = board[Boards.id]
            if (boardId in covered) continue
            val people = ownPeople(boardId, id) + folderPeople(board[Boards.folderId], id)
            if (people.isNotEmpty()) units += unit("board", boardId, board[Boards.name], listOf(boardId), emptyList(), people, people.toList())
        }
        val ownedIds = owned.map { it[Boards.id] }
        return Plan(id, units, ownedIds, accessibleBoards(id) - ownedIds.toSet())
    }

    private fun unit(kind: String, id: String, name: String, boards: List<String>, foreign: List<String>, people: Set<UUID>, direct: List<UUID>): SharedUnit {
        val (files, bytes) = filesOf(boards)
        val candidates = Users.selectAll().where { Users.id inList direct }.map {
            CandidateDto(it[Users.id].toString(), it[Users.name], blockedReason(it[Users.id], boards.size, bytes))
        }.sortedBy { it.id }
        return SharedUnit(kind, id, name, boards, foreign, people, candidates, files, bytes)
    }

    /** 넘겨받을 수 없는 이유. 받을 수 있으면 null. */
    private fun blockedReason(user: UUID, boards: Int, bytes: Long): String? {
        if (isSuspendedInTx(user)) return "정지된 회원"
        val sum = Files.size.sum()
        val used = Files.join(Boards, JoinType.INNER, Files.boardId, Boards.id).select(sum)
            .where { Boards.ownerId eq user }.single()[sum] ?: 0L
        val count = Boards.selectAll().where { Boards.ownerId eq user }.count()
        if (count + boards > server.repo.boardLimit) return "보드 수 상한을 넘음"
        if (used + bytes > server.repo.fileBytesLimit) return "저장 용량을 넘음"
        return null
    }

    private fun checkDecisions(plan: Plan, decisions: List<DecisionDto>): List<Pair<SharedUnit, UUID?>> {
        val byKey = decisions.associateBy { it.kind to it.id }
        if (byKey.size != decisions.size || byKey.size != plan.units.size) throw InvalidRequestException("공유 보드마다 어떻게 할지 정해 주세요")
        val received = mutableMapOf<UUID, Pair<Int, Long>>()
        return plan.units.map { unit ->
            val decision = byKey[unit.kind to unit.id] ?: throw InvalidRequestException("공유 보드마다 어떻게 할지 정해 주세요")
            when (decision.action) {
                "delete" -> unit to null
                "transfer" -> {
                    val to = parseUuid(decision.to, "넘겨받을 회원")
                    if (unit.candidates.none { it.id == to.toString() }) throw InvalidRequestException("그 회원에게는 넘길 수 없어요")
                    val sum = received.getOrDefault(to, 0 to 0L).let { it.first + unit.boards.size to it.second + unit.fileBytes }
                    received[to] = sum
                    blockedReason(to, sum.first, sum.second)?.let { throw ConflictException("넘겨받을 수 없는 회원이에요: $it") }
                    unit to to
                }
                else -> throw InvalidRequestException("지우기와 넘기기 중에서 골라 주세요")
            }
        }
    }

    private fun transfer(from: UUID, unit: SharedUnit, to: UUID) {
        unit.boards.forEach { transferBoard(from, it, to) }
        if (unit.kind == "folder") {
            treeOf(unit.id).forEach { folder ->
                val row = Folders.selectAll().where { Folders.id eq folder }.single()
                if (row[Folders.ownerId] == from) transferFolder(from, folder, to)
            }
        }
    }

    private fun transferBoard(from: UUID, board: String, to: UUID) {
        Boards.update({ Boards.id eq board }) { it[ownerId] = to }
        // 폴더의 권한을 물려받는 보드에는 멤버 줄이 없다. 있을 때만 소유자 줄을 바꾼다.
        if (Members.selectAll().where { Members.boardId eq board }.empty()) return
        Members.deleteWhere { (boardId eq board) and (userId eq from) }
        Members.upsert {
            it[boardId] = board
            it[userId] = to
            it[role] = "owner"
            it[createdAt] = System.currentTimeMillis()
        }
    }

    private fun transferFolder(from: UUID, folder: String, to: UUID) {
        Folders.update({ Folders.id eq folder }) { it[ownerId] = to }
        if (FolderMembers.selectAll().where { FolderMembers.folderId eq folder }.empty()) return
        FolderMembers.deleteWhere { (folderId eq folder) and (userId eq from) }
        FolderMembers.upsert {
            it[folderId] = folder
            it[userId] = to
            it[role] = "owner"
            it[createdAt] = System.currentTimeMillis()
        }
    }

    /**
     * 아직 탈퇴 회원 소유인 것을 정리한다. 보드는 공유를 끊어 지울 목록으로 돌려주고, 폴더는 없앤다.
     * 폴더를 지우면 안의 보드가 cascade로 지워지므로 남의 보드는 먼저 꺼내 주인에게 돌려준다.
     */
    private fun clearOwned(id: UUID, kicks: MutableList<Kick>): List<String> {
        val doomed = Boards.selectAll().where { Boards.ownerId eq id }.map { it[Boards.id] }
        Boards.update({ Boards.id inList doomed }) { it[folderId] = null }
        Members.deleteWhere { boardId inList doomed }
        Invites.deleteWhere { boardId inList doomed }

        for (root in ownRoots(id)) {
            val tree = treeOf(root)
            for (board in Boards.selectAll().where { Boards.folderId inList tree }.toList()) {
                val boardId = board[Boards.id]
                val owner = board[Boards.ownerId]
                val before = folderPeople(board[Boards.folderId], id)
                Members.upsert {
                    it[Members.boardId] = boardId
                    it[userId] = owner
                    it[role] = "owner"
                    it[createdAt] = System.currentTimeMillis()
                }
                Boards.update({ Boards.id eq boardId }) { it[folderId] = null }
                (before - ownPeople(boardId, id)).forEach { kicks += Kick(boardId, it.toString()) }
            }
            Folders.deleteWhere { Folders.id eq root }
        }
        // 남의 공유 폴더 안에 만든 폴더는 그릇일 뿐이다. 공유 폴더 주인에게 넘긴다.
        for (folder in Folders.selectAll().where { Folders.ownerId eq id }.toList()) {
            transferFolder(id, folder[Folders.id], rootOf(folder)[Folders.ownerId])
        }
        return doomed
    }

    /** 탈퇴 회원이 주인인 맨 위 폴더. */
    private fun ownRoots(id: UUID): List<String> =
        Folders.selectAll().where { (Folders.ownerId eq id) and Folders.parentId.isNull() }.map { it[Folders.id] }

    /** 폴더 줄을 잠근다. 안에 새 보드나 폴더를 넣는 요청은 이 트랜잭션이 끝날 때까지 기다린다. */
    private fun lockFolderTrees(id: UUID) {
        for (root in ownRoots(id)) {
            var frontier = listOf(root)
            val seen = mutableSetOf(root)
            while (frontier.isNotEmpty()) {
                Folders.selectAll().where { Folders.id inList frontier }.forUpdate().toList()
                frontier = Folders.selectAll().where { Folders.parentId inList frontier }.map { it[Folders.id] }.filter(seen::add)
            }
        }
    }

    private fun treeOf(root: String): List<String> {
        val seen = linkedSetOf(root)
        var frontier = listOf(root)
        while (frontier.isNotEmpty()) {
            frontier = Folders.selectAll().where { Folders.parentId inList frontier }.map { it[Folders.id] }.filter(seen::add)
        }
        return seen.toList()
    }

    private fun rootOf(folder: ResultRow): ResultRow {
        var current = folder
        val seen = mutableSetOf(folder[Folders.id])
        while (true) {
            val parent = current[Folders.parentId]?.takeIf(seen::add) ?: return current
            current = Folders.selectAll().where { Folders.id eq parent }.single()
        }
    }

    private fun folderName(id: String): String = Folders.selectAll().where { Folders.id eq id }.single()[Folders.name]

    private fun ownPeople(board: String, except: UUID): Set<UUID> =
        Members.selectAll().where { Members.boardId eq board }.map { it[Members.userId] }.filter { it != except }.toSet()

    /** 이 폴더부터 위로 올라가며 만나는 멤버. */
    private fun folderPeople(folder: String?, except: UUID): Set<UUID> {
        val line = linkedSetOf<String>()
        var id = folder
        while (id != null && line.add(id)) {
            val current = id
            id = Folders.selectAll().where { Folders.id eq current }.single()[Folders.parentId]
        }
        if (line.isEmpty()) return emptySet()
        return FolderMembers.selectAll().where { FolderMembers.folderId inList line }
            .map { it[FolderMembers.userId] }.filter { it != except }.toSet()
    }

    /** 이 회원이 열 수 있는 모든 보드. */
    private fun accessibleBoards(id: UUID): List<String> {
        val direct = Members.selectAll().where { Members.userId eq id }.map { it[Members.boardId] }
        val folders = FolderMembers.selectAll().where { FolderMembers.userId eq id }.flatMap { treeOf(it[FolderMembers.folderId]) }
        return (direct + Boards.selectAll().where { Boards.folderId inList folders }.map { it[Boards.id] }).distinct()
    }

    private fun jobOf(id: UUID): ResultRow? = AccountDeletions.selectAll().where { AccountDeletions.userId eq id }.singleOrNull()

    private fun requireNoJob(id: UUID) {
        if (jobOf(id) != null) throw ConflictException("이미 탈퇴 처리를 시작했어요")
    }

    companion object {
        private const val RUNNING = "running"
        private const val FAILED = "failed"
        private val log = LoggerFactory.getLogger(AccountDeletion::class.java)

        fun phraseFor(name: String): String = "${name.trim()} 탈퇴"
    }
}
