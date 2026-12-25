-- 운영자 어드민: 정지, 탈퇴 처리, 처리 기록. 새 표만 더하므로 옛 서버로 되돌려도 돌아간다. 옛 서버는 정지를 보지 않는다.
create table user_suspensions (
    user_id      uuid   primary key references users (id) on delete cascade,
    suspended_at bigint not null
);

-- 탈퇴 처리 한 건. 중간에 실패하면 이 줄로 이어서 끝낸다. 계정 줄이 먼저 사라지므로 외래 키를 두지 않는다.
-- 이름과 메일은 넣지 않는다. board_ids와 kicks는 끝나면 비운다.
create table account_deletions (
    user_id     uuid   primary key,
    state       text   not null check (state in ('running', 'failed', 'done')),
    failure     text,
    board_ids   text   not null,
    kicks       text   not null,
    started_at  bigint not null,
    finished_at bigint
);

-- 누가 언제 무엇을 했나. 대상은 계정 id로만 남긴다.
create table admin_actions (
    id        uuid   primary key,
    at        bigint not null,
    actor     text   not null,
    action    text   not null,
    target_id uuid   not null
);
create index admin_actions_at_idx on admin_actions (at desc);
