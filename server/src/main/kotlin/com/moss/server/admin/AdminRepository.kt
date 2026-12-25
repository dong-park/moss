package com.moss.server.admin

import com.moss.server.AppConfig
import com.moss.server.Boards
import com.moss.server.ConflictException
import com.moss.server.Files
import com.moss.server.NotFoundException
import com.moss.server.UserSuspensions
import com.moss.server.Users
import com.moss.server.dbQuery
import com.moss.server.newId
import com.moss.server.oauth.OAuthGrants
import org.jetbrains.exposed.sql.JoinType
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SortOrder
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.SqlExpressionBuilder.greaterEq
import org.jetbrains.exposed.sql.SqlExpressionBuilder.inList
import org.jetbrains.exposed.sql.SqlExpressionBuilder.like
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.count
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.insertIgnore
import org.jetbrains.exposed.sql.LikePattern
import org.jetbrains.exposed.sql.lowerCase
import org.jetbrains.exposed.sql.or
import org.jetbrains.exposed.sql.select
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.sum
import java.util.UUID

/** 어드민 읽기와 정지. 메모 본문(documents.data)은 어디에서도 읽지 않는다. */
class AdminRepository(private val config: AppConfig) {

    suspend fun overview(now: Long = System.currentTimeMillis()): OverviewDto = dbQuery {
        val bytes = Files.size.sum()
        OverviewDto(
            accounts = Users.selectAll().count(),
            accountCap = config.accountCap,
            signups7d = Users.selectAll().where { Users.createdAt greaterEq now - 7 * DAY }.count(),
            signups30d = Users.selectAll().where { Users.createdAt greaterEq now - 30 * DAY }.count(),
            suspended = UserSuspensions.selectAll().count(),
            boards = Boards.selectAll().count(),
            files = Files.selectAll().count(),
            fileBytes = Files.select(bytes).single()[bytes] ?: 0L,
            recent = membersIn(Op.TRUE, RECENT, 0),
            deletions = AccountDeletions.selectAll().where { AccountDeletions.state neqText DONE }
                .orderBy(AccountDeletions.startedAt, SortOrder.DESC).map(::deletionOf),
        )
    }

    /** 메일이나 이름의 일부로 찾는다. 빈 검색어는 전체다. */
    suspend fun members(query: String, offset: Long): MemberPageDto = dbQuery {
        val q = query.trim().lowercase()
        val match: Op<Boolean> = if (q.isEmpty()) Op.TRUE else {
            val pattern = LikePattern("%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%", '\\')
            (Users.name.lowerCase() like pattern) or (Users.email.lowerCase() like pattern)
        }
        MemberPageDto(Users.selectAll().where { match }.count(), membersIn(match, PAGE, offset))
    }

    suspend fun member(id: UUID, joinedBoards: Int): MemberDetailDto = dbQuery {
        val row = Users.selectAll().where { Users.id eq id }.singleOrNull()
        val deletion = AccountDeletions.selectAll().where { AccountDeletions.userId eq id }.singleOrNull()?.let(::deletionOf)
        if (row == null) throw NotFoundException("회원을 찾을 수 없어요")
        MemberDetailDto(
            member = membersIn(Users.id eq id, 1, 0).single(),
            files = Files.join(Boards, JoinType.INNER, Files.boardId, Boards.id).selectAll().where { Boards.ownerId eq id }.count(),
            joinedBoards = joinedBoards,
            connectedApps = OAuthGrants.selectAll().where { (OAuthGrants.userId eq id) and OAuthGrants.revokedAt.isNull() }.count(),
            termsVersion = row[Users.termsVersion],
            deletion = deletion,
            locked = config.protectedAccounts.isEmpty(),
        )
    }

    private fun membersIn(match: Op<Boolean>, limit: Int, offset: Long): List<MemberDto> {
        val rows = Users.selectAll().where { match }
            .orderBy(Users.createdAt to SortOrder.DESC, Users.id to SortOrder.ASC)
            .limit(limit).offset(offset).toList()
        val ids = rows.map { it[Users.id] }
        val boardCount = Boards.id.count()
        val boards = Boards.select(Boards.ownerId, boardCount).where { Boards.ownerId inList ids }.groupBy(Boards.ownerId)
            .associate { it[Boards.ownerId] to it[boardCount] }
        val sum = Files.size.sum()
        val bytes = Files.join(Boards, JoinType.INNER, Files.boardId, Boards.id).select(Boards.ownerId, sum)
            .where { Boards.ownerId inList ids }.groupBy(Boards.ownerId)
            .associate { it[Boards.ownerId] to (it[sum] ?: 0L) }
        val suspended = UserSuspensions.selectAll().where { UserSuspensions.userId inList ids }
            .associate { it[UserSuspensions.userId] to it[UserSuspensions.suspendedAt] }
        return rows.map {
            val id = it[Users.id]
            MemberDto(
                id.toString(), it[Users.name], it[Users.email], if (it[Users.googleSub] != null) "google" else "email",
                it[Users.createdAt], boards[id] ?: 0L, bytes[id] ?: 0L, suspended[id], id in config.protectedAccounts,
            )
        }
    }

    suspend fun actions(): List<ActionDto> = dbQuery {
        AdminActions.selectAll().orderBy(AdminActions.at, SortOrder.DESC).limit(ACTIONS)
            .map { ActionDto(it[AdminActions.at], it[AdminActions.actor], it[AdminActions.action], it[AdminActions.targetId].toString()) }
    }

    /** 이미 정지돼 있으면 상태는 그대로 두고 기록만 남긴다. 다시 부르면 연결 끊기를 다시 시도할 수 있다. */
    suspend fun suspendUser(id: UUID, actor: String) = dbQuery {
        lockUser(id)
        UserSuspensions.insertIgnore {
            it[userId] = id
            it[suspendedAt] = System.currentTimeMillis()
        }
        logAction(actor, "suspend", id)
    }

    suspend fun unsuspendUser(id: UUID, actor: String) = dbQuery {
        lockUser(id)
        if (!AccountDeletions.selectAll().where { AccountDeletions.userId eq id }.empty()) {
            throw ConflictException("탈퇴 처리를 시작한 회원은 정지를 풀 수 없어요")
        }
        if (UserSuspensions.deleteWhere { userId eq id } > 0) logAction(actor, "unsuspend", id)
    }

    /** 배포 점검 계정이거나, 보호할 계정이 설정되지 않았으면 정지와 탈퇴를 거절한다. */
    fun requireMutable(id: UUID) {
        if (config.protectedAccounts.isEmpty()) throw ConflictException("보호할 계정이 설정되지 않아 정지와 탈퇴가 잠겨 있어요")
        if (id in config.protectedAccounts) throw ConflictException("배포 점검에 쓰는 계정이라 바꿀 수 없어요")
    }

    companion object {
        const val PAGE = 50
        const val DONE = "done"
        private const val RECENT = 10
        private const val ACTIONS = 200
        private const val DAY = 24L * 60 * 60 * 1000
    }
}

internal infix fun org.jetbrains.exposed.sql.Column<String>.neqText(value: String): Op<Boolean> =
    with(org.jetbrains.exposed.sql.SqlExpressionBuilder) { this@neqText neq value }

internal fun lockUser(id: UUID): ResultRow =
    Users.selectAll().where { Users.id eq id }.forUpdate().singleOrNull() ?: throw NotFoundException("회원을 찾을 수 없어요")

internal fun logAction(actorEmail: String, what: String, target: UUID) {
    AdminActions.insert {
        it[id] = newId()
        it[at] = System.currentTimeMillis()
        it[actor] = actorEmail
        it[action] = what
        it[targetId] = target
    }
}

internal fun deletionOf(row: ResultRow) = DeletionDto(
    row[AccountDeletions.userId].toString(), row[AccountDeletions.state], row[AccountDeletions.failure],
    row[AccountDeletions.startedAt], row[AccountDeletions.finishedAt],
)
