"""Hub tests against a real WebSocket server on a free port (no extra test plugins)."""
import asyncio

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve

from skylink_bridge.server import Hub


def run(scenario):
    async def main():
        hub = Hub()
        async with serve(hub.handler, "127.0.0.1", 0) as server:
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
