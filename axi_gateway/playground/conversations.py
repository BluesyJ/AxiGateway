"""Current-user encrypted Playground history in the original chats schema."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from time import time_ns
from uuid import uuid4

from axi_gateway.access.policy import PolicyError
from axi_gateway.playground.models import ModelStore


def _seal(value: object) -> bytes:
    import win32crypt

    try:
        return win32crypt.CryptProtectData(
            json.dumps(value, ensure_ascii=False).encode(),
            "Playground chat",
            None,
            None,
            None,
            1,
        )
    except Exception:
        raise PolicyError(503, "conversation_store_unavailable") from None


def _open(blob: bytes) -> dict | list:
    import win32crypt

    try:
        return json.loads(win32crypt.CryptUnprotectData(blob, None, None, None, 1)[1])
    except Exception:
        raise PolicyError(503, "conversation_store_unavailable") from None


def _utc(timestamp_ns: int) -> str:
    seconds, nanoseconds = divmod(timestamp_ns, 1_000_000_000)
    return (
        datetime.fromtimestamp(seconds, UTC)
        .replace(microsecond=nanoseconds // 1000)
        .isoformat()
    )


class Conversations:
    """Read summaries separately from transcripts and commit mutations atomically."""

    def __init__(self, directory: Path) -> None:
        self.path = directory / "conversations.sqlite3"

    @contextmanager
    def _db(self) -> Iterator[sqlite3.Connection]:
        try:
            with closing(sqlite3.connect(self.path, timeout=3)) as db, db:
                db.row_factory = sqlite3.Row
                db.execute(
                    "CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, "
                    "model TEXT NOT NULL, revision INTEGER NOT NULL, "
                    "updated INTEGER NOT NULL, turns INTEGER NOT NULL, "
                    "label BLOB NOT NULL, transcript BLOB NOT NULL)"
                )
                yield db
        except sqlite3.Error:
            raise PolicyError(503, "conversation_store_unavailable") from None

    @staticmethod
    def _summary(row: sqlite3.Row) -> dict:
        return (
            {key: row[key] for key in ("id", "model", "revision", "turns")}
            | _open(row["label"])
            | {"updated_at": _utc(row["updated"])}
        )

    def list(self) -> list[dict]:
        """List summaries with most recently updated conversations first."""
        with self._db() as db:
            return [
                self._summary(row)
                for row in db.execute(
                    "SELECT id, model, revision, updated, turns, label FROM chats "
                    "ORDER BY updated DESC, id"
                )
            ]

    def create(self, model: dict) -> dict:
        """Create an empty transcript pinned to a model profile revision."""
        chat_id, updated = str(uuid4()), time_ns()
        label = {"name": ModelStore.public(model)["name"], "title": "新对话"}
        with self._db() as db:
            db.execute(
                "INSERT INTO chats (id, model, revision, updated, turns, label, "
                "transcript) VALUES (?,?,?,?,0,?,?)",
                (
                    chat_id,
                    model["id"],
                    model["revision"],
                    updated,
                    _seal(label),
                    _seal([]),
                ),
            )
        return {
            **label,
            "id": chat_id,
            "model": model["id"],
            "revision": model["revision"],
            "turns": 0,
            "updated_at": _utc(updated),
            "messages": [],
        }

    def get(self, chat_id: str) -> dict:
        """Read and decrypt one complete conversation."""
        with self._db() as db:
            row = db.execute("SELECT * FROM chats WHERE id=?", (chat_id,)).fetchone()
        if row is None:
            raise PolicyError(404, "conversation_not_found")
        return self._summary(row) | {"messages": _open(row["transcript"])}

    def append(self, chat: dict, prompt: str, reply: str) -> dict:
        """Store a finished turn only if its starting transcript is still current."""
        messages = [
            *chat["messages"],
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": reply},
        ]
        title = chat["title"] if chat["turns"] else " ".join(prompt.split())[:48]
        updated = time_ns()
        with self._db() as db:
            changed = db.execute(
                "UPDATE chats SET turns=turns+1, updated=?, label=?, transcript=? "
                "WHERE id=? AND turns=?",
                (
                    updated,
                    _seal({"name": chat["name"], "title": title}),
                    _seal(messages),
                    chat["id"],
                    chat["turns"],
                ),
            )
            if not changed.rowcount:
                raise PolicyError(409, "conversation_changed")
        return {
            **{key: chat[key] for key in ("id", "model", "revision", "name")},
            "title": title,
            "turns": chat["turns"] + 1,
            "updated_at": _utc(updated),
        }

    def delete(self, chat_ids: list[str]) -> None:
        """Delete the selection together, rolling back if any ID is missing."""
        with self._db() as db:
            db.execute("PRAGMA secure_delete=ON")
            changed = db.executemany(
                "DELETE FROM chats WHERE id=?", ((chat_id,) for chat_id in chat_ids)
            )
            if changed.rowcount != len(chat_ids):
                raise PolicyError(404, "conversation_not_found")
