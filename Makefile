.DEFAULT_GOAL := help
.PHONY: help setup dev lint typecheck test build check

help: ## List the available targets
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "} {printf "  %-10s %s\n", $$1, $$2}'

setup: ## Install backend (incl. dev group) and frontend dependencies
	cd backend && uv sync --locked
	cd frontend && npm ci

dev: ## Run the API on :8000 and Vite on :5173; Ctrl-C stops both
	@trap 'kill $$(jobs -p) 2>/dev/null' EXIT; \
	(cd backend && exec uv run flask --app studio.app:create_app run --debug --port 8000) & \
	(cd frontend && exec npm run dev) & \
	wait

lint: ## Lint and format-check both sides
	cd backend && uv run ruff check . && uv run ruff format --check .
	cd frontend && npm run lint

typecheck: ## Type-check both sides
	cd backend && uv run mypy
	cd frontend && npm run typecheck

test: ## Run both test suites once
	cd backend && uv run pytest -q
	cd frontend && npm run test -- --run

build: ## Build the frontend bundle
	cd frontend && npm run build

check: lint typecheck test build ## Run every check (CI entry point)
