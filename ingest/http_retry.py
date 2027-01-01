"""Shared HTTP retry helpers with Retry-After support and jittered exponential backoff."""

from __future__ import annotations

import logging
import random
import time
from typing import Any

import httpx

TRANSIENT_STATUS_CODES = {408, 425, 429, 500, 502, 503, 504}


def _compute_backoff_seconds(
    attempt: int,
    *,
    base_delay_seconds: float,
    max_delay_seconds: float,
    response: httpx.Response | None = None,
) -> float:
    retry_after_raw = response.headers.get("Retry-After") if response is not None else None
    if retry_after_raw:
        try:
            retry_after = float(retry_after_raw.strip())
            if retry_after > 0:
                return min(max(retry_after, base_delay_seconds), 120.0)
        except ValueError:
            pass
    exp_delay = min(max_delay_seconds, base_delay_seconds * (2 ** (attempt - 1)))
    return exp_delay + random.uniform(0.25, 1.75)


def request_with_retry(
    client: httpx.Client,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    max_retries: int = 7,
    base_delay_seconds: float = 3.0,
    max_delay_seconds: float = 60.0,
    logger: logging.Logger | None = None,
    source_name: str = "HTTP",
) -> httpx.Response:
    """Execute a GET request retrying on 429/5xx responses and transient network resets."""
    for attempt in range(1, max_retries + 1):
        resp: httpx.Response | None = None
        try:
            resp = client.get(url, params=params)
            if resp.status_code in TRANSIENT_STATUS_CODES:
                raise httpx.HTTPStatusError(
                    f"Transient HTTP {resp.status_code}",
                    request=resp.request,
                    response=resp,
                )
            resp.raise_for_status()
            return resp
        except (httpx.RequestError, httpx.HTTPStatusError) as exc:
            if attempt == max_retries:
                raise
            if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None:
                if exc.response.status_code not in TRANSIENT_STATUS_CODES:
                    raise
                resp = exc.response
            wait_s = _compute_backoff_seconds(
                attempt,
                base_delay_seconds=base_delay_seconds,
                max_delay_seconds=max_delay_seconds,
                response=resp,
            )
            if logger is not None:
                logger.warning(
                    "%s request failed (attempt %d/%d): %s. Retrying in %.1fs...",
                    source_name,
                    attempt,
                    max_retries,
                    exc,
                    wait_s,
                )
            time.sleep(wait_s)
    raise RuntimeError(f"{source_name} request exhausted {max_retries} attempts")


def request_json_with_retry(
    client: httpx.Client,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    max_retries: int = 7,
    base_delay_seconds: float = 3.0,
    max_delay_seconds: float = 60.0,
    expected_type: type | tuple[type, ...] | None = None,
    logger: logging.Logger | None = None,
    source_name: str = "HTTP",
) -> Any:
    """Execute a GET request returning parsed JSON with retries on network/JSON errors."""
    for attempt in range(1, max_retries + 1):
        resp: httpx.Response | None = None
        try:
            resp = client.get(url, params=params)
            if resp.status_code in TRANSIENT_STATUS_CODES:
                raise httpx.HTTPStatusError(
                    f"Transient HTTP {resp.status_code}",
                    request=resp.request,
                    response=resp,
                )
            resp.raise_for_status()
            payload = resp.json()
            if expected_type is not None and not isinstance(payload, expected_type):
                raise ValueError(f"Unexpected {source_name} JSON payload type: {type(payload)}")
            return payload
        except (httpx.RequestError, httpx.HTTPStatusError, ValueError) as exc:
            if attempt == max_retries:
                raise
            if isinstance(exc, httpx.HTTPStatusError) and exc.response is not None:
                if exc.response.status_code not in TRANSIENT_STATUS_CODES:
                    raise
                resp = exc.response
            wait_s = _compute_backoff_seconds(
                attempt,
                base_delay_seconds=base_delay_seconds,
                max_delay_seconds=max_delay_seconds,
                response=resp,
            )
            if logger is not None:
                logger.warning(
                    "%s request failed (attempt %d/%d): %s. Retrying in %.1fs...",
                    source_name,
                    attempt,
                    max_retries,
                    exc,
                    wait_s,
                )
            time.sleep(wait_s)
    raise RuntimeError(f"{source_name} JSON request exhausted {max_retries} attempts")
