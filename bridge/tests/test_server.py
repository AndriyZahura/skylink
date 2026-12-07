"""Hub tests against a real WebSocket server on a free port (no extra test plugins)."""
import asyncio
import json

import pytest
from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import InvalidStatus

from skylink_bridge.server import Hub, allowed_origins


def run(scenario, on_message=None):
    async def main():
        hub = Hub(on_message)
        async with serve(hub.handler, "127.0.0.1", 0, origins=allowed_origins()) as server:
            port = server.sockets[0].getsockname()[1]
            await asyncio.wait_for(scenario(hub, f"ws://127.0.0.1:{port}"), timeout=5)
    asyncio.run(main())


async def until(cond):
    while not cond():
        await asyncio.sleep(0.01)


def test_new_client_gets_latest_snapshots():
    async def scenario(hub, url):
        hub.publish_snapshot(1, '{"drone_id":1}')
        hub.publish_snapshot(2, '{"drone_id":2}')
        hub.publish_snapshot(1, '{"drone_id":1,"newer":true}')
        async with connect(url) as ws:
            got = {await ws.recv(), await ws.recv()}
        assert got == {'{"drone_id":1,"newer":true}', '{"drone_id":2}'}
    run(scenario)


def test_broadcast_reaches_all_clients():
    async def scenario(hub, url):
        async with connect(url) as a, connect(url) as b:
            await until(lambda: len(hub.clients) == 2)
            hub.publish('{"type":"event"}')
            assert await a.recv() == '{"type":"event"}'
            assert await b.recv() == '{"type":"event"}'
    run(scenario)


def test_client_leaving_does_not_break_others():
    async def scenario(hub, url):
        async with connect(url) as b:
            a = await connect(url)
            await until(lambda: len(hub.clients) == 2)
            await a.close()
            await until(lambda: len(hub.clients) == 1)
            hub.publish("hello")
            assert await b.recv() == "hello"
    run(scenario)


def test_client_messages_are_ignored():
    async def scenario(hub, url):
        async with connect(url) as ws:
            await until(lambda: len(hub.clients) == 1)
            await ws.send("not json")
            await asyncio.sleep(0.05)
            hub.publish("still here")
            assert await ws.recv() == "still here"
    run(scenario)


def test_abrupt_disconnect_is_not_an_error(caplog):
    """Ctrl-C in a client kills its socket without a close frame. That's normal, not a crash."""
    async def scenario(hub, url):
        async with connect(url) as b:
            a = await connect(url)
            await until(lambda: len(hub.clients) == 2)
            a.transport.abort()
            await until(lambda: len(hub.clients) == 1)
            hub.publish("hello")
            assert await b.recv() == "hello"
    run(scenario)
    assert not [r for r in caplog.records if r.levelname == "ERROR"]


def test_foreign_origin_is_refused():
    async def scenario(hub, url):
        with pytest.raises(InvalidStatus) as e:
            async with connect(url, origin="http://evil.example"):
                pass
        assert e.value.response.status_code == 403
        assert len(hub.clients) == 0
    run(scenario)


def test_dashboard_origin_and_no_origin_are_allowed():
    async def scenario(hub, url):
        async with connect(url, origin="http://127.0.0.1:5173"), connect(url):
            await until(lambda: len(hub.clients) == 2)
    run(scenario)


def test_extra_origins_from_env(monkeypatch):
    monkeypatch.setenv("SKYLINK_ORIGINS", "http://pi.local:5173, http://10.0.0.5:5173")
    assert "http://pi.local:5173" in allowed_origins()
    assert "http://10.0.0.5:5173" in allowed_origins()
    assert None in allowed_origins()


def test_command_reaches_callback_with_client_id():
    got = []

    async def scenario(hub, url):
        async with connect(url) as a, connect(url) as b:
            await until(lambda: len(hub.clients) == 2)
            await b.send(json.dumps({"type": "command", "request_id": "r1", "drone_id": 2,
                                     "action": "land"}))
            await until(lambda: got)
    run(scenario, on_message=lambda cmd, client_id: got.append((cmd["action"], client_id)))
    assert got == [("land", 2)]


def test_send_to_reaches_only_that_client():
    async def scenario(hub, url):
        async with connect(url) as a, connect(url) as b:
            await until(lambda: len(hub.clients) == 2)
            hub.send_to(2, "for b")
            hub.publish("for all")
            assert await a.recv() == "for all"
            assert await b.recv() == "for b"
    run(scenario)


def test_bad_command_gets_bad_request_only_to_sender():
    got = []

    async def scenario(hub, url):
        async with connect(url) as a, connect(url) as b:
            await until(lambda: len(hub.clients) == 2)
            await b.send(json.dumps({"type": "command", "request_id": "r9", "drone_id": 2,
                                     "action": "fire"}))
            reply = json.loads(await b.recv())
            assert (reply["request_id"], reply["result"]) == ("r9", "bad_request")
            hub.publish("next")
            assert await a.recv() == "next"      # a got nothing before this
    run(scenario, on_message=lambda cmd, client_id: got.append(cmd))
    assert got == []


def test_a_crashing_callback_answers_error_and_keeps_the_client():
    def boom(cmd, client_id):
        raise RuntimeError("bug")

    async def scenario(hub, url):
        async with connect(url) as ws:
            await until(lambda: len(hub.clients) == 1)
            await ws.send(json.dumps({"type": "command", "request_id": "r1", "drone_id": 2,
                                      "action": "arm"}))
            reply = json.loads(await ws.recv())
            assert (reply["request_id"], reply["result"]) == ("r1", "error")
            hub.publish("still here")
            assert await ws.recv() == "still here"
    run(scenario, on_message=boom)


# --- Lesson 7: routes -------------------------------------------------------------

def test_upload_reaches_the_callback():
    got = []

    async def scenario(hub, url):
        async with connect(url) as ws:
            await until(lambda: len(hub.clients) == 1)
            await ws.send(json.dumps({"type": "upload_route", "request_id": "u1", "drone_id": 2,
                                      "waypoints": [{"lat": -35.36, "lon": 149.16, "alt_m": 15}]}))
            await until(lambda: got)
    run(scenario, on_message=lambda msg, client_id: got.append((msg["type"], msg["action"], client_id)))
    assert got == [("upload_route", "upload_route", 1)]


def test_a_crashing_upload_answers_error():
    def boom(msg, client_id):
        raise RuntimeError("bug")

    async def scenario(hub, url):
        async with connect(url) as ws:
            await until(lambda: len(hub.clients) == 1)
            await ws.send(json.dumps({"type": "upload_route", "request_id": "u1", "drone_id": 2,
                                      "waypoints": [{"lat": -35.36, "lon": 149.16, "alt_m": 15}]}))
            reply = json.loads(await ws.recv())
            assert (reply["action"], reply["result"]) == ("upload_route", "error")
    run(scenario, on_message=boom)


def test_route_is_published_once_per_version_and_caught_up():
    async def scenario(hub, url):
        async with connect(url) as a:
            await until(lambda: len(hub.clients) == 1)
            hub.publish_route(2, 1, '{"route":1}')
            hub.publish_route(2, 1, '{"route":1}')      # same version: not again
            hub.publish("marker")
            assert await a.recv() == '{"route":1}'
            assert await a.recv() == "marker"
            assert hub.route_version(2) == 1 and hub.route_version(3) == 0
            async with connect(url) as b:                # a late screen sees the route at once
                assert await b.recv() == '{"route":1}'
    run(scenario)
