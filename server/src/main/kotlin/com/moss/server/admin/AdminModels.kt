package com.moss.server.admin

import com.moss.server.DeploymentResponse
import com.moss.server.RecentError
import kotlinx.serialization.Serializable

@Serializable
data class OverviewDto(
    val accounts: Long,
    val accountCap: Long,
    val signups7d: Long,
    val signups30d: Long,
    val suspended: Long,
    val boards: Long,
    val files: Long,
    val fileBytes: Long,
    val recent: List<MemberDto>,
    val deletions: List<DeletionDto>,
)

/** [email]이 null이면 구글 가입자라 메일이 없다. [boards]와 [fileBytes]는 이 회원이 소유한 보드 기준이다. */
@Serializable
data class MemberDto(
    val id: String,
    val name: String,
    val email: String?,
    val provider: String,
    val createdAt: Long,
    val boards: Long,
    val fileBytes: Long,
    val suspendedAt: Long? = null,
    val protected: Boolean = false,
)

@Serializable
data class MemberPageDto(val total: Long, val members: List<MemberDto>)

@Serializable
data class MemberDetailDto(
    val member: MemberDto,
    val files: Long,
    val joinedBoards: Int,
    val connectedApps: Long,
    val termsVersion: String?,
    val deletion: DeletionDto?,
    /** 보호할 계정이 설정되지 않아 정지와 탈퇴가 잠겨 있다. */
    val locked: Boolean,
)

@Serializable
data class SuspendResultDto(val suspended: Boolean, val closedConnections: Int, val failedBoards: Int)

@Serializable
data class ActionDto(val at: Long, val actor: String, val action: String, val targetId: String)

@Serializable
data class DeletionDto(
    val userId: String,
    val state: String,
    val failure: String?,
    val startedAt: Long,
    val finishedAt: Long?,
)

/** 공유 보드나 폴더 하나. 운영자가 지울지 넘길지 정해야 한다. */
@Serializable
data class SharedUnitDto(
    val kind: String,
    val id: String,
    val name: String,
    val boards: Int,
    val files: Long,
    /** 폴더 안에 있는 다른 회원의 보드. 함께 지우기를 골라도 지우지 않고 주인에게 돌려준다. */
    val foreignBoards: Int,
    val people: Int,
    val candidates: List<CandidateDto>,
)

@Serializable
data class CandidateDto(val id: String, val name: String, val blocked: String? = null)

@Serializable
data class DeletionPreviewDto(
    val boards: Int,
    val files: Long,
    val fileBytes: Long,
    val people: Int,
    val joinedBoards: Int,
    val units: List<SharedUnitDto>,
    val confirmPhrase: String,
    val fingerprint: String,
)

@Serializable
data class DecisionDto(val kind: String, val id: String, val action: String, val to: String? = null)

@Serializable
data class DeletionRequestDto(val confirm: String, val fingerprint: String, val decisions: List<DecisionDto> = emptyList())

@Serializable
data class ServiceStateDto(val status: String, val sha: String? = null)

@Serializable
data class StatusDto(val server: DeploymentResponse, val sync: ServiceStateDto)

@Serializable
data class ErrorsDto(val server: List<RecentError>, val sync: List<RecentError>?)
