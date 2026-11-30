"""Same-origin model management and bounded text conversations."""

import asyncio
import re
import sqlite3

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from axi_gateway.access.policy import PolicyError
from axi_gateway.playground.conversations import Conversations
from axi_gateway.playground.model_runtime import ModelRuntime
from axi_gateway.playground.models import ModelStore
from axi_gateway.playground.monitor_queries import MonitorQueries


def _valid_chat_id(value: object) -> bool:
    return isinstance(value, str) and bool(
        re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", value)
    )


def chat_input(data: dict) -> dict:
    """Allow text conversation fields only, with no caller-controlled routing."""
    if (
        set(data) - {"save_content", "conversation_id"}
        != {"model", "revision", "messages", "max_tokens"}
        or ("conversation_id" in data and not _valid_chat_id(data["conversation_id"]))
        or ("save_content" in data and type(data["save_content"]) is not bool)
        or type(data["revision"]) is not int
        or data["revision"] < 1
        or not isinstance(data["model"], str)
        or not 1 <= len(data["model"]) <= 64
        or type(data["max_tokens"]) is not int
        or not 1 <= data["max_tokens"] <= 4096
        or not isinstance(data["messages"], list)
        or not 1 <= len(data["messages"]) <= 32
    ):
        raise PolicyError(400, "invalid_chat_request")
    for message in data["messages"]:
        if (
            not isinstance(message, dict)
            or set(message) != {"role", "content"}
            or message["role"] not in ("system", "user", "assistant")
            or not isinstance(message["content"], str)
            or not message["content"]
        ):
            raise PolicyError(400, "invalid_chat_request")
    if data["messages"][-1]["role"] != "user":
        raise PolicyError(400, "invalid_chat_request")
    return data


def model_routes(store: ModelStore, runtime: ModelRuntime) -> list[Route]:
    """Expose model metadata and write-only keys on the local Playground."""
    from axi_gateway.playground.server import body

    async def models(request: Request) -> JSONResponse:
        if request.method == "GET":
            return JSONResponse({"models": await asyncio.to_thread(store.list)})
        value = await body(request)
        return JSONResponse(await asyncio.to_thread(store.create, value), 201)

    async def change(request: Request) -> JSONResponse:
        data = await body(request)
        model_id = request.path_params["model_id"]
        async with runtime.lock:
            if request.method == "DELETE":
                if set(data) != {"expected_revision"}:
                    raise PolicyError(400, "invalid_model_config")
                await asyncio.to_thread(
                    store.delete, model_id, data["expected_revision"]
                )
                await runtime.close()
                return JSONResponse({"deleted": True})
            result = await asyncio.to_thread(store.put, model_id, data)
            await runtime.close()
            return JSONResponse(result)

    async def chat(request: Request) -> JSONResponse:
        return JSONResponse(await runtime.chat(chat_input(await body(request, 262144))))

    history = Conversations(store.directory)

    async def conversations(request: Request) -> JSONResponse:
        if request.method == "GET":
            return JSONResponse({"items": await asyncio.to_thread(history.list)})
        data = await body(request, 262144)
        if request.method == "DELETE":
            ids = data.get("ids")
            if (
                set(data) != {"ids"}
                or not isinstance(ids, list)
                or not ids
                or not all(_valid_chat_id(value) for value in ids)
                or len(set(ids)) != len(ids)
            ):
                raise PolicyError(400, "invalid_conversation_selection")
            await asyncio.to_thread(history.delete, ids)
            return JSONResponse({"deleted": len(ids)})
        if (
            set(data) != {"model", "revision"}
            or not isinstance(data["model"], str)
            or not 1 <= len(data["model"]) <= 64
            or type(data["revision"]) is not int
            or data["revision"] < 1
        ):
            raise PolicyError(400, "invalid_chat_request")
        async with runtime.lock:
            model = await asyncio.to_thread(store.selected, data["model"])
            if model["revision"] != data["revision"]:
                raise PolicyError(409, "model_configuration_changed")
            return JSONResponse(await asyncio.to_thread(history.create, model), 201)

    async def conversation(request: Request) -> JSONResponse:
        chat_id = request.path_params["chat_id"]
        if not _valid_chat_id(chat_id):
            raise PolicyError(400, "invalid_conversation_id")
        if request.method == "DELETE":
            await asyncio.to_thread(history.delete, [chat_id])
            return JSONResponse({"deleted": True})
        return JSONResponse(await asyncio.to_thread(history.get, chat_id))

    queries = MonitorQueries(store)

    async def records(request: Request) -> JSONResponse:
        try:
            if request.path_params:
                content = request.query_params.get("content", "0")
                if content not in {"0", "1"}:
                    raise ValueError
                value = await asyncio.to_thread(
                    queries.detail,
                    **request.path_params,
                    include_content=content == "1",
                )
            else:
                value = await asyncio.to_thread(queries.query, request.query_params)
            return JSONResponse(value)
        except (ValueError, TypeError):
            raise PolicyError(400, "invalid_monitor_query") from None
        except (sqlite3.Error, OSError):
            raise PolicyError(503, "monitor_unavailable") from None

    async def audit(request: Request) -> JSONResponse:
        try:
            page = int(request.query_params.get("page", "1"))
            if not 1 <= page <= 100000:
                raise ValueError
        except ValueError:
            raise PolicyError(400, "invalid_monitor_query") from None
        rows = await asyncio.to_thread(store.audit)
        return JSONResponse(
            dict(
                items=rows[(page - 1) * 20 : page * 20],
                total=len(rows),
                page=page,
                size=20,
            )
        )

    return [
        Route("/api/local/models", models, methods=["GET", "POST"]),
        Route("/api/local/models/{model_id}", change, methods=["PUT", "DELETE"]),
        Route(
            "/api/local/conversations", conversations, methods=["GET", "POST", "DELETE"]
        ),
        Route(
            "/api/local/conversations/{chat_id}",
            conversation,
            methods=["GET", "DELETE"],
        ),
        Route("/api/local/chat", chat, methods=["POST"]),
        Route("/api/local/records", records, methods=["GET"]),
        Route("/api/local/records/{model_id}/{call_id}", records, methods=["GET"]),
        Route("/api/local/audit", audit, methods=["GET"]),
    ]
