import os
import time
from typing import Any

import redis
from fastapi import FastAPI, HTTPException
from langchain_community.chat_message_histories import RedisChatMessageHistory
from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.prompts import ChatPromptTemplate, MessagesPlaceholder
from langchain_core.runnables import RunnableLambda
from langchain_core.runnables.history import RunnableWithMessageHistory
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

POD_NAME = os.getenv("POD_NAME", "ai-service-local")
NODE_NAME = os.getenv("NODE_NAME", "local-node")
REDIS_URL = os.getenv("REDIS_URL", "redis://:labpass@redis-svc:6379/0")
MOCK_LLM = os.getenv("MOCK_LLM", "true").lower() in ("1", "true", "yes")
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_BASE_URL = os.getenv("OPENAI_BASE_URL", "")
HISTORY_TTL = int(os.getenv("HISTORY_TTL_SECONDS", "3600"))

app = FastAPI(title="k8s-fullstack-lab ai-service", version="1.0.0")


class AskRequest(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=128)
    prompt: str = Field(..., min_length=1, max_length=2000)


def get_session_history(session_id: str) -> RedisChatMessageHistory:
    return RedisChatMessageHistory(
        session_id=session_id,
        url=REDIS_URL,
        key_prefix="k8slab:ai:history:",
        ttl=HISTORY_TTL,
    )


def mock_llm_invoke(prompt_value: Any) -> AIMessage:
    """内置 Mock LLM：无需真实 API Key，完整走通 LangChain + Redis 多轮记忆链路。"""
    time.sleep(0.12)
    messages = prompt_value.to_messages()
    human_msgs = [m.content for m in messages if isinstance(m, HumanMessage)]
    current_prompt = human_msgs[-1] if human_msgs else ""
    prior_turns = human_msgs[:-1]

    if prior_turns:
        recap = " -> ".join(t[:40] for t in prior_turns[-3:])
        reply = (
            f"[Mock-LLM @ {POD_NAME} ({NODE_NAME})] "
            f"已从 Redis 恢复 {len(prior_turns)} 轮历史记忆（前情：{recap}）。"
            f"当前收到：「{current_prompt}」，本轮摘要已同步写入 Redis。"
        )
    else:
        reply = (
            f"[Mock-LLM @ {POD_NAME} ({NODE_NAME})] "
            f"这是该会话的第 1 轮对话。已记录你的问题：「{current_prompt}」并持久化到 Redis，"
            f"下次请求即使路由到其他 Python Pod 也能连续记忆。"
        )
    return AIMessage(content=reply)


def build_chain() -> RunnableWithMessageHistory:
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                "你是运行在 Kubernetes 集群上的无状态 AI 摘要助手，请结合 Redis 历史上下文用简洁中文回答。",
            ),
            MessagesPlaceholder(variable_name="history"),
            ("human", "{input}"),
        ]
    )
    if MOCK_LLM or not OPENAI_API_KEY:
        model = RunnableLambda(mock_llm_invoke)
    else:
        kwargs: dict[str, Any] = {"model": OPENAI_MODEL, "api_key": OPENAI_API_KEY, "temperature": 0.3}
        if OPENAI_BASE_URL:
            kwargs["base_url"] = OPENAI_BASE_URL
        model = ChatOpenAI(**kwargs)

    return RunnableWithMessageHistory(
        prompt | model,
        get_session_history,
        input_messages_key="input",
        history_messages_key="history",
    )


chain = build_chain()


def serialize_history(session_id: str) -> list[dict[str, str]]:
    hist = get_session_history(session_id)
    return [
        {"role": "user" if isinstance(m, HumanMessage) else "assistant", "content": str(m.content)}
        for m in hist.messages
    ]


@app.get("/healthz")
def healthz() -> dict[str, Any]:
    redis_ok = False
    try:
        r = redis.from_url(REDIS_URL, socket_connect_timeout=2, socket_timeout=2)
        redis_ok = bool(r.ping())
    except Exception:
        redis_ok = False
    return {
        "status": "ok" if redis_ok else "degraded",
        "redis_ok": redis_ok,
        "mock_llm": MOCK_LLM or not OPENAI_API_KEY,
        "ai_pod_name": POD_NAME,
        "ai_node_name": NODE_NAME,
    }


@app.post("/ask")
def ask(req: AskRequest) -> dict[str, Any]:
    try:
        result = chain.invoke(
            {"input": req.prompt},
            config={"configurable": {"session_id": req.session_id}},
        )
        history = serialize_history(req.session_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"ai chain error: {exc}") from exc

    return {
        "session_id": req.session_id,
        "reply": str(result.content),
        "history_count": len(history),
        "history": history,
        "mock_mode": MOCK_LLM or not OPENAI_API_KEY,
        "ai_pod_name": POD_NAME,
        "ai_node_name": NODE_NAME,
    }


@app.get("/history/{session_id}")
def get_history(session_id: str) -> dict[str, Any]:
    history = serialize_history(session_id)
    return {
        "session_id": session_id,
        "history_count": len(history),
        "history": history,
        "ai_pod_name": POD_NAME,
        "ai_node_name": NODE_NAME,
    }


@app.delete("/history/{session_id}")
def clear_history(session_id: str) -> dict[str, Any]:
    get_session_history(session_id).clear()
    return {"session_id": session_id, "cleared": True, "ai_pod_name": POD_NAME}
