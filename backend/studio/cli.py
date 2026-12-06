"""Operator commands for account provisioning, demo setup and password recovery."""

import secrets
from uuid import uuid4

import click
from flask import Flask
from flask.cli import with_appcontext
from pydantic import TypeAdapter, ValidationError

from studio import accounts, assessments, examples, questions, student
from studio.db import write_transaction
from studio.errors import ApiError
from studio.schemas import Email, InterviewIn, Password, to_api_error

DEMO_TEACHER_EMAIL = "demo-teacher@example.com"


def register_commands(app: Flask) -> None:
    """Add the admin commands to the app's `flask` command line."""
    app.cli.add_command(reset_password)
    app.cli.add_command(seed_demo)
    app.cli.add_command(create_teacher)


@click.command("create-teacher")
@click.argument("email")
@click.password_option(prompt="New password")
@with_appcontext
def create_teacher(email: str, password: str) -> None:
    """Provision a teacher account when public registration is closed."""
    email, password_hash = _credentials(email, password)
    try:
        with write_transaction() as conn:
            accounts.create_teacher(conn, email, password_hash)
    except ApiError as error:
        raise click.ClickException(error.message) from None
    click.echo(f"Teacher account created for {email}.")


@click.command("seed-demo")
@with_appcontext
def seed_demo() -> None:
    """Create a demo teacher and a student sign-in for the sample interview."""
    password = secrets.token_urlsafe(24)
    password_hash = accounts.hash_password(password)
    assessment_id = uuid4()
    try:
        with write_transaction() as conn:
            teacher_id = accounts.create_teacher(conn, DEMO_TEACHER_EMAIL, password_hash)
            assessment, _ = assessments.create_assessment(
                conn, teacher_id, assessment_id, examples.example_package()
            )
            source = questions.load_draft_source(
                conn, teacher_id, assessment_id, assessment.revision
            )
            drafts = questions.draft_questions(source, ai_available=False)
            questions.approve_questions(
                conn,
                teacher_id,
                assessment_id,
                InterviewIn(revision=assessment.revision, questions=drafts.questions),
            )
            access = student.issue_code(conn, teacher_id, assessment_id)
    except ApiError as error:
        if error.code != "email_taken":
            raise click.ClickException(error.message) from None
        click.echo(
            f"{DEMO_TEACHER_EMAIL} already exists. "
            "Open the sample as a teacher to create a fresh interview or replace an unused code."
        )
        return

    click.echo(f"Teacher email: {DEMO_TEACHER_EMAIL}")
    click.echo(f"Teacher password: {password}")
    click.echo(f"Student sign-in code: {access.code}")
    click.echo(f"Code expires at: {access.expires_at.isoformat()} (one use)")


@click.command("reset-password")
@click.argument("email")
@click.password_option(prompt="New password")
@with_appcontext
def reset_password(email: str, password: str) -> None:
    """Set a new password for the teacher with EMAIL and sign them out everywhere.

    There is no password-reset email: whoever runs the server runs this.
    """
    email, password_hash = _credentials(email, password)
    with write_transaction() as conn:
        found = accounts.reset_password(conn, email, password_hash)
    if not found:
        raise click.ClickException(f"No teacher has the email {email}.")
    click.echo(f"Password changed for {email}; their sessions are signed out.")


def _credentials(email: str, password: str) -> tuple[str, str]:
    try:
        normalized = TypeAdapter(Email).validate_python(email)
        password = TypeAdapter(Password).validate_python(password)
    except ValidationError as error:
        raise click.ClickException(to_api_error(error).message) from None
    return normalized, accounts.hash_password(password)
