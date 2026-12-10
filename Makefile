# Checks two given strings for equality.
eq = $(if $(or $(1),$(2)),$(and $(findstring $(1),$(2)),\
                                $(findstring $(2),$(1))),1)

.PHONY: up down docker.up docker.down

up: docker.up

down: docker.down

# Stop the stack and preserve the PostgreSQL volume.
docker.down:
	docker compose down

# Use background=yes to run in detached mode.
# Add log=yes to follow logs in detached mode.
docker.up:
	docker compose up --build $(if $(call eq,$(background),yes),-d)
ifeq ($(background),yes)
ifeq ($(log),yes)
	docker compose logs -f
endif
endif