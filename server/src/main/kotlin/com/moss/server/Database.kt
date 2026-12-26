package com.moss.server

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import javax.sql.DataSource
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.nio.file.Files
import java.nio.file.Paths
import java.sql.Connection
import java.util.UUID

object Users : Table("users") {
    val id = uuid("id")
    val googleSub = text("google_sub").nullable()
    val email = text("email").nullable()
    val passwordHash = text("password_hash").nullable()
    val emailVerifiedAt = long("email_verified_at").nullable()
    val name = text("name")
    val avatar = text("avatar").nullable()
    val createdAt = long("created_at")
    val termsVersion = text("terms_version").nullable()
    val termsAcceptedAt = long("terms_accepted_at").nullable()
    override val primaryKey = PrimaryKey(id)
}

/**
 * 비밀번호 재설정 토큰. 원문은 저장하지 않고 SHA-256 해시만 둔다.
 * 한 행은 한 번만 쓰인다. 같은 메일의 새 요청은 아직 안 쓴 행을 무효로 만든다.
 */
object PasswordResets : Table("password_resets") {
    val tokenHash = text("token_hash")
    val userId = uuid("user_id")
    val expiresAt = long("expires_at")
    val usedAt = long("used_at").nullable()
    val createdAt = long("created_at")
    override val primaryKey = PrimaryKey(tokenHash)
}

/** 로그아웃으로 폐기한 리프레시 토큰. 원문은 저장하지 않고 jti 해시만 둔다. */
object RevokedRefreshTokens : Table("revoked_refresh_tokens") {
    val jtiHash = text("jti_hash")
    val userId = uuid("user_id")
    val expiresAt = long("expires_at")
    val revokedAt = long("revoked_at")
    override val primaryKey = PrimaryKey(jtiHash)
}

/** 신규가입 직렬화용 잠금 행(id=1). */
/**
 * 비밀번호를 바꾼 시각. 이 시각 이전에 발급한 리프레시 토큰은 갱신하지 않는다.
 * 행이 없으면 재설정으로 끊은 적이 없다.
 */
object RefreshInvalidations : Table("refresh_invalidations") {
    val userId = uuid("user_id")
    val invalidBefore = long("invalid_before")
    override val primaryKey = PrimaryKey(userId)
}

/** 운영자가 정지한 계정 (V14). 줄이 있으면 정지 상태다. */
object UserSuspensions : Table("user_suspensions") {
    val userId = uuid("user_id")
    val suspendedAt = long("suspended_at")
    override val primaryKey = PrimaryKey(userId)
}

object SignupPolicyLock : Table("signup_policy") {
    val id = short("id")
    override val primaryKey = PrimaryKey(id)
}

object Boards : Table("boards") {
    val id = text("id")
    val ownerId = uuid("owner_id")
    val name = text("name")
    val createdAt = long("created_at")
    /** 공유 폴더 안 캔버스면 그 폴더 id. 멤버 행이 없으면 권한은 폴더 줄에서 물려받는다 (V13). */
    val folderId = text("folder_id").nullable()
    override val primaryKey = PrimaryKey(id)
}

/** 공유 폴더 (V13). 폴더는 담기만 하는 그릇이다. 안에는 폴더와 캔버스(보드)만 든다. */
object Folders : Table("folders") {
    val id = text("id")
    val ownerId = uuid("owner_id")
    val name = text("name")
    val parentId = text("parent_id").nullable()
    val createdAt = long("created_at")
    override val primaryKey = PrimaryKey(id)
}

object FolderMembers : Table("folder_members") {
    val folderId = text("folder_id")
    val userId = uuid("user_id")
    val role = text("role")
    val createdAt = long("created_at")
    override val primaryKey = PrimaryKey(folderId, userId)
}

object FolderInvites : Table("folder_invites") {
    val token = text("token")
    val folderId = text("folder_id")
    val createdAt = long("created_at")
    val revokedAt = long("revoked_at").nullable()
    override val primaryKey = PrimaryKey(token)
}

object Members : Table("members") {
    val boardId = text("board_id")
    val userId = uuid("user_id")
    val role = text("role")
    val createdAt = long("created_at")
    override val primaryKey = PrimaryKey(boardId, userId)
}

object Invites : Table("invites") {
    val token = text("token")
    val boardId = text("board_id")
    val createdAt = long("created_at")
    val revokedAt = long("revoked_at").nullable()
    override val primaryKey = PrimaryKey(token)
}

object Files : Table("files") {
    val id = uuid("id")
    val boardId = text("board_id")
    val name = text("name")
    val size = long("size")
    val contentType = text("content_type").nullable()
    val createdAt = long("created_at")
    override val primaryKey = PrimaryKey(id)
}

/** Result of bringing the datasource up: either an external DB or an embedded Postgres. */
class DatabaseHandle(
    val dataSource: DataSource,
    private val embedded: EmbeddedPostgres?,
) : AutoCloseable {
    override fun close() {
        (dataSource as? HikariDataSource)?.close()
        embedded?.close()
    }
}

object DatabaseFactory {
    private val DEFAULT_LOCATIONS = arrayOf("classpath:db/migration")

    fun connect(config: AppConfig): DatabaseHandle {
        val handle = if (config.databaseUrl == null) startEmbedded() else connectExternal(config)
        Database.connect(handle.dataSource)
        migrate(handle.dataSource)
        return handle
    }

    fun migrate(dataSource: DataSource, locations: Array<String> = DEFAULT_LOCATIONS) {
        val limited = allPendingOnline(dataSource, locations)
        val config = Flyway.configure().dataSource(
            if (limited) LimitedDataSource(dataSource) else dataSource,
        ).locations(*locations)
        if (limited) config.group(true)
        config.load().migrate()
    }

    private fun allPendingOnline(dataSource: DataSource, locations: Array<String>): Boolean {
        val info = Flyway.configure().dataSource(dataSource).locations(*locations).load().info()
        val pending = info.pending()
        if (pending.isEmpty()) return false
        var allOnline = true
        for (migration in pending) {
            val version = migration.version
            if (version == null || version.major.toInt() < 15) {
                allOnline = false
                continue
            }
            val script = readScript(locations, migration.script)
                ?: throw IllegalStateException("migration ${migration.script} is missing")
            val first = script.removePrefix("\uFEFF").lineSequence().firstOrNull()?.trim()
            when (first) {
                "-- moss:online" -> Unit
                "-- moss:offline" -> allOnline = false
                else -> throw IllegalStateException("migration ${migration.script} has no moss marker on line 1")
            }
        }
        return allOnline
    }

    private fun readScript(locations: Array<String>, script: String): String? {
        for (location in locations) {
            if (location.startsWith("classpath:")) {
                val path = location.removePrefix("classpath:").trimStart('/') + "/" + script
                val stream = DatabaseFactory::class.java.classLoader.getResourceAsStream(path) ?: continue
                return stream.use { it.readBytes().toString(Charsets.UTF_8) }
            }
            if (location.startsWith("filesystem:")) {
                val file = Paths.get(location.removePrefix("filesystem:")).resolve(script)
                if (Files.isRegularFile(file)) return Files.readString(file)
            }
        }
        return null
    }

    private class LimitedDataSource(private val delegate: DataSource) : DataSource by delegate {
        override fun getConnection(): Connection = limit(delegate.connection)

        override fun getConnection(username: String?, password: String?): Connection =
            limit(delegate.getConnection(username, password))

        private fun limit(connection: Connection): Connection {
            connection.createStatement().use { statement ->
                statement.execute("SET lock_timeout = '2s'")
                statement.execute("SET statement_timeout = '60s'")
            }
            return Proxy.newProxyInstance(
                Connection::class.java.classLoader,
                arrayOf(Connection::class.java),
            ) { _, method, arguments ->
                if (method.name == "close" && (arguments == null || arguments.isEmpty())) {
                    try {
                        reset(connection)
                    } finally {
                        connection.close()
                    }
                    null
                } else {
                    try {
                        method.invoke(connection, *(arguments ?: emptyArray()))
                    } catch (error: InvocationTargetException) {
                        throw error.targetException
                    }
                }
            } as Connection
        }

        private fun reset(connection: Connection) {
            if (connection.isClosed) return
            if (!connection.autoCommit) runCatching { connection.rollback() }
            connection.createStatement().use { statement ->
                statement.execute("RESET lock_timeout")
                statement.execute("RESET statement_timeout")
            }
        }
    }

    private fun startEmbedded(): DatabaseHandle {
        val pg = EmbeddedPostgres.builder().start()
        return DatabaseHandle(pg.postgresDatabase, pg)
    }

    private fun connectExternal(config: AppConfig): DatabaseHandle {
        val hikari = HikariDataSource(
            HikariConfig().apply {
                jdbcUrl = config.databaseUrl
                username = config.databaseUser
                password = config.databasePassword
                maximumPoolSize = 10
            },
        )
        return DatabaseHandle(hikari, null)
    }
}

suspend fun <T> dbQuery(block: () -> T): T = withContext(Dispatchers.IO) { transaction { block() } }

/** 정지된 계정인가. 다른 조회와 같은 트랜잭션 안에서 부른다. */
fun isSuspendedInTx(userId: UUID): Boolean =
    !UserSuspensions.selectAll().where { UserSuspensions.userId eq userId }.empty()

suspend fun requireNotSuspended(userId: UUID, status: HttpStatusCode = HttpStatusCode.Forbidden) {
    if (dbQuery { isSuspendedInTx(userId) }) throw SuspendedException(status)
}

fun newId(): UUID = UUID.randomUUID()
