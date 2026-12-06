"""Per-teacher AI credentials encrypted with a server-owned key."""

import base64
import os
import secrets
from contextlib import suppress
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import UUID

from Crypto.Cipher import AES
from sqlalchemy import Connection, RowMapping, delete, insert, select

from studio.ai_questions import GenerationLimit, QuestionGenerator, default_model
from studio.errors import ApiError
from studio.schemas import AIProvider, AISettingsIn, AISettingsOut
from studio.tables import teacher_ai_settings as settings

SETTINGS_KEY = "studio.ai_settings"
_NONCE_LENGTH = 12
_TAG_LENGTH = 16


class TeacherAISettings:
    def __init__(
        self,
        key_path: Path,
        limit: GenerationLimit,
        fallback: AISettingsOut,
        configured_key: str | None,
    ) -> None:
        self._key_path = key_path
        self._limit = limit
        self._fallback = fallback
        self._configured_key = None
        if configured_key:
            try:
                key = base64.urlsafe_b64decode(configured_key)
            except ValueError:
                key = b""
            if len(key) != 32:
                raise ValueError("STUDIO_AI_SETTINGS_ENCRYPTION_KEY must encode 32 bytes.")
            self._configured_key = key

    def read(self, conn: Connection, teacher_id: UUID) -> RowMapping | None:
        return (
            conn.execute(select(settings).where(settings.c.teacher_id == teacher_id))
            .mappings()
            .first()
        )

    def describe(self, row: RowMapping | None) -> AISettingsOut:
        if row is None:
            return self._fallback
        return AISettingsOut(
            provider=row.provider,
            model=row.model or default_model(row.provider),
            source="teacher",
        )

    def save(self, conn: Connection, teacher_id: UUID, data: AISettingsIn) -> AISettingsOut:
        existing = self.read(conn, teacher_id)
        if data.api_key is None:
            if existing is None or existing.provider != data.provider:
                raise ApiError(
                    422, "api_key_required", "Enter an API key for this provider.", "apiKey"
                )
            encrypted = existing.encrypted_key
        else:
            encrypted = self._encrypt(teacher_id, data.provider, data.api_key)
        self.reset(conn, teacher_id)
        conn.execute(
            insert(settings).values(
                teacher_id=teacher_id,
                provider=data.provider,
                model=data.model,
                encrypted_key=encrypted,
            )
        )
        return AISettingsOut(
            provider=data.provider,
            model=data.model or default_model(data.provider),
            source="teacher",
        )

    def reset(self, conn: Connection, teacher_id: UUID) -> AISettingsOut:
        conn.execute(delete(settings).where(settings.c.teacher_id == teacher_id))
        return self._fallback

    def generator(self, teacher_id: UUID, row: RowMapping) -> QuestionGenerator:
        try:
            data = base64.b64decode(row.encrypted_key, validate=True)
            cipher = AES.new(self._key(create=False), AES.MODE_GCM, nonce=data[:_NONCE_LENGTH])
            cipher.update(_associated_data(teacher_id, row.provider))
            key = cipher.decrypt_and_verify(
                data[_NONCE_LENGTH + _TAG_LENGTH :],
                data[_NONCE_LENGTH : _NONCE_LENGTH + _TAG_LENGTH],
            ).decode("ascii")
        except (
            ValueError,
            OSError,
        ):
            raise _storage_error() from None
        return QuestionGenerator(row.provider, key, model=row.model, limit=self._limit)

    def _encrypt(self, teacher_id: UUID, provider: AIProvider, key: str) -> str:
        try:
            nonce = secrets.token_bytes(_NONCE_LENGTH)
            cipher = AES.new(self._key(create=True), AES.MODE_GCM, nonce=nonce)
            cipher.update(_associated_data(teacher_id, provider))
            encrypted, tag = cipher.encrypt_and_digest(key.encode("ascii"))
            return base64.b64encode(nonce + tag + encrypted).decode("ascii")
        except (
            ValueError,
            OSError,
        ):
            raise _storage_error() from None

    def _key(self, *, create: bool) -> bytes:
        if self._configured_key is not None:
            return self._configured_key
        if create and not self._key_path.exists():
            self._key_path.parent.mkdir(parents=True, exist_ok=True)
            # Publish a fully written mode-0600 file without replacing a concurrent key.
            with NamedTemporaryFile(dir=self._key_path.parent) as temp:
                temp.write(secrets.token_bytes(32))
                temp.flush()
                os.fsync(temp.fileno())
                with suppress(FileExistsError):
                    os.link(temp.name, self._key_path)
        if self._key_path.stat().st_mode & 0o077:
            raise ValueError("AI encryption key file must be private.")
        key = self._key_path.read_bytes()
        if len(key) != 32:
            raise ValueError("Invalid AI encryption key file.")
        return key


def _associated_data(teacher_id: UUID, provider: AIProvider) -> bytes:
    return f"studio-ai-v1:{teacher_id}:{provider}".encode("ascii")


def _storage_error() -> ApiError:
    return ApiError(
        503, "ai_unavailable", "AI settings are unavailable. Check the server's encryption key."
    )
