"""yz-orbs standalone server.

UI-only satellite — this serves the built standalone SPA (and a /health probe)
so `pip install yz-orbs` + `python -m yz_orbs` shows the orbs page. The orbs are
driven by JarvYZ WS data, so standalone renders an idle orb; their real home is
the JarvYZ dashboard (variants 4/5/6), loaded from the dynamic-module IIFE.

There is NO satellite API here (no settings, no /events) — the orbs persist
their own settings to localStorage. JarvYZ does not spawn or proxy this service
(the manifest declares no `service` block); the port below matters only for a
manual standalone launch.
"""
from __future__ import annotations

import os
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from .__init__ import __version__

app = FastAPI(title="yz-orbs", version=__version__)


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "yz-orbs", "version": __version__}


# Serve the built SPA at / when present (packaged in the wheel). Absent in a
# source checkout until `npm run build:pages` runs — /health still works.
_STATIC = Path(__file__).parent / "static"
if _STATIC.is_dir():
    app.mount("/", StaticFiles(directory=str(_STATIC), html=True), name="spa")


def main() -> None:
    port = int(os.environ.get("YZ_ORBS_PORT", "9008"))
    uvicorn.run(app, host="127.0.0.1", port=port)
