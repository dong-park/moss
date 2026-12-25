package com.moss.server

import com.moss.server.boards.BoardRepository
import java.util.UUID

/**
 * Runtime configuration, sourced from environment variables with local-dev defaults.
 *
 * Token lifetimes follow docs/specs/FEAT-collab-auth.md §4: access 15m, refresh 30d, board 1h.
 */
data class AppConfig(
    val port: Int = 8080,
    val jwtSecret: String,
    val accessTtlSeconds: Long = 15 * 60,
    val refreshTtlSeconds: Long = 30L * 24 * 60 * 60,
    val boardTokenTtlSeconds: Long = 60 * 60,
    val googleClientId: String = "",
    // When null the app starts an embedded Postgres (local dev / no Docker).
    val databaseUrl: String? = null,
    val databaseUser: String = "postgres",
    val databasePassword: String = "postgres",
    // Optional Ktor -> Hocuspocus internal close hook (n5). Unset means "skip".
    val syncInternalUrl: String? = null,
    // Shared secret sent as `X-Moss-Internal` on the sync control hook.
    val syncInternalSecret: String? = null,
    val maxMembersPerBoard: Int = 20,
    // Board attachment storage root (n10, D12). A docker volume mounts here.
    val filesDir: String = "/data/files",
    // Per-file cap (n10, D12). Defaults live here so a PREVIOUS bug report cannot
    // silently change them; env vars override for ops.
    val maxFileBytes: Long = DEFAULT_MAX_FILE_BYTES,
    // Per-board cap; kept in step with [BoardRepository].
    val maxBoardFileBytes: Long = BoardRepository.DEFAULT_MAX_BOARD_FILE_BYTES,
    // Browser origins allowed by CORS. Exact matches only, never a wildcard.
    val allowedOrigins: List<String> = listOf(DEFAULT_ALLOWED_ORIGIN),
    // OAuth 발급자(인가 서버)의 공개 주소. 프록시 뒤에서는 반드시 바깥에서 보이는 주소로 설정한다.
    val publicBaseUrl: String = DEFAULT_PUBLIC_BASE_URL,
    // MCP 엔드포인트의 공개 주소(보호 리소스). 토큰의 audience가 된다.
    val mcpResourceUrl: String = "$DEFAULT_PUBLIC_BASE_URL/mcp",
    // D4: 범위 없이 읽기쓰기 하나. 수명은 D4가 정하지 않아 접근 1시간, 갱신 30일로 두고 설정값으로 뺐다.
    val mcpAccessTtlSeconds: Long = 60 * 60,
    val mcpRefreshTtlSeconds: Long = 30L * 24 * 60 * 60,
    // 앞단 프록시 중 X-Forwarded-For를 믿을 홉 수. 0이면 헤더를 보지 않고 접속 주소를 쓴다(OAuth 요청 수 상한의 키).
    val trustedProxyHops: Int = 0,
    // 전체 계정 수 상한. 1000은 운영자가 숫자를 정하기 전의 임시값이다. 0이면 신규가입을 닫는다.
    val accountCap: Long = DEFAULT_ACCOUNT_CAP,
    // 운영자가 승인한 약관 버전. null이면 신규가입만 닫는다. 기존 로그인과 갱신은 계속된다.
    val termsVersion: String? = null,
    // 어드민 서버만 아는 비밀값. null이면 /internal/admin 전체가 401이다.
    val adminSecret: String? = null,
    // 정지와 탈퇴를 막을 계정(배포 점검용). 비어 있으면 정지와 탈퇴 기능 전체를 잠근다.
    val protectedAccounts: Set<UUID> = emptySet(),
) {
    companion object {
        const val MIN_JWT_SECRET_BYTES = 32
        const val MIN_ADMIN_SECRET_BYTES = 32
        const val DEFAULT_ALLOWED_ORIGIN = "http://localhost:3000"
        const val DEFAULT_PUBLIC_BASE_URL = "http://localhost:8080"
        const val DEFAULT_ACCOUNT_CAP: Long = 100

        /** D12: 20 MB per file. */
        const val DEFAULT_MAX_FILE_BYTES: Long = 20L * 1024 * 1024

        fun fromEnv(env: Map<String, String> = System.getenv()): AppConfig {
            val jwtSecret = env["JWT_SECRET"]
            require(!jwtSecret.isNullOrBlank()) { "JWT_SECRET is required" }
            require(jwtSecret.toByteArray(Charsets.UTF_8).size >= MIN_JWT_SECRET_BYTES) {
                "JWT_SECRET must be at least $MIN_JWT_SECRET_BYTES bytes"
            }
            // [P1] The sync control hook is secret-gated. A URL without the
            // secret would make every revoke/kick silently 401 (fail-open), so
            // refuse to boot instead.
            val syncInternalUrl = env["SYNC_INTERNAL_URL"]
            val syncInternalSecret = env["SYNC_INTERNAL_SECRET"]
            require(syncInternalUrl.isNullOrBlank() || !syncInternalSecret.isNullOrBlank()) {
                "SYNC_INTERNAL_SECRET is required when SYNC_INTERNAL_URL is set"
            }
            val adminSecret = env["MOSS_ADMIN_SECRET"]?.trim()?.takeIf { it.isNotEmpty() }
            require(adminSecret == null || adminSecret.toByteArray(Charsets.UTF_8).size >= MIN_ADMIN_SECRET_BYTES) {
                "MOSS_ADMIN_SECRET must be at least $MIN_ADMIN_SECRET_BYTES bytes"
            }
            require(adminSecret == null || adminSecret != syncInternalSecret) {
                "MOSS_ADMIN_SECRET must differ from SYNC_INTERNAL_SECRET"
            }
            val publicBaseUrl = (env["PUBLIC_BASE_URL"]?.takeIf { it.isNotBlank() } ?: DEFAULT_PUBLIC_BASE_URL)
                .trimEnd('/')
            require("://" in publicBaseUrl) { "PUBLIC_BASE_URL must be scheme://host[:port]" }
            return AppConfig(
                port = env["PORT"]?.toIntOrNull() ?: 8080,
                jwtSecret = jwtSecret,
                googleClientId = env["GOOGLE_CLIENT_ID"] ?: "",
                databaseUrl = env["DATABASE_URL"],
                databaseUser = env["DATABASE_USER"] ?: "postgres",
                databasePassword = env["DATABASE_PASSWORD"] ?: "postgres",
                syncInternalUrl = syncInternalUrl,
                syncInternalSecret = syncInternalSecret,
                maxMembersPerBoard = env["MAX_MEMBERS_PER_BOARD"]?.let { raw ->
                    requireNotNull(raw.toIntOrNull()?.takeIf { it > 0 }) { "MAX_MEMBERS_PER_BOARD must be a positive integer, got '$raw'" }
                } ?: 20,
                filesDir = env["FILES_DIR"]?.takeIf { it.isNotBlank() } ?: "/data/files",
                maxFileBytes = env["MAX_FILE_BYTES"]?.let { positiveBytes("MAX_FILE_BYTES", it) }
                    ?: DEFAULT_MAX_FILE_BYTES,
                maxBoardFileBytes = env["MAX_BOARD_FILE_BYTES"]?.let { positiveBytes("MAX_BOARD_FILE_BYTES", it) }
                    ?: BoardRepository.DEFAULT_MAX_BOARD_FILE_BYTES,
                allowedOrigins = parseAllowedOrigins(env["ALLOWED_ORIGINS"]),
                publicBaseUrl = publicBaseUrl,
                mcpResourceUrl = env["MCP_RESOURCE_URL"]?.takeIf { it.isNotBlank() }?.trimEnd('/')
                    ?: "$publicBaseUrl/mcp",
                mcpAccessTtlSeconds = env["MCP_ACCESS_TTL_SECONDS"]?.let { positiveBytes("MCP_ACCESS_TTL_SECONDS", it) }
                    ?: (60L * 60),
                mcpRefreshTtlSeconds = env["MCP_REFRESH_TTL_SECONDS"]?.let { positiveBytes("MCP_REFRESH_TTL_SECONDS", it) }
                    ?: (30L * 24 * 60 * 60),
                trustedProxyHops = env["TRUSTED_PROXY_HOPS"]?.takeIf { it.isNotBlank() }?.let { raw ->
                    requireNotNull(raw.trim().toIntOrNull()?.takeIf { it >= 0 }) { "TRUSTED_PROXY_HOPS must be a non-negative integer, got '$raw'" }
                } ?: 0,
                accountCap = parseAccountCap(env["MOSS_ACCOUNT_CAP"]),
                termsVersion = env["MOSS_TERMS_VERSION"]?.trim()?.takeIf { it.isNotEmpty() },
                adminSecret = adminSecret,
                protectedAccounts = env["MOSS_PROTECTED_ACCOUNTS"]?.split(',')?.map { it.trim() }
                    ?.filter { it.isNotEmpty() }
                    ?.map { raw ->
                        requireNotNull(runCatching { UUID.fromString(raw) }.getOrNull()) { "MOSS_PROTECTED_ACCOUNTS must be account ids" }
                    }?.toSet().orEmpty(),
            )
        }

        /** 없으면 임시 기본값. 음수와 숫자가 아닌 값은 설정 오류다. 0은 유효하고 신규가입을 닫는다. */
        fun parseAccountCap(raw: String?): Long {
            if (raw == null) return DEFAULT_ACCOUNT_CAP
            return requireNotNull(raw.trim().toLongOrNull()?.takeIf { it >= 0 }) {
                "MOSS_ACCOUNT_CAP must be a non-negative integer, got '$raw'"
            }
        }

        fun parseAllowedOrigins(raw: String?): List<String> {
            val origins = raw?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
            require(origins.none { it.contains('*') }) { "ALLOWED_ORIGINS must not contain a wildcard" }
            require(origins.all { "://" in it }) { "ALLOWED_ORIGINS entries must be scheme://host[:port]" }
            return origins.ifEmpty { listOf(DEFAULT_ALLOWED_ORIGIN) }
        }

        private fun positiveBytes(name: String, raw: String): Long =
            requireNotNull(raw.toLongOrNull()?.takeIf { it > 0 }) {
                "$name must be a positive integer, got '$raw'"
            }
    }
}

data class GoogleUser(val sub: String, val name: String, val avatar: String?)

private val BOARD_ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")

/**
 * Board ids are opaque client-chosen strings (web `b-…` ids too). The allowlist keeps
 * them safe as a path segment under FILES_DIR and in the sync URL. Must match
 * `isBoardId` in the sync server.
 */
fun parseBoardId(raw: String?): String {
    val id = raw ?: throw InvalidRequestException("보드 id 가 필요해요")
    if (!BOARD_ID_RE.matches(id)) throw InvalidRequestException("보드 id 형식이 올바르지 않아요")
    return id
}

/** 폴더 id. 마이그레이션 폴더는 `f-` + 보드 id(최대 66자)라 보드 id보다 길 수 있다. */
private val FOLDER_ID_RE = Regex("^[A-Za-z0-9_-]{1,80}$")

fun parseFolderId(raw: String?): String {
    val id = raw ?: throw InvalidRequestException("폴더 id 가 필요해요")
    if (!FOLDER_ID_RE.matches(id)) throw InvalidRequestException("폴더 id 형식이 올바르지 않아요")
    return id
}

/**
 * 마이그레이션이 캔버스를 감쌀 폴더의 id. V13 SQL(`'f-' || id`)과 web N2가 같은 규칙을 쓴다.
 */
fun folderIdForCanvas(boardId: String): String = "f-$boardId"

fun parseUuid(raw: String?, field: String = "id"): UUID =
    try {
        UUID.fromString(raw ?: throw InvalidRequestException("$field 가 필요해요"))
    } catch (e: IllegalArgumentException) {
        throw InvalidRequestException("$field 형식이 올바르지 않아요")
    }
