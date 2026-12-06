"""Admin commands: `flask --app studio.app:create_app reset-password EMAIL`."""

import click
from flask import Flask
from flask.cli import with_appcontext
from pydantic import TypeAdapter, ValidationError

from studio import accounts
from studio.db import write_transaction
from studio.schemas import Email, Password, to_api_error


def register_commands(app: Flask) -> None:
    """Add the admin commands to the app's `flask` command line."""
    app.cli.add_command(reset_password)


@click.command("reset-password")
@click.argument("email")
@click.password_option(prompt="New password")
@with_appcontext
def reset_password(email: str, password: str) -> None:
    """Set a new password for the teacher with EMAIL and sign them out everywhere.

    There is no password-reset email: whoever runs the server runs this.
    """
    try:
        email = TypeAdapter(Email).validate_python(email)
        password = TypeAdapter(Password).validate_python(password)
    except ValidationError as error:
        raise click.ClickException(to_api_error(error).message) from None
    password_hash = accounts.hash_password(password)
    with write_transaction() as conn:
        found = accounts.reset_password(conn, email, password_hash)
    if not found:
        raise click.ClickException(f"No teacher has the email {email}.")
    click.echo(f"Password changed for {email}; their sessions are signed out.")
