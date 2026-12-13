package com.moss.server

import com.moss.server.boards.FileRow
import com.moss.server.boards.MemberBoard
import com.moss.server.boards.MemberFolder
import com.moss.server.boards.MemberUser
import com.moss.server.boards.UserRow
import kotlinx.serialization.Serializable

@Serializable
data class UserDto(val id: String, val name: String, val avatar: String? = null)

/** n9: 팝오버 멤버 목록 — 계정 이름·아바타와 보드 역할. */
@Serializable
data class MemberDto(val id: String, val name: String, val avatar: String? = null, val role: String)

@Serializable
data class AuthResponse(val accessToken: String, val refreshToken: String, val user: UserDto)

@Serializable
data class BoardDto(
    val id: String,
    val name: String,
    val role: String,
    val ownerName: String,
    /** 공유 폴더 안 캔버스면 그 폴더 id, 따로 공유한 캔버스면 null. */
    val folderId: String? = null,
    val kind: String = "board",
)

/** GET /me/folders, 폴더 공유·옮기기 응답. 공유 폴더의 꼭대기면 parentId 가 null 이다. */
@Serializable
data class FolderDto(
    val id: String,
    val name: String,
    val role: String,
    val ownerName: String,
    val parentId: String? = null,
    val kind: String = "folder",
)

@Serializable
data class FileDto(val id: String, val name: String, val size: Long, val contentType: String? = null)

@Serializable
data class InviteResponse(val inviteToken: String)

/** GET /me/usage — 저장 상한 확인용. 새 보드를 만들기 전에 웹이 부른다. */
@Serializable
data class UsageDto(val boards: Int, val maxBoards: Int, val fileBytes: Long, val maxFileBytes: Long)

/** GET /me — 서명이 검증된 access 토큰의 사용자 id. 웹 AI 가드가 한도 키로 쓴다. */
@Serializable
data class MeDto(val userId: String)

@Serializable
data class BoardTokenResponse(val boardToken: String, val expiresInSeconds: Long)

@Serializable
data class HealthResponse(val status: String)

@Serializable
data class ErrorResponse(val error: String, val message: String)

@Serializable
data class GoogleLoginRequest(
    val idToken: String,
    /** 신규가입일 때만 읽는다. 기존 계정 로그인에는 필요 없다. */
    val termsAccepted: Boolean? = null,
    val termsVersion: String? = null,
)

@Serializable
data class RefreshRequest(val refreshToken: String)

/** 로그아웃. 보낸 리프레시 토큰만 폐기한다. 다른 기기의 토큰은 그대로다. */
@Serializable
data class LogoutRequest(val refreshToken: String)

@Serializable
data class EmailSignupRequest(
    val email: String,
    val password: String,
    val name: String,
    /** 명시적 동의. true가 아니면 가입을 거부한다. 동의 시각은 서버가 적는다. */
    val termsAccepted: Boolean? = null,
    val termsVersion: String? = null,
)

@Serializable
data class EmailLoginRequest(val email: String, val password: String)

/** 재설정 요청. 계정이 없어도 응답은 같다. 원문 토큰은 응답에 넣지 않는다. */
@Serializable
data class PasswordResetRequestBody(val email: String)

@Serializable
data class PasswordResetConfirmRequest(val token: String, val password: String)

/**
 * 보드 공유. [folderId]가 있으면 그 공유 폴더 안에 넣거나 옮긴다. 멤버 행은 만들지 않는다.
 * [parentId](옛 파일함 공유)는 받지 않는다. 폴더 공유가 대신한다.
 */
@Serializable
data class ShareRequest(val name: String, val folderId: String? = null, val parentId: String? = null)

/** 폴더 공유. [parentId]가 있으면 그 공유 폴더 안에 넣거나 옮긴다. 없으면 공유 꼭대기로 연다. */
@Serializable
data class FolderShareRequest(val name: String, val parentId: String? = null)

@Serializable
data class AcceptInviteRequest(val token: String)

@Serializable
data class InvitePreviewRequest(val token: String)

@Serializable
data class InvitePreviewResponse(val boardName: String, val ownerName: String, val kind: String = "board")

fun UserRow.toDto() = UserDto(id.toString(), name, avatar)

fun MemberBoard.toDto() = BoardDto(id, name, role, ownerName, folderId)

fun MemberFolder.toDto() = FolderDto(id, name, role, ownerName, parentId)

fun MemberUser.toDto() = MemberDto(id.toString(), name, avatar, role)

fun FileRow.toDto() = FileDto(id.toString(), name, size, contentType)
