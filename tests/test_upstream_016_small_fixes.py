from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from astrbot_plugin_game_companion_huahuo.main import GameCompanionPlugin


def _room_for_private_context(*, bot_seat: bool, bot_player: bool) -> SimpleNamespace:
    human = SimpleNamespace(
        visitor_token="human-token", identity_confirmed=True, qq="10001", is_bot_guest=False
    )
    guest = SimpleNamespace(
        visitor_token="guest-token", identity_confirmed=False, qq="", is_bot_guest=True
    )
    seats = [human, guest] if bot_seat else [human]
    return SimpleNamespace(
        source="private",
        creator_qq="10001",
        multiplayer=SimpleNamespace(enabled=True, seats=seats),
        visitors={"human-token": human, "guest-token": guest},
        player_token="guest-token" if bot_player else "human-token",
        player_identity_confirmed=not bot_player,
        player_qq="" if bot_player else "10001",
    )


def test_private_context_ignores_guest_bot_seats() -> None:
    check = GameCompanionPlugin._private_context_user
    assert check(_room_for_private_context(bot_seat=True, bot_player=False)) == "10001"
    assert check(_room_for_private_context(bot_seat=False, bot_player=False)) == "10001"


def test_private_context_still_blocks_two_humans() -> None:
    room = _room_for_private_context(bot_seat=True, bot_player=False)
    room.multiplayer.seats[1].is_bot_guest = False
    room.multiplayer.seats[1].identity_confirmed = True
    room.multiplayer.seats[1].qq = "10002"
    assert GameCompanionPlugin._private_context_user(room) == ""


def test_private_context_skips_guest_bot_player_validation() -> None:
    assert (
        GameCompanionPlugin._private_context_user(
            _room_for_private_context(bot_seat=False, bot_player=True)
        )
        == "10001"
    )


@pytest.mark.asyncio
async def test_memory_context_skips_bot_guests_and_counts_only_humans() -> None:
    plugin = GameCompanionPlugin.__new__(GameCompanionPlugin)
    plugin._memory_bridge = lambda: None  # type: ignore[method-assign]
    human = SimpleNamespace(is_bot_guest=False, identity_confirmed=True, qq="10001")
    guest = SimpleNamespace(is_bot_guest=True, identity_confirmed=False, qq="")
    room = SimpleNamespace(source="private", visitors={"a": human, "b": guest})
    assert await plugin._memory_context_for_visitor(room, guest, "hi") == ""
    assert await plugin._memory_context_for_visitor(room, human, "hi") == ""
    guest.is_bot_guest = False
    guest.identity_confirmed = True
    guest.qq = "10002"
    assert await plugin._memory_context_for_visitor(room, human, "hi") == ""


@pytest.mark.asyncio
async def test_guest_bot_chat_label_is_not_system() -> None:
    plugin = GameCompanionPlugin.__new__(GameCompanionPlugin)
    plugin._persona_prompt = AsyncMock(return_value="persona")  # type: ignore[method-assign]
    plugin._memory_context_for_visitor = AsyncMock(return_value="")  # type: ignore[method-assign]
    plugin._companion_scene_for_visitor = lambda *_a, **_k: "scene"  # type: ignore[method-assign]
    plugin._live_game_state = lambda *_a, **_k: ["state"]  # type: ignore[method-assign]
    plugin._game_label = lambda *_a, **_k: "五子棋"  # type: ignore[method-assign]
    captured: dict[str, str] = {}

    async def fake_call(_room, *, system_prompt, prompt, timeout):
        captured["prompt"] = prompt
        return "ok"

    plugin._call_room_model = fake_call  # type: ignore[method-assign]
    room = SimpleNamespace(
        game_type="gomoku",
        messages=[
            {
                "role": "guest_bot",
                "content": "我落子了",
                "speaker_name": "火花甲",
                "bot_kind": "external",
            }
        ]
    )
    visitor = SimpleNamespace(number=2, identity_confirmed=True, display_name="玩家")
    await plugin._generate_room_chat_reply(
        room, visitor, "轮到你了", is_player=False, is_current_player=False
    )
    assert "火花甲(外部火花)：我落子了" in captured["prompt"]
    assert "系统：我落子了" not in captured["prompt"]
