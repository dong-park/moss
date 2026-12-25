package com.moss.server.admin

import org.jetbrains.exposed.sql.Table

/** sync가 쓰는 보드 본문 (V3). 어드민은 남았는지 세기만 하고 본문 칸은 읽지 않는다. */
object Documents : Table("documents") {
    val name = text("name")
    override val primaryKey = PrimaryKey(name)
}

object AccountDeletions : Table("account_deletions") {
    val userId = uuid("user_id")
    val state = text("state")
    val failure = text("failure").nullable()
    val boardIds = text("board_ids")
    val kicks = text("kicks")
    val startedAt = long("started_at")
    val finishedAt = long("finished_at").nullable()
    override val primaryKey = PrimaryKey(userId)
}

object AdminActions : Table("admin_actions") {
    val id = uuid("id")
    val at = long("at")
    val actor = text("actor")
    val action = text("action")
    val targetId = uuid("target_id")
    override val primaryKey = PrimaryKey(id)
}
