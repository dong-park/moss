package com.moss.server

import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.classic.spi.IThrowableProxy
import ch.qos.logback.core.AppenderBase
import kotlinx.serialization.Serializable

@Serializable
data class RecentError(val at: Long, val level: String, val source: String, val what: String, val where: String? = null)

/**
 * 최근 경고와 오류. 어드민이 읽는다. 서버가 다시 뜨면 비워진다.
 * 예외 문장과 로그 인자에는 회원 정보가 섞일 수 있어 담지 않는다. 우리 로그의 고정 문구, 예외 종류, 코드 위치만 남긴다.
 */
class RecentErrors : AppenderBase<ILoggingEvent>() {
    override fun append(event: ILoggingEvent) {
        val thrown = event.throwableProxy
        val ours = event.loggerName.startsWith("com.moss.") || event.loggerName.startsWith("io.ktor.server.Application") ||
            event.loggerName.startsWith("ktor.application")
        val what = listOfNotNull(
            event.message?.takeIf { ours }?.take(MAX_TEXT),
            thrown?.let { rootOf(it).className },
        ).joinToString(" · ").ifEmpty { "자세한 내용은 컨테이너 로그에 있어요" }
        val entry = RecentError(event.timeStamp, event.level.toString(), event.loggerName, what, thrown?.let(::ourFrame))
        synchronized(ring) {
            ring.addFirst(entry)
            while (ring.size > CAPACITY) ring.removeLast()
        }
    }

    private fun rootOf(t: IThrowableProxy): IThrowableProxy {
        var current = t
        repeat(20) { current = current.cause ?: return current }
        return current
    }

    private fun ourFrame(t: IThrowableProxy): String? {
        var current: IThrowableProxy? = t
        repeat(20) {
            val frame = current?.stackTraceElementProxyArray?.map { it.stackTraceElement }
                ?.firstOrNull { it.className.startsWith("com.moss.") }
            if (frame != null) return "${frame.fileName}:${frame.lineNumber}"
            current = current?.cause ?: return null
        }
        return null
    }

    companion object {
        const val CAPACITY = 200
        private const val MAX_TEXT = 200
        private val ring = ArrayDeque<RecentError>()

        fun list(): List<RecentError> = synchronized(ring) { ring.toList() }
        fun clear() = synchronized(ring) { ring.clear() }
    }
}
