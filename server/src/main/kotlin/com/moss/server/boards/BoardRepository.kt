package com.moss.server.boards

import com.moss.server.Boards
import com.moss.server.ConflictException
import com.moss.server.ConsentRequiredException
import com.moss.server.GoneException
import com.moss.server.PasswordResets
import com.moss.server.RefreshInvalidations
import com.moss.server.RevokedRefreshTokens
import com.moss.server.UnauthorizedException
import com.moss.server.SignupClosedException
import com.moss.server.SignupPolicyLock
import com.moss.server.Files
import com.moss.server.FolderInvites
import com.moss.server.FolderMembers
import com.moss.server.Folders
import com.moss.server.GoogleUser
import com.moss.server.Invites
import com.moss.server.Members
import com.moss.server.QuotaExceededException
import com.moss.server.Users
import com.moss.server.dbQuery
import com.moss.server.newId
import com.moss.server.oauth.revokeUserGrantsInTx
import org.jetbrains.exposed.sql.JoinType
import org.jetbrains.exposed.sql.SortOrder
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.SqlExpressionBuilder.inList
import org.jetbrains.exposed.sql.SqlExpressionBuilder.neq
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.SqlExpressionBuilder.lessEq
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.insertIgnore
import org.jetbrains.exposed.sql.upsert
import org.jetbrains.exposed.sql.select
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.sum
import org.jetbrains.exposed.sql.update
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID

data class UserRow(val id: UUID, val googleSub: String?, val name: String, val avatar: String?)

/** D5: 메일 로그인에 필요한 정보 — 응답에 쓸 [UserRow]와 저장된 bcrypt 해시. */
data class EmailCredential(val user: UserRow, val passwordHash: String)
data class BoardRow(val id: String, val ownerId: UUID, val name: String, val folderId: String? = null)
data class FolderRow(val id: String, val ownerId: UUID, val name: String, val parentId: String? = null)
data class FileRow(val id: UUID, val boardId: String, val name: String, val size: Long, val contentType: String?)
data class MemberBoard(
    val id: String,
    val name: String,
    val role: String,
    val ownerName: String,
    val folderId: String? = null,
)
data class MemberFolder(
    val id: String,
    val name: String,
    val role: String,
    val ownerName: String,
    val parentId: String? = null,
)
data class MemberUser(val id: UUID, val name: String, val avatar: String?, val role: String)
data class InvitePreview(val boardName: String, val ownerName: String, val kind: String = "board")

/** 멤버 행과 초대가 붙는 곳. 보드를 따로 공유했으면 보드, 아니면 멤버 행이 있는 가장 가까운 폴더다. */
data class ShareRoot(val isFolder: Boolean, val id: String, val ownerId: UUID)

/** 초대 토큰이 가리키는 보드나 폴더. */
data class InviteTarget(val isFolder: Boolean, val id: String)

enum class JoinResult { JOINED, ALREADY_MEMBER, FULL, MISSING }

/** [BoardRepository.moveSoloBoardIntoFolder] 결과. SEPARATE 는 다른 멤버·초대가 있거나 이미 폴더 안이다. */
enum class SoloMoveResult { MOVED, NOT_OWNER, SEPARATE, MISSING }

/** Outcome of [BoardRepository.saveFile]; each carries its own compensation. */
enum class SaveFileResult { ACCEPTED, QUOTA_EXCEEDED, USER_QUOTA_EXCEEDED, BOARD_MISSING }

/** 한 사용자가 소유한 보드 수와 첨부 합계(바이트). 파일함도 보드로 센다. */
data class UserUsage(val boards: Int, val fileBytes: Long)

object InviteTokens {
    private val random = SecureRandom()

    fun generate(): String = next()

    /** 테스트가 원문을 알 수 있게 바꾼다. 응답에는 원문을 넣지 않는다. */
    var next: () -> String = {
        val bytes = ByteArray(32)
        random.nextBytes(bytes)
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun hash(raw: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }
}

/** 클라이언트가 보낸 명시적 동의. 동의 시각은 서버가 기록한다. */
data class SignupConsent(val version: String)

/** 신규가입 정책. [termsVersion]이 null이면 신규가입만 닫는다. */
data class SignupPolicy(
    val accountCap: Long = com.moss.server.AppConfig.DEFAULT_ACCOUNT_CAP,
    val termsVersion: String? = null,
) {
    /** 동의 값과 버전이 정책과 맞아야 통과한다. 닫힌 상태는 동의보다 먼저 알린다. */
    fun requireConsent(consent: SignupConsent?) {
        val current = termsVersion ?: throw SignupClosedException("지금은 새 계정을 받을 수 없어요")
        if (consent == null) throw ConsentRequiredException("약관에 동의해야 가입할 수 있어요")
        if (consent.version != current) throw ConsentRequiredException("약관이 바뀌었어요. 다시 확인하고 동의해 주세요")
    }
}

class BoardRepository(
    private val maxMembersPerBoard: Int,
    private val maxBoardFileBytes: Long = DEFAULT_MAX_BOARD_FILE_BYTES,
    private val maxBoardsPerUser: Int = DEFAULT_MAX_BOARDS_PER_USER,
    private val maxUserFileBytes: Long = DEFAULT_MAX_USER_FILE_BYTES,
    val signupPolicy: SignupPolicy = SignupPolicy(),
) {

    /**
     * Google 로그인. 기존 계정은 상한과 동의 없이 그대로 로그인한다.
     * 신규 계정은 가입 잠금 안에서 다시 조회한 뒤 동의·상한을 확인하고 만든다.
     */
    suspend fun upsertUser(google: GoogleUser, consent: SignupConsent? = null): UserRow = dbQuery {
        val existing = findGoogle(google.sub)
        if (existing != null) return@dbQuery refreshGoogle(existing, google)
        lockSignup()
        // 잠금을 기다리는 동안 같은 sub의 다른 요청이 계정을 만들었을 수 있다.
        val raced = findGoogle(google.sub)
        if (raced != null) return@dbQuery refreshGoogle(raced, google)
        signupPolicy.requireConsent(consent)
        requireCapacity()
        val id = newId()
        val now = System.currentTimeMillis()
        Users.insert {
            it[Users.id] = id
            it[googleSub] = google.sub
            it[name] = google.name
            it[avatar] = google.avatar
            it[createdAt] = now
            it[termsVersion] = consent!!.version
            it[termsAcceptedAt] = now
        }
        UserRow(id, google.sub, google.name, google.avatar)
    }

    private fun findGoogle(sub: String) = Users.selectAll().where { Users.googleSub eq sub }.singleOrNull()

    private fun refreshGoogle(existing: org.jetbrains.exposed.sql.ResultRow, google: GoogleUser): UserRow {
        val id = existing[Users.id]
        val avatar = google.avatar
        Users.update({ Users.id eq id }) {
            it[name] = google.name
            if (avatar != null) it[Users.avatar] = avatar
        }
        return UserRow(id, google.sub, google.name, avatar ?: existing[Users.avatar])
    }

    /** 신규가입 경로가 모두 거치는 행 잠금. 트랜잭션이 끝나면 풀린다. */
    private fun lockSignup() {
        SignupPolicyLock.selectAll().where { SignupPolicyLock.id eq 1.toShort() }.forUpdate().single()
    }

    private fun requireCapacity() {
        if (Users.selectAll().count() >= signupPolicy.accountCap) {
            throw SignupClosedException("지금은 새 계정을 받을 수 없어요", "signup_capacity")
        }
    }

    suspend fun userById(userId: UUID): UserRow? = dbQuery {
        Users.selectAll().where { Users.id eq userId }.singleOrNull()
            ?.let { UserRow(it[Users.id], it[Users.googleSub], it[Users.name], it[Users.avatar]) }
    }

    /**
     * D4~D7: 메일 가입 계정 생성. 저장 전에 이메일은 정규화되어 있어야 한다(D2).
     * 가입 잠금 안에서 동의와 전체 계정 수 상한을 확인하고 같은 트랜잭션에서 만든다.
     * 고유 인덱스 충돌은 insertIgnore로 잡아 409로 알린다 — 동시 가입 경쟁에도 계정은 하나만 생긴다.
     */
    suspend fun createEmailUser(
        email: String,
        passwordHash: String,
        name: String,
        consent: SignupConsent?,
    ): UserRow = dbQuery {
        lockSignup()
        signupPolicy.requireConsent(consent)
        requireCapacity()
        val id = newId()
        val now = System.currentTimeMillis()
        val inserted = Users.insertIgnore {
            it[Users.id] = id
            it[Users.email] = email
            it[Users.passwordHash] = passwordHash
            it[Users.name] = name
            it[createdAt] = now
            it[termsVersion] = consent!!.version
            it[termsAcceptedAt] = now
        }.insertedCount
        if (inserted == 0) throw ConflictException("이미 가입된 메일이에요")
        UserRow(id, null, name, null)
    }

    /** 로그인용: 정규화된 이메일로 계정을 찾되 password_hash가 없는 행은 계정 없음으로 본다. */
    suspend fun findByEmail(email: String): EmailCredential? = dbQuery {
        val row = Users.selectAll().where { Users.email eq email }.singleOrNull()
            ?: return@dbQuery null
        val hash = row[Users.passwordHash] ?: return@dbQuery null
        EmailCredential(
            UserRow(row[Users.id], row[Users.googleSub], row[Users.name], row[Users.avatar]),
            hash,
        )
    }

    /**
     * 비밀번호 재설정 토큰을 만든다. 원문은 반환만 하고 해시만 저장한다.
     * 비밀번호가 없는 계정은 null이다. 같은 계정의 아직 안 쓴 토큰은 바로 무효가 된다.
     */
    suspend fun createPasswordReset(email: String, now: Long, ttlMillis: Long): String? = dbQuery {
        // 사용자 행을 잠근다. 동시에 온 요청이 서로의 새 토큰을 못 보고 둘 다 살아남지 않게 한다.
        val row = Users.selectAll().where { Users.email eq email }.forUpdate().singleOrNull()
            ?: return@dbQuery null
        if (row[Users.passwordHash] == null) return@dbQuery null
        val userId = row[Users.id]
        PasswordResets.update({ (PasswordResets.userId eq userId) and PasswordResets.usedAt.isNull() }) {
            it[usedAt] = now
        }
        val raw = InviteTokens.generate()
        PasswordResets.insert {
            it[tokenHash] = InviteTokens.hash(raw)
            it[PasswordResets.userId] = userId
            it[expiresAt] = now + ttlMillis
            it[createdAt] = now
        }
        raw
    }

    /**
     * 재설정 토큰으로 비밀번호를 바꾼다. 만료됐거나 이미 쓴 토큰은 거부한다.
     * 확인과 해시 교체와 사용 표시를 한 트랜잭션에서 끝낸다.
     */
    suspend fun consumePasswordReset(rawToken: String, newPasswordHash: String, now: Long) = dbQuery {
        val row = PasswordResets.selectAll()
            .where { PasswordResets.tokenHash eq InviteTokens.hash(rawToken) }
            .forUpdate()
            .singleOrNull() ?: throw GoneException("재설정 링크가 유효하지 않아요")
        if (row[PasswordResets.usedAt] != null || row[PasswordResets.expiresAt] <= now) {
            throw GoneException("재설정 링크가 유효하지 않아요")
        }
        val userId = row[PasswordResets.userId]
        Users.update({ Users.id eq userId }) { it[passwordHash] = newPasswordHash }
        PasswordResets.update({ PasswordResets.tokenHash eq row[PasswordResets.tokenHash] }) {
            it[usedAt] = now
        }
        RefreshInvalidations.upsert {
            it[RefreshInvalidations.userId] = userId
            it[invalidBefore] = now
        }
        revokeUserGrantsInTx(userId, now)
    }

    /** 비밀번호를 바꾼 시각 이전에 발급한 리프레시 토큰이면 갱신을 거부한다. */
    suspend fun requireRefreshIssuedAfterReset(userId: UUID, issuedAtMillis: Long) = dbQuery {
        val row = RefreshInvalidations.selectAll()
            .where { RefreshInvalidations.userId eq userId }
            .singleOrNull() ?: return@dbQuery
        if (issuedAtMillis < row[RefreshInvalidations.invalidBefore]) {
            throw UnauthorizedException("로그인이 취소됐어요")
        }
    }

    /**
     * 로그아웃한 리프레시 토큰의 jti 해시를 남긴다. 원문은 저장하지 않는다.
     * 같은 토큰을 다시 폐기해도 한 행이다. 이미 만료된 폐기 기록은 지운다.
     */
    suspend fun revokeRefresh(userId: UUID, jti: String, expiresAtMillis: Long, now: Long) = dbQuery {
        RevokedRefreshTokens.deleteWhere { RevokedRefreshTokens.expiresAt lessEq now }
        RevokedRefreshTokens.insertIgnore {
            it[jtiHash] = InviteTokens.hash(jti)
            it[RevokedRefreshTokens.userId] = userId
            it[expiresAt] = expiresAtMillis
            it[revokedAt] = now
        }
    }

    /** 폐기된 리프레시 토큰이면 갱신을 거부한다. 만료된 기록은 폐기와 같지 않다. */
    suspend fun requireRefreshActive(jti: String, now: Long) = dbQuery {
        val row = RevokedRefreshTokens.selectAll()
            .where { RevokedRefreshTokens.jtiHash eq InviteTokens.hash(jti) }
            .singleOrNull() ?: return@dbQuery
        if (row[RevokedRefreshTokens.expiresAt] <= now) return@dbQuery
        throw UnauthorizedException("로그인이 취소됐어요")
    }

    suspend fun board(boardId: String): BoardRow? = dbQuery {
        Boards.selectAll().where { Boards.id eq boardId }.singleOrNull()
            ?.let { BoardRow(it[Boards.id], it[Boards.ownerId], it[Boards.name], it[Boards.folderId]) }
    }

    suspend fun folder(folderId: String): FolderRow? = dbQuery { folderIn(folderId) }

    private fun folderIn(folderId: String): FolderRow? =
        Folders.selectAll().where { Folders.id eq folderId }.singleOrNull()
            ?.let { FolderRow(it[Folders.id], it[Folders.ownerId], it[Folders.name], it[Folders.parentId]) }

    /** 보드에 자기 멤버 행이 있으면 따로 공유 중이다. */
    suspend fun boardHasOwnMembers(boardId: String): Boolean = dbQuery {
        Members.selectAll().where { Members.boardId eq boardId }.count() > 0
    }

    suspend fun folderHasOwnMembers(folderId: String): Boolean = dbQuery { folderHasMembersIn(folderId) }

    private fun folderHasMembersIn(folderId: String): Boolean =
        FolderMembers.selectAll().where { FolderMembers.folderId eq folderId }.count() > 0

    /**
     * 멤버 행과 초대가 붙는 곳. 보드에 멤버 행이 있으면 그 보드, 아니면 폴더 줄에서 멤버 행이 있는
     * 가장 가까운 폴더다. 보드가 서버에 없으면 null.
     */
    suspend fun shareRootOfBoard(boardId: String): ShareRoot? = dbQuery {
        val board = Boards.selectAll().where { Boards.id eq boardId }.singleOrNull() ?: return@dbQuery null
        val folderId = board[Boards.folderId]
        if (folderId == null || Members.selectAll().where { Members.boardId eq boardId }.count() > 0) {
            return@dbQuery ShareRoot(false, boardId, board[Boards.ownerId])
        }
        folderShareRootIn(folderId, MAX_DEPTH - 1)
    }

    suspend fun shareRootOfFolder(folderId: String): ShareRoot? = dbQuery { folderShareRootIn(folderId, MAX_DEPTH) }

    private fun folderShareRootIn(start: String, steps: Int): ShareRoot? {
        var id: String? = start
        var top: FolderRow? = null
        repeat(steps) {
            val current = folderIn(id ?: return top?.let { ShareRoot(true, it.id, it.ownerId) }) ?: return null
            if (folderHasMembersIn(current.id)) return ShareRoot(true, current.id, current.ownerId)
            top = current
            id = current.parentId
        }
        return null
    }

    /** [folderId] 아래 모든 폴더 id(자기 제외). 깊이 상한까지만 내려간다. */
    suspend fun folderDescendants(folderId: String): List<String> = dbQuery { folderDescendantsIn(folderId) }

    private fun folderDescendantsIn(folderId: String): List<String> {
        val seen = linkedSetOf(folderId)
        var frontier = listOf(folderId)
        repeat(MAX_DEPTH) {
            if (frontier.isEmpty()) return@repeat
            frontier = Folders.selectAll().where { Folders.parentId inList frontier }
                .map { it[Folders.id] }.filter { seen.add(it) }
        }
        return seen.drop(1)
    }

    /** 폴더와 그 아래 폴더들에 든 캔버스 id. 해제가 파일과 sync 연결을 정리할 때 쓴다. */
    suspend fun boardsInFolderTree(folderId: String): List<String> = dbQuery {
        val folders = listOf(folderId) + folderDescendantsIn(folderId)
        Boards.selectAll().where { Boards.folderId inList folders }.map { it[Boards.id] }
    }

    /**
     * 공유 폴더 안 캔버스를 등록한다. 소유자는 공유 꼭대기 폴더의 소유자, 멤버 행은 만들지 않는다.
     * 권한은 [roleOf]가 폴더 줄에서 찾는다. 이미 있으면 그대로 둔다(멱등).
     */
    suspend fun shareBoardInFolder(boardId: String, folderId: String, name: String) = dbQuery {
        val ownerId = rootOwnerIn(folderId)
        ensureRoomForNewBoard(boardId, ownerId)
        Boards.insertIgnore {
            it[id] = boardId
            it[Boards.ownerId] = ownerId
            it[Boards.name] = name
            it[Boards.folderId] = folderId
            it[createdAt] = System.currentTimeMillis()
        }
    }

    private fun rootOwnerIn(folderId: String): UUID =
        folderShareRootIn(folderId, MAX_DEPTH)?.ownerId
            ?: Folders.selectAll().where { Folders.id eq folderId }.single()[Folders.ownerId]

    /**
     * 소유자 혼자 쓰던 캔버스(멤버 행이 소유자 하나, 살아 있는 초대 없음)를 공유 폴더 안으로 넣는다.
     * 보드 행을 잠가 동시 초대 수락([joinBoard])과 엇갈리지 않게 하고, 소유자 행 삭제와 folder_id 쓰기를
     * 한 트랜잭션에 한다. 보드 소유자(owner_id)는 그대로 둔다. 조건이 안 맞으면 아무것도 바꾸지 않는다.
     */
    suspend fun moveSoloBoardIntoFolder(boardId: String, ownerId: UUID, folderId: String): SoloMoveResult = dbQuery {
        val board = Boards.selectAll().where { Boards.id eq boardId }.forUpdate().singleOrNull()
            ?: return@dbQuery SoloMoveResult.MISSING
        if (board[Boards.ownerId] != ownerId) return@dbQuery SoloMoveResult.NOT_OWNER
        if (board[Boards.folderId] != null) return@dbQuery SoloMoveResult.SEPARATE
        val others = Members.selectAll()
            .where { (Members.boardId eq boardId) and (Members.userId neq ownerId) }.count()
        val invites = Invites.selectAll()
            .where { (Invites.boardId eq boardId) and Invites.revokedAt.isNull() }.count()
        if (others > 0 || invites > 0) return@dbQuery SoloMoveResult.SEPARATE
        Members.deleteWhere { Members.boardId eq boardId }
        Boards.update({ Boards.id eq boardId }) { it[Boards.folderId] = folderId }
        SoloMoveResult.MOVED
    }

    /** 캔버스를 다른 폴더로 옮긴다. folder_id만 바꾼다. */
    suspend fun moveBoardToFolder(boardId: String, folderId: String) {
        dbQuery { Boards.update({ Boards.id eq boardId }) { it[Boards.folderId] = folderId } }
    }

    /** 폴더를 공유 꼭대기로 연다. 폴더 행과 소유자 멤버 행을 한 트랜잭션에 만든다(멱등). */
    suspend fun shareFolder(folderId: String, ownerId: UUID, name: String) = dbQuery {
        val now = System.currentTimeMillis()
        Folders.insertIgnore {
            it[id] = folderId
            it[Folders.ownerId] = ownerId
            it[Folders.name] = name
            it[createdAt] = now
        }
        val row = folderIn(folderId)!!
        if (row.ownerId == ownerId && row.parentId == null) {
            FolderMembers.insertIgnore {
                it[FolderMembers.folderId] = folderId
                it[FolderMembers.userId] = ownerId
                it[role] = "owner"
                it[createdAt] = now
            }
        }
    }

    /** 공유 폴더 안에 폴더를 등록한다. 소유자는 공유 꼭대기 소유자, 멤버 행은 없다(멱등). */
    suspend fun shareFolderIn(folderId: String, parentId: String, name: String) = dbQuery {
        val ownerId = rootOwnerIn(parentId)
        Folders.insertIgnore {
            it[id] = folderId
            it[Folders.ownerId] = ownerId
            it[Folders.name] = name
            it[Folders.parentId] = parentId
            it[createdAt] = System.currentTimeMillis()
        }
    }

    suspend fun moveFolder(folderId: String, parentId: String) {
        dbQuery { Folders.update({ Folders.id eq folderId }) { it[Folders.parentId] = parentId } }
    }

    suspend fun renameFolder(folderId: String, name: String) {
        dbQuery { Folders.update({ Folders.id eq folderId }) { it[Folders.name] = name } }
    }

    /** 폴더 행을 지운다. 아래 폴더, 안의 캔버스, 그 멤버·초대·파일 메타는 FK cascade로 같이 지워진다. */
    suspend fun deleteFolder(folderId: String): Boolean = dbQuery {
        Folders.deleteWhere { Folders.id eq folderId } > 0
    }

    /**
     * Creates the board row and its single owner membership in one transaction.
     * Idempotent: a concurrent share of the same board does not blow up the primary key,
     * it silently keeps the first row (callers re-read ownership afterwards).
     */
    suspend fun shareBoard(boardId: String, ownerId: UUID, name: String): BoardRow = dbQuery {
        ensureRoomForNewBoard(boardId, ownerId)
        val now = System.currentTimeMillis()
        Boards.insertIgnore {
            it[id] = boardId
            it[Boards.ownerId] = ownerId
            it[Boards.name] = name
            it[createdAt] = now
        }
        Members.insertIgnore {
            it[Members.boardId] = boardId
            it[Members.userId] = ownerId
            it[role] = "owner"
            it[createdAt] = now
        }
        BoardRow(boardId, ownerId, name)
    }

    /** 소유자의 보드 수와 첨부 합계. 상한 안내와 새 보드 만들기 사전 확인이 쓴다. */
    suspend fun usageOf(ownerId: UUID): UserUsage = dbQuery { usageIn(ownerId) }

    val boardLimit: Int get() = maxBoardsPerUser
    val fileBytesLimit: Long get() = maxUserFileBytes

    suspend fun renameBoard(boardId: String, name: String) {
        dbQuery { Boards.update({ Boards.id eq boardId }) { it[Boards.name] = name } }
    }

    /**
     * 캔버스의 역할: 그 보드의 멤버 행 → 없으면 folder_id부터 폴더 부모 줄을 올라가며 처음 만나는 멤버 행.
     * 보드까지 포함해 깊이 상한 [MAX_DEPTH] 단계까지만 본다. sync 멤버 검사(N4)도 같은 규칙을 쓴다.
     */
    suspend fun roleOf(boardId: String, userId: UUID): String? = dbQuery {
        Members.selectAll().where { (Members.boardId eq boardId) and (Members.userId eq userId) }
            .singleOrNull()?.let { return@dbQuery it[Members.role] }
        val folderId = Boards.selectAll().where { Boards.id eq boardId }.singleOrNull()?.get(Boards.folderId)
            ?: return@dbQuery null
        folderRoleIn(folderId, userId, MAX_DEPTH - 1)
    }

    /** 폴더의 역할: 자기 멤버 행 → 없으면 부모 폴더 줄. */
    suspend fun folderRoleOf(folderId: String, userId: UUID): String? = dbQuery {
        folderRoleIn(folderId, userId, MAX_DEPTH)
    }

    private fun folderRoleIn(start: String, userId: UUID, steps: Int): String? {
        var id: String? = start
        repeat(steps) {
            val current = id ?: return null
            FolderMembers.selectAll()
                .where { (FolderMembers.folderId eq current) and (FolderMembers.userId eq userId) }
                .singleOrNull()?.let { return it[FolderMembers.role] }
            id = Folders.selectAll().where { Folders.id eq current }.singleOrNull()?.get(Folders.parentId)
        }
        return null
    }

    suspend fun memberCount(boardId: String): Int = dbQuery {
        Members.selectAll().where { Members.boardId eq boardId }.count().toInt()
    }

    /** n9: 팝오버 멤버 목록 — 참여 순(createdAt asc)으로 계정 이름·아바타·역할을 준다. */
    suspend fun membersOf(boardId: String): List<MemberUser> = dbQuery {
        Members.join(Users, JoinType.INNER, Members.userId, Users.id)
            .selectAll().where { Members.boardId eq boardId }
            .orderBy(Members.createdAt to SortOrder.ASC)
            .map { MemberUser(it[Users.id], it[Users.name], it[Users.avatar], it[Members.role]) }
    }

    suspend fun membersOfFolder(folderId: String): List<MemberUser> = dbQuery {
        FolderMembers.join(Users, JoinType.INNER, FolderMembers.userId, Users.id)
            .selectAll().where { FolderMembers.folderId eq folderId }
            .orderBy(FolderMembers.createdAt to SortOrder.ASC)
            .map { MemberUser(it[Users.id], it[Users.name], it[Users.avatar], it[FolderMembers.role]) }
    }

    /**
     * 이 계정이 볼 수 있는 공유 폴더 전부. 멤버 행이 있는 폴더와 그 아래 폴더들이다.
     * 아래 폴더는 가장 가까운 멤버 행의 역할과 공유 꼭대기 소유자 이름을 물려받는다.
     */
    suspend fun foldersForUser(userId: UUID): List<MemberFolder> = dbQuery { foldersForUserIn(userId).values.toList() }

    private fun foldersForUserIn(userId: UUID): Map<String, MemberFolder> {
        val out = linkedMapOf<String, MemberFolder>()
        FolderMembers.join(Folders, JoinType.INNER, FolderMembers.folderId, Folders.id)
            .join(Users, JoinType.INNER, Folders.ownerId, Users.id)
            .selectAll().where { FolderMembers.userId eq userId }
            .forEach {
                val f = MemberFolder(it[Folders.id], it[Folders.name], it[FolderMembers.role], it[Users.name], it[Folders.parentId])
                out[f.id] = f
            }
        var frontier = out.values.toList()
        repeat(MAX_DEPTH) {
            if (frontier.isEmpty()) return@repeat
            val byId = frontier.associateBy { it.id }
            frontier = Folders.selectAll().where { Folders.parentId inList byId.keys }.mapNotNull {
                if (it[Folders.id] in out) return@mapNotNull null
                val parent = byId.getValue(it[Folders.parentId]!!)
                MemberFolder(it[Folders.id], it[Folders.name], parent.role, parent.ownerName, parent.id)
            }
            frontier.forEach { out[it.id] = it }
        }
        return out
    }

    /** 따로 공유받은 캔버스와, 볼 수 있는 공유 폴더 안 캔버스 전부. 폴더 안 캔버스는 폴더의 역할을 물려받는다. */
    suspend fun boardsForUser(userId: UUID): List<MemberBoard> = dbQuery {
        val out = linkedMapOf<String, MemberBoard>()
        Boards.join(Members, JoinType.INNER, Boards.id, Members.boardId)
            .join(Users, JoinType.INNER, Boards.ownerId, Users.id)
            .selectAll().where { Members.userId eq userId }
            .forEach {
                out[it[Boards.id]] =
                    MemberBoard(it[Boards.id], it[Boards.name], it[Members.role], it[Users.name], it[Boards.folderId])
            }
        val folders = foldersForUserIn(userId)
        if (folders.isNotEmpty()) {
            Boards.selectAll().where { Boards.folderId inList folders.keys }.forEach {
                if (it[Boards.id] in out) return@forEach
                val folder = folders.getValue(it[Boards.folderId]!!)
                out[it[Boards.id]] = MemberBoard(it[Boards.id], it[Boards.name], folder.role, folder.ownerName, folder.id)
            }
        }
        out.values.toList()
    }

    suspend fun boardForUser(boardId: String, userId: UUID): MemberBoard? {
        val role = roleOf(boardId, userId) ?: return null
        val root = shareRootOfBoard(boardId)
        return dbQuery {
            val board = Boards.selectAll().where { Boards.id eq boardId }.singleOrNull() ?: return@dbQuery null
            MemberBoard(boardId, board[Boards.name], role, userName(root?.ownerId ?: board[Boards.ownerId]), board[Boards.folderId])
        }
    }

    suspend fun folderForUser(folderId: String, userId: UUID): MemberFolder? {
        val role = folderRoleOf(folderId, userId) ?: return null
        val root = shareRootOfFolder(folderId)
        return dbQuery {
            val folder = folderIn(folderId) ?: return@dbQuery null
            MemberFolder(folderId, folder.name, role, userName(root?.ownerId ?: folder.ownerId), folder.parentId)
        }
    }

    private fun userName(id: UUID): String = Users.selectAll().where { Users.id eq id }.single()[Users.name]

    /** Revokes any active invite for the board and returns a fresh raw token. */
    suspend fun reissueInvite(boardId: String): String = dbQuery {
        // 보드 행을 잠가 [moveSoloBoardIntoFolder]와 엇갈리지 않는다. 그사이 폴더로 들어갔으면 보드 초대를 만들지 않는다.
        val board = Boards.selectAll().where { Boards.id eq boardId }.forUpdate().singleOrNull()
        if (board?.get(Boards.folderId) != null &&
            Members.selectAll().where { Members.boardId eq boardId }.empty()
        ) {
            throw ConflictException("보드가 공유 폴더로 옮겨졌어요. 다시 시도해 주세요")
        }
        val now = System.currentTimeMillis()
        Invites.update({ (Invites.boardId eq boardId) and Invites.revokedAt.isNull() }) {
            it[revokedAt] = now
        }
        val raw = InviteTokens.generate()
        Invites.insert {
            it[token] = InviteTokens.hash(raw)
            it[Invites.boardId] = boardId
            it[createdAt] = now
        }
        raw
    }

    /** 폴더 초대 링크를 새로 만든다. 옛 링크는 멈춘다. */
    suspend fun reissueFolderInvite(folderId: String): String = dbQuery {
        val now = System.currentTimeMillis()
        FolderInvites.update({ (FolderInvites.folderId eq folderId) and FolderInvites.revokedAt.isNull() }) {
            it[revokedAt] = now
        }
        val raw = InviteTokens.generate()
        FolderInvites.insert {
            it[token] = InviteTokens.hash(raw)
            it[FolderInvites.folderId] = folderId
            it[createdAt] = now
        }
        raw
    }

    /** Board (or folder) name and owner name for a non-revoked token, or null when missing/revoked. No auth. */
    suspend fun previewInvite(rawToken: String): InvitePreview? = dbQuery {
        val hash = InviteTokens.hash(rawToken)
        Invites.join(Boards, JoinType.INNER, Invites.boardId, Boards.id)
            .join(Users, JoinType.INNER, Boards.ownerId, Users.id)
            .selectAll()
            .where { (Invites.token eq hash) and Invites.revokedAt.isNull() }
            .singleOrNull()
            ?.let { return@dbQuery InvitePreview(it[Boards.name], it[Users.name]) }
        FolderInvites.join(Folders, JoinType.INNER, FolderInvites.folderId, Folders.id)
            .join(Users, JoinType.INNER, Folders.ownerId, Users.id)
            .selectAll()
            .where { (FolderInvites.token eq hash) and FolderInvites.revokedAt.isNull() }
            .singleOrNull()
            ?.let { InvitePreview(it[Folders.name], it[Users.name], "folder") }
    }

    /** The board or folder for a non-revoked token, or null when missing/revoked. */
    suspend fun activeInvite(rawToken: String): InviteTarget? = dbQuery {
        val hash = InviteTokens.hash(rawToken)
        Invites.selectAll()
            .where { (Invites.token eq hash) and Invites.revokedAt.isNull() }
            .singleOrNull()?.let { return@dbQuery InviteTarget(false, it[Invites.boardId]) }
        FolderInvites.selectAll()
            .where { (FolderInvites.token eq hash) and FolderInvites.revokedAt.isNull() }
            .singleOrNull()?.let { InviteTarget(true, it[FolderInvites.folderId]) }
    }

    /** 폴더에 편집자로 들어간다. 폴더 행을 잠가 동시 수락이 인원 상한을 같이 넘지 못한다. */
    suspend fun joinFolder(folderId: String, userId: UUID): JoinResult = dbQuery {
        Folders.selectAll().where { Folders.id eq folderId }.forUpdate().singleOrNull()
            ?: return@dbQuery JoinResult.MISSING
        val existing = FolderMembers.selectAll()
            .where { (FolderMembers.folderId eq folderId) and (FolderMembers.userId eq userId) }
            .singleOrNull()
        if (existing != null) return@dbQuery JoinResult.ALREADY_MEMBER
        val count = FolderMembers.selectAll().where { FolderMembers.folderId eq folderId }.count()
        if (count >= maxMembersPerBoard.toLong()) return@dbQuery JoinResult.FULL
        FolderMembers.insert {
            it[FolderMembers.folderId] = folderId
            it[FolderMembers.userId] = userId
            it[role] = "editor"
            it[createdAt] = System.currentTimeMillis()
        }
        JoinResult.JOINED
    }

    suspend fun removeFolderMember(folderId: String, userId: UUID): Boolean = dbQuery {
        FolderMembers.deleteWhere { (FolderMembers.folderId eq folderId) and (FolderMembers.userId eq userId) } > 0
    }

    suspend fun inviteCount(boardId: String): Int = dbQuery {
        Invites.selectAll().where { (Invites.boardId eq boardId) and Invites.revokedAt.isNull() }.count().toInt()
    }

    /**
     * Joins [userId] to [boardId] as an editor, respecting the member limit.
     * The board row is locked so concurrent accepts cannot both pass the limit check.
     */
    suspend fun joinBoard(boardId: String, userId: UUID): JoinResult = dbQuery {
        Boards.selectAll().where { Boards.id eq boardId }.forUpdate().singleOrNull()
            ?: return@dbQuery JoinResult.MISSING
        val existing = Members.selectAll()
            .where { (Members.boardId eq boardId) and (Members.userId eq userId) }
            .singleOrNull()
        if (existing != null) return@dbQuery JoinResult.ALREADY_MEMBER
        val count = Members.selectAll().where { Members.boardId eq boardId }.count()
        if (count >= maxMembersPerBoard.toLong()) return@dbQuery JoinResult.FULL
        Members.insert {
            it[Members.boardId] = boardId
            it[Members.userId] = userId
            it[role] = "editor"
            it[createdAt] = System.currentTimeMillis()
        }
        JoinResult.JOINED
    }

    suspend fun removeMember(boardId: String, userId: UUID): Boolean = dbQuery {
        Members.deleteWhere { (Members.boardId eq boardId) and (Members.userId eq userId) } > 0
    }

    /** Removes the board row; members, invites and file metadata cascade. */
    suspend fun deleteBoard(boardId: String): Boolean = dbQuery {
        Boards.deleteWhere { Boards.id eq boardId } > 0
    }

    /** Used by tests and n10 to confirm cascade behavior. */
    suspend fun fileCount(boardId: String): Int = dbQuery {
        Files.selectAll().where { Files.boardId eq boardId }.count().toInt()
    }

    suspend fun deleteFile(boardId: String, fileId: UUID) = dbQuery {
        Files.deleteWhere { (Files.boardId eq boardId) and (Files.id eq fileId) }
    }

    suspend fun file(boardId: String, fileId: UUID): FileRow? = dbQuery {
        Files.selectAll().where { (Files.boardId eq boardId) and (Files.id eq fileId) }
            .singleOrNull()
            ?.let { FileRow(it[Files.id], it[Files.boardId], it[Files.name], it[Files.size], it[Files.contentType]) }
    }

    /**
     * Inserts the file row after checking the board quota. The board row is locked
     * (like [joinBoard]) and the used bytes are aggregated in SQL, so two concurrent
     * uploads cannot both pass the limit and overshoot [maxBoardFileBytes]. Returns a
     * named [SaveFileResult] the caller can compensate for.
     */
    suspend fun saveFile(
        boardId: String,
        fileId: UUID,
        name: String,
        size: Long,
        contentType: String?,
    ): SaveFileResult = dbQuery {
        Boards.selectAll().where { Boards.id eq boardId }.forUpdate().singleOrNull()
            ?: return@dbQuery SaveFileResult.BOARD_MISSING
        val total = Files.size.sum()
        val used = Files.select(total).where { Files.boardId eq boardId }.single()[total] ?: 0L
        if (used + size > maxBoardFileBytes) return@dbQuery SaveFileResult.QUOTA_EXCEEDED
        // 사용자 합계 — 보드 소유자 계정으로 센다. 사용자 행을 잠가 다른 보드의 동시 업로드가 같이 통과하지 못하게 한다.
        val owner = Boards.selectAll().where { Boards.id eq boardId }.single()[Boards.ownerId]
        Users.selectAll().where { Users.id eq owner }.forUpdate().singleOrNull()
        if (usageIn(owner).fileBytes + size > maxUserFileBytes) return@dbQuery SaveFileResult.USER_QUOTA_EXCEEDED
        Files.insert {
            it[id] = fileId
            it[Files.boardId] = boardId
            it[Files.name] = name
            it[Files.size] = size
            it[Files.contentType] = contentType
            it[createdAt] = System.currentTimeMillis()
        }
        SaveFileResult.ACCEPTED
    }

    private fun usageIn(ownerId: UUID): UserUsage {
        val boards = Boards.selectAll().where { Boards.ownerId eq ownerId }.count().toInt()
        val total = Files.size.sum()
        val bytes = Files.join(Boards, JoinType.INNER, Files.boardId, Boards.id)
            .select(total).where { Boards.ownerId eq ownerId }.single()[total] ?: 0L
        return UserUsage(boards, bytes)
    }

    /**
     * 새 보드 행을 만들기 전에 사용자 상한을 확인한다. 이미 있는 보드의 재등록(멱등)은 통과한다.
     * 사용자 행을 잠가 같은 사용자의 동시 등록이 상한을 같이 넘지 못하게 한다.
     */
    private fun ensureRoomForNewBoard(boardId: String, ownerId: UUID) {
        Users.selectAll().where { Users.id eq ownerId }.forUpdate().singleOrNull() ?: return
        if (Boards.selectAll().where { Boards.id eq boardId }.count() > 0) return
        val usage = usageIn(ownerId)
        if (usage.boards >= maxBoardsPerUser) {
            throw QuotaExceededException("보드는 ${maxBoardsPerUser}개까지 저장할 수 있어요")
        }
        if (usage.fileBytes >= maxUserFileBytes) {
            throw QuotaExceededException("저장 용량(${formatBytes(maxUserFileBytes)})을 다 썼어요")
        }
    }

    companion object {
        /** 폴더 줄 깊이 상한. 사이클이 생겨도 무한 루프가 되지 않는다. */
        const val MAX_DEPTH = 32

        /** D12: 500 MB per board. */
        const val DEFAULT_MAX_BOARD_FILE_BYTES: Long = 500L * 1024 * 1024

        /** D2: 사용자당 보드 100개(파일함 포함). */
        const val DEFAULT_MAX_BOARDS_PER_USER: Int = 100

        /** D2: 사용자당 첨부 합계 1 GB. */
        const val DEFAULT_MAX_USER_FILE_BYTES: Long = 1024L * 1024 * 1024

        fun formatBytes(bytes: Long): String {
            val gb = 1024L * 1024 * 1024
            val mb = 1024L * 1024
            return if (bytes >= gb && bytes % gb == 0L) "${bytes / gb}GB" else "${bytes / mb}MB"
        }
    }
}

