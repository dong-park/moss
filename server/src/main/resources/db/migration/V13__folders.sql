-- Finder 폴더 N3 (spec/finder-folders.md): 폴더 목록을 따로 두고 권한을 폴더 줄로 판정한다.
-- 설계의 "V10"이다. V10~V12가 이미 있어 번호만 V13이 됐다.
--
-- 폴더 id 함수: 감싼 캔버스 id 앞에 "f-"를 붙인다. folderIdForCanvas(id) = 'f-' || id.
-- web N2 마이그레이션도 같은 함수를 쓴다. 같은 보드는 양쪽에서 같은 폴더 id가 된다.

create table folders (
    id text primary key,
    owner_id uuid not null references users (id),
    name text not null,
    parent_id text references folders (id) on delete cascade,
    created_at bigint not null
);
create index folders_parent_id_idx on folders (parent_id);

-- 멤버와 초대는 보드(members·invites)나 폴더(folder_members·folder_invites) 중 하나에 붙는다.
create table folder_members (
    folder_id text not null references folders (id) on delete cascade,
    user_id uuid not null references users (id) on delete cascade,
    role text not null,
    created_at bigint not null,
    primary key (folder_id, user_id),
    constraint folder_members_role_check check (role in ('owner', 'editor'))
);
create unique index folder_members_single_owner_idx on folder_members (folder_id) where role = 'owner';
create index folder_members_user_id_idx on folder_members (user_id);

create table folder_invites (
    token text primary key,
    folder_id text not null references folders (id) on delete cascade,
    created_at bigint not null,
    revoked_at bigint
);
create index folder_invites_folder_id_idx on folder_invites (folder_id);

-- 폴더를 지우면 안의 캔버스 행도 지워진다(멤버·초대·파일 메타는 보드 FK cascade).
alter table boards add column folder_id text references folders (id) on delete cascade;
create index boards_folder_id_idx on boards (folder_id);

-- 기존 parent_id 데이터: 다른 캔버스를 품은 캔버스는 같은 이름 폴더로 감싼다.
-- 원래 캔버스와 그 아래 캔버스는 그 폴더에 들어간다. 아래 캔버스에도 같은 규칙이 적용된다.
-- 시스템 보드는 기기 전용이라 서버에 없다(공유하면 새 id로 옮겨진다). 예외 처리가 필요 없다.
insert into folders (id, owner_id, name, parent_id, created_at)
select 'f-' || b.id, b.owner_id, b.name, null, b.created_at
from boards b
where exists (select 1 from boards c where c.parent_id = b.id)
on conflict (id) do nothing;

-- 감싼 캔버스의 부모도 자식을 품었으니 감싸였다. 폴더 부모는 그 폴더다.
update folders f
set parent_id = 'f-' || b.parent_id
from boards b
where f.id = 'f-' || b.id and b.parent_id is not null;

-- 감싼 캔버스는 자기 폴더에, 나머지 하위 캔버스는 부모의 폴더에 든다.
update boards b
set folder_id = case
    when exists (select 1 from folders f where f.id = 'f-' || b.id) then 'f-' || b.id
    when b.parent_id is not null then 'f-' || b.parent_id
end
where b.parent_id is not null or exists (select 1 from folders f where f.id = 'f-' || b.id);

-- 감싼 캔버스의 멤버 행과 초대는 새 폴더로 옮긴다. 초대 토큰 해시는 그대로라 옛 링크가 계속 열린다.
insert into folder_members (folder_id, user_id, role, created_at)
select 'f-' || m.board_id, m.user_id, m.role, m.created_at
from members m
join folders f on f.id = 'f-' || m.board_id
on conflict do nothing;
delete from members m using folders f where f.id = 'f-' || m.board_id;

insert into folder_invites (token, folder_id, created_at, revoked_at)
select i.token, 'f-' || i.board_id, i.created_at, i.revoked_at
from invites i
join folders f on f.id = 'f-' || i.board_id
on conflict do nothing;
delete from invites i using folders f where f.id = 'f-' || i.board_id;

-- 캔버스 밑 캔버스는 없다. 새 코드는 boards.parent_id 를 읽지도 쓰지도 않는다.
-- 칸은 남긴다. 배포를 되돌리면 옛 server(/me/boards)와 옛 sync(권한 확인)가 이 칸을 읽는다.
-- 지우는 일은 이 릴리스가 운영에 자리 잡은 뒤 다음 마이그레이션이 한다.
