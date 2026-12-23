"""OpenAI-compatible tool calls and text generation for the zoo."""

from dataclasses import dataclass, field
import json
import os

import httpx
from pydantic import BaseModel


class ModelUnavailable(RuntimeError):
    pass


def tool(name: str, description: str, arguments: type[BaseModel]) -> dict:
    return {
        "type": "function",
        "function": {"name": name, "description": description, "parameters": arguments.model_json_schema()},
    }


@dataclass(frozen=True)
class CompatibleModel:
    url: str
    name: str
    key: str = field(repr=False)

    @classmethod
    def from_environment(cls) -> "CompatibleModel | None":
        base = os.environ.get("LLM_BASE_URL", "").strip().rstrip("/")
        name = os.environ.get("LLM_MODEL", "").strip()
        key = os.environ.get("LLM_API_KEY", "").strip()
        if not (base and name and key):
            return None
        url = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        return cls(url, name, key)

    def call_tools(self, system: str, question: str, tools: list[dict], *, max_tokens: int = 512) -> list[tuple[str, dict]]:
        message = self._request_message(system, question, max_tokens=max_tokens, tools=tools)
        try:
            result = []
            for call in message["tool_calls"]:
                name = call["function"]["name"]
                arguments = json.loads(call["function"]["arguments"])
                if not isinstance(name, str) or not name or not isinstance(arguments, dict):
                    raise ValueError("Invalid tool call")
                result.append((name, arguments))
            if not result:
                raise ValueError("Missing tool calls")
            return result
        except (KeyError, TypeError, ValueError):
            raise ModelUnavailable("模型未返回有效的工具调用。") from None

    def complete(self, system: str, question: str, *, max_tokens: int = 1024) -> str:
        message = self._request_message(system, question, max_tokens=max_tokens)
        content = message.get("content")
        if not isinstance(content, str) or not content.strip():
            raise ModelUnavailable("模型未返回有效的回答文本。")
        return content.strip()

    def _request_message(
        self, system: str, question: str, *, max_tokens: int, tools: list[dict] | None = None
    ) -> dict:
        try:
            url = httpx.URL(self.url)
        except httpx.InvalidURL:
            raise ModelUnavailable("模型地址格式有误。") from None
        if url.scheme != "https" and not (url.scheme == "http" and url.host in {"localhost", "127.0.0.1", "::1"}):
            raise ModelUnavailable("模型地址需要 HTTPS 或本机地址。")
        if not url.host or url.userinfo or url.query or url.fragment:
            raise ModelUnavailable("模型地址格式有误。")

        data = {
            "model": self.name,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": question}],
            "max_tokens": max_tokens,
        }
        if tools is not None:
            data.update(tools=tools, tool_choice="required")
        is_aliyun = url.host.endswith(".aliyuncs.com")
        if is_aliyun and self.name.startswith("deepseek-v4.1-flash"):
            data["enable_thinking"] = False
        try:
            response = httpx.post(url, headers={"Authorization": f"Bearer {self.key}"}, json=data, timeout=httpx.Timeout(25, connect=5))
            response.raise_for_status()
            message = response.json()["choices"][0]["message"]
            if not isinstance(message, dict):
                raise ValueError("Invalid model message")
            return message
        except httpx.HTTPStatusError as exc:
            if is_aliyun:
                try:
                    code = exc.response.json().get("error", {}).get("code")
                except (AttributeError, ValueError):
                    code = None
                if code == "Arrearage":
                    raise ModelUnavailable("百炼模型服务因账户欠费暂停。") from None
            raise ModelUnavailable(f"模型接口返回 HTTP {exc.response.status_code}。") from None
        except httpx.RequestError:
            raise ModelUnavailable("模型连接超时或网络不可用。") from None
        except (IndexError, KeyError, TypeError, ValueError):
            message = "模型未返回有效的工具调用。" if tools is not None else "模型未返回有效的回答文本。"
            raise ModelUnavailable(message) from None
