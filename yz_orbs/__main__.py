"""`python -m yz_orbs` entry point. Defers to yz_orbs.server."""
from __future__ import annotations

from . import server  # noqa: F401

if __name__ == "__main__":
    server.main()
