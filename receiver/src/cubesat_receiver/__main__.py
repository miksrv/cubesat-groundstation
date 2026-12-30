"""`cubesat-receiver`: open the node, open the database, serve the page."""

from __future__ import annotations

import argparse
import logging
import os
import signal
import time
from pathlib import Path

from cubesat_receiver.radio import DEFAULT_CHANNEL, Link, MeshtasticLink
from cubesat_receiver.server import LOCAL_NAMES, Server
from cubesat_receiver.simulator import SimulatedLink
from cubesat_receiver.station import Station
from cubesat_receiver.store import Store

HERE = Path(__file__).resolve()
DATA_HOME = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")


def main() -> None:
    parser = argparse.ArgumentParser(prog="cubesat-receiver", description="The field dashboard")
    parser.add_argument("--port", help="serial device of the node (default: the only one found)")
    parser.add_argument(
        "--channel", default=DEFAULT_CHANNEL, help="name of the satellite's channel"
    )
    parser.add_argument(
        "--host", default="127.0.0.1", help="address to serve on (default: here only)"
    )
    parser.add_argument("--http-port", type=int, default=8080)
    parser.add_argument("--db", type=Path, default=DATA_HOME / "cubesat-receiver" / "ground.db")
    parser.add_argument("--web", type=Path, default=HERE.parents[2] / "web", help="the built page")
    parser.add_argument(
        "--simulate", action="store_true", help="a pretend satellite, no node needed"
    )
    options = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    log = logging.getLogger("cubesat_receiver")
    if options.host not in LOCAL_NAMES:
        log.warning(
            "serving on %s: anybody who can reach it can command the satellite", options.host
        )

    link: Link = (
        SimulatedLink() if options.simulate else MeshtasticLink(options.port, options.channel)
    )
    store = Store(":memory:" if options.simulate else options.db, time.time())
    station = Station(link, store)
    server = Server((options.host, options.http_port), station, options.web)

    def stop(*_: object) -> None:
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    station.start()
    log.info("the dashboard is at http://%s:%d", options.host, options.http_port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info("stopping")
    finally:
        server.server_close()
        station.close()


if __name__ == "__main__":
    main()
