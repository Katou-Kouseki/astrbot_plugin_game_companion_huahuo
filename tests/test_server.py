from __future__ import annotations

import asyncio
import socket
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiohttp.test_utils import TestClient, TestServer
from astrbot_plugin_game_companion_huahuo.blackjack import BlackjackCard, BlackjackGame
from astrbot_plugin_game_companion_huahuo.connect4 import Connect4Game
from astrbot_plugin_game_companion_huahuo.models import _visitor_uid
from astrbot_plugin_game_companion_huahuo.pig_dice import PigDiceGame
from astrbot_plugin_game_companion_huahuo.room_manager import RoomManager
from astrbot_plugin_game_companion_huahuo.server import GameRoomServer


class EndingXiangqiEngine:
    async def ensure_ready(self) -> None:
        return None

    async def legal_moves(self, moves: list[str]) -> list[str]:
        return ["a3a4"] if not moves else []


def fixed_blackjack_shoe(ranks: list[str]) -> list[BlackjackCard]:
    suits = ("♠", "♥", "♦", "♣")
    return [
        BlackjackCard(rank=rank, suit=suits[index % 4])
        for index, rank in enumerate(reversed(ranks))
    ]


def make_server(port: int = 6331, plugin=None) -> GameRoomServer:
    plugin = plugin or SimpleNamespace(
        public_base_url="", quick_tunnel=SimpleNamespace(url="", running=False)
    )
    return GameRoomServer(
        plugin,
        RoomManager(),
        host="127.0.0.1",
        port=port,
        web_root=Path(__file__).resolve().parents[1] / "web",
    )


@pytest.mark.asyncio
async def test_chat_endpoint_routes_message_to_plugin_without_qq_transport() -> None:
    plugin = SimpleNamespace(
        public_base_url="",
        quick_tunnel=SimpleNamespace(url="", running=False),
        submit_room_chat=AsyncMock(
            return_value={"action": "chat", "reply": "房间内回复"}
        ),
    )
    server = make_server(0, plugin)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        difficulty="normal",
    )
    visitor = await server.manager.join(room)

    async with TestClient(TestServer(server._build_app())) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/chat",
            json={"visitor_token": visitor.token, "text": "你好"},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

    assert response.status == 200
    assert payload["data"]["reply"] == "房间内回复"
    plugin.submit_room_chat.assert_awaited_once_with(
        room, "你好", visitor_token=visitor.token
    )


@pytest.mark.asyncio
async def test_blackjack_action_endpoint_advances_the_round() -> None:
    server = make_server()
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="blackjack",
        difficulty="normal",
    )
    visitor = await server.manager.join(room)
    await server.manager.claim_and_start(room, visitor.token, "")
    # 手牌按稳定 uid 记账（0.5.75 起），只给座位号会让接口找不到这手牌
    room.game = BlackjackGame.deal(
        difficulty="normal",
        player_numbers=[visitor.number],
        player_uids=[_visitor_uid(visitor.token)],
        shoe=fixed_blackjack_shoe(["10", "10", "10", "10"]),
    )
    room.status = "active"

    async with TestClient(TestServer(server._build_app())) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/blackjack/action",
            json={"visitor_token": visitor.token, "action": "stand"},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        assert response.status == 200

    # 全部停牌后庄家回合丢到后台跑（逐张补牌有间隔），等它结算完再看房间状态
    pending = [task for task in server.manager._bot_tasks if not task.done()]
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)

    snapshot = room.public_snapshot(visitor.token)
    assert snapshot["status"] == "finished"
    assert snapshot["game"]["finished"] is True
    # 结算结果按访客 uid 记账（不是座位号）
    assert snapshot["game"]["results"][_visitor_uid(visitor.token)] == "push"


def test_origin_requires_exact_local_or_public_origin() -> None:
    server = make_server()
    same = SimpleNamespace(
        headers={"Origin": "http://127.0.0.1:6331"},
        scheme="http",
        host="127.0.0.1:6331",
    )
    foreign = SimpleNamespace(
        headers={"Origin": "https://attacker.example"},
        scheme="http",
        host="127.0.0.1:6331",
    )

    assert server._origin_allowed(same)
    assert not server._origin_allowed(foreign)


def test_public_https_origin_is_exact() -> None:
    server = make_server()
    server.plugin.public_base_url = "https://games.example.com/path"
    allowed = SimpleNamespace(
        headers={"Origin": "https://games.example.com"},
        scheme="http",
        host="127.0.0.1:6331",
    )
    wrong_port = SimpleNamespace(
        headers={"Origin": "https://games.example.com:8443"},
        scheme="http",
        host="127.0.0.1:6331",
    )

    assert server._origin_allowed(allowed)
    assert not server._origin_allowed(wrong_port)


@pytest.mark.asyncio
async def test_server_skips_an_occupied_port_without_touching_listener() -> None:
    blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    blocker.bind(("127.0.0.1", 0))
    blocker.listen(1)
    occupied_port = blocker.getsockname()[1]
    if occupied_port >= 65535:
        blocker.close()
        pytest.skip("No next TCP port is available")
    server = make_server(occupied_port)
    try:
        await server.start()
        assert server.port > occupied_port
        assert blocker.getsockname()[1] == occupied_port
    finally:
        await server.stop()
        blocker.close()


def test_security_policy_blocks_external_assets_and_framing() -> None:
    headers = make_server()._headers("text/html")

    assert "script-src 'self'" in headers["Content-Security-Policy"]
    assert "frame-ancestors 'none'" in headers["Content-Security-Policy"]
    assert headers["Referrer-Policy"] == "no-referrer"


@pytest.mark.asyncio
async def test_expired_room_api_returns_structured_close_reason() -> None:
    server = make_server(0)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        difficulty="normal",
    )
    access_token = room.access_token
    await server.manager.destroy(room.room_id, "房间测试关闭")

    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.get(f"/api/room/{access_token}/state")
        payload = await response.json()

    assert response.status == 410
    assert payload == {"status": "error", "message": "房间测试关闭"}


@pytest.mark.asyncio
async def test_same_origin_leave_beacon_records_browser_departure() -> None:
    server = make_server(0)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        difficulty="normal",
    )
    visitor = await server.manager.join(room)

    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/leave",
            json={"visitor_token": visitor.token},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

    assert response.status == 200
    assert payload == {"status": "ok", "data": {"left": True}}
    assert not visitor.connected
    assert visitor.left_at is not None


@pytest.mark.asyncio
async def test_browser_cannot_claim_player_seat_before_qq_binding() -> None:
    server = make_server(0)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        difficulty="normal",
    )
    visitor = await server.manager.join(room)
    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": visitor.token, "side": "human_black"},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

        identity_token = room.public_snapshot(visitor.token)["identity_token"]
        await server.manager.bind_visitor_identity(
            session_id=room.session_id,
            identity_token=str(identity_token),
            qq="10002",
            display_name="测试玩家",
        )
        bound_response = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": visitor.token, "side": "human_black"},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )

    assert response.status == 403
    assert payload["status"] == "error"
    assert "绑定页面令牌" in payload["message"]
    assert bound_response.status == 200
    assert room.player_qq == "10002"


@pytest.mark.asyncio
async def test_xiangqi_move_endpoint_accepts_start_and_end_coordinates() -> None:
    server = make_server(0)
    server.manager.xiangqi_engine = EndingXiangqiEngine()  # type: ignore[assignment]
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="xiangqi",
        difficulty="normal",
    )
    visitor = await server.manager.join(room)
    # 两人对弈房是「先入座、再决定对手」，和网页上点「和花火对局」一致
    await server.manager.claim_and_start(room, visitor.token, "")
    await server.manager.start_game(room, visitor.token, "human_red")

    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/move",
            json={
                "visitor_token": visitor.token,
                "from_row": 6,
                "from_column": 0,
                "to_row": 5,
                "to_column": 0,
            },
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

    assert response.status == 200
    assert payload["data"]["room"]["game"]["last_move"] == [6, 0, 5, 0]
    assert payload["data"]["room"]["status"] == "finished"


@pytest.mark.asyncio
async def test_tictactoe_move_endpoint_accepts_cell_coordinates() -> None:
    server = make_server(0)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="tictactoe",
        difficulty="easy",
    )
    visitor = await server.manager.join(room)
    await server.manager.claim_and_start(room, visitor.token, "human_x")

    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/move",
            json={"visitor_token": visitor.token, "row": 1, "column": 1},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

    assert response.status == 200
    game = payload["data"]["room"]["game"]
    assert game["board"][1][1] == 1


@pytest.mark.asyncio
async def test_othello_move_endpoint_returns_flips_and_next_legal_moves(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    server = make_server(0)
    # 只验证人类这一手：花火回手是后台任务，会随机翻掉刚吃下的子，
    # 让断言跟着 AI 心情漂移。这里把回手关掉，棋盘就稳定停在落子之后。
    monkeypatch.setattr(server.manager, "_spawn_bot_turn", lambda _room: None)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="othello",
        difficulty="easy",
    )
    visitor = await server.manager.join(room)
    await server.manager.claim_and_start(room, visitor.token, "")
    await server.manager.start_game(room, visitor.token, "human_black")

    async with TestClient(TestServer(server._build_app())) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/move",
            json={"visitor_token": visitor.token, "row": 2, "column": 3},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        assert response.status == 200

    game = room.public_snapshot(visitor.token)["game"]
    assert game["board"][2][3] == 1
    # (3,3) 被这一手翻成黑
    assert game["board"][3][3] == 1
    # 黑落完轮到白（2）
    assert game["turn"] == 2
    # 开局 4 子 + 这一手落 1 子（翻面不改变总数）
    assert game["black_count"] + game["white_count"] == 5
    assert game["legal_moves"]
    assert game["move_count"] == 1


@pytest.mark.asyncio
async def test_pig_dice_endpoint_never_accepts_a_client_supplied_roll(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "astrbot_plugin_game_companion_huahuo.pig_dice.secrets.randbelow", lambda _n: 4
    )
    server = make_server(0)
    room = await server.manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="pig_dice",
        difficulty="normal",
    )
    visitor = await server.manager.join(room)
    room.player_token = visitor.token
    room.status = "active"
    room.game = PigDiceGame(turn="human")

    app = server._build_app()
    async with TestClient(TestServer(app)) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/dice/action",
            json={"visitor_token": visitor.token, "action": "roll", "value": 6},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        payload = await response.json()

    assert response.status == 200
    game = payload["data"]["room"]["game"]
    assert game["last_roll"] == 5
    assert game["turn_total"] == 5


async def _confirmed_admin_room(server: GameRoomServer, game_type: str):
    room = await server.manager.create_room(
        source="private",
        session_id=f"aiocqhttp:private:{game_type}",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=True,
        game_type=game_type,
        difficulty="normal",
    )
    visitor = await server.manager.join(room)
    async with room.lock:
        server.manager._confirm_visitor_identity(
            room, visitor, "10001", "创建者", allow_trusted_enrollment=False
        )
    return room, visitor


@pytest.mark.asyncio
async def test_connect4_endpoint_can_start_and_play_a_full_turn() -> None:
    server = make_server()
    room, visitor = await _confirmed_admin_room(server, "connect4")

    async with TestClient(TestServer(server._build_app())) as client:
        origin = str(client.make_url("/")).rstrip("/")
        claim = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": visitor.token, "side": "human_red"},
            headers={"Origin": origin},
        )
        assert claim.status == 200
        assert isinstance(room.game, Connect4Game)

        move = await client.post(
            f"/api/room/{room.access_token}/connect4/move",
            json={"visitor_token": visitor.token, "column": 3},
            headers={"Origin": origin},
        )
        assert move.status == 200

    await server.manager.wait_bot_turns()
    assert len(room.game.history) == 2
    assert room.game.history[0][0] == 5
    assert room.game.history[0][1] == 3
    assert room.game.history[1][2] == room.game.bot_color


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "game_type", ["peggle", "hanabi", "laser_chess", "twenty_questions"]
)
async def test_new_games_with_previously_missing_symbols_can_start(game_type: str) -> None:
    server = make_server()
    room, visitor = await _confirmed_admin_room(server, game_type)

    async with TestClient(TestServer(server._build_app())) as client:
        response = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": visitor.token},
            headers={"Origin": str(client.make_url("/")).rstrip("/")},
        )
        assert response.status == 200
        assert room.game is not None
        assert room.status == "active"


@pytest.mark.asyncio
async def test_claim_releases_departed_single_player_seat_after_game_switch() -> None:
    """频繁切换游戏后残留的玩家席不能再让新访客 claim 拿到 400。

    前端按 player_numbers/player_seats 算占用（只统计仍在房间的访客），
    持席访客关页/被回收后按钮显示「加入对局」；后端要能识别这类失效席位并释放。
    """
    server = make_server()
    manager = server.manager
    room = await manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10001",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="connect4",
        difficulty="normal",
    )
    first = await manager.join(room)
    second = await manager.join(room)
    async with room.lock:
        manager._confirm_visitor_identity(
            room, first, "10001", "创建者", allow_trusted_enrollment=False
        )
        manager._confirm_visitor_identity(
            room, second, "10002", "第二位", allow_trusted_enrollment=False
        )
    await manager.claim_and_start(room, first.token, "human_red")

    # 持席访客离开房间并被回收，player_token 残留；再切几款游戏模拟频繁换玩法
    room.visitors.pop(first.token, None)
    for game_type in ("old_maid", "hanabi", "connect4"):
        await manager.switch_game(room, game_type, force=True)

    async with TestClient(TestServer(server._build_app())) as client:
        origin = str(client.make_url("/")).rstrip("/")
        response = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": second.token, "side": "human_black"},
            headers={"Origin": origin},
        )
        assert response.status == 200
    assert room.player_token == second.token


@pytest.mark.asyncio
async def test_claim_still_rejects_when_seat_holder_is_present() -> None:
    """持席人仍在线时不能因为切过游戏就被别人顶掉。"""
    server = make_server()
    manager = server.manager
    room = await manager.create_room(
        source="private",
        session_id="aiocqhttp:private:10002",
        platform="aiocqhttp",
        group_id="",
        creator_qq="10001",
        creator_name="创建者",
        admin_room=False,
        game_type="connect4",
        difficulty="normal",
    )
    first = await manager.join(room)
    second = await manager.join(room)
    async with room.lock:
        manager._confirm_visitor_identity(
            room, first, "10001", "创建者", allow_trusted_enrollment=False
        )
        manager._confirm_visitor_identity(
            room, second, "10002", "第二位", allow_trusted_enrollment=False
        )
    await manager.claim_and_start(room, first.token, "human_red")
    await manager.switch_game(room, "old_maid", force=True)

    async with TestClient(TestServer(server._build_app())) as client:
        origin = str(client.make_url("/")).rstrip("/")
        response = await client.post(
            f"/api/room/{room.access_token}/claim",
            json={"visitor_token": second.token},
            headers={"Origin": origin},
        )
        assert response.status == 400
        assert "玩家席已经有人" in (await response.json())["message"]
