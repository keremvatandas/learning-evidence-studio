"""Tests for the generated OpenAPI document and the Swagger UI that serves it."""

from collections.abc import Iterator
from typing import Annotated, Any

import pytest
from flask import Blueprint, Flask
from flask.testing import FlaskClient
from openapi_spec_validator import validate
from pydantic import BaseModel, Field

from studio import openapi
from studio.openapi import DOCS_CSP, DOCUMENT, build_spec, render, to_openapi_30

# Every route of the `api` blueprint, as the document must list it (the docs UI is not one).
EXPECTED_OPERATIONS = {
    ("/health", "get"),
    ("/openapi.json", "get"),
    ("/session", "get"),
    ("/auth/register", "post"),
    ("/auth/login", "post"),
    ("/auth/student", "post"),
    ("/auth/logout", "post"),
    ("/example", "get"),
    ("/assessments", "get"),
    ("/assessments/{assessmentId}", "delete"),
    ("/assessments/{assessmentId}", "put"),
    ("/assessments/{assessmentId}", "get"),
    ("/assessments/{assessmentId}/setup", "put"),
    ("/assessments/{assessmentId}/drafts", "post"),
    ("/assessments/{assessmentId}/interview", "put"),
    ("/assessments/{assessmentId}/student-code", "post"),
    ("/assessments/{assessmentId}/supervised-interview", "post"),
    ("/student/assessment", "get"),
    ("/student/answers/{questionId}", "put"),
    ("/student/completion", "put"),
    ("/teacher/settings/ai", "get"),
    ("/teacher/settings/ai", "put"),
    ("/teacher/settings/ai", "delete"),
    ("/teacher/settings/ai/test", "post"),
    ("/assessments/{assessmentId}/copy", "post"),
    ("/assessments/{assessmentId}/copies/{copyId}", "put"),
    ("/assessments/{assessmentId}/answers/{questionId}", "put"),
    ("/assessments/{assessmentId}/completion", "put"),
    ("/assessments/{assessmentId}/report", "get"),
    ("/assessments/{assessmentId}/reviews/{goalId}", "put"),
}


@pytest.fixture
def spec(app: Flask) -> dict[str, Any]:
    """Return the document built for the test application."""
    return build_spec(app)


def operations(spec: dict[str, Any]) -> Iterator[tuple[str, str, dict[str, Any]]]:
    """Yield (path, method, operation) for every operation in the document."""
    for path, item in spec["paths"].items():
        for method, operation in item.items():
            if method != "parameters":
                yield path, method, operation


def _walk(node: Any, path: str = "#") -> Iterator[tuple[str, Any]]:
    """Yield (JSON pointer, value) for every node of a JSON document."""
    yield path, node
    if isinstance(node, dict):
        for key, value in node.items():
            yield from _walk(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from _walk(value, f"{path}/{index}")


def resolve(spec: dict[str, Any], ref: str) -> Any:
    """Follow a local `$ref` such as `#/components/schemas/Error`."""
    node: Any = spec
    for part in ref.removeprefix("#/").split("/"):
        node = node[part]
    return node


def test_document_is_openapi_3_0(spec: dict[str, Any]) -> None:
    assert spec["openapi"] == "3.0.3"
    assert spec["info"]["title"] == "Learning Evidence Studio API"
    assert spec["info"]["version"] == "0.1.0"
    assert "docs/api.md" in spec["info"]["description"]
    assert spec["servers"] == [{"url": "/api"}]


def test_document_lists_exactly_the_api_routes(app: Flask, spec: dict[str, Any]) -> None:
    api_operations = [
        method
        for rule in app.url_map.iter_rules()
        if rule.endpoint.startswith("api.")
        for method in (rule.methods or set()) - {"HEAD", "OPTIONS"}
    ]

    assert {(path, method) for path, method, _ in operations(spec)} == EXPECTED_OPERATIONS
    assert len(api_operations) == len(EXPECTED_OPERATIONS)


def test_every_operation_is_described(spec: dict[str, Any]) -> None:
    ids = [operation["operationId"] for _, _, operation in operations(spec)]

    assert len(set(ids)) == len(ids)
    for path, method, operation in operations(spec):
        assert operation["summary"], (path, method)
        assert operation["responses"], (path, method)
        for status, response in operation["responses"].items():
            described = resolve(spec, response["$ref"]) if "$ref" in response else response
            assert described["description"], (path, method, status)


def test_every_operation_has_one_declared_tag_in_flow_order(spec: dict[str, Any]) -> None:
    declared = [tag["name"] for tag in spec["tags"]]
    by_tag: dict[str, list[str]] = {}
    for path, method, operation in operations(spec):
        assert len(operation.get("tags", [])) == 1, (path, method)
        by_tag.setdefault(operation["tags"][0], []).append(operation["operationId"])

    assert set(by_tag) <= set(declared)
    assert all(tag["description"] for tag in spec["tags"])
    assert declared == [
        "Settings",
        "Student",
        "Session",
        "Assessments",
        "Setup",
        "Interview",
        "Report",
        "Service",
    ]
    assert {tag: by_tag[tag] for tag in declared} == {
        "Session": ["getSession", "studentLogin", "register", "login", "logout"],
        "Settings": ["getAiSettings", "putAiSettings", "deleteAiSettings", "testAiConnection"],
        "Student": [
            "issueStudentCode",
            "startSupervisedInterview",
            "getStudentAssessment",
            "putStudentAnswer",
            "putStudentCompletion",
        ],
        "Assessments": ["listAssessments", "deleteAssessment"],
        "Setup": [
            "getExample",
            "putAssessment",
            "getAssessment",
            "putSetup",
            "postDrafts",
            "putInterview",
            "copyForStudent",
            "putStudentCopy",
        ],
        "Interview": ["putAnswer", "putCompletion"],
        "Report": ["getReport", "putReview"],
        "Service": ["health", "getOpenapi"],
    }


def test_every_ref_resolves(spec: dict[str, Any]) -> None:
    refs = [node["$ref"] for _, node in _walk(spec) if isinstance(node, dict) and "$ref" in node]

    assert refs
    for ref in refs:
        assert ref.startswith("#/components/"), ref
        resolve(spec, ref)


def test_document_is_valid_openapi_3_0(spec: dict[str, Any]) -> None:
    validate(spec)


def test_converter_refuses_what_it_cannot_express() -> None:
    class Positive(BaseModel):
        count: Annotated[int, Field(gt=0)]  # pydantic emits a numeric exclusiveMinimum

    pointer = "#/components/schemas/Positive"
    with pytest.raises(ValueError, match=f"`exclusiveMinimum` at {pointer}/properties/count"):
        to_openapi_30(Positive.model_json_schema(), {}, pointer)


def _enum(spec: dict[str, Any], schema: dict[str, Any]) -> set[str]:
    """The allowed values of an enum property, inline or behind a reference."""
    if "allOf" in schema:
        schema = schema["allOf"][0]
    if "$ref" in schema:
        schema = resolve(spec, schema["$ref"])
    return set(schema["enum"])


def test_a_request_cannot_offer_a_pending_decision(spec: dict[str, Any]) -> None:
    schemas = spec["components"]["schemas"]
    asked = _enum(spec, schemas["ReviewIn"]["properties"]["decision"])
    reported = _enum(spec, schemas["ReportReview"]["properties"]["decision"])
    assert asked == {"sufficient", "follow_up"}
    assert reported == {"sufficient", "follow_up", "pending"}


def test_a_report_promises_an_answer_for_every_question(spec: dict[str, Any]) -> None:
    schemas = spec["components"]["schemas"]
    for model, field in [("CoverageOut", "status"), ("ReportQuestion", "answer")]:
        assert field in schemas[model]["required"], model
        assert "nullable" not in schemas[model]["properties"][field], model


def test_a_model_read_and_written_refers_to_its_own_schema_each_way() -> None:
    class Shared(BaseModel):
        value: int = Field(validation_alias="value", serialization_alias="result")

    api = Blueprint("api", __name__, url_prefix="/api")

    @api.put("/shared")
    @openapi.operation(tag="Service", request=Shared, response=Shared, session="none")
    def put_shared() -> str:
        return ""

    app = Flask(__name__)
    app.register_blueprint(api)
    shared = build_spec(app)
    put = shared["paths"]["/shared"]["put"]
    asked = put["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    answered = put["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert set(resolve(shared, asked)["properties"]) == {"value"}
    assert set(resolve(shared, answered)["properties"]) == {"result"}


def test_security_matches_what_the_handlers_require(spec: dict[str, Any]) -> None:
    security = {
        (path, method): operation["security"] for path, method, operation in operations(spec)
    }

    assert security[("/health", "get")] == []
    assert security[("/example", "get")] == []
    assert security[("/openapi.json", "get")] == []
    assert security[("/session", "get")] == [{}, {"sessionCookie": []}]
    assert security[("/assessments", "get")] == [{"sessionCookie": []}]
    assert security[("/assessments/{assessmentId}/report", "get")] == [{"sessionCookie": []}]
    assert security[("/auth/logout", "post")] == [{"sessionCookie": [], "csrfToken": []}]
    assert security[("/assessments/{assessmentId}", "put")] == [
        {"sessionCookie": [], "csrfToken": []}
    ]
    assert spec["components"]["securitySchemes"] == {
        "sessionCookie": {"type": "apiKey", "in": "cookie", "name": "studio_session"},
        "csrfToken": {"type": "apiKey", "in": "header", "name": "X-CSRF-Token"},
    }


def test_committed_document_is_current(spec: dict[str, Any]) -> None:
    committed = DOCUMENT.read_text() if DOCUMENT.exists() else ""

    assert committed == render(spec), "docs/openapi.json is out of date: run `make openapi`."


def test_document_is_served(client: FlaskClient, spec: dict[str, Any]) -> None:
    response = client.get("/api/openapi.json")

    assert response.status_code == 200
    assert response.mimetype == "application/json"
    assert response.get_json() == spec


def test_swagger_ui_page_and_its_assets_are_served(client: FlaskClient) -> None:
    page = client.get("/api/docs")

    assert page.status_code == 200
    assert page.mimetype == "text/html"
    assert page.headers["Content-Security-Policy"] == DOCS_CSP
    html = page.get_data(as_text=True)
    for url, mimetype in [
        ("/api/docs/swagger-ui-bundle.js", "text/javascript"),
        ("/api/docs/init.js", "text/javascript"),
        ("/api/docs/swagger-ui.css", "text/css"),
    ]:
        assert f'"{url}"' in html
        asset = client.get(url)
        assert (asset.status_code, asset.mimetype) == (200, mimetype), url
        assert asset.headers["Content-Security-Policy"] == DOCS_CSP


@pytest.mark.parametrize(
    "path",
    [
        "/api/docs/missing.js",
        "/api/docs/oauth2-redirect.html",
        "/api/docs/swagger-ui-bundle.js.map",
        "/api/docs/index.j2",
        "/api/docs/../openapi.py",
        "/api/docs/..%2f..%2fapp.py",
        "/api/docs/%2e%2e/%2e%2e/app.py",
    ],
)
def test_unknown_docs_files_are_json_404s(client: FlaskClient, path: str) -> None:
    response = client.get(path)

    assert response.status_code == 404
    assert response.get_json()["code"] == "not_found"
