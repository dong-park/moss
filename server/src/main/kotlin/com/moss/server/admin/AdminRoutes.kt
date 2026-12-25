package com.moss.server.admin

import com.moss.server.ConflictException
import com.moss.server.InvalidRequestException
import com.moss.server.MossServer
import com.moss.server.RecentError
import com.moss.server.RecentErrors
import com.moss.server.UnauthorizedException
import com.moss.server.deploymentState
import com.moss.server.parseUuid
import io.ktor.http.HttpHeaders
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.header
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.RoutingContext
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.route
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import javax.sql.DataSource

const val ADMIN_SECRET_HEADER = "X-Moss-Admin"
const val ADMIN_ACTOR_HEADER = "X-Moss-Admin-Actor"

private val lenient = Json { ignoreUnknownKeys = true }

private fun ApplicationCall.requireAdmin(server: MossServer) {
    response.header(HttpHeaders.CacheControl, "no-store")
    val secret = server.config.adminSecret
    val sent = request.header(ADMIN_SECRET_HEADER).orEmpty()
    if (secret.isNullOrBlank() || !MessageDigest.isEqual(sent.toByteArray(), secret.toByteArray())) throw UnauthorizedException()
}

/** 바꾸는 요청을 누가 눌렀나. 어드민 서버가 Cloudflare Access 서명을 확인한 메일을 보낸다. */
private fun ApplicationCall.actor(): String =
    request.header(ADMIN_ACTOR_HEADER)?.trim()?.takeIf { it.isNotEmpty() && it.length <= 320 }
        ?: throw InvalidRequestException("누가 요청했는지 알 수 없어요")

private fun ApplicationCall.memberId() = parseUuid(parameters["id"], "회원 id")

/** 운영자 어드민(dong-park/moss-admin)만 부른다. 밖에서는 cloudflared가 /internal/을 막는다. */
fun Route.adminRoutes(server: MossServer, dataSource: DataSource) {
    val repo = AdminRepository(server.config)
    val deletion = AccountDeletion(server, repo)

    fun Route.read(path: String, body: suspend RoutingContext.() -> Unit) = get(path) {
        call.requireAdmin(server)
        body()
    }

    fun Route.change(path: String, body: suspend RoutingContext.(String) -> Unit) = post(path) {
        call.requireAdmin(server)
        body(call.actor())
    }

    route("/internal/admin") {
        read("/overview") { call.respond(repo.overview()) }

        read("/members") {
            val offset = call.request.queryParameters["offset"]?.toLongOrNull()?.coerceAtLeast(0) ?: 0
            call.respond(repo.members(call.request.queryParameters["q"].orEmpty().take(200), offset))
        }

        read("/members/{id}") {
            val id = call.memberId()
            call.respond(repo.member(id, server.repo.boardsForUser(id).count { it.role != "owner" }))
        }

        change("/members/{id}/suspend") { actor ->
            val id = call.memberId()
            repo.requireMutable(id)
            repo.suspendUser(id, actor)
            var closed = 0
            var failed = 0
            server.repo.boardsForUser(id).forEach { board ->
                runCatching { server.syncClose.closeStrict(board.id, id, suspended = true) }
                    .onSuccess { closed += it }.onFailure { failed++ }
            }
            call.respond(SuspendResultDto(true, closed, failed))
        }

        change("/members/{id}/unsuspend") { actor ->
            val id = call.memberId()
            repo.requireMutable(id)
            repo.unsuspendUser(id, actor)
            call.respond(SuspendResultDto(false, 0, 0))
        }

        read("/members/{id}/deletion") {
            val id = call.memberId()
            repo.requireMutable(id)
            call.respond(deletion.preview(id))
        }

        change("/members/{id}/deletion") { actor ->
            val id = call.memberId()
            repo.requireMutable(id)
            call.respond(deletion.start(id, actor, call.receive<DeletionRequestDto>()))
        }

        // 끝나면 회원 줄이 없으므로 처리 결과는 따로 읽는다.
        read("/deletions/{id}") { call.respond(deletion.find(call.memberId())) }

        change("/deletions/{id}/retry") { actor -> call.respond(deletion.retry(call.memberId(), actor)) }

        read("/actions") { call.respond(repo.actions()) }

        read("/status") {
            val sync = runCatching {
                val (_, body) = server.syncClose.fetch("/deployment")
                lenient.decodeFromString<ServiceStateDto>(body)
            }.getOrElse { ServiceStateDto("unreachable") }
            call.respond(StatusDto(deploymentState(dataSource), sync))
        }

        read("/errors") {
            val sync = runCatching {
                val (code, body) = server.syncClose.fetch("/errors")
                if (code != 200) throw ConflictException("sync errors $code")
                lenient.decodeFromString<List<RecentError>>(body)
            }.getOrNull()
            call.respond(ErrorsDto(RecentErrors.list(), sync))
        }
    }
}
