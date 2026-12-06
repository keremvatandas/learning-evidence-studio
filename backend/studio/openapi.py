"""The OpenAPI document, built from the API handlers and their pydantic models, and its UI."""

import inspect
import json
import re
import tomllib
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path
from typing import Any, Literal

from flask import Blueprint, Flask, Response, abort, current_app, send_from_directory
from pydantic import BaseModel
from pydantic.alias_generators import to_camel, to_pascal
from pydantic.json_schema import JsonSchemaMode, models_json_schema
from swagger_ui_bundle import swagger_ui_path  # type: ignore[import-untyped]

from studio.error_handlers import API_PREFIX
from studio.lifecycle import ALLOWED_ACTIONS, Action, State

# ponytail: OpenAPI 3.0, because the Swagger UI that swagger-ui-bundle ships (4.15.5) does
# not read 3.1. Moving to 3.1 means serving Swagger UI 5, e.g. from npm's swagger-ui-dist.
OPENAPI_VERSION = "3.0.3"
DOCUMENT = Path(__file__).resolve().parents[2] / "docs" / "openapi.json"
_PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"
_KEY = "studio.openapi"
_ATTRIBUTE = "openapi_operation"

# Every error code the API answers with: (status, when). Worded from the raising code.
ERRORS: dict[str, tuple[int, str]] = {
    "bad_request": (400, "The body is not valid JSON."),
    "csrf_failed": (
        403,
        "A write without a live session or the matching `X-CSRF-Token`, or whose "
        "session was replaced or deleted while the request was in flight.",
    ),
    "invalid_credentials": (
        401,
        "The email has no account or the password is wrong; the answer does not say which.",
    ),
    "invalid_student_code": (401, "The student sign-in code is invalid, expired or already used."),
    "registration_closed": (403, "Teacher registration is limited to administrators."),
    "student_answers_exist": (409, "The interview contains saved student answers."),
    "student_session_active": (
        409,
        "The interview has an active student session on another device.",
    ),
    "copy_id_in_use": (409, "The copy UUID already names a different assessment."),
    "ai_auth_failed": (503, "The provider refused the configured credentials."),
    "ai_quota_exceeded": (503, "The provider refused the request due to quota or billing."),
    "ai_model_unavailable": (503, "The provider rejected the model request."),
    "api_key_required": (422, "A new provider configuration requires its API key."),
    "not_signed_in": (401, "The active session does not have the role required by this operation."),
    "not_found": (
        404,
        "A path id is not a UUID, does not exist, or belongs to another teacher.",
    ),
    "invalid_state": (409, "The assessment's state does not allow the request."),
    "stale_revision": (409, "The request's `revision` is not the stored one; nothing changed."),
    "email_taken": (409, "An account with this email already exists; `field` is `email`."),
    "unanswered_questions": (
        409,
        "`confirmSkipped` is false while questions have no answer; nothing changed.",
    ),
    "request_entity_too_large": (413, "The body is larger than 64 KiB."),
    "too_many_attempts": (
        429,
        "Five failed sign-ins for this email within 15 minutes, counted in the server "
        "process's memory; sign-in for it is refused until the oldest is 15 minutes old.",
    ),
    "validation_error": (
        422,
        "A value breaks a schema or domain rule; `field` is the dotted path of the first "
        "invalid value (absent when the whole body has the wrong shape).",
    ),
    "internal_error": (500, "Unexpected; details are logged on the server only."),
    "ai_unavailable": (
        503,
        "The configured provider could not produce valid questions, "
        "the generation limit was reached, or AI generation is disabled.",
    ),
    "busy": (
        503,
        "SQLite reported the database busy or locked; it waits up to its busy timeout (5 s "
        "by default) before it does. Only those two errors are mapped. Writes meet it while "
        "another write holds the lock; reads rarely, as WAL lets them run beside a writer. "
        "Retry.",
    ),
}

# Swagger UI groups operations by tag in this order, each in document (route) order.
TAGS = {
    "Settings": "The signed-in teacher's AI provider preferences.",
    "Student": "A student session scoped to one assessment.",
    "Session": "The device session and its CSRF token; registering, signing in and out.",
    "Assessments": "The signed-in teacher's assessments: the list and deleting one.",
    "Setup": "Creating the assessment, editing it and approving its question set.",
    "Interview": "The student's answers and the end of the interview.",
    "Report": "The teacher's evidence report and per-goal decisions.",
    "Service": "Health and this document.",
}

_ERROR_SCHEMA = {
    "type": "object",
    "description": "Every error body. `code` is the contract; `message` is for people.",
    "required": ["code", "message"],
    "properties": {
        "code": {"type": "string"},
        "message": {"type": "string"},
        "field": {"type": "string"},
    },
    "additionalProperties": False,
}
_SECURITY_SCHEMES = {
    "sessionCookie": {"type": "apiKey", "in": "cookie", "name": "studio_session"},
    "csrfToken": {"type": "apiKey", "in": "header", "name": "X-CSRF-Token"},
}

SessionUse = Literal["none", "optional", "required", "teacher", "student"]
# The `$ref` of each model in the mode it is used in: a model read and written can have a
# schema each way (different aliases), and each use must point at its own.
Refs = dict[tuple[type[BaseModel], JsonSchemaMode], str]


@dataclass(frozen=True)
class Operation:
    """What the document says about one handler; it changes nothing about how it runs."""

    operation_id: str
    tag: str
    request: type[BaseModel] | None
    response: type[BaseModel] | None  # None: no body for 204, any JSON object otherwise
    statuses: tuple[int, ...]
    states: tuple[State, ...]  # where the request is allowed; empty: not about an assessment
    session: SessionUse
    errors: tuple[str, ...]  # codes beyond the ones every operation of its kind can answer


def operation[F: Callable[..., object]](
    *,
    tag: str,
    request: type[BaseModel] | None = None,
    response: type[BaseModel] | None = None,
    statuses: tuple[int, ...] = (200,),
    action: Action | None = None,
    session: SessionUse = "teacher",
    errors: tuple[str, ...] = (),
) -> Callable[[F], F]:
    """Describe a handler for the OpenAPI document; the states come from the lifecycle."""
    unknown = set(errors) - set(ERRORS)
    if unknown:
        raise ValueError(f"Undocumented error codes: {sorted(unknown)}")
    if tag not in TAGS:
        raise ValueError(f"Undeclared tag: {tag}")
    states = tuple(state for state in State if action in ALLOWED_ACTIONS[state])

    def describe(view: F) -> F:
        name = getattr(view, "__name__", "")
        meta = Operation(to_camel(name), tag, request, response, statuses, states, session, errors)
        setattr(view, _ATTRIBUTE, meta)
        return view

    return describe


def operation_of(view: Callable[..., object]) -> Operation | None:
    """Return the description attached to a view function, if any."""
    meta: Operation | None = getattr(view, _ATTRIBUTE, None)
    return meta


def build_spec(app: Flask) -> dict[str, Any]:
    """Build the OpenAPI document for every route of the `api` blueprint, in route order."""
    routes = []
    for rule in app.url_map.iter_rules():
        if not rule.endpoint.startswith("api."):
            continue
        view = app.view_functions[rule.endpoint]
        meta = operation_of(view)
        if meta is None:
            raise ValueError(f"{rule.endpoint} has no @operation description.")
        for method in sorted((rule.methods or set()) - {"HEAD", "OPTIONS"}):
            routes.append((rule.rule, method, view, meta))
    schemas, refs = _schemas(meta for *_, meta in routes)
    paths: dict[str, dict[str, Any]] = {}
    for pattern, method, view, meta in routes:
        path, parameters = _path(pattern)
        paths.setdefault(path, {})[method.lower()] = _operation(
            view, meta, method, parameters, refs
        )
    project = tomllib.loads(_PYPROJECT.read_text())["project"]
    return {
        "openapi": OPENAPI_VERSION,
        "info": {
            "title": project["description"],
            "version": project["version"],
            "description": (
                "The JSON API of the studio. Conventions (session, CSRF, revisions, the order "
                "of checks and errors) are described in `docs/api.md`."
            ),
        },
        "servers": [{"url": API_PREFIX}],
        "tags": [{"name": name, "description": text} for name, text in TAGS.items()],
        "paths": paths,
        "components": {
            "schemas": {**schemas, "Error": _ERROR_SCHEMA},
            "responses": {to_pascal(code): _error_response([code]) for code in ERRORS},
            "securitySchemes": _SECURITY_SCHEMES,
        },
    }


def render(spec: dict[str, Any]) -> str:
    """Serialize the document the same way every time (key order is build order)."""
    return json.dumps(spec, indent=2, ensure_ascii=False) + "\n"


def _path(rule: str) -> tuple[str, list[dict[str, Any]]]:
    """Turn `/api/a/<uuid:a_id>` into `/a/{aId}` and its path parameters."""
    parameters = []

    def placeholder(match: re.Match[str]) -> str:
        converter, name = match[1], to_camel(match[2])
        if converter != "uuid":
            raise ValueError(f"No schema for the `{converter}` converter in {rule}.")
        parameters.append(
            {
                "name": name,
                "in": "path",
                "required": True,
                "description": "A value that is not a UUID answers `404`.",
                "schema": {"type": "string", "format": "uuid"},
            }
        )
        return f"{{{name}}}"

    return re.sub(r"<(?:(\w+):)?(\w+)>", placeholder, rule.removeprefix(API_PREFIX)), parameters


def _schemas(metas: Iterable[Operation]) -> tuple[dict[str, Any], Refs]:
    """Return the component schemas and the `$ref` of each request and response model."""
    wanted: dict[tuple[type[BaseModel], JsonSchemaMode], None] = {}
    for meta in metas:
        if meta.request is not None:
            wanted[meta.request, "validation"] = None
        if meta.response is not None:
            wanted[meta.response, "serialization"] = None
    refs, document = models_json_schema(
        list(wanted), by_alias=True, ref_template="#/components/schemas/{model}"
    )
    defs = document["$defs"]
    schemas = {
        name: to_openapi_30(schema, defs, f"#/components/schemas/{name}")
        for name, schema in defs.items()
    }
    return schemas, {key: refs[key]["$ref"] for key in wanted}


# Keywords pydantic emits that mean the same in OpenAPI 3.0. Anything else is converted
# below or refused, so a model change cannot slip 2020-12 into the document unnoticed.
_SAME_IN_30 = frozenset(
    {
        "type",
        "format",
        "enum",
        "description",
        "default",
        "required",
        "minLength",
        "maxLength",
        "pattern",
        "writeOnly",
        "minItems",
        "maxItems",
        "minimum",
        "maximum",
        "$ref",
    }
)


def to_openapi_30(schema: dict[str, Any], defs: dict[str, Any], pointer: str) -> dict[str, Any]:
    """Rewrite pydantic's JSON Schema 2020-12 as OpenAPI 3.0; raise on what has no 3.0 form.

    `defs` are the raw component schemas, for inlining a nullable reference; `pointer` is
    where `schema` sits in the document, for the error message.
    """
    node: dict[str, Any] = {}
    nullable: dict[str, Any] = {}
    for key, value in schema.items():
        at = f"{pointer}/{key}"
        if key == "title":  # pydantic derives it from the name it sits under: no news
            continue
        if key == "properties":
            node[key] = {
                name: to_openapi_30(sub, defs, f"{at}/{name}") for name, sub in value.items()
            }
        elif key == "items":
            node[key] = to_openapi_30(value, defs, at)
        elif key == "additionalProperties" and value is False:
            node[key] = value
        elif key == "const":
            node["enum"] = [value]
        elif key == "anyOf":
            nullable = _nullable(value, defs, at)
        elif key in _SAME_IN_30:
            node[key] = value
        else:
            raise ValueError(f"No OpenAPI 3.0 form for `{key}` at {at}")
    node = {**nullable, **node}  # the field's own description wins over the inlined one
    if "$ref" in node and len(node) > 1:  # 3.0 ignores every sibling of a `$ref`
        node = {"allOf": [{"$ref": node.pop("$ref")}], **node}
    return node


def _nullable(options: list[dict[str, Any]], defs: dict[str, Any], at: str) -> dict[str, Any]:
    """Turn `X or null` into X with `nullable: true`, the only `anyOf` pydantic emits here.

    In 3.0 `nullable` only acts next to `type` in the same schema, so a referenced X is
    inlined, and an enum lists `null` among its values.
    """
    rest = [option for option in options if option != {"type": "null"}]
    if len(rest) != 1 or len(rest) == len(options):
        raise ValueError(f"No OpenAPI 3.0 form for this `anyOf` at {at}")
    (only,) = rest
    if set(only) == {"$ref"}:
        name = only["$ref"].rsplit("/", 1)[-1]
        target = to_openapi_30(defs[name], defs, f"#/components/schemas/{name}")
    else:
        target = to_openapi_30(only, defs, f"{at}/0")
    if "enum" in target:
        target["enum"] = [*target["enum"], None]
    return {**target, "nullable": True}


def _operation(
    view: Callable[..., object],
    meta: Operation,
    method: str,
    parameters: list[dict[str, Any]],
    refs: Refs,
) -> dict[str, Any]:
    summary, _, details = (inspect.getdoc(view) or "").partition("\n")
    write = method not in ("GET", "HEAD", "OPTIONS")
    item: dict[str, Any] = {
        "tags": [meta.tag],
        "operationId": meta.operation_id,
        "summary": summary.strip(),
        "description": "\n\n".join(part for part in (details.strip(), _states(meta)) if part),
    }
    if parameters:
        item["parameters"] = parameters
    if meta.request is not None:
        item["requestBody"] = {
            "required": True,
            "content": {"application/json": {"schema": {"$ref": refs[meta.request, "validation"]}}},
        }
    item["responses"] = _responses(meta, write, bool(parameters), refs)
    if meta.session == "none":
        item["security"] = []
    elif meta.session == "optional":
        item["security"] = [{}, {"sessionCookie": []}]
    else:
        item["security"] = [
            {"sessionCookie": [], "csrfToken": []} if write else {"sessionCookie": []}
        ]
    return item


def _states(meta: Operation) -> str:
    if not meta.states:
        return ""
    if len(meta.states) == len(State):
        return "Allowed in any state."
    return "Allowed in state " + ", ".join(f"`{state}`" for state in meta.states) + "."


def _responses(meta: Operation, write: bool, path_ids: bool, refs: Refs) -> dict[str, Any]:
    responses: dict[str, Any] = {}
    for status in meta.statuses:
        response: dict[str, Any] = {"description": HTTPStatus(status).phrase}
        if status != HTTPStatus.NO_CONTENT:
            schema = (
                {"$ref": refs[meta.response, "serialization"]}
                if meta.response
                else {"type": "object"}
            )
            response["content"] = {"application/json": {"schema": schema}}
        responses[str(status)] = response
    codes = []
    if meta.request is not None:
        codes += ["bad_request", "request_entity_too_large", "validation_error"]
    if write:
        codes.append("csrf_failed")
    # A path id can be unknown, foreign or not a UUID.
    if path_ids:
        codes.append("not_found")
    if meta.session in ("teacher", "student"):
        codes.append("not_signed_in")
    if 0 < len(meta.states) < len(State):
        codes.append("invalid_state")
    codes += [*meta.errors, "internal_error", "busy"]
    by_status: dict[int, list[str]] = {}
    for code in codes:
        by_status.setdefault(ERRORS[code][0], []).append(code)
    for status, group in sorted(by_status.items()):
        shared = {"$ref": f"#/components/responses/{to_pascal(group[0])}"}
        responses[str(status)] = shared if len(group) == 1 else _error_response(group)
    return responses


def _error_response(codes: list[str]) -> dict[str, Any]:
    return {
        "description": "\n\n".join(f"`{code}`: {ERRORS[code][1]}" for code in codes),
        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Error"}}},
    }


# The app's CSP plus the two things Swagger UI 4 needs, as seen in the browsers: its
# stylesheet draws icons as `data:` SVG images (img-src), and WebKit enforces against the
# `style` attributes it renders (style-src-attr). Inline <style> and script stay blocked.
DOCS_CSP = (
    "default-src 'self'; img-src 'self' data:; style-src-attr 'unsafe-inline'; "
    "base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)
_PAGE_DIR = Path(__file__).parent / "docs_ui"
# Only the files the page loads; anything else under /api/docs/ is a 404.
_DOCS_FILES = {
    "init.js": _PAGE_DIR,
    "swagger-ui-bundle.js": Path(str(swagger_ui_path)),
    "swagger-ui.css": Path(str(swagger_ui_path)),
    "favicon-32x32.png": Path(str(swagger_ui_path)),
}

docs = Blueprint("docs", __name__, url_prefix=f"{API_PREFIX}/docs")


@docs.get("")
def docs_page() -> Response:
    """Serve the Swagger UI page for the document."""
    return send_from_directory(_PAGE_DIR, "index.html")


@docs.get("/<path:filename>")
def docs_file(filename: str) -> Response:
    """Serve one of the files the page loads."""
    folder = _DOCS_FILES.get(filename)
    if folder is None:
        abort(404)
    return send_from_directory(folder, filename)


@docs.after_request
def _docs_policy(response: Response) -> Response:
    response.headers["Content-Security-Policy"] = DOCS_CSP
    return response


def init_app(app: Flask) -> None:
    """Serve the UI and build the document once, after every API route is registered."""
    app.register_blueprint(docs)
    app.extensions[_KEY] = render(build_spec(app))


def document_response() -> Response:
    """Return the document built for the current app."""
    return Response(current_app.extensions[_KEY], mimetype="application/json")


def write_document() -> None:
    """Write the document to `docs/openapi.json` (`make openapi`)."""
    from studio.app import create_app  # the app imports this module

    DOCUMENT.write_text(render(build_spec(create_app({"DATABASE_URL": "sqlite://"}))))
