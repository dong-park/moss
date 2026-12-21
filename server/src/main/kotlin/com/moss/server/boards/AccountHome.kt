package com.moss.server.boards

import java.util.UUID

/**
 * moss/160 — 계정 기본 캔버스 id.
 *
 * 웹은 기기마다 같은 고정 id 로 기본 캔버스를 쓰고, 서버와 만날 때만 계정마다 정해진 id 로 바꾼다
 * (web/src/state/share/accountHome.ts 와 같은 식). id 는 계정 id 에 고정 마스크를 XOR 한 것이라
 * 서버가 거꾸로 주인 계정을 알 수 있다. 그래서 남이 그 자리를 먼저 차지하지 못하게 막을 수 있다.
 * 마스크의 버전 니블과 변형 비트는 0 이라 계정 id 의 UUID 꼴(v4)이 그대로 남는다.
 */
object AccountHome {
    private val MASK = UUID.fromString("6d6f7373-686f-0d65-2061-63636f756e74")
    private val CANONICAL = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

    private fun flip(id: UUID): UUID =
        UUID(id.mostSignificantBits xor MASK.mostSignificantBits, id.leastSignificantBits xor MASK.leastSignificantBits)

    /** 그 계정의 기본 캔버스 보드 id. */
    fun boardIdFor(userId: UUID): String = flip(userId).toString()

    /** 이 보드 id 가 어떤 계정의 기본 캔버스 자리라면 그 계정 id. UUID 꼴이 아니면 null. */
    fun ownerCandidate(boardId: String): UUID? {
        if (!CANONICAL.matches(boardId)) return null
        return flip(UUID.fromString(boardId))
    }
}
