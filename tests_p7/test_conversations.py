"""Exercise encrypted local history through the same-origin routes with a fake model."""

import asyncio
import json
import sqlite3
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from threading import Event
from uuid import uuid4

import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.testclient import TestClient

from axi_gateway.access.policy import PolicyError
from axi_gateway.playground.model_api import model_routes
from axi_gateway.playground.model_runtime import ModelRuntime
from axi_gateway.playground.models import ModelStore
from axi_gateway.playground.monitor import Monitor
from axi_gateway.playground.server import DemoGate
from tests_p7.test_local_models import KEY, PROFILE, ROOT, locked_windows_modules  # noqa: F401

HISTORY = "/api/local/conversations"
CHAT = "/api/local/chat"


@pytest.fixture
def local(tmp_path: Path) -> Iterator[tuple[TestClient, ModelRuntime, dict]]:
    store = ModelStore(tmp_path)
    model = store.create(PROFILE | {"base_url": "http://127.0.0.1/v1"})
    runtime = ModelRuntime(ROOT, store, offline=True)

    async def error(request: Request, exc: PolicyError) -> JSONResponse:
        return JSONResponse({"error": exc.code}, exc.status)

    async def synthetic(model: dict, data: dict, call_id: str) -> str:
        return "synthetic reply"

    runtime._request = synthetic
    app = DemoGate(
        Starlette(
            routes=model_routes(store, runtime), exception_handlers={PolicyError: error}
        ),
        8790,
    )
    origin = "http://127.0.0.1:8790"
    with TestClient(
        app, base_url=origin, headers={"Origin": origin, "X-Playground": "1"}
    ) as client:
        yield client, runtime, {"model": model["id"], "revision": 1}


def create(client: TestClient, binding: dict) -> dict:
    response = client.post(HISTORY, json=binding)
    assert response.status_code == 201
    return response.json()


def turn(chat: dict, text: str) -> dict:
    return {
        "model": chat["model"],
        "revision": chat["revision"],
        "conversation_id": chat["id"],
        "max_tokens": 64,
        "messages": [*chat["messages"], {"role": "user", "content": text}],
    }


def test_legacy_encrypted_transcript_resumes_with_utc_list_and_detail(
    local: tuple[TestClient, ModelRuntime, dict], tmp_path: Path
) -> None:
    import win32crypt

    client, _, binding = local
    chat_id = str(uuid4())
    old = [
        {"role": "user", "content": "old question"},
        {"role": "assistant", "content": "old reply"},
    ]

    def legacy_blob(value: object) -> bytes:
        return win32crypt.CryptProtectData(
            json.dumps(value).encode(), "Playground chat", None, None, None, 1
        )

    with closing(sqlite3.connect(tmp_path / "conversations.sqlite3")) as db, db:
        db.execute(
            "CREATE TABLE chats (id TEXT PRIMARY KEY, model TEXT NOT NULL, "
            "revision INTEGER NOT NULL, updated INTEGER NOT NULL, "
            "turns INTEGER NOT NULL, label BLOB NOT NULL, transcript BLOB NOT NULL)"
        )
        db.execute(
            "INSERT INTO chats VALUES (?,?,?,?,?,?,?)",
            (
                chat_id,
                binding["model"],
                1,
                1_700_000_000_123_456_789,
                1,
                legacy_blob({"title": "old question", "name": "Old name"}),
                legacy_blob(old),
            ),
        )
    listed = client.get(HISTORY)
    assert listed.status_code == 200
    (summary,) = listed.json()["items"]
    assert "messages" not in summary and summary["turns"] == 1
    assert datetime.fromisoformat(summary["updated_at"]) == datetime(
        2023, 11, 14, 22, 13, 20, 123456, UTC
    )
    path = f"{HISTORY}/{chat_id}"
    detail = client.get(path).json()
    assert detail == summary | {"messages": old}
    response = client.post(CHAT, json=turn(detail, "next " + KEY))
    assert response.status_code == 200
    assert response.json()["user_message"] == "next [已隐藏凭据]"
    saved = client.get(path).json()
    assert response.json()["conversation"] == {
        k: v for k, v in saved.items() if k != "messages"
    }
    assert saved["messages"] == [
        *old,
        {"role": "user", "content": "next [已隐藏凭据]"},
        {"role": "assistant", "content": "synthetic reply"},
    ]
    assert saved["title"] == "old question" and saved["turns"] == 2
    assert datetime.fromisoformat(saved["updated_at"]) > datetime.fromisoformat(
        detail["updated_at"]
    )
    blob = (tmp_path / "conversations.sqlite3").read_bytes()
    for sentinel in (b"old question", b"synthetic reply", KEY.encode()):
        assert sentinel not in blob


def test_history_rejects_model_revision_and_transcript_changes_before_call(
    local: tuple[TestClient, ModelRuntime, dict],
) -> None:
    client, runtime, binding = local
    chat = create(client, binding)
    assert chat["messages"] == [] and chat["turns"] == 0
    data = turn(chat, "first")
    for malformed in (
        data | {"conversation_id": "x" * 36},
        data | {"messages": [{"role": [], "content": "first"}]},
    ):
        assert client.post(CHAT, json=malformed).status_code == 400
    other = runtime.store.create(PROFILE)
    for changed in (data | {"model": other["id"]}, data | {"revision": 2}):
        assert client.post(CHAT, json=changed).status_code == 409
    assert client.post(CHAT, json=data).status_code == 200
    assert client.post(CHAT, json=data).status_code == 409
    saved = client.get(f"{HISTORY}/{chat['id']}").json()
    assert saved["turns"] == 1
    runtime.store.put(binding["model"], PROFILE | {"expected_revision": 1})
    assert client.post(HISTORY, json=binding).status_code == 409
    assert (
        client.post(CHAT, json=turn(saved, "continue") | {"revision": 2}).status_code
        == 409
    )
    with closing(sqlite3.connect(runtime.store.directory / "monitor.sqlite3")) as db:
        assert db.execute("SELECT count(*) FROM calls").fetchone() == (1,)


def test_selected_delete_is_atomic_and_keeps_other_chats_and_monitor_content(
    local: tuple[TestClient, ModelRuntime, dict],
) -> None:
    client, runtime, binding = local
    first, keep, last = [create(client, binding) for _ in range(3)]
    response = client.post(
        CHAT, json=turn(first, "retained monitor body") | {"save_content": True}
    )
    assert response.status_code == 200
    selected = [first["id"], last["id"]]
    for body, status in (
        ({}, 400),
        ({"ids": []}, 400),
        ({"ids": [first["id"], []]}, 400),
        ({"ids": [first["id"], first["id"]]}, 400),
        ({"ids": [first["id"], str(uuid4())]}, 404),
    ):
        assert client.request("DELETE", HISTORY, json=body).status_code == status
        assert len(client.get(HISTORY).json()["items"]) == 3
    assert client.request("DELETE", HISTORY, json={"ids": selected}).json() == {
        "deleted": 2
    }
    rows = client.get(HISTORY).json()["items"]
    assert [r["id"] for r in rows] == [keep["id"]]
    for removed in selected:
        assert client.get(f"{HISTORY}/{removed}").status_code == 404
    content = Monitor(runtime.store.directory).content(response.json()["call_id"])
    assert content["messages"] == [{"role": "user", "content": "retained monitor body"}]


def test_delete_during_send_does_not_restore_chat_or_retry_call(
    local: tuple[TestClient, ModelRuntime, dict],
) -> None:
    client, runtime, binding = local
    chat = create(client, binding)
    started, release = Event(), Event()
    calls = []

    async def delayed(model: dict, data: dict, call_id: str) -> str:
        calls.append(call_id)
        started.set()
        assert await asyncio.to_thread(release.wait, 5)
        return "finished after deletion"

    runtime._request = delayed
    path = f"{HISTORY}/{chat['id']}"
    with ThreadPoolExecutor(1) as thread:
        pending = thread.submit(client.post, CHAT, json=turn(chat, "in flight"))
        try:
            assert started.wait(5)
            assert client.delete(path).status_code == 200
        finally:
            release.set()
        outcome = pending.result().json()
    assert (
        outcome["reply"] == "finished after deletion" and outcome["history_save_failed"]
    )
    assert calls == [outcome["call_id"]]
    assert client.get(path).status_code == 404


def test_overlapping_writers_preserve_first_committed_turn(
    local: tuple[TestClient, ModelRuntime, dict],
) -> None:
    client, runtime, binding = local
    chat = create(client, binding)
    other = ModelRuntime(ROOT, runtime.store, offline=True)
    other._request = runtime._request

    async def overlapping(model: dict, data: dict, call_id: str) -> str:
        result = await other.chat(turn(chat, "another window"))
        assert result["reply"] == "synthetic reply"
        return "late reply"

    runtime._request = overlapping
    outcome = client.post(CHAT, json=turn(chat, "first window")).json()
    assert outcome["reply"] == "late reply" and outcome["history_save_failed"]
    saved = client.get(f"{HISTORY}/{chat['id']}").json()
    assert saved["turns"] == 1 and saved["title"] == "another window"
    assert saved["messages"] == [
        {"role": "user", "content": "another window"},
        {"role": "assistant", "content": "synthetic reply"},
    ]
